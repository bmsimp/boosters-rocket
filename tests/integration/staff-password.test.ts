import { createServer, type Server } from "node:http";
import { createHash } from "node:crypto";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
// The breach service is a stub listening on port 0: the endpoint module is the one place its address lives.
const where = vi.hoisted(() => ({ range: "http://127.0.0.1:9/range/" }));
vi.mock("@/lib/parents/breach-endpoints", () => ({ breachEndpoints: () => ({ range: where.range }) }));
// The real password check, counted: every try has to do one, whoever its address names.
vi.mock("better-auth/crypto", async (original) => {
  const real = await original<typeof import("better-auth/crypto")>();
  return { ...real, verifyPassword: vi.fn(real.verifyPassword) };
});
import { verifyPassword } from "better-auth/crypto";
import { cookieFromActions, cookiesSetBy, cookiesSetByActions, fromBrowser } from "../helpers/page-request";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { auditLog, rateLimitEvent, staffAuthAccount, staffAuthenticator, staffAuthSession, staffAuthUser, staffBackupCode, staffSigninToken, staffUser } from "@/lib/db/schema";
import { chooseStaffPasswordAction, finishStaffPasswordAction } from "@/app/staff/sign-in/actions";
import { requireStaffPage } from "@/lib/guards";
import { secretBox } from "@/lib/crypto/secret-box";
import { hashBackupCode, normalizeBackupCode } from "@/lib/parents/backup-codes";
import { RATE_LIMITS } from "@/lib/parents/rate-limit";
import { STAFF_SIGNIN_COPY as COPY } from "@/lib/staff/signin/copy";
import { hashStaffLink } from "@/lib/staff/signin/links";
import { checkStaffPassword, checkStaffSecondStep, hashStaffTriedAddress, type StaffStep } from "@/lib/staff/signin/password-signin";
import { SET_UP_LIFE_MS } from "@/lib/staff/signin/setup-cookie";
import { staffSigninStands, type PasswordProof } from "@/lib/staff/signin/signin-stands";
import { resetDb, seedGuardianInFamily, seedParent, seedProvider, seedStaff } from "../helpers/db";
import { SIGNINS_ON, seedParentSettings } from "../helpers/roster-cache";
import { appCode, seedAuthenticator, seedBackupCodes, wrongAppCode } from "../helpers/authenticator";
import { DOOR_PASSWORD, ensurePassword, postDoor } from "../helpers/parent-door";
import { unknownToken } from "../helpers/signin-links";
import { STAFF_IP, STAFF_PASSWORD, getStaffDoor, postStaffDoor, seedStaffLink, seedStaffPasskey, seedStaffPassword, staffCodeStep, staffPasskeySignin, staffPasswordStep, storePortalSignin } from "../helpers/staff-door";

/**
 * Staff portal sign-in with a password and an authenticator app (slice 2, issue #405;
 * docs/superpowers/specs/2026-12-21-staff-portal-sign-in-design.md): both set up from a link and saved at once, the
 * door's two steps through the one staff finish, and everything section 8 says must never happen.
 */
vi.mock("next/navigation", () => ({
  redirect: (url: string) => { throw Object.assign(new Error("NEXT_REDIRECT"), { url }); },
  notFound: () => { throw new Error("NEXT_NOT_FOUND"); },
  usePathname: () => "/staff/sign-in",
}));

