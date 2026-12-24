import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderPage, signedOut } from "../helpers/signed-in";

type Msg = { to: string; subject: string; text: string; html: string };
const outbox = vi.hoisted(() => [] as Msg[]);
vi.mock("@/lib/mail/senders", () => ({ SMTP_PASSWORD_AAD: "mail:smtp-password", buildSender: async () => async (m: Msg) => { outbox.push(m); } }));
// The breach service is never asked here: every password chosen from a link is one it hasn't seen.
vi.mock("@/lib/parents/breach-check", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/parents/breach-check")>()), checkBreach: async () => ({ outcome: "not_found" as const }),
}));

import { and, eq, sql } from "drizzle-orm";
import { env } from "@/env";
import { db } from "@/lib/db/client";
import { auditLog, guardian, parent, parentAuthSession, parentConnectedAccount, rateLimitEvent, signinCode } from "@/lib/db/schema";
import { ACCOUNT_TRIP_MS, type AccountProvider } from "@/lib/parents/account-providers";
import { connectFromLink, connectMatchingAddress } from "@/lib/parents/account-first-time";
import { checkAccountSignin } from "@/lib/parents/account-signin";
import { switchAccounts, usingOnly } from "@/lib/parents/account-switch";
import { moveSigninEmail } from "@/lib/parents/email-address";
import { blockPerson } from "@/lib/parents/people";
import { resetSignin } from "@/lib/parents/signin-reset";
import { choosePasswordFromLink } from "@/lib/parents/password-set";
import { signinStands } from "@/lib/parents/signin-codes";
import { confirmMyAuthenticator, startMyAuthenticator } from "@/lib/parents/authenticator-settings";
import { factorCounts, setLevel } from "@/lib/parents/switches";
import { PASSWORD_COPY } from "@/lib/parents/password-copy";
import SetUpPage, { generateMetadata as setUpHead } from "@/app/sign-in/set-up/[token]/page";
import ResetPage from "@/app/sign-in/reset/[token]/page";
import { resetDb, seedGuardianInFamily, seedParent, seedStaff, seedWorkingMail } from "../helpers/db";
import { SIGNINS_ON, seedParentSettings } from "../helpers/roster-cache";
import { DOOR_IP, DOOR_PASSWORD, appStep, cookieNamed, getDoor, postDoor, setCookieLine } from "../helpers/parent-door";
import { credentialRows, deviceRows, holdLink, linkRows, mintLink, seedDevice, seedPassword, unknownToken } from "../helpers/signin-links";
import { addPasskey, passkeyRows, seedPasskey } from "../helpers/passkey";
import { appCode, seedAuthenticator } from "../helpers/authenticator";
import { providersOn, seedConnectedAccount, standInProviders, switchProviders, type Claims } from "../helpers/connected-accounts";

/**
 * A parent's first use of a Google or Microsoft account, with no password (the spec of 2026-12-21, slice 4; issue #443):
 * from a set-up link's page, and by a Google address that is their sign-in address. The door is reached as a browser
 * reaches it; only the providers' own addresses are stood in for, with ID tokens signed by a real key.
 */
type Person = { id: string; email: string; authUserId: string };
let idp: ReturnType<typeof standInProviders>;
let op: Parameters<typeof blockPerson>[2];
let ana: Person, ben: Person;

async function seedPerson(name: string, familyQboId: string, email = `${name.toLowerCase()}@example.com`): Promise<Person> {
  const p = await seedParent({ name, email });
  await seedGuardianInFamily({ parentId: p.id, familyQboId });
  return p;
}
const audits = async (action: string) => db.select().from(auditLog).where(eq(auditLog.action, action)).orderBy(auditLog.id);
const refusals = async () => (await audits("signin.refused")).map((r) => [r.targetId, r.after]);
const reasons = async () => (await refusals()).map(([, after]) => (after as { reason: string }).reason);
const sessions = (p?: Person) => { const q = db.select().from(parentAuthSession); return p ? q.where(eq(parentAuthSession.userId, p.authUserId)) : q; };
const connections = () => db.select().from(parentConnectedAccount);
const connected = async () => (await connections()).map((c) => [c.parentId, c.provider, c.accountId, c.how]);
const unspent = async (p: Person) => (await linkRows(p.id)).filter((l) => l.usedAt === null).length;
const told = () => outbox.filter((m) => m.subject.includes("connected"));
const strict = () => seedParentSettings({ ...SIGNINS_ON, level: "strict" });
const deviceCookie = (token: string) => `br_parent.device=${token}`;

const TID = "aaaaaaaa-0000-4000-8000-000000000001", OID = "bbbbbbbb-0000-4000-8000-000000000001";
/** Accounts whose addresses are nobody's here: from a link they are compared with nothing. */
const CLAIMS: Record<AccountProvider, Claims> = { google: { sub: "g-1", email: "outside@work.example" }, microsoft: { tid: TID, oid: OID, email: "outside@work.example" } };
const IDS: Record<AccountProvider, string> = { google: "g-1", microsoft: `${TID}:${OID}` };
const stateOf = (url: string) => new URL(url).searchParams.get("state")!;

