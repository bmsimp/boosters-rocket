import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("@/lib/parents/breach-check", () => ({ checkBreach: async () => ({ outcome: "clear" }) }));
import { cookieFromActions, cookiesSetByActions, fromBrowser } from "../helpers/page-request";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { auditLog, rateLimitEvent, setting, staffAuthPasskey, staffAuthSession, staffAuthUser, staffSigninToken, staffUser } from "@/lib/db/schema";
import { addBackInPasskeyAction, chooseBackInPasswordAction, finishBackInPasswordAction, startBackInAction } from "@/app/setup/back-in/actions";
import BackInPage from "@/app/setup/back-in/page";
import SetupPage from "@/app/setup/page";
import { chooseStaffPasswordAction } from "@/app/staff/sign-in/actions";
import { RATE_LIMITS } from "@/lib/parents/rate-limit";
import { issueSetupCode, readStoredCode } from "@/lib/setup/code";
import { SETUP_COOKIE, SETUP_SESSION_MS, signSetupSession } from "@/lib/setup/session";
import { getSetupState, updateSetupState } from "@/lib/setup/state";
import { recentStaffResets } from "@/lib/staff/signin/admin-reset";
import { STAFF_SIGNIN_COPY as COPY } from "@/lib/staff/signin/copy";
import { hashStaffLink } from "@/lib/staff/signin/links";
import { contextOfSession } from "@/lib/staff/signin/proof";
import { resetDb, seedStaff } from "../helpers/db";
import { appCode } from "../helpers/authenticator";
import { makePasskeyKey, registrationFor } from "../helpers/passkey-keys";
import { STAFF_IP, STAFF_ORIGIN, STAFF_PASSWORD, STAFF_RP_ID, seedStaffLink, seedStaffPasskey, staffCodeStep, staffPasskeySignin, staffPasswordStep, staffRegisterOptions, storePortalSignin } from "../helpers/staff-door";

/** Get an Admin back in, from a setup reopened on the server (slice 4, issue #442; section 5 of the staff sign-in spec). Mail and Microsoft or Google are never set up here: it needs neither. */
vi.mock("next/navigation", () => ({
  redirect: (url: string) => { throw Object.assign(new Error("NEXT_REDIRECT"), { url }); }, notFound: () => { throw new Error("NEXT_NOT_FOUND"); }, usePathname: () => "/setup", useSearchParams: () => new URLSearchParams(), useRouter: () => ({ push: () => undefined, replace: () => undefined, refresh: () => undefined }),
}));
const GONE = { ok: false, errors: [COPY.backInGone] };
const NOT_ADMIN = { ok: false, errors: [COPY.backInNotAdmin] };
const audits = async (...actions: string[]) => (await db.select().from(auditLog).orderBy(auditLog.id)).filter((r) => actions.includes(r.action));
const refusals = async () => (await audits("staff.signin.back_in_refused")).map((r) => (r.after as { reason: string }).reason);
const person = async (id: string) => (await db.select().from(staffUser).where(eq(staffUser.id, id)))[0]!;
/** Setup reopened with a new code, entered by a browser: its cookie. */
async function unlocked(at = Date.now()): Promise<string> {
  await issueSetupCode(); await updateSetupState({ status: "open" });
  return `${SETUP_COOKIE}=${signSetupSession((await readStoredCode())!.hash, at)}`;
}
const start = async (cookie: string, email: unknown = "ann@example.org") => { fromBrowser(cookie, STAFF_IP); return startBackInAction(email); };
const contextFor = async (cookie: string, email?: string) => { const r = await start(cookie, email); if (!r.ok) throw new Error(r.errors[0]); return r.context; };
async function addPasskey(cookie: string, context: string, o: { from?: string } = {}) {
  const options = await staffRegisterOptions(o.from ?? context, { cookie });
  const key = makePasskeyKey();
  const answer = registrationFor(key, options.body?.challenge ?? "bm8", { origin: STAFF_ORIGIN, rpId: STAFF_RP_ID });
  fromBrowser([cookie, options.cookie].filter(Boolean).join("; "), STAFF_IP);
  return { key, options, said: await addBackInPasskeyAction(context, answer) };
}
async function choose(cookie: string, context: string) {
  fromBrowser(cookie, STAFF_IP);
  const said = await chooseBackInPasswordAction(context, STAFF_PASSWORD, STAFF_PASSWORD);
  return { said, secret: said.ok ? said.app.key.replace(/ /g, "") : "", cookie: `${cookie}; ${cookieFromActions("br_staff")}` };
}
const finish = async (cookie: string, context: string, code: string) => { fromBrowser(cookie, STAFF_IP); return finishBackInPasswordAction(context, code); };
async function html(page: Promise<React.ReactNode> | React.ReactNode): Promise<string> {
  const { prerender } = await import("react-dom/static");
  return (await new Response((await prerender(await page)).prelude).text()).replaceAll("<!-- -->", "").replaceAll("&#x27;", "'");
}
let ann: { id: string; email: string }, old: Awaited<ReturnType<typeof seedStaffPasskey>>;
beforeEach(async () => {
  await resetDb(); await storePortalSignin(true);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  ann = await seedStaff({ email: "ann@example.org", name: "Ann", admin: true });
  old = await seedStaffPasskey(ann.id);
  await db.insert(staffAuthSession).values({ id: "s", token: "t", userId: old.authUserId, expiresAt: new Date(Date.now() + 60_000) });
});