const BREACHED = "password-from-a-breach-1234";
const REJECTED = { ok: false, error: "rejected" };
const LIMITED = { ok: false, error: "rate_limited" };
let server: Server;
beforeAll(async () => {
  const hash = createHash("sha1").update(BREACHED).digest("hex").toUpperCase();
  server = createServer((req, res) => res.end([...(req.url!.endsWith(hash.slice(0, 5)) ? [`${hash.slice(5)}:7`] : []), `${"0".repeat(35)}:0`].join("\r\n")));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
});
afterAll(() => new Promise((r) => server.close(r)));
beforeEach(async () => {
  await resetDb(); await storePortalSignin(true);
  where.range = `http://127.0.0.1:${(server.address() as AddressInfo).port}/range/`;
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const audits = async (...actions: string[]) => (await db.select().from(auditLog).orderBy(auditLog.id)).filter((r) => actions.includes(r.action));
const reasons = async () => (await audits("signin.refused")).map((r) => r.after as { reason: string; factor: string });
const person = async (id: string) => (await db.select().from(staffUser).where(eq(staffUser.id, id)))[0]!;
const sessions = () => db.select().from(staffAuthSession);
const everyRow = async () => JSON.stringify(await db.select().from(auditLog), (_, v: unknown) => (typeof v === "bigint" ? String(v) : v));
async function staffHome(cookie: string): Promise<string> {
  fromBrowser(cookie);
  try { return (await requireStaffPage()).email; } catch (e) { return (e as { url?: string }).url ?? "threw"; }
}
/** The link's page, first press: the answer, the app's secret as shown, and the cookie the browser now holds. */
async function choose(token: string, password: string = STAFF_PASSWORD, again: string = password) {
  fromBrowser("", STAFF_IP);
  const said = await chooseStaffPasswordAction(token, password, again);
  return { said, secret: said.ok ? said.app.key.replace(/ /g, "") : "", cookie: cookieFromActions("br_staff") };
}
async function finish(token: string, code: string, cookie: string) {
  fromBrowser(cookie, STAFF_IP);
  return finishStaffPasswordAction(token, code);
}
const invited = async () => { const pat = await seedStaff({ email: "pat@example.org", name: "Pat", status: "invited" }); return { pat, token: await seedStaffLink(pat.id) }; };
/** Someone set up, past their password: their secret, codes, and the browser's waiting step. */
async function atStep(email = "pat@example.org") {
  const pat = await seedStaff({ email, name: "Pat" });
  const held = await seedStaffPassword(pat.id);
  const { step } = await staffPasswordStep(email);
  expect(step).not.toBe("");
  return { pat, ...held, step };
}

describe("setting up a password and an app from the link", () => {
  it("saves nothing until the app's code, then everything at once, signs nobody in, and both then sign in", async () => {
    const { pat, token } = await invited();
    const first = await choose(token);
    expect(first.said).toEqual({ ok: true, app: { key: expect.stringMatching(/^([A-Z2-7]{4} ){7}[A-Z2-7]{4}$/), qr: { size: expect.any(Number), path: expect.stringMatching(/^M/) } } });
    for (const t of [staffAuthUser, staffAuthAccount, staffAuthenticator, staffBackupCode, auditLog]) expect(await db.select().from(t)).toEqual([]);
    expect(await person(pat.id)).toMatchObject({ status: "invited", authUserId: null });
    expect((await db.select().from(staffSigninToken))[0]!.usedAt).toBeNull();

    const code = appCode(first.secret);
    const said = await finish(token, code, first.cookie);
    expect(said).toEqual({ ok: true, message: COPY.donePassword, codes: expect.any(Array) });
    const codes = said.ok ? said.codes : [];
    expect(new Set(codes).size).toBe(10);
    const now = await person(pat.id);
    expect(now).toMatchObject({ status: "active", authUserId: expect.any(String) });
    expect(await db.select().from(staffAuthUser)).toEqual([expect.objectContaining({ id: now.authUserId, emailVerified: false })]);
    expect(await db.select().from(staffAuthAccount)).toEqual([expect.objectContaining({ userId: now.authUserId, providerId: "credential", password: expect.not.stringContaining(STAFF_PASSWORD) })]);
    const [app] = await db.select().from(staffAuthenticator);
    expect(app!.secretCiphertext).not.toContain(first.secret);
    expect(await db.select().from(staffBackupCode)).toHaveLength(10);
    expect((await db.select().from(staffSigninToken))[0]!.usedAt).not.toBeNull();
    expect(await sessions()).toEqual([]);
    expect((await audits("staff.signin.set_up")).map((r) => [r.actorId, r.targetId, r.after, r.ip])).toEqual([[pat.id, pat.id, { with: "password", breachChecked: true }, STAFF_IP]]);
    // The waiting cookie is taken back.
    expect(cookieFromActions("br_staff")).toBe("");

    // The set-up's own code isn't good again at the door; a backup code is.
    const { step, body, session } = await staffPasswordStep("Pat@Example.org ");
    expect([body, session]).toEqual([{ ok: true }, ""]);
    expect((await staffCodeStep(code, { cookie: step })).body).toEqual(REJECTED);
    const signin = await staffCodeStep(codes[0]!.toLowerCase(), { cookie: step });
    expect(signin.body).toEqual({ ok: true });
    expect(await staffHome(signin.session)).toBe("pat@example.org");
    const rows = await everyRow();
    const waiting = decodeURIComponent(first.cookie.split("=")[1]!);
    const hash = (await db.select().from(staffAuthAccount))[0]!.password!;
    for (const secret of [STAFF_PASSWORD, first.secret, code, ...codes, token, hashStaffLink(token), waiting, hash]) expect(rows).not.toContain(secret);
  });

  it("the waiting cookie is HttpOnly, on the set-up pages alone, 30 minutes, and holds nothing readable or a session's name", async () => {
    const { token } = await invited();
    const { cookie, secret } = await choose(token);
    const [set] = cookiesSetByActions();
    expect(set!.options).toMatchObject({ httpOnly: true, sameSite: "strict", path: "/staff/sign-in/set-up", maxAge: SET_UP_LIFE_MS / 1000 });
    expect(JSON.stringify(set)).not.toContain(token);
    expect(cookie).not.toContain(secret);
    expect(Buffer.from(set!.value.split(".")[1]!, "base64url").toString("latin1")).not.toContain(secret);
    expect(await staffHome(cookie)).toBe("/staff/sign-in");
    expect(cookie.length).toBeLessThan(2000);
  });

  it("refuses in words: two that differ, too short, too long, breached; the link stays good", async () => {
    const { pat, token } = await invited();
    const no = (error: string) => ({ ok: false, errors: [error] });
    expect((await choose(token, STAFF_PASSWORD, "another thing here")).said).toEqual(no(COPY.mismatch));
    expect((await choose(token, "short")).said).toEqual(no(COPY.tooShort));
    expect((await choose(token, "x".repeat(200))).said).toEqual(no(COPY.tooLong));
    expect((await choose(token, BREACHED)).said).toEqual(no(COPY.breached));
    expect((await choose(token, "x".repeat(2000))).said).toEqual(no(COPY.setUpFailed));
    expect(cookiesSetByActions()).toEqual([]);
    expect((await audits("staff.signin.set_up_refused")).map((r) => [r.targetId, r.after])).toEqual(
      ["mismatch", "too_short", "too_long", "breached", "not_a_password"].map((reason) => [pat.id, { reason, with: "password" }]));
    expect((await choose(token)).said.ok).toBe(true);
  });

  it("takes a password the breach service couldn't check, and says so in the row", async () => {
    where.range = "http://127.0.0.1:9/range/";
    const { token } = await invited();
    const { cookie, secret } = await choose(token);
    expect((await finish(token, appCode(secret), cookie)).ok).toBe(true);
    expect((await audits("staff.signin.set_up"))[0]!.after).toEqual({ with: "password", breachChecked: false, breachNotChecked: "unreachable" });
  });

  it("a wrong code changes nothing and can be tried again; no cookie, another link's, a changed one and an old one start over", async () => {
    const { token } = await invited();
    const quinn = await seedStaff({ email: "quinn@example.org", status: "invited" });
    const other = await seedStaffLink(quinn.id);
    const { cookie, secret } = await choose(token);
    expect(await finish(token, wrongAppCode(secret), cookie)).toEqual({ ok: false, errors: [COPY.appCodeRejected] });
    expect(await finish(token, "ABCDE-FGHJK", cookie)).toEqual({ ok: false, errors: [COPY.appCodeRejected] });
    const gone = { ok: false, errors: [COPY.appGone] };
    expect(await finish(token, appCode(secret), "")).toEqual(gone);
    expect(await finish(other, appCode(secret), cookie)).toEqual(gone);
    expect(await finish(token, appCode(secret), `${cookie.slice(0, -4)}AAAA`)).toEqual(gone);
    const real = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(real);
    vi.useFakeTimers({ toFake: ["Date"], now: real + SET_UP_LIFE_MS + 1000 });
    try { expect(await finish(token, appCode(secret, real + SET_UP_LIFE_MS + 1000), cookie)).toEqual(gone); } finally { vi.useRealTimers(); }
    expect(await db.select().from(staffAuthUser)).toEqual([]);
    expect((await finish(token, appCode(secret), cookie)).ok).toBe(true);
  });

  it("what a password left waiting goes when a link is refused", async () => {
    const { token } = await invited();
    const { cookie } = await choose(token);
    await db.update(staffSigninToken).set({ expiresAt: new Date(0) });
    expect(await finish(token, "123456", cookie)).toEqual({ ok: false, errors: [COPY.linkNoGood] });
    expect(cookieFromActions("br_staff")).toBe("");
  });

  it("two presses at once make one sign-in, and a used, unknown or switched-off link is one sentence", async () => {
    const { token } = await invited();
    const { cookie, secret } = await choose(token);
    const both = await Promise.all([finish(token, appCode(secret), cookie), finish(token, appCode(secret), cookie)]);
    expect(both.filter((r) => r.ok)).toHaveLength(1);
    expect(await db.select().from(staffAuthenticator)).toHaveLength(1);
    expect(await db.select().from(staffBackupCode)).toHaveLength(10);
    const noGood = { ok: false, errors: [COPY.linkNoGood] };
    expect(both.find((r) => !r.ok)).toEqual(noGood);
    expect((await choose(token)).said).toEqual(noGood);
    expect((await choose(unknownToken())).said).toEqual(noGood);
    const quinn = await seedStaffLink((await seedStaff({ email: "quinn@example.org", status: "invited" })).id);
    await storePortalSignin(false);
    expect((await choose(quinn)).said).toEqual(noGood);
    expect(await finish(quinn, "123456", "")).toEqual(noGood);
  });

  it("a write that fails saves none of it, and its error carries no hash", async () => {
    const { pat, token } = await invited();
    const { cookie, secret } = await choose(token);
    // The app's row can't be written: its id's sealing is made to answer a null.
    vi.spyOn(secretBox(), "seal").mockReturnValueOnce({ ciphertext: null as never, keyId: "k" });
    await expect(finish(token, appCode(secret), cookie)).rejects.toThrow(/^staff_set_up_store_failed$/);
    for (const t of [staffAuthUser, staffAuthAccount, staffAuthenticator, staffBackupCode]) expect(await db.select().from(t)).toEqual([]);
    expect(await person(pat.id)).toMatchObject({ status: "invited", authUserId: null });
    expect((await finish(token, appCode(secret), cookie)).ok).toBe(true);
  });

  it("anything at all sent by a stranger is refused, and the tries for a link stop at 10", async () => {
    for (const junk of [null, 7, {}, "x", ["a"]]) {
      fromBrowser("", "203.0.113.5");
      expect(await chooseStaffPasswordAction(junk, junk, junk)).toEqual({ ok: false, errors: [COPY.linkNoGood] });
      expect(await finishStaffPasswordAction(junk, junk)).toEqual({ ok: false, errors: [COPY.linkNoGood] });
    }
    const { token } = await invited();
    for (let i = 0; i < RATE_LIMITS.staff_link_token.max; i++) await choose(token, "short");
    expect((await choose(token)).said).toEqual({ ok: false, errors: [COPY.tooManyTries] });
    expect((await audits("staff.signin.set_up_refused")).filter((r) => (r.after as { reason: string }).reason === "rate_limited")).toHaveLength(1);
  });
});

describe("the email and the password", () => {
  it("a right password is only the first step: no session, no staff page, and a cookie the page can't read", async () => {
    const pat = await seedStaff({ email: "pat@example.org" });
    await seedStaffPassword(pat.id);
    const r = await staffPasswordStep("pat@example.org");
    expect([r.status, r.body, r.session]).toEqual([200, { ok: true }, ""]);
    expect(await sessions()).toEqual([]);
    expect(await staffHome(r.step)).toBe("/staff/sign-in");
    const set = r.res.headers.getSetCookie().find((c) => c.startsWith("br_staff.signin_step"))!;
    expect(set).toMatch(/; HttpOnly/i);
    expect(set).toMatch(/; Path=\/api\/auth\/staff(;|$)/i);
    expect(set).toMatch(/; Max-Age=600/i);
    expect(set).not.toContain(pat.id);
    expect((await audits("staff.signin.second_step_asked")).map((a) => [a.actorId, a.after])).toEqual([[pat.id, null]]);
    expect(await audits("signin")).toEqual([]);
  });

  it("answers the same, sets nothing and does one password check for every reason, which only the log says", async () => {
    const pat = await seedStaff({ email: "pat@example.org" });
    await seedStaffPassword(pat.id);
    await seedStaffPasskey((await seedStaff({ email: "holder@example.org" })).id);
    const off = await seedStaff({ email: "off@example.org" });
    await seedStaffPassword(off.id);
    await db.update(staffUser).set({ status: "disabled" }).where(eq(staffUser.id, off.id));
    const bare = await seedStaff({ email: "bare@example.org" });
    await seedStaffPassword(bare.id);
    await db.delete(staffAuthenticator).where(eq(staffAuthenticator.userId, (await person(bare.id)).authUserId!));
    const tries = [["pat@example.org", "not the password"], ["nobody@example.org", STAFF_PASSWORD], ["holder@example.org", STAFF_PASSWORD], ["off@example.org", STAFF_PASSWORD], ["bare@example.org", STAFF_PASSWORD], ["not an address", STAFF_PASSWORD]] as const;
    const heads = new Set<string>();
    for (const [email, password] of tries) {
      vi.mocked(verifyPassword).mockClear();
      const r = await staffPasswordStep(email, password);
      expect(verifyPassword, email).toHaveBeenCalledTimes(1);
      expect([r.status, r.body, r.step, r.session], email).toEqual([200, REJECTED, "", ""]);
      heads.add([...r.res.headers.keys()].sort().join());
    }
    expect(heads.size).toBe(1);
    expect((await reasons()).map((r) => r.reason)).toEqual(["wrong_password", "unknown_email", "no_password", "not_active", "no_app", "not_an_address"]);
    const rows = await everyRow();
    for (const secret of ["nobody@example.org", "not an address", STAFF_PASSWORD, hashStaffTriedAddress("nobody@example.org")]) expect(rows).not.toContain(secret);
    // Counted under a hash, whoever the address names.
    const counted = (await db.select().from(rateLimitEvent)).filter((e) => e.kind === "staff_password_email");
    expect(counted).toHaveLength(6);
    expect(counted.every((e) => /^[0-9a-f]{64}$/.test(e.subject))).toBe(true);
  });

  it("stops at 5 wrong tries for an address, known or not, the right password included; a right one uses none up", async () => {
    await seedStaffPassword((await seedStaff({ email: "pat@example.org" })).id);
    for (let i = 0; i < 7; i++) expect((await staffPasswordStep("pat@example.org")).body).toEqual({ ok: true });
    for (const email of ["pat@example.org", "nobody@example.org"]) {
      for (let i = 0; i < 5; i++) expect((await staffPasswordStep(email, "wrong one here")).body).toEqual(REJECTED);
      expect((await staffPasswordStep(email)).body).toEqual(LIMITED);
      expect((await staffPasswordStep(` ${email.toUpperCase()}`)).body).toEqual(LIMITED);
    }
    expect((await reasons()).filter((r) => r.reason === "rate_limited")).toHaveLength(2);
  });

  it("takes only five of many wrong tries sent at once, and stops one IP address at 180", async () => {
    await seedStaffPassword((await seedStaff({ email: "pat@example.org" })).id);
    const all = await Promise.all(Array.from({ length: 12 }, () => staffPasswordStep("pat@example.org", "wrong one here")));
    expect(all.map((r) => (r.body as { error: string }).error).sort()).toEqual([...Array(7).fill("rate_limited"), ...Array(5).fill("rejected")]);
    await db.delete(rateLimitEvent);
    await db.insert(rateLimitEvent).values(Array.from({ length: RATE_LIMITS.staff_password_ip.max }, () => ({ kind: "staff_password_ip", subject: STAFF_IP, at: new Date() })));
    expect((await staffPasswordStep("pat@example.org")).body).toEqual(LIMITED);
    expect((await staffPasswordStep("pat@example.org", STAFF_PASSWORD, { ip: "203.0.113.99" })).body).toEqual({ ok: true });
  });
});

describe("the wait for a password check", () => {
  it("holds one check and twenty behind it however many come at once, turns the rest away uncounted, and skips one given up", async () => {
    let open = () => {};
    const gate = new Promise<void>((r) => { open = r; });
    vi.mocked(verifyPassword).mockClear();
    vi.mocked(verifyPassword).mockImplementation(async () => { await gate; return false; });
    const given = new AbortController();
    try {
      let turnedAway = 0;
      const all = Array.from({ length: 40 }, (_, i) => checkStaffPassword(`nobody${i}@example.org`, "x", null, new Date(), i === 0 ? undefined : given.signal)
        .then((r) => { if (!r.ok && r.error === "rate_limited") turnedAway++; return r; }));
      await vi.waitFor(() => expect(turnedAway).toBe(19), { timeout: 10_000 });
      given.abort(); open();
      expect((await Promise.all(all)).filter((r) => !r.ok && r.error === "rejected")).toHaveLength(21);
      // The one in hand, and the first sent if it was waiting too: the database decides who comes first.
      const checked = vi.mocked(verifyPassword).mock.calls.length;
      expect([1, 2]).toContain(checked);
      // Only a try that was checked keeps its place.
      expect((await db.select().from(rateLimitEvent)).filter((e) => e.kind === "staff_password_email")).toHaveLength(checked);
      expect((await audits("signin.refused")).filter((r) => (r.after as { limit?: string }).limit === "busy")).toHaveLength(1);
    } finally { open(); vi.mocked(verifyPassword).mockReset(); vi.mocked(verifyPassword).mockImplementation((await vi.importActual<typeof import("better-auth/crypto")>("better-auth/crypto")).verifyPassword); }
  });

  it("an error in the database names no address", async () => {
    vi.spyOn(db, "select").mockImplementationOnce(() => { throw new Error("params: pat@example.org"); });
    await expect(checkStaffPassword("pat@example.org", "x", null)).rejects.toThrow(/^staff_password_read_failed$/);
  });
});

describe("the second step", () => {
  it("the app's code signs in, once, and is audited", async () => {
    const { pat, secret, step } = await atStep();
    const code = appCode(secret);
    const r = await staffCodeStep(code, { cookie: step });
    expect(r.body).toEqual({ ok: true });
    expect(await staffHome(r.session)).toBe("pat@example.org");
    // The waiting step is taken back, and neither it nor the code is good again.
    expect(r.res.headers.getSetCookie().some((c) => /^br_staff\.signin_step=;.*Max-Age=0/i.test(c))).toBe(true);
    expect((await staffCodeStep(code, { cookie: step })).body).toEqual(REJECTED);
    expect((await reasons()).at(-1)).toEqual({ reason: "replayed", factor: "authenticator" });
    expect((await audits("staff.signin.second_step", "signin")).map((a) => [a.action, a.actorId, a.after, a.ip])).toEqual([
      ["staff.signin.second_step", pat.id, { factor: "authenticator" }, STAFF_IP], ["signin", pat.id, { factor: "authenticator" }, STAFF_IP]]);
    expect(await sessions()).toHaveLength(1);
  });

  it("a backup code signs in once, and says how many are left in the log alone", async () => {
    const { codes, step } = await atStep();
    expect((await staffCodeStep(codes[3]!, { cookie: step })).body).toEqual({ ok: true });
    const again = await staffPasswordStep("pat@example.org");
    expect((await staffCodeStep(codes[3]!, { cookie: again.step })).body).toEqual(REJECTED);
    expect((await audits("staff.signin.second_step"))[0]!.after).toEqual({ factor: "backup_code", left: 9 });
  });

  it("two tries at once with one app code, or one backup code, make one session", async () => {
    const { secret, codes, step } = await atStep();
    for (const code of [appCode(secret), codes[0]!]) {
      await db.delete(staffAuthSession);
      const both = await Promise.all([staffCodeStep(code, { cookie: step }), staffCodeStep(code, { cookie: step })]);
      expect(both.map((r) => (r.body as { ok: boolean }).ok).sort()).toEqual([false, true]);
      expect(await sessions()).toHaveLength(1);
    }
  });

  it("stops at 5 wrong codes for the person, from however many steps, and a right one uses none up", async () => {
    const { secret, codes, step } = await atStep();
    expect((await staffCodeStep(codes[0]!, { cookie: step })).body).toEqual({ ok: true });
    for (let i = 0; i < 5; i++) {
      const fresh = await staffPasswordStep("pat@example.org");
      expect((await staffCodeStep(wrongAppCode(secret), { cookie: fresh.step })).body).toEqual(REJECTED);
    }
    const last = await staffPasswordStep("pat@example.org");
    expect((await staffCodeStep(appCode(secret), { cookie: last.step })).body).toEqual(LIMITED);
    expect((await reasons()).filter((r) => r.reason === "rate_limited")).toEqual([{ reason: "rate_limited", factor: "second_step", limit: "second_step" }]);
  });

  it("with no step, a made-up one, or one from ten minutes ago, a right code does nothing", async () => {
    const { secret, step } = await atStep();
    const code = appCode(secret);
    for (const cookie of [undefined, "br_staff.signin_step=abc", `${step.slice(0, -4)}AAAA`]) expect((await staffCodeStep(code, { cookie })).body).toEqual(REJECTED);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 10 * 60_000 + 1000 });
    try { expect((await staffCodeStep(appCode(secret, Date.now()), { cookie: step })).body).toEqual(REJECTED); } finally { vi.useRealTimers(); }
    expect((await reasons()).map((r) => r.reason)).toEqual(Array(4).fill("no_pending_step"));
    expect(await sessions()).toEqual([]);
    expect((await staffCodeStep(code, { cookie: step })).body).toEqual({ ok: true });
  });

  it("refuses with the same answer, and ends the step, when the switch, the person or the password changed since", async () => {
    const changes: [string, (h: { pat: { id: string }; credentialId: string; appId: string }) => Promise<unknown>][] = [
      ["portal_signin_off", () => Promise.resolve()],
      ["not_active", (h) => db.update(staffUser).set({ status: "disabled" }).where(eq(staffUser.id, h.pat.id))],
      ["password_changed", (h) => db.update(staffAuthAccount).set({ updatedAt: new Date(Date.now() + 5000) }).where(eq(staffAuthAccount.id, h.credentialId))],
      ["no_app", (h) => db.delete(staffAuthenticator).where(eq(staffAuthenticator.id, h.appId))],
    ];
    for (const [reason, change] of changes) {
      const h = await atStep(`${reason.replaceAll("_", "-")}@example.org`);
      await change(h);
      if (reason === "portal_signin_off") {
        // The path itself is gone, so the check is asked as a request already under way would.
        const step: StaffStep = { staffUserId: h.pat.id, authUserId: h.authUserId, credentialId: h.credentialId, credentialUpdatedAt: new Date(), signedOutSeen: 0, endsAt: new Date(Date.now() + 1000) };
        await storePortalSignin(false);
        expect((await staffCodeStep(appCode(h.secret), { cookie: h.step })).status).toBe(404);
        expect(await checkStaffSecondStep(step, appCode(h.secret), null)).toEqual({ ...REJECTED, ended: true });
        await storePortalSignin(true);
      } else {
        const r = await staffCodeStep(appCode(h.secret), { cookie: h.step });
        expect(r.body, reason).toEqual(REJECTED);
        expect(r.res.headers.getSetCookie().some((c) => /^br_staff\.signin_step=;/.test(c)), reason).toBe(true);
      }
      expect((await reasons()).at(-1)).toMatchObject({ reason });
    }
    expect(await sessions()).toEqual([]);
  });

  it("a secret the portal can't open is refused and costs no try; a backup code still works", async () => {
    const { secret, codes, step } = await atStep();
    await db.update(staffAuthenticator).set({ secretKeyId: "deadbeef" });
    for (let i = 0; i < 7; i++) expect((await staffCodeStep(appCode(secret), { cookie: step })).body).toEqual(REJECTED);
    expect((await staffCodeStep(codes[0]!, { cookie: step })).body).toEqual({ ok: true });
  });

  it("a sealed secret or a backup code moved to another person's row is no good there", async () => {
    const { step, authUserId } = await atStep();
    const una = await seedStaffPassword((await seedStaff({ email: "una@example.org" })).id);
    const [theirs] = await db.select().from(staffAuthenticator).where(eq(staffAuthenticator.id, una.appId));
    await db.update(staffAuthenticator).set({ secretCiphertext: theirs!.secretCiphertext }).where(eq(staffAuthenticator.userId, authUserId));
    expect((await staffCodeStep(appCode(una.secret), { cookie: step })).body).toEqual(REJECTED);
    expect((await staffCodeStep(una.codes[0]!, { cookie: step })).body).toEqual(REJECTED);
    expect((await reasons()).map((r) => r.reason)).toEqual(["unreadable", "wrong"]);
  });

  it("the finish's last check reads the password and the second step again", async () => {
    const { pat, authUserId, credentialId, appId } = await atStep();
    const [row] = await db.select().from(staffAuthAccount).where(eq(staffAuthAccount.id, credentialId));
    const [unspent] = await db.select().from(staffBackupCode);
    await db.insert(staffAuthSession).values({ id: "s", token: "t", userId: authUserId, expiresAt: new Date(Date.now() + 60_000) });
    const proof: PasswordProof = { staffUserId: pat.id, authUserId, credentialId, credentialUpdatedAt: row!.updatedAt as Date, signedOutSeen: 0, spent: { authenticatorId: appId } };
    expect(await staffSigninStands(proof, "s", null)).toBe(true);
    expect(await staffSigninStands({ ...proof, credentialUpdatedAt: new Date(0) }, "s", null)).toBe(false);
    expect(await staffSigninStands({ ...proof, spent: { authenticatorId: crypto.randomUUID() } }, "s", null)).toBe(false);
    expect(await staffSigninStands({ ...proof, spent: { backupCodeId: unspent!.id } }, "s", null)).toBe(false);
    await db.update(staffBackupCode).set({ usedAt: new Date() }).where(eq(staffBackupCode.id, unspent!.id));
    expect(await staffSigninStands({ ...proof, spent: { backupCodeId: unspent!.id } }, "s", null)).toBe(true);
    await db.delete(staffAuthenticator);
    expect(await staffSigninStands({ ...proof, spent: { backupCodeId: unspent!.id } }, "s", null)).toBe(false);
    expect((await reasons()).map((r) => r.reason)).toEqual(["password_changed", "app_gone", "backup_code_gone", "app_gone"]);
  });
});