/** A press: from the set-up page with its link's token, or (`sign-in`) from /sign-in. */
async function press(kind: "set-up" | "sign-in", provider: AccountProvider, body: unknown, cookie?: string) {
  const res = await postDoor(`/portal-account/${provider}/${kind}`, body, { cookie });
  const said = await res.json() as { ok: boolean; url?: string; error?: string };
  return { res, said, url: said.url ?? "", trip: said.ok ? cookieNamed(res, "account_trip") : "" };
}
async function comeBack(query: Record<string, string>, cookie: string, provider: AccountProvider = "google") {
  const res = await getDoor(`/portal-account/${provider}?${new URLSearchParams(query)}`, { cookie });
  expect(res.status).toBe(302);
  expect(res.headers.get("cache-control")).toBe("no-store");
  const to = new URL(res.headers.get("location")!);
  expect(to.origin).toBe(new URL(env.APP_URL).origin);
  return { res, to: `${to.pathname}${to.search}`, session: cookieNamed(res, "session_token"), pending: cookieNamed(res, "signin_step"), device: cookieNamed(res, "device") };
}
type Opts = { claims?: Claims; cookie?: string };
/** A whole round trip from a set-up link's page. */
async function setUp(token: string, provider: AccountProvider = "google", o: Opts = {}) {
  const s = await press("set-up", provider, { token }, o.cookie);
  expect(s.said.ok).toBe(true);
  return comeBack({ state: stateOf(s.url), code: idp.approve(s.url, o.claims ?? CLAIMS[provider]) }, [s.trip, o.cookie].filter(Boolean).join("; "), provider);
}
/** A whole round trip from /sign-in. */
async function signIn(claims: Claims, provider: AccountProvider = "google", cookie?: string) {
  const s = await press("sign-in", provider, {}, cookie);
  expect(s.said.ok).toBe(true);
  return comeBack({ state: stateOf(s.url), code: idp.approve(s.url, claims) }, [s.trip, cookie].filter(Boolean).join("; "), provider);
}
const nobodyIn = (r: Awaited<ReturnType<typeof comeBack>>) => { expect(r.session).toBe(""); expect(r.pending).toBe(""); expect(r.device).toBe(""); };
/** Does `land` while the provider is answering the code's exchange: after the press, before anything is written. */
const whileAsked = (land: () => Promise<unknown>) => {
  const answer = globalThis.fetch;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new Request(input, init).url;
    if (url.endsWith("/token")) await land();
    return answer(input, init);
  });
};
/** Does `land` once, just before the next transaction begins: after the first reads, before the locks. */
const beforeTheLock = (land: () => Promise<unknown>) => {
  const run = db.transaction.bind(db) as (...a: unknown[]) => Promise<unknown>;
  const spy = vi.spyOn(db, "transaction").mockImplementation((async (...a: unknown[]) => { spy.mockRestore(); await land(); return run(...a); }) as never);
  return spy;
};
const toStrict = async () => expect(await setLevel("strict", (await factorCounts()).neither, op)).toMatchObject({ ok: true });
const moveAna = () => db.transaction((tx) => moveSigninEmail(tx, { parentId: ana.id, from: ana.email, to: "ana.new@example.com" }, { actor: op.actor, ip: null }));
const turnOff = async (p: AccountProvider = "google") => expect(await switchAccounts(p, false, await usingOnly(p), op)).toEqual({ ok: true });