describe("Get an Admin back in", () => {
  it("adds a new passkey, takes the old sign-in and its sessions, closes setup and voids the code, signs nobody in, and other Admins are told", async () => {
    const cookie = await unlocked();
    await seedStaffLink(ann.id, { purpose: "reset" });
    const context = await contextFor(cookie, " Ann@Example.org");
    expect((await staffPasskeySignin(old)).body).toEqual({ ok: true }); // the old one works until the new one is complete
    const { key, said, options } = await addPasskey(cookie, context);
    expect(options.body!.user.name).toBe("Ann (staff)");
    expect(said).toEqual({ ok: true, message: COPY.done });
    const now = await person(ann.id);
    expect(now.status).toBe("active");
    expect(now.authUserId).not.toBe(old.authUserId);
    expect((await db.select().from(staffAuthUser)).map((u) => [u.id, u.emailVerified])).toEqual([[now.authUserId, false]]);
    expect([await db.select().from(staffAuthSession), await db.select().from(staffSigninToken)]).toEqual([[], []]);
    expect((await db.select().from(staffAuthPasskey)).map((k) => k.credentialID)).toEqual([key.id]);
    expect([(await getSetupState()).status, await readStoredCode()]).toEqual(["finished", null]);
    expect((await audits("staff.signin.back_in", "setup.finish")).map((r) => [r.door, r.actorLabel, r.targetId])).toEqual([["system", "setup", "setup.state"], ["system", "setup", ann.id]]);
    // Setting a cookie would draw the page again, which is Not found by now, and lose the backup codes of the other way.
    expect(cookiesSetByActions()).toEqual([]);
    expect((await staffPasskeySignin(old)).body).toEqual({ ok: false, error: "rejected" });
    expect((await staffPasskeySignin(key)).body).toEqual({ ok: true });
    // Once per code.
    expect(await start(cookie)).toEqual(GONE);
    expect((await addPasskey(cookie, context)).said).toEqual(GONE);
    const bea = await seedStaff({ email: "bea@example.org", admin: true });
    expect((await recentStaffResets(bea.id)).resets).toEqual([expect.objectContaining({ kind: "back_in", by: null, name: "Ann", staffUserId: ann.id })]);
    expect((await recentStaffResets(ann.id)).resets).toEqual([]);
  });

  it("sets up a password and an app, with its codes once, and keeps the old sign-in until the app's code", async () => {
    const cookie = await unlocked(), context = await contextFor(cookie);
    const first = await choose(cookie, context);
    expect(first.said).toMatchObject({ ok: true });
    expect(cookiesSetByActions().map((c) => [c.name, c.options])).toEqual([[expect.stringMatching(/br_staff\.back_in$/), expect.objectContaining({ httpOnly: true, sameSite: "strict", path: "/setup/back-in" })]]);
    expect((await finish(first.cookie, context, "000000")).ok).toBe(false);
    expect((await person(ann.id)).authUserId).toBe(old.authUserId);
    const done = await finish(first.cookie, context, appCode(first.secret));
    expect(done).toEqual({ ok: true, message: COPY.donePassword, codes: expect.any(Array) });
    expect(cookiesSetByActions()).toHaveLength(1);
    const { step } = await staffPasswordStep("ann@example.org");
    expect((await staffCodeStep(done.ok ? done.codes[0]! : "", { cookie: step })).body).toEqual({ ok: true });
    const rows = JSON.stringify([await db.select().from(auditLog), await db.select().from(rateLimitEvent)], (_, v: unknown) => (typeof v === "bigint" ? String(v) : v));
    for (const secret of [STAFF_PASSWORD, first.secret, context, ...(done.ok ? done.codes : [])]) expect(rows).not.toContain(secret);
  });

  it("takes an Admin's email alone: makes nobody an Admin, adds nobody, and says one thing", async () => {
    const cookie = await unlocked();
    await seedStaff({ email: "bo@example.org" });
    const off = await seedStaff({ email: "off@example.org", admin: true, status: "disabled" });
    for (const e of ["bo@example.org", "off@example.org", "stranger@example.net", "", null, 7, "x".repeat(500)]) expect(await start(cookie, e)).toEqual(NOT_ADMIN);
    expect(await db.select().from(staffUser)).toHaveLength(3);
    expect((await person(off.id)).status).toBe("disabled");
    expect(await refusals()).toEqual(Array(7).fill("not_an_admin"));
    expect(JSON.stringify((await audits("staff.signin.back_in_refused")).map((r) => [r.after, r.targetId]))).not.toMatch(/@/);
    // An Admin who was added and never signed in may be.
    await seedStaff({ email: "new@example.org", admin: true, status: "invited" });
    expect(await start(cookie, "new@example.org")).toMatchObject({ ok: true });
  });

  it("is only for a browser that entered the code that is good now", async () => {
    const cookie = await unlocked(), context = await contextFor(cookie);
    for (const bad of ["", `${SETUP_COOKIE}=1.2`, await (async () => `${SETUP_COOKIE}=${signSetupSession((await readStoredCode())!.hash, Date.now() - SETUP_SESSION_MS - 1)}`)()]) {
      expect(await start(bad)).toEqual(GONE);
      expect((await staffRegisterOptions(context, { cookie: bad })).res.status).toBe(404);
      expect((await choose(bad, context)).said).toEqual(GONE);
      fromBrowser(bad);
      expect(await Promise.resolve(BackInPage()).catch((e: { url?: string }) => e.url)).toBe("/setup");
    }
    // A new code ends the old one's session, and what it signed is no good in the new one's.
    const next = await unlocked(Date.now() - 1000);
    expect((await staffRegisterOptions(context, { cookie })).res.status).toBe(404);
    expect((await staffRegisterOptions(context, { cookie: next })).res.status).toBe(404);
    expect((await addPasskey(next, context)).said).toEqual(GONE);
    expect((await person(ann.id)).authUserId).toBe(old.authUserId);
  });

  it("takes a challenge and a waiting password made for this session and this Admin alone", async () => {
    const bea = await seedStaff({ email: "bea@example.org", admin: true }), pat = await seedStaff({ email: "pat@example.org", status: "invited" });
    const cookie = await unlocked(), context = await contextFor(cookie), hers = await contextFor(cookie, "bea@example.org");
    const link = hashStaffLink(await seedStaffLink(pat.id));
    for (const from of [hers, link]) expect((await addPasskey(cookie, context, { from })).said).toEqual({ ok: false, errors: [COPY.addFailed] });
    for (const not of [link, contextOfSession("s"), context.replace(ann.id, bea.id), "", null, 7]) { fromBrowser(cookie); expect(await chooseBackInPasswordAction(not, STAFF_PASSWORD, STAFF_PASSWORD)).toEqual(GONE); }
    const first = await choose(cookie, hers);
    expect(await finish(first.cookie, context, appCode(first.secret))).toEqual({ ok: false, errors: [COPY.appGone] });
    // Nor does a context open a link's page.
    fromBrowser("");
    expect(await chooseStaffPasswordAction(context, STAFF_PASSWORD, STAFF_PASSWORD)).toEqual({ ok: false, errors: [COPY.linkNoGood] });
    expect(await audits("staff.signin.back_in")).toEqual([]);
    expect((await getSetupState()).status).toBe("open");
  });

  it("lets one of two at once through, for one Admin or two", async () => {
    const bea = await seedStaff({ email: "bea@example.org", admin: true }), beas = await seedStaffPasskey(bea.id);
    const cookie = await unlocked();
    const a = await contextFor(cookie), b = await contextFor(cookie, "bea@example.org");
    const [x, y] = [await choose(cookie, a), await choose(cookie, b)];
    const said = await Promise.all([finish(x.cookie, a, appCode(x.secret)), finish(y.cookie, b, appCode(y.secret))]);
    expect(said.filter((r) => r.ok)).toHaveLength(1);
    expect(await audits("staff.signin.back_in")).toHaveLength(1);
    expect(await audits("setup.finish")).toHaveLength(1);
    expect([(await person(ann.id)).authUserId === old.authUserId, (await person(bea.id)).authUserId === beas.authUserId].filter(Boolean)).toHaveLength(1);
  });

  it("is limited for the code, and stops when the Admin role or portal sign-in goes", async () => {
    const cookie = await unlocked(), context = await contextFor(cookie);
    await db.update(staffUser).set({ status: "disabled" }).where(eq(staffUser.id, ann.id));
    expect((await choose(cookie, context)).said).toEqual(GONE);
    expect((await staffRegisterOptions(context, { cookie })).res.status).toBe(404);
    await db.update(staffUser).set({ status: "active" }).where(eq(staffUser.id, ann.id));
    await storePortalSignin(false);
    expect((await choose(cookie, context)).said).toEqual(GONE);
    await storePortalSignin(true);
    for (let i = 0; i < RATE_LIMITS.staff_back_in.max; i++) await start(cookie, "stranger@example.net");
    expect(await start(cookie)).toEqual({ ok: false, errors: [COPY.tooManyTries] });
    expect((await refusals()).filter((r) => r === "rate_limited")).toHaveLength(1);
  });
});

describe("where it is offered", () => {
  const setup = () => html(SetupPage({ searchParams: Promise.resolve({ step: "staff" }) }));
  it("on a reopened setup with an Admin and portal sign-in on, past the code, with no mail needed; and nowhere on a new installation", async () => {
    const cookie = await unlocked();
    fromBrowser("");
    expect(await setup()).not.toContain(COPY.backInOffer);
    fromBrowser(cookie);
    expect(await setup()).toContain("/setup/back-in");
    expect(await html(BackInPage())).toContain(COPY.backInNext);
    await storePortalSignin(false);
    expect(await setup()).not.toContain(COPY.backInOffer);
    await storePortalSignin(true);
    await db.delete(staffUser).where(eq(staffUser.id, ann.id));
    expect(await setup()).not.toContain(COPY.backInOffer);
    expect(await Promise.resolve(BackInPage()).catch((e: { url?: string }) => e.url)).toBe("/setup");
    await db.delete(setting); await updateSetupState({ status: "finished" });
    await expect(Promise.resolve(BackInPage())).rejects.toThrow("NEXT_NOT_FOUND");
  });
});