describe("the doors stay apart, and one kind of sign-in each", () => {
  it("a parent's password, app code, backup code and waiting step do nothing at the staff door", async () => {
    await seedParentSettings(SIGNINS_ON);
    const parent = await seedParent({ name: "Pat Parent", email: "pat@example.org" });
    await seedGuardianInFamily({ parentId: parent.id, familyQboId: "F1" });
    await ensurePassword("pat@example.org");
    const theirApp = await seedAuthenticator(parent.id);
    const theirCodes = await seedBackupCodes(parent.id);
    // On the staff list with the same address, and another password.
    const { authUserId, step } = await atStep();
    expect((await staffPasswordStep("pat@example.org", DOOR_PASSWORD)).body).toEqual(REJECTED);
    expect((await staffCodeStep(appCode(theirApp.secret), { cookie: step })).body).toEqual(REJECTED);
    expect((await staffCodeStep(theirCodes[0]!, { cookie: step })).body).toEqual(REJECTED);
    // A code hashed the parents' way, even for this very account, is not a staff code.
    await db.insert(staffBackupCode).values({ userId: authUserId, codeHash: hashBackupCode(authUserId, normalizeBackupCode(theirCodes[1]!)!) });
    expect((await staffCodeStep(theirCodes[1]!, { cookie: step })).body).toEqual(REJECTED);
    // Their step, under the staff step's name.
    const parentStep = await postDoor("/portal-password/check", { email: "pat@example.org", password: DOOR_PASSWORD });
    const value = cookiesSetBy(parentStep, "br_parent").split("; ").map((c) => c.slice(c.indexOf("=") + 1)).find((v) => v.length > 0)!;
    expect(value).toBeTruthy();
    expect((await staffCodeStep(appCode(theirApp.secret), { cookie: `br_staff.signin_step=${value}` })).body).toEqual(REJECTED);
    expect((await reasons()).at(-1)!.reason).toBe("no_pending_step");
    expect(await sessions()).toEqual([]);
  });

  it("a set-up's cookie is no waiting step, and a waiting step is no set-up", async () => {
    const { step } = await atStep();
    const quinn = await seedStaffLink((await seedStaff({ email: "quinn@example.org", status: "invited" })).id);
    const { cookie, secret } = await choose(quinn);
    expect((await staffCodeStep(appCode(secret), { cookie: `br_staff.signin_step=${cookie.split("=")[1]}` })).body).toEqual(REJECTED);
    expect((await reasons()).at(-1)!.reason).toBe("no_pending_step");
    expect(await finish(quinn, appCode(secret), `br_staff.set_up=${step.split("=")[1]}`)).toEqual({ ok: false, errors: [COPY.appGone] });
  });

  it("somebody with a password isn't let in by Google with the same address, and the library's own password paths aren't there", async () => {
    await seedProvider("staff-google", { clientId: "1-a.apps.googleusercontent.com" });
    const { authUserId, pat } = await atStep();
    const part = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
    const token = `${part({ alg: "RS256", kid: "k" })}.${part({ sub: "g", email: "pat@example.org", email_verified: true, name: "Pat" })}.c2ln`;
    vi.stubGlobal("fetch", async () => Response.json({ access_token: "a", token_type: "Bearer", expires_in: 3600, id_token: token }));
    // Were a Google account ever on this very sign-in account, its own return would still make no session.
    await db.insert(staffAuthAccount).values({ id: "g", accountId: "g", providerId: "google", userId: authUserId });
    const start = await postStaffDoor("/sign-in/social", { provider: "google", callbackURL: "/staff", errorCallbackURL: "/refused" });
    const state = new URL(((await start.json()) as { url: string }).url).searchParams.get("state")!;
    const back = await getStaffDoor(`/callback/google?${new URLSearchParams({ state, code: "c" })}`, { cookie: cookiesSetBy(start, "br_staff") });
    expect(await staffHome(cookiesSetBy(back, "br_staff.session_token"))).toMatch(/^\/(refused|staff\/sign-in)$/);
    expect(await sessions()).toEqual([]);
    expect((await person(pat.id)).authUserId).toBe(authUserId);
    for (const path of ["/sign-in/email", "/sign-up/email", "/change-password", "/request-password-reset", "/reset-password", "/set-password", "/verify-password"]) expect((await postStaffDoor(path, {})).status, path).toBe(404);
  });

  it("a passkey still signs in alone beside people who use a password", async () => {
    await atStep();
    const key = await seedStaffPasskey((await seedStaff({ email: "holder@example.org" })).id);
    expect((await staffPasskeySignin(key)).body).toEqual({ ok: true });
  });
});