beforeEach(async () => {
  await resetDb(); outbox.length = 0; signedOut();
  await seedWorkingMail(); await seedParentSettings(SIGNINS_ON);
  await providersOn("google", "microsoft");
  ana = await seedPerson("Ana", "F1"); ben = await seedPerson("Ben", "F2");
  const admin = await seedStaff({ email: "admin@example.org", name: "Dana", admin: true });
  op = { actor: { door: "staff", id: admin.id, label: "Dana" }, ip: null, permission: "Settings.Parents.ReadWrite" };
  await db.delete(auditLog);
  idp = standInProviders();
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe.each(["google", "microsoft"] as const)("section 1's table, from a set-up link, with %s", (provider) => {
  it("Standard, no factor: connects the account, spends the link and signs in, with no code, no device and no window", async () => {
    const token = await mintLink(ana.id, "setup"); await db.delete(auditLog);
    const r = await setUp(token, provider);
    expect(r.to).toBe("/"); expect(r.session).not.toBe(""); expect(r.pending).toBe(""); expect(r.device).toBe("");
    expect(await connected()).toEqual([[ana.id, provider, IDS[provider], "set_up_link"]]);
    expect(await unspent(ana)).toBe(0);
    expect(await sessions(ana)).toMatchObject([{ strongAt: null, deviceId: null, enrolUntil: null }]);
    expect(await credentialRows(ana.authUserId)).toEqual([]); expect(await db.select().from(signinCode)).toEqual([]);
    expect((await audits("parent.account.connected")).map((x) => [x.targetId, x.after])).toEqual([[ana.id, { provider, how: "set_up_link" }]]);
    expect(await audits("signin.account")).toHaveLength(1);
    await vi.waitFor(() => expect(told()).toHaveLength(1));
    expect(told()[0]!.to).toBe(ana.email);
    expect(outbox).toHaveLength(1);
    // The next time is an ordinary sign-in with it, and sends nothing.
    expect((await signIn(CLAIMS[provider], provider)).to).toBe("/");
    expect(outbox).toHaveLength(1);
  });

  it("a passkey or an app is asked for, after the account is connected, except on a remembered device at Standard", async () => {
    const { secret } = await seedAuthenticator(ana.id);
    const r = await setUp(await mintLink(ana.id, "setup"), provider);
    expect(r.to).toBe("/sign-in?account=app"); expect(r.session).toBe(""); expect(await sessions()).toEqual([]);
    expect(await connections()).toHaveLength(1); expect(await unspent(ana)).toBe(0);
    expect((await appStep(appCode(secret), r.pending)).body.ok).toBe(true);
    expect((await sessions(ana))[0]).toMatchObject({ strongAt: null });
    await db.delete(parentConnectedAccount); await db.delete(parentAuthSession);
    const d = (await deviceRows(ana.id)).length, dev = await seedDevice(ana.id);
    expect(d).toBe(1);
    const known = await setUp(await mintLink(ana.id, "setup"), provider, { cookie: deviceCookie(dev.token) });
    expect(known.to).toBe("/"); expect(await sessions(ana)).toMatchObject([{ strongAt: null, deviceId: dev.id }]);
    await db.delete(parentConnectedAccount); await strict();
    const again = await setUp(await mintLink(ana.id, "setup"), provider, { cookie: deviceCookie(dev.token) });
    expect(again.to).toBe("/sign-in?account=app"); expect(again.session).toBe("");
  });

  it("Strict, no factor: led to /one-more-step, where an app or a passkey is added with no password, with backup codes", async () => {
    await strict();
    const r = await setUp(await mintLink(ana.id, "setup"), provider);
    expect(r.to).toMatch(/^\/one-more-step/); expect(r.session).not.toBe("");
    const [s] = await sessions(ana);
    expect(s!.enrolUntil).toBeInstanceOf(Date); expect(s!.strongAt).toBeNull();
    const ctx = { parentId: ana.id, sessionId: s!.id, email: ana.email, ip: DOOR_IP };
    const begun = await startMyAuthenticator(ctx);
    if (!begun.ok) throw new Error(begun.errors.join());
    const secret = begun.key.replace(/\s/g, "");
    const done = await confirmMyAuthenticator(ctx, appCode(secret), begun.stamp);
    expect(done).toMatchObject({ ok: true }); expect((done as { codes: string[] }).codes).toHaveLength(10);
    expect((await sessions(ana))[0]).toMatchObject({ enrolUntil: null, strongAt: expect.any(Date) });
    // Ben, with a passkey.
    const b = await setUp(await mintLink(ben.id, "setup"), provider, { claims: provider === "google" ? { sub: "g-ben" } : { tid: TID, oid: "cccccccc-0000-4000-8000-000000000001" } });
    const added = await addPasskey(b.session);
    expect(added.body).toMatchObject({ ok: true });
    expect(await passkeyRows(ben.id)).toHaveLength(1);
    expect((await sessions(ben))[0]!.enrolUntil).toBeNull();
    expect(await credentialRows(ben.authUserId)).toEqual([]);
  });
});

describe("the set-up page", () => {
  const page = async (token: string, searchParams: Record<string, string | string[]> = {}, Page: unknown = SetUpPage) =>
    (await renderPage(Page as typeof SetUpPage, { params: { token }, searchParams })).replaceAll("<!-- -->", "").replaceAll("&#x27;", "'");
  const head = async (token: string) => (await setUpHead({ params: Promise.resolve({ token }) }));

  it("offers each provider that is on and readable, then the password under a heading of its own; opening it writes nothing", async () => {
    const token = await mintLink(ana.id, "setup"); await db.delete(auditLog);
    const html = await page(token);
    for (const words of ["Set up your sign-in", "Use an account you already have, or choose a password.", "Continue with Google", "Continue with Microsoft"]) expect(html).toContain(words);
    expect(html).toMatch(/<h2[^>]*>Or choose a password<\/h2>/); expect(html).toContain('type="password"');
    expect(html.indexOf("Continue with Microsoft")).toBeLessThan(html.indexOf("Or choose a password"));
    expect(await head(token)).toEqual({ title: "Set up your sign-in", referrer: "no-referrer" });
    expect(await db.select().from(auditLog)).toEqual([]); expect(await db.select().from(rateLimitEvent)).toEqual([]);
    expect(await unspent(ana)).toBe(1);
    await switchProviders("microsoft");
    const one = await page(token);
    expect(one).not.toContain("Continue with Google"); expect(one).toContain("Continue with Microsoft");
  });

  it("with none on, and on a reset link's page always, is the page it was", async () => {
    await seedPassword(ben.authUserId, DOOR_PASSWORD);
    const reset = await page(await mintLink(ben.id, "reset"), { account: "refused" }, ResetPage);
    for (const words of ["Continue with", "Or choose a password", PASSWORD_COPY.accountRefused]) expect(reset).not.toContain(words);
    const token = await mintLink(ana.id, "setup");
    await switchProviders();
    const html = await page(token, { account: "refused" });
    expect(html).toMatch(/<h1[^>]*>Choose a password<\/h1>/);
    for (const words of ["Continue with", "Or choose a password", "Set up your sign-in", PASSWORD_COPY.accountRefused]) expect(html).not.toContain(words);
    expect((await head(token)).title).toBe("Choose a password");
    // Nor for a link that can't be used.
    await switchProviders("google");
    const dead = unknownToken(), none = await page(dead);
    expect(none).toContain("This link can't be used"); expect(none).not.toContain("Continue with");
    expect((await head(dead)).title).toBe("Choose a password");
  });

  it("says how a round trip ended by one fixed word, and nothing for any other", async () => {
    const token = await mintLink(ana.id, "setup");
    expect(await page(token, { account: "refused" })).toContain("We couldn't connect that account. Try again, or choose a password below.");
    expect(await page(token, { account: "cancelled" })).toContain("Nothing was connected. You can try again, or choose a password below.");
    const plain = await page(token);
    for (const v of ["<b>x</b>", "constructor", "app", ["refused", "refused"]]) expect(await page(token, { account: v })).toBe(plain);
  });
});

describe("the press on the set-up page", () => {
  it("writes only the limits' counts, reads no session, and tells the provider nothing of the link or the person", async () => {
    const token = await mintLink(ana.id, "setup"); await db.delete(auditLog);
    const s = await press("set-up", "google", { token, next: "/forms", parentId: ben.id });
    expect(s.said).toEqual({ ok: true, url: s.url });
    const q = new URL(s.url).searchParams;
    expect(q.get("redirect_uri")).toBe(`${env.APP_URL}/api/auth/parent/portal-account/google`);
    expect(s.url).not.toContain(token); expect(q.has("login_hint")).toBe(false);
    const line = setCookieLine(s.res, "account_trip")!;
    expect(line).toMatch(/HttpOnly/i); expect(line).toMatch(/Max-Age=600/); expect(line).toMatch(/SameSite=Lax/i); expect(line).toMatch(/Path=\/api\/auth\/parent/);
    expect(await db.select().from(auditLog)).toEqual([]);
    expect((await db.select().from(rateLimitEvent)).map((r) => r.kind).sort()).toEqual(["password_link_ip", "password_link_token"]);
    expect(JSON.stringify(await db.select().from(rateLimitEvent))).not.toContain(token);
    expect(await unspent(ana)).toBe(1); expect(await connections()).toEqual([]);
  });

  it("starts no trip for a reset link, a held, used, expired or unknown one, or anything that isn't a token", async () => {
    const reset = await mintLink(ben.id, "reset");
    const expired = await mintLink(ana.id, "setup", new Date(Date.now() - 60 * 86_400_000));
    const cleo = await seedPerson("Cleo", "F3"), used = await mintLink(cleo.id, "setup");
    expect((await setUp(used)).to).toBe("/");
    const dan = await seedPerson("Dan", "F4"), held = await holdLink(dan.id, "setup");
    await db.delete(auditLog);
    for (const token of [reset, expired, used, held, unknownToken()]) {
      const s = await press("set-up", "microsoft", { token });
      expect(s.said).toEqual({ ok: false, error: "link" });
      expect(setCookieLine(s.res, "account_trip")).toBeUndefined();
    }
    expect(await audits("signin.refused")).toHaveLength(5);
    for (const token of [undefined, 7, "x", { a: 1 }, "a".repeat(5000)]) expect((await press("set-up", "google", { token })).said.ok).not.toBe(true);
    expect(await connections()).toHaveLength(1);
  });

  it("is refused for a provider that is off, and past the limit per link, which says so", async () => {
    const token = await mintLink(ana.id, "setup");
    await switchProviders("microsoft"); await db.delete(auditLog);
    expect((await press("set-up", "google", { token })).said).toEqual({ ok: false, error: "rejected" });
    expect(await refusals()).toEqual([[ana.id, { reason: "provider_off", settingUp: "google" }]]);
    let last = "";
    for (let i = 0; i < 60 && last !== "rate_limited"; i++) last = (await press("set-up", "microsoft", { token })).said.error ?? "";
    expect(last).toBe("rate_limited");
    expect((await reasons()).filter((r) => r === "rate_limited")).toHaveLength(1);
    expect(await unspent(ana)).toBe(1);
  }, 60_000);
});

describe("the return to the set-up page", () => {
  let token: string;
  beforeEach(async () => { token = await mintLink(ana.id, "setup"); await db.delete(auditLog); });
  const back = (word: string) => `/sign-in/set-up/${token}?account=${word}`;
  /** Refused: back on the link's page, with nothing recorded and the link still good. */
  const refused = async (r: Awaited<ReturnType<typeof comeBack>>, reason: string) => {
    expect(r.to).toBe(back("refused")); nobodyIn(r);
    expect(await reasons()).toEqual([reason]);
    expect(await unspent(ana)).toBe(1); expect(await sessions()).toEqual([]);
    expect((await connections()).filter((c) => c.parentId === ana.id)).toEqual([]);
    await db.delete(auditLog);
  };

  it("believes only its own cookie: missing, forged, altered to another link, or past its ten minutes", async () => {
    const s = await press("set-up", "google", { token }), q = () => ({ state: stateOf(s.url), code: idp.approve(s.url, CLAIMS.google) });
    const at = s.trip.indexOf("="), name = s.trip.slice(0, at), value = decodeURIComponent(s.trip.slice(at + 1));
    const dot = value.lastIndexOf("."), body = JSON.parse(Buffer.from(value.slice(0, dot), "base64url").toString()) as Record<string, unknown>;
    const bens = await mintLink(ben.id, "setup"); await db.delete(auditLog);
    const altered = Buffer.from(JSON.stringify({ ...body, l: bens })).toString("base64url");
    // With no cookie it believes, it can't know the page: /sign-in says it.
    for (const cookie of ["", `${name}=${encodeURIComponent(`${altered}${value.slice(dot)}`)}`, `${name}=nonsense`]) {
      const r = await comeBack(q(), cookie);
      expect(r.to).toBe("/sign-in?account=refused"); nobodyIn(r);
    }
    vi.useFakeTimers({ now: Date.now() + ACCOUNT_TRIP_MS + 1000, toFake: ["Date"] });
    try { expect((await comeBack(q(), s.trip)).to).toBe("/sign-in?account=refused"); } finally { vi.useRealTimers(); }
    expect(new Set(await reasons())).toEqual(new Set(["no_round_trip"]));
    expect(await connections()).toEqual([]); expect(await unspent(ana)).toBe(1); expect(await unspent(ben)).toBe(1);
  });

  it("checks the state, the provider, the nonce, PKCE and the ID token, and a failed trip leaves the link good", async () => {
    const go = async (query: (url: string) => Record<string, string>, reason: string, provider: AccountProvider = "google") => {
      const s = await press("set-up", "google", { token });
      await refused(await comeBack({ state: stateOf(s.url), ...query(s.url) }, s.trip, provider), reason);
    };
    await go(() => ({ state: "another", code: "x" }), "state_mismatch");
    await go(() => ({ code: "x" }), "state_mismatch", "microsoft");
    await go((url) => ({ code: idp.approve(url, { ...CLAIMS.google, nonce: "another" }) }), "not_verified");
    await go((url) => ({ code: idp.approve(url, CLAIMS.google, { forged: true }) }), "not_verified");
    const other = await press("set-up", "google", { token });
    await go(() => ({ code: idp.approve(other.url, CLAIMS.google) }), "not_verified");
    await go(() => ({}), "no_code");
    await go(() => ({ error: "server_error" }), "provider_error");
    expect((await setUp(token)).to).toBe("/");
  });

  it("a Cancel goes back there with nothing refused, and the state is spent by it", async () => {
    const s = await press("set-up", "google", { token });
    const r = await comeBack({ state: stateOf(s.url), error: "access_denied" }, s.trip);
    expect(r.to).toBe(back("cancelled")); expect(await refusals()).toEqual([]);
    expect(setCookieLine(r.res, "account_trip")).toMatch(/Max-Age=0/);
    await refused(await comeBack({ state: stateOf(s.url), code: idp.approve(s.url, CLAIMS.google) }, s.trip), "round_trip_used");
  });

  it("two returns at once, from one press and from two, leave one winner", async () => {
    const s = await press("set-up", "google", { token });
    const same = await Promise.all([0, 1].map(() => comeBack({ state: stateOf(s.url), code: idp.approve(s.url, CLAIMS.google) }, s.trip)));
    expect(same.map((x) => x.to).sort()).toEqual(["/", back("refused")].sort());
    await db.delete(parentConnectedAccount); await db.delete(parentAuthSession);
    const fresh = await mintLink(ana.id, "setup");
    const trips = await Promise.all((["google", "microsoft"] as const).map(async (p) => ({ p, s: await press("set-up", p, { token: fresh }) })));
    const two = await Promise.all(trips.map(({ p, s: t }) => comeBack({ state: stateOf(t.url), code: idp.approve(t.url, CLAIMS[p]) }, t.trip, p)));
    expect(two.map((x) => x.to).sort()).toEqual(["/", `/sign-in/set-up/${fresh}?account=refused`].sort());
    expect(await connections()).toHaveLength(1); expect(await sessions(ana)).toHaveLength(1);
  });

  it("beside a password saved from the same link, leaves one winner", async () => {
    const s = await press("set-up", "google", { token });
    const [r, saved] = await Promise.all([comeBack({ state: stateOf(s.url), code: idp.approve(s.url, CLAIMS.google) }, s.trip),
      choosePasswordFromLink({ purpose: "setup", token, password: DOOR_PASSWORD, again: DOOR_PASSWORD }, { ip: DOOR_IP })]);
    const account = (await connections()).length, password = (await credentialRows(ana.authUserId)).length;
    expect(account + password).toBe(1);
    expect(r.to === "/").toBe(account === 1); expect(saved.ok).toBe(password === 1);
  });

  it("the person is the link's alone, whoever is signed in there", async () => {
    await seedConnectedAccount(ben.id, { accountId: "g-ben" });
    const bens = await signIn({ sub: "g-ben" });
    const r = await setUp(token, "google", { cookie: bens.session });
    expect(r.to).toBe("/");
    expect((await connected()).filter(([, , id]) => id === "g-1")).toEqual([[ana.id, "google", "g-1", "set_up_link"]]);
    expect(await sessions(ana)).toHaveLength(1);
  });

  it("an account of another family's parent, or of the second guardian, is refused like the rest, naming nobody else", async () => {
    const cleo = await seedPerson("Cleo", "F1");
    for (const other of [ben, cleo]) {
      await seedConnectedAccount(other.id, { accountId: `g-${other.id}` });
      const r = await setUp(token, "google", { claims: { sub: `g-${other.id}` } });
      expect(await refusals()).toEqual([[ana.id, { reason: "held_by_another", settingUp: "google" }]]);
      await refused(r, "held_by_another");
    }
    expect(await sessions()).toEqual([]);
  });

  it("someone who has that account already is signed in and the link is spent; another of the provider's is refused", async () => {
    await seedConnectedAccount(ana.id, { accountId: "g-mine" });
    const r = await setUp(token, "google", { claims: { sub: "g-2" } });
    expect(r.to).toBe(back("refused")); expect(await reasons()).toEqual(["another_connected"]); expect(await unspent(ana)).toBe(1);
    expect((await setUp(token, "google", { claims: { sub: "g-mine" } })).to).toBe("/");
    expect(await unspent(ana)).toBe(0); expect(await connections()).toHaveLength(1); expect(told()).toEqual([]);
    expect((await audits("parent.account.setup_link_used")).map((a) => [a.targetId, a.after])).toEqual([[ana.id, { provider: "google" }]]);
    expect(await audits("parent.account.connected")).toEqual([]);
  });

  it.each([
    ["the link used", async () => { await choosePasswordFromLink({ purpose: "setup", token, password: DOOR_PASSWORD, again: DOOR_PASSWORD }, { ip: null }); }],
    ["the link replaced", async () => { await mintLink(ana.id, "setup"); }],
    ["a block", () => blockPerson(ana.id, "Custody order on file.", op)],
    ["a reset", () => resetSignin(ana.id, { reason: "Lost phone", calledBack: true }, op)],
    ["a change of sign-in email", moveAna],
    ["the provider turned off", () => turnOff()],
    ["the family closed", () => db.update(guardian).set({ status: "disabled", disabledReason: "removed" }).where(eq(guardian.parentId, ana.id))],
  ] as [string, () => Promise<unknown>][])("%s while the provider answers connects nothing and signs nobody in", async (_what, land) => {
    const s = await press("set-up", "google", { token });
    whileAsked(land);
    const r = await comeBack({ state: stateOf(s.url), code: idp.approve(s.url, CLAIMS.google) }, s.trip);
    expect(r.to).toBe(back("refused")); nobodyIn(r);
    expect(await connections()).toEqual([]); expect(await sessions(ana)).toEqual([]);
    expect(await refusals()).toHaveLength(1);
  });

  it("the switch to Strict while the provider answers leads to /one-more-step instead", async () => {
    whileAsked(toStrict);
    expect((await setUp(token)).to).toMatch(/^\/one-more-step/);
  });

  it("the link and the switch are read again under the locks", async () => {
    const account = { accountId: "g-1", shownEmail: null, vouched: null };
    const spy = beforeTheLock(() => turnOff());
    expect(await connectFromLink("google", token, account, null)).toMatchObject({ ok: false, reason: "provider_off" });
    spy.mockRestore(); await switchProviders("google");
    beforeTheLock(() => db.update(parent).set({ blocked: true }).where(eq(parent.id, ana.id)));
    expect((await connectFromLink("google", token, account, null)).ok).toBe(false);
    expect(await connections()).toEqual([]); expect(await unspent(ana)).toBe(1);
  });

  it("a write that fails is refused, and nothing written or logged holds the account's id, its address or the link", async () => {
    const said: string[] = [];
    for (const k of ["error", "warn", "log", "info"] as const) vi.spyOn(console, k).mockImplementation((...x) => { said.push(x.map((v) => (v instanceof Error ? `${v.message} ${v.stack}` : String(v))).join(" ")); });
    const claims = { sub: "SECRET-SUB", email: "secret.addr@gmail.com", email_verified: true };
    await db.execute(sql`ALTER TABLE parent_connected_account ADD CONSTRAINT no_more CHECK (how = 'settings') NOT VALID`);
    try { await refused(await setUp(token, "google", { claims }), "not_recorded"); }
    finally { await db.execute(sql`ALTER TABLE parent_connected_account DROP CONSTRAINT no_more`); }
    expect((await setUp(token, "google", { claims })).to).toBe("/");
    await vi.waitFor(() => expect(told()).toHaveLength(1));
    const written = said.join("\n") + JSON.stringify([await db.select().from(auditLog), outbox]);
    expect(written).not.toMatch(/SECRET-SUB|secret\.addr/); expect(written).not.toContain(token);
  });
});

describe("the three kinds of trip", () => {
  it("never work as each other", async () => {
    const token = await mintLink(ana.id, "setup");
    // A sign-in trip by an account nobody has, in the browser that holds the link: nothing connected, the link good.
    expect((await signIn(CLAIMS.google)).to).toBe("/sign-in?account=refused");
    expect(await connections()).toEqual([]); expect(await unspent(ana)).toBe(1);
    // Ben, signed in with a password and the ten-minute proof: his connecting trip, whatever it is sent, is his alone and spends no link.
    await seedPassword(ben.authUserId, DOOR_PASSWORD);
    await seedConnectedAccount(ben.id, { provider: "microsoft", accountId: IDS.microsoft });
    const { session } = await signIn(CLAIMS.microsoft, "microsoft"); expect(session).not.toBe("");
    await db.update(parentAuthSession).set({ strongAt: new Date() });
    const start = await postDoor("/portal-account/google/start", { token }, { cookie: session });
    const { url } = await start.json() as { url?: string };
    expect(url).toBeDefined();
    await comeBack({ state: stateOf(url!), code: idp.approve(url!, { sub: "g-9" }) }, `${session}; ${cookieNamed(start, "account_trip")}`);
    const bens = [[ben.id, "google", "g-9", "settings"], [ben.id, "microsoft", IDS.microsoft, "settings"]];
    expect((await connected()).sort()).toEqual(bens.sort());
    expect(await unspent(ana)).toBe(1);
    // A set-up trip beside that same session and proof connects nothing to Ben: the link's person, and nobody else.
    const s = await press("set-up", "google", { token }, session);
    expect((await comeBack({ state: stateOf(s.url), code: idp.approve(s.url, CLAIMS.google) }, `${session}; ${s.trip}`)).to).toBe("/");
    expect((await connected()).sort()).toEqual([...bens, [ana.id, "google", "g-1", "set_up_link"]].sort());
    expect(await unspent(ana)).toBe(0);
  });
});

describe("a matching Google address", () => {
  let gia: Person;
  /** Google's own word for an address it holds. */
  const vouches = (email: string, more: Claims = {}): Claims => ({ sub: "g-gia", email, email_verified: true, ...more });
  beforeEach(async () => { gia = await seedPerson("Gia", "F5", "gia.parent@gmail.com"); await db.delete(auditLog); });
  const refused = async (claims: Claims, reason: string, provider: AccountProvider = "google") => {
    const before = (await connections()).length;
    const r = await signIn(claims, provider);
    expect(r.to).toBe("/sign-in?account=refused"); nobodyIn(r);
    // The row names nobody: the address was never proved to be theirs.
    expect(await refusals()).toEqual([[null, { reason, account: provider }]]);
    expect(await connections()).toHaveLength(before);
    await db.delete(auditLog);
  };

  it("Standard, no factor: connects it and signs in; the email goes to the sign-in address, and an unused set-up link still works", async () => {
    const link = await mintLink(gia.id, "setup"); await db.delete(auditLog);
    const r = await signIn(vouches("Gia.Parent@GMAIL.com"));
    expect(r.to).toBe("/"); expect(r.session).not.toBe(""); expect(r.device).toBe("");
    expect(await connected()).toEqual([[gia.id, "google", "g-gia", "matching_address"]]);
    expect(await sessions(gia)).toMatchObject([{ strongAt: null, deviceId: null, enrolUntil: null }]);
    expect((await audits("parent.account.connected")).map((x) => [x.targetId, x.after])).toEqual([[gia.id, { provider: "google", how: "matching_address" }]]);
    await vi.waitFor(() => expect(told()).toHaveLength(1));
    expect(told()[0]!.to).toBe(gia.email);
    expect(await unspent(gia)).toBe(1);
    expect(await choosePasswordFromLink({ purpose: "setup", token: link, password: DOOR_PASSWORD, again: DOOR_PASSWORD }, { ip: null })).toMatchObject({ ok: true });
    // From now on the fixed id finds it, whatever address the account shows.
    expect((await signIn({ sub: "g-gia", email: "moved@work.example" })).to).toBe("/");
    expect(told()).toHaveLength(1);
  });

  it("takes googlemail.com as Gmail and a Workspace's own address, each as the club has it written", async () => {
    const hal = await seedPerson("Hal", "F6", "hal@googlemail.com"), ivy = await seedPerson("Ivy", "F7", "ivy@school.example");
    expect((await signIn(vouches("hal@googlemail.com", { sub: "g-hal" }))).to).toBe("/");
    expect((await signIn(vouches("ivy@school.example", { sub: "g-ivy", hd: "school.example" }))).to).toBe("/");
    expect((await connected()).map(([who]) => who).sort()).toEqual([hal.id, ivy.id].sort());
  });

  it("then asks for a passkey or an app; stopping there leaves it connected, and a remembered device is spared it", async () => {
    const { secret } = await seedAuthenticator(gia.id);
    const r = await signIn(vouches(gia.email));
    expect(r.to).toBe("/sign-in?account=app"); expect(r.session).toBe(""); expect(await sessions()).toEqual([]);
    expect(await connected()).toEqual([[gia.id, "google", "g-gia", "matching_address"]]);
    expect((await appStep(appCode(secret), (await signIn(vouches(gia.email))).pending)).body.ok).toBe(true);
    await db.delete(parentConnectedAccount); await db.delete(parentAuthSession);
    const d = await seedDevice(gia.id);
    expect((await signIn(vouches(gia.email), "google", deviceCookie(d.token))).to).toBe("/");
  });

  it("asks for a passkey the same way", async () => {
    await seedPasskey(gia.id);
    const r = await signIn(vouches(gia.email));
    expect(r.to).toBe("/sign-in?account=passkey"); expect(r.session).toBe(""); expect(await sessions()).toEqual([]);
    expect(await connected()).toEqual([[gia.id, "google", "g-gia", "matching_address"]]);
  });

  it("needs Google's word that the address is verified, and that Google itself keeps it", async () => {
    const kim = await seedPerson("Kim", "F8", "kim@work.example");
    await refused({ sub: "g", email: gia.email, email_verified: false }, "not_connected");
    await refused({ sub: "g", email: gia.email }, "not_connected");
    await refused({ sub: "g", email: gia.email, email_verified: "true" } as Claims, "not_connected");
    await refused(vouches(kim.email), "not_connected");
    await refused(vouches(kim.email, { hd: "" }), "not_connected");
  });

  it("matches the address as written alone: a lookalike, one with dots or a plus, and nobody's are refused", async () => {
    for (const email of ["giaparent@gmail.com", "gia.parent+club@gmail.com", "gia.parent@googlemail.com", "gia.p\u0430rent@gmail.com", "gia.parent@gmail.com.evil.example", "nobody@gmail.com"]) await refused(vouches(email), "not_connected");
  });

  it("is never asked of Microsoft, nor at Strict, nor from a set-up link", async () => {
    await refused({ tid: TID, oid: OID, email: gia.email, email_verified: true, hd: "x" }, "not_connected", "microsoft");
    await strict(); await refused(vouches(gia.email), "not_connected");
    await seedParentSettings({ level: "standard" });
    // A trip that wasn't signing in gives no reset to compare with, and matches nobody.
    expect((await checkAccountSignin("google", { accountId: "g-gia", shownEmail: gia.email, vouched: gia.email }, null, null, 0)).ok).toBe(false);
    expect(await connections()).toEqual([]);
    // From Ana's link, Gia's Google account is Ana's to connect: the link alone names the person.
    expect((await setUp(await mintLink(ana.id, "setup"), "google", { claims: vouches(gia.email) })).to).toBe("/");
    expect(await connected()).toEqual([[ana.id, "google", "g-gia", "set_up_link"]]);
  });

  it("refuses someone blocked, with no family that counts, or with another Google account, whose fixed id always wins", async () => {
    await db.update(parent).set({ blocked: true }).where(eq(parent.id, gia.id)); await refused(vouches(gia.email), "blocked");
    await db.update(parent).set({ blocked: false }).where(eq(parent.id, gia.id));
    await db.update(guardian).set({ status: "disabled", disabledReason: "removed" }).where(eq(guardian.parentId, gia.id)); await refused(vouches(gia.email), "no_enabled_guardian");
    await db.update(guardian).set({ status: "active", disabledReason: null }).where(eq(guardian.parentId, gia.id));
    await seedConnectedAccount(gia.id, { accountId: "g-older" }); await refused(vouches(gia.email), "another_connected");
    // An account Ben connected that now shows Gia's address is Ben's.
    await db.delete(parentConnectedAccount); await seedConnectedAccount(ben.id, { accountId: "g-gia" });
    expect((await signIn(vouches(gia.email))).to).toBe("/");
    expect(await sessions(ben)).toHaveLength(1); expect(await sessions(gia)).toEqual([]);
  });

  it("makes the same reads for an address nobody has and for one it refuses", async () => {
    const count = async (vouched: string) => {
      const seen: string[] = [];
      const select = db.select.bind(db) as (...a: unknown[]) => unknown;
      const spy = vi.spyOn(db, "select").mockImplementation(((...a: unknown[]) => { seen.push(Object.keys((a[0] as object) ?? {}).join()); return select(...a); }) as never);
      try { expect((await checkAccountSignin("google", { accountId: "g-x", shownEmail: vouched, vouched }, null, null, 0, 0)).ok).toBe(false); } finally { spy.mockRestore(); }
      return seen.sort();
    };
    await db.update(parent).set({ blocked: true }).where(eq(parent.id, gia.id));
    expect(await count("nobody@gmail.com")).toEqual(await count(gia.email));
  });

  const strictNow = () => seedParentSettings({ level: "strict" });
  it.each([
    ["a block", "blocked", () => db.update(parent).set({ blocked: true }).where(eq(parent.id, gia.id))],
    ["a change of sign-in email", "not_connected", () => db.update(parent).set({ email: "gia.new@example.com" }).where(eq(parent.id, gia.id))],
    ["the provider turned off", "provider_off", () => turnOff()],
    ["the switch to Strict", "not_connected", () => strictNow()],
    ["an Admin's reset", "reset_since", () => resetSignin(gia.id, { reason: "Lost phone", calledBack: true }, op)],
    ["sign-ins turned off", "signins_off", () => seedParentSettings({ signin: false })],
    ["the family closed", "no_enabled_guardian", () => db.update(guardian).set({ status: "disabled", disabledReason: "removed" }).where(eq(guardian.parentId, gia.id))],
    ["another Google account connected", "another_connected", () => seedConnectedAccount(gia.id, { accountId: "g-first" })],
    ["the account connected by someone else", "held_by_another", () => seedConnectedAccount(ben.id, { accountId: "g-gia" })],
  ] as [string, string, () => Promise<unknown>][])("%s between the first reads and the locks is refused, writing nothing", async (_what, reason, land) => {
    beforeTheLock(land);
    expect(await connectMatchingAddress(gia.email, { accountId: "g-gia", shownEmail: gia.email, vouched: gia.email }, null, 0)).toEqual({ ok: false, reason });
    expect((await connections()).filter((c) => c.how === "matching_address")).toEqual([]);
    expect(await audits("parent.account.connected")).toEqual([]);
  });

  it.each([
    ["a block", () => blockPerson(gia.id, "Custody order on file.", op)],
    ["the switch to Strict", toStrict],
    ["the provider turned off", () => turnOff()],
    ["an Admin's reset", () => resetSignin(gia.id, { reason: "Lost phone", calledBack: true }, op)],
    ["a change of sign-in email", () => db.update(parent).set({ email: "gia.new@example.com" }).where(eq(parent.id, gia.id))],
  ] as [string, () => Promise<unknown>][])("%s while Google answers signs nobody in and connects nothing", async (_what, land) => {
    whileAsked(land);
    const r = await signIn(vouches(gia.email));
    expect(r.to).toBe("/sign-in?account=refused"); nobodyIn(r);
    expect(await connections()).toEqual([]); expect(await sessions(gia)).toEqual([]);
  });

  it("after an Admin's reset, connects again at the next press, with the email", async () => {
    expect((await signIn(vouches(gia.email))).to).toBe("/");
    await resetSignin(gia.id, { reason: "Lost phone", calledBack: true }, op);
    expect(await connections()).toEqual([]);
    outbox.length = 0;
    expect((await signIn(vouches(gia.email))).to).toBe("/");
    await vi.waitFor(() => expect(told()).toHaveLength(1));
  });

  it("two at once connect it once", async () => {
    const both = await Promise.all([signIn(vouches(gia.email)), signIn(vouches(gia.email))]);
    expect(both.map((r) => r.to)).toEqual(["/", "/"]);
    expect(await connections()).toHaveLength(1);
    expect(await audits("parent.account.connected")).toHaveLength(1);
  });
});

describe("a set-up link's password for someone who has a passkey or an app", () => {
  it.each(["standard", "strict"] as const)("at %s is saved and points to sign in, signing nobody in", async (level) => {
    await seedParentSettings({ ...SIGNINS_ON, level });
    await seedPasskey(ana.id);
    const token = await mintLink(ana.id, "setup");
    const r = await choosePasswordFromLink({ purpose: "setup", token, password: DOOR_PASSWORD, again: DOOR_PASSWORD }, { ip: null });
    expect(r).toMatchObject({ ok: true, signIn: null });
    expect(await credentialRows(ana.authUserId)).toHaveLength(1);
  });

  it("is refused at the finish when the factor is added between the save and the sign-in", async () => {
    const token = await mintLink(ana.id, "setup");
    const r = await choosePasswordFromLink({ purpose: "setup", token, password: DOOR_PASSWORD, again: DOOR_PASSWORD }, { ip: null });
    if (!r.ok || !r.signIn) throw new Error("no sign-in to finish");
    expect(await signinStands(ana.id, ana.email, null, { link: r.signIn.proof })).toBe(true);
    await seedAuthenticator(ana.id);
    expect(await signinStands(ana.id, ana.email, null, { link: r.signIn.proof })).toBe(false);
    expect((await reasons()).at(-1)).toBe("second_factor_in_force");
  });
});

/** Kept from drifting: a connection is only ever one of the three ways. */
it("every connection made says how", async () => {
  await setUp(await mintLink(ana.id, "setup"));
  expect(await db.select().from(parentConnectedAccount).where(and(eq(parentConnectedAccount.parentId, ana.id), eq(parentConnectedAccount.how, "set_up_link")))).toHaveLength(1);
});
