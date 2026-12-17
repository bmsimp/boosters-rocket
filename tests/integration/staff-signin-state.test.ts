import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cookiesSetBy, fromBrowser } from "../helpers/page-request";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { staffAuthSession, staffAuthVerification } from "@/lib/db/schema";
import { GET, POST } from "@/app/api/auth/staff/[...all]/route";
import StaffSignIn from "@/app/staff/sign-in/page";
import { requireStaffPage } from "@/lib/guards";
import { env } from "@/env";
import { resetDb, seedProvider, seedStaff } from "../helpers/db";
import { prerender } from "react-dom/static";

/**
 * Issue #200: a staff sign-in whose return address is loaded twice, or comes back too late. Real Better Auth, the real
 * session read and the real guard; only Google's token endpoint is stood in for.
 */
vi.mock("next/navigation", () => ({
  redirect: (url: string) => { throw Object.assign(new Error("NEXT_REDIRECT"), { url }); },
  notFound: () => { throw new Error("NEXT_NOT_FOUND"); },
  usePathname: () => "/staff/sign-in",
}));

const MESSAGE = "That sign-in didn&#x27;t finish. Please try again.";
const EMAIL = "sam@example.org";
const CLIENT = "11111111-2222-3333-4444-555555555555.apps.googleusercontent.com";
const part = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
const idToken = `${part({ alg: "RS256", kid: "k" })}.${part({ sub: "google-1", email: EMAIL, email_verified: true, name: "Sam" })}.c2ln`;

beforeEach(async () => {
  await resetDb();
  await seedProvider("staff-google", { clientId: CLIENT });
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url !== "https://oauth2.googleapis.com/token") throw new Error(`unexpected request to ${url}`);
    return Response.json({ access_token: "a", token_type: "Bearer", expires_in: 3600, id_token: idToken });
  });
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

/** Presses "Sign in with Google": the state it made, and the browser's state cookie. */
async function start() {
  const res = await POST(new Request(`${env.APP_URL}/api/auth/staff/sign-in/social`, {
    method: "POST", headers: { "content-type": "application/json", origin: env.APP_URL },
    body: JSON.stringify({ provider: "google", callbackURL: "/staff", errorCallbackURL: "/refused" }),
  }));
  expect(res.status).toBe(200);
  const { url } = await res.json() as { url: string };
  return { state: new URL(url).searchParams.get("state")!, cookie: cookiesSetBy(res, "br_staff") };
}

/** Loads the return address: where it sends the browser, and the cookies it set. */
async function comeBack(query: Record<string, string>, cookie = "") {
  const res = await GET(new Request(`${env.APP_URL}/api/auth/staff/callback/google?${new URLSearchParams(query)}`, { headers: cookie ? { cookie } : {} }));
  expect(res.status).toBe(302);
  return { to: new URL(res.headers.get("location")!, env.APP_URL), cookie: cookiesSetBy(res, "br_staff") };
}

/** Follows the browser from an address to where it stops: a page's HTML, or an address no page here answers. */
async function follow(to: URL, cookie = ""): Promise<{ at: string; html?: string }> {
  fromBrowser(cookie);
  let at = to;
  for (let hop = 0; hop < 5; hop++) {
    try {
      if (at.pathname === "/staff/sign-in") {
        const { prelude } = await prerender(await StaffSignIn({ searchParams: Promise.resolve(Object.fromEntries(at.searchParams)) }));
        const html = (await new Response(prelude).text()).replaceAll("<!-- -->", "");
        return { at: at.pathname, html };
      }
      if (at.pathname === "/staff") { await requireStaffPage(); return { at: "/staff" }; }
      return { at: at.pathname };
    } catch (e) {
      const url = (e as { url?: string }).url;
      if (!url) throw e;
      at = new URL(url, env.APP_URL);
    }
  }
  throw new Error(`a redirect loop, last at ${at.pathname}`);
}

const sessions = async () => (await db.select().from(staffAuthSession)).length;
async function endsWithTheMessage(to: URL, cookie = "") {
  const end = await follow(to, cookie);
  expect(end.at).toBe("/staff/sign-in");
  expect(end.html).toContain(MESSAGE);
  expect(await sessions()).toBe(0);
}

describe("a staff sign-in that didn't finish (issue #200)", () => {
  it("signs in through the callback, and the same return address loaded again ends at the staff home", async () => {
    await seedStaff({ email: EMAIL, name: "Sam" });
    const { state, cookie } = await start();
    const first = await comeBack({ state, code: "c" }, cookie);
    expect(first.to.pathname).toBe("/staff");
    expect(await follow(first.to, first.cookie)).toEqual({ at: "/staff" });
    const again = await comeBack({ state, code: "c" }, first.cookie);
    expect(await follow(again.to, first.cookie)).toEqual({ at: "/staff" });
    expect(await sessions()).toBe(1);
  });

  it("a used state, loaded where there is no session, ends at the staff sign-in page with the message", async () => {
    const { state, cookie } = await start();
    await comeBack({ state, code: "c" }, cookie);
    await db.delete(staffAuthSession);
    await endsWithTheMessage((await comeBack({ state, code: "c" }, cookie)).to);
  });

  it.each([["an unknown state", { state: "nobody-made-this", code: "c" }], ["no state", { code: "c" }]])("%s ends the same way", async (_, query) => {
    await endsWithTheMessage((await comeBack(query as Record<string, string>)).to);
  });

  it("a missing state cookie, and another sign-in's, end the same way", async () => {
    const one = await start(), two = await start();
    await endsWithTheMessage((await comeBack({ state: one.state, code: "c" })).to);
    await endsWithTheMessage((await comeBack({ state: one.state, code: "c" }, two.cookie)).to);
  });

  it("an expired state ends the same way", async () => {
    const { state, cookie } = await start();
    // The row itself is still there, its own time over: the last of the library's checks.
    const [row] = await db.select().from(staffAuthVerification);
    await db.update(staffAuthVerification).set({ value: JSON.stringify({ ...JSON.parse(row!.value), expiresAt: Date.now() - 1000 }) }).where(eq(staffAuthVerification.id, row!.id));
    await endsWithTheMessage((await comeBack({ state, code: "c" }, cookie)).to);
  });

  it("an error that isn't about state still ends at /refused", async () => {
    const { state, cookie } = await start();
    const back = await comeBack({ state, error: "access_denied" }, cookie);
    expect(back.to.searchParams.get("error")).toBe("access_denied");
    expect(await follow(back.to)).toEqual({ at: "/refused" });
    expect(await sessions()).toBe(0);
  });

  it("Better Auth's own error page sends the visitor to the staff sign-in page, never the parent side", async () => {
    const res = await GET(new Request(`${env.APP_URL}/api/auth/staff/error?error=internal_server_error`));
    const to = new URL(res.headers.get("location")!, env.APP_URL);
    expect(to.pathname).toBe("/staff/sign-in");
    await endsWithTheMessage(to);
  });

  it("a signed-in account that staff access refuses ends at /refused, the return address loaded once or twice", async () => {
    const { state, cookie } = await start(); // nobody on the staff list has this address
    const first = await comeBack({ state, code: "c" }, cookie);
    expect(await follow(first.to, first.cookie)).toEqual({ at: "/refused" });
    const again = await comeBack({ state, code: "c" }, first.cookie);
    expect(await follow(again.to, first.cookie)).toEqual({ at: "/refused" });
  });

  it("the page with no marker says nothing of it, signed in or not, and a made-up marker shows the message alone", async () => {
    const plain = (await follow(new URL("/staff/sign-in", env.APP_URL))).html!;
    expect(plain).toContain("Sign in with Google");
    expect(plain).not.toContain(MESSAGE);
    const { state, cookie } = await start();
    const { cookie: session } = await comeBack({ state, code: "c" }, cookie);
    expect((await follow(new URL("/staff/sign-in", env.APP_URL), session)).html).toBe(plain);
    const madeUp = (await follow(new URL("/staff/sign-in?error=//evil.example&error_description=Call+us", env.APP_URL))).html!;
    expect(madeUp).toContain(MESSAGE);
    expect(madeUp).not.toMatch(/evil|Call us/);
  });
});
