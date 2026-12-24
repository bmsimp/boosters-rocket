import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
type Msg = { to: string; subject: string; text: string; html: string };
const mail = vi.hoisted(() => ({ outbox: [] as { to: string; subject: string; text: string; html: string }[], fails: false, during: null as null | (() => Promise<unknown>) }));
vi.mock("@/lib/mail/senders", () => ({ SMTP_PASSWORD_AAD: "mail:smtp-password",
  buildSender: async () => async (m: Msg) => { await mail.during?.(); if (mail.fails) throw new Error("the mail server said no"); mail.outbox.push(m); } }));
const breach = vi.hoisted(() => ({ found: "a password in a breach" }));
vi.mock("@/lib/parents/breach-check", () => ({ checkBreach: async (p: string) => (p === breach.found ? { outcome: "found" } : { outcome: "clear" }) }));
import { fromBrowser } from "../helpers/page-request";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { auditLog, rateLimitEvent, staffAuthAccount, staffAuthenticator, staffAuthPasskey, staffAuthSession, staffBackupCode, staffSigninToken, staffUser } from "@/lib/db/schema";
import { askStaffResetAction, chooseStaffPasswordAction, resetStaffPasswordAction } from "@/app/staff/sign-in/actions";
import StaffResetAskPage from "@/app/staff/sign-in/password/page";
import StaffResetPage from "@/app/staff/sign-in/reset/[token]/page";
import { choosePasswordAction } from "@/app/sign-in/password-actions";
import { requireStaffPage } from "@/lib/guards";
import { RATE_LIMITS } from "@/lib/parents/rate-limit";
import { STAFF_SIGNIN_COPY as COPY } from "@/lib/staff/signin/copy";
import { hashStaffLink, STAFF_RESET_LIFE_MS } from "@/lib/staff/signin/links";
import { askForStaffReset, STAFF_RESEND_AFTER_MS } from "@/lib/staff/signin/reset-request";
import { resetStaffPassword } from "@/lib/staff/signin/reset-password";
import { staffSigninStands } from "@/lib/staff/signin/signin-stands";
import { resetDb, seedProvider, seedStaff, seedWorkingMail } from "../helpers/db";
import { appCode } from "../helpers/authenticator";
import { unknownToken } from "../helpers/signin-links";
import { STAFF_IP, STAFF_PASSWORD, seedStaffLink, seedStaffPasskey, seedStaffPassword, staffCodeStep, staffPasskeySignin, staffPasswordStep, storePortalSignin } from "../helpers/staff-door";

/**
 * Reset my password on Staff sign in (slice 4, issue #442; section 5 of the staff sign-in spec): the one answer, who is
 * mailed, and what choosing a new password from the link ends and leaves.
 */
vi.mock("next/navigation", () => ({
  redirect: (url: string) => { throw Object.assign(new Error("NEXT_REDIRECT"), { url }); }, notFound: () => { throw new Error("NEXT_NOT_FOUND"); }, usePathname: () => "/staff/sign-in",
}));

const NEW = "another four plain words";
const SAID = { ok: true, message: COPY.asked };
const NO_GOOD = { ok: false, errors: [COPY.resetNoGood] };
beforeEach(async () => {
  await resetDb(); await storePortalSignin(true); await seedWorkingMail();
  mail.outbox.length = 0; mail.fails = false; mail.during = null;
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

const audits = async (...actions: string[]) => (await db.select().from(auditLog).orderBy(auditLog.id)).filter((r) => actions.includes(r.action));
const asked = async () => (await audits("staff.signin.reset_asked")).map((r) => [r.actorId, r.after]);
const links = () => db.select().from(staffSigninToken);
const sessions = () => db.select().from(staffAuthSession);
const everyRow = async () => JSON.stringify([await db.select().from(auditLog), await db.select().from(rateLimitEvent)], (_, v: unknown) => (typeof v === "bigint" ? String(v) : v));
const tokenIn = (m: Msg | undefined) => /\/staff\/sign-in\/reset\/([A-Za-z0-9_-]{43})/.exec(m?.text ?? "")?.[1] ?? "";
/** An ask, its mail waited for. */
const ask = async (email: unknown, o: { ip?: string | null; now?: Date } = {}) => (await askForStaffReset(email, o.ip === undefined ? STAFF_IP : o.ip, o.now)).delivery;
const una = async (email = "una@example.org") => { const p = await seedStaff({ email, name: "Una" }); return { ...p, ...(await seedStaffPassword(p.id)) }; };
const reset = (token: unknown, password: unknown = NEW, again: unknown = password) => { fromBrowser("", STAFF_IP); return resetStaffPasswordAction(token, password, again); };
async function staffHome(cookie: string): Promise<string> {
  fromBrowser(cookie);
  try { return (await requireStaffPage()).email; } catch (e) { return (e as { url?: string }).url ?? "threw"; }
}

describe("asking for a link", () => {
  it("mails the person who signs in with a password a link that works once, for an hour, and names them only then", async () => {
    const p = await una();
    await ask(" Una@Example.org ");
    expect(mail.outbox.map((m) => [m.to, m.subject])).toEqual([["una@example.org", expect.stringMatching(/^Reset your .* staff password$/)]]);
    const token = tokenIn(mail.outbox[0]);
    const [l] = await links();
    expect(l).toMatchObject({ purpose: "reset", staffUserId: p.id, tokenHash: hashStaffLink(token, "reset"), usedAt: null });
    expect(l!.expiresAt.getTime() - l!.createdAt.getTime()).toBe(STAFF_RESET_LIFE_MS);
    expect(await asked()).toEqual([[p.id, { outcome: "reset", link: "on_its_way" }]]);
    expect((await audits("staff.signin.reset_link_made")).map((r) => r.targetId)).toEqual([p.id]);
    const rows = await everyRow();
    for (const secret of [token, hashStaffLink(token, "reset")]) expect(rows).not.toContain(secret);
  });

  it("answers every address, outcome and limit the same, and mails nobody else", async () => {
    await una();
    const passkey = await seedStaff({ email: "pat@example.org" }); await seedStaffPasskey(passkey.id);
    const off = await seedStaff({ email: "off@example.org" }); await seedStaffPassword(off.id);
    await db.update(staffUser).set({ status: "disabled" }).where(eq(staffUser.id, off.id));
    await seedStaff({ email: "new@example.org", status: "invited" });
    fromBrowser("", STAFF_IP);
    for (const e of ["stranger@example.net", "pat@example.org", "off@example.org", "new@example.org", "not an address", "", null, 7, "x".repeat(400), { email: "una@example.org" }]) expect(await askStaffResetAction(e)).toEqual(SAID);
    expect(await askStaffResetAction("una@example.org")).toEqual(SAID);
    await vi.waitFor(async () => expect(await links()).toHaveLength(1));
    for (let i = 0; i < 4; i++) expect(await askStaffResetAction("una@example.org")).toEqual(SAID);
    expect(mail.outbox.map((m) => m.to)).toEqual(["una@example.org"]);
    expect((await asked()).map(([, a]) => (a as { reason?: string }).reason ?? "mailed")).toEqual(["unknown_email", "no_password", "not_active", "not_active", "not_an_address", "not_an_address", "mailed", "resend_wait", "resend_wait", "rate_limited"]);
    expect((await asked())[0]![0]).toBeNull();
    expect(await everyRow()).not.toMatch(/stranger@|not an address/);
  });

  it("answers the same when something fails, or mail isn't set up, or portal sign-in is off, and mails nothing", async () => {
    await una();
    await storePortalSignin(false);
    await ask("una@example.org");
    expect(await StaffResetAskPage().catch((e: { url?: string }) => e.url)).toBe("/staff/sign-in");
    await resetDb(); await storePortalSignin(true); await una();
    await ask("una@example.org");
    expect((await asked()).map(([, a]) => a)).toEqual([{ outcome: "none", reason: "mail_not_working" }]);
    vi.spyOn(db, "transaction").mockRejectedValue(new Error("down"));
    fromBrowser("", STAFF_IP);
    expect(await askStaffResetAction("una@example.org")).toEqual(SAID);
    expect([mail.outbox, await links()]).toEqual([[], []]);
  });

  it("is limited per IP address and per address, under a keyed hash", async () => {
    for (let i = 0; i < RATE_LIMITS.staff_ask_email.max + 2; i++) await ask("someone@example.net", { ip: null });
    expect((await asked()).map(([, a]) => a).slice(-1)).toEqual([{ outcome: "none", reason: "rate_limited", limit: "email" }]);
    expect(await asked()).toHaveLength(RATE_LIMITS.staff_ask_email.max + 1);
    await db.insert(rateLimitEvent).values(Array.from({ length: RATE_LIMITS.staff_ask_ip.max }, () => ({ kind: "staff_ask_ip" as const, subject: STAFF_IP })));
    await una(); await ask("una@example.org");
    expect((await asked()).at(-1)).toEqual([null, { outcome: "none", reason: "rate_limited", limit: "ip" }]);
    expect(mail.outbox).toEqual([]);
    expect(await everyRow()).not.toContain("someone@example.net");
  });

  it("replaces the last link only once the new one's mail has gone, and not for a person changed meanwhile", async () => {
    const p = await una(), old = await seedStaffLink(p.id, { purpose: "reset" });
    const later = (n: number) => new Date(Date.now() + n * (STAFF_RESEND_AFTER_MS + 1000));
    mail.fails = true;
    await ask("una@example.org", { now: later(1) });
    expect((await links()).map((l) => l.tokenHash)).toEqual([hashStaffLink(old, "reset")]);
    mail.fails = false;
    mail.during = () => db.update(staffAuthAccount).set({ updatedAt: new Date() }).where(eq(staffAuthAccount.id, p.credentialId));
    await ask("una@example.org", { now: later(1) });
    expect((await links()).map((l) => l.tokenHash)).toEqual([hashStaffLink(old, "reset")]);
    mail.during = null;
    await ask("una@example.org", { now: later(1) });
    expect((await links()).map((l) => l.tokenHash)).toEqual([hashStaffLink(tokenIn(mail.outbox.at(-1)), "reset")]);
    expect((await audits("staff.signin.reset_link_not_sent")).map((r) => r.after)).toEqual([{ reason: "mail_failed" }, { reason: "changed_while_mailing" }]);
  });
});

describe("choosing the new password", () => {
  it("changes the password alone, ends every session, signs nobody in, and works once", async () => {
    const p = await una(), key = await (async () => { const k = await seedStaffPasskey((await seedStaff({ email: "other@example.org" })).id); await db.update(staffAuthPasskey).set({ userId: p.authUserId }).where(eq(staffAuthPasskey.id, k.rowId)); return k; })();
    const { step } = await staffPasswordStep("una@example.org");
    const { session } = await staffCodeStep(p.codes[0]!, { cookie: step });
    expect(await staffHome(session)).toBe("una@example.org");
    const token = await seedStaffLink(p.id, { purpose: "reset" });
    expect(await reset(token)).toEqual({ ok: true, message: COPY.resetDone });
    expect(await sessions()).toEqual([]);
    expect(await staffHome(session)).toBe("/staff/sign-in");
    expect([(await db.select().from(staffAuthenticator)).length, (await db.select().from(staffBackupCode)).length, (await db.select().from(staffAuthPasskey)).length]).toEqual([1, 10, 1]);
    expect((await audits("staff.signin.password_reset")).map((r) => [r.actorId, r.targetId, r.after])).toEqual([[p.id, p.id, { breachChecked: true, sessionsEnded: 1 }]]);
    expect(await reset(token)).toEqual(NO_GOOD);
    expect((await staffPasswordStep("una@example.org")).body).toEqual({ ok: false, error: "rejected" });
    const again = await staffPasswordStep("una@example.org", NEW);
    expect((await staffCodeStep(appCode(p.secret), { cookie: again.step })).body).toEqual({ ok: true });
    expect(key.rowId).not.toBe("");
    const rows = JSON.stringify(await audits(...(await db.select().from(auditLog)).map((r) => r.action))), hash = (await db.select().from(staffAuthAccount))[0]!.password!;
    for (const secret of [NEW, token, hashStaffLink(token, "reset"), hash]) expect(rows).not.toContain(secret);
  });

  it("holds the set-up's rule and breach check, and a refusal leaves the link good", async () => {
    const p = await una(), token = await seedStaffLink(p.id, { purpose: "reset" });
    expect(await reset(token, NEW, `${NEW}!`)).toEqual({ ok: false, errors: [COPY.mismatch] });
    expect(await reset(token, "short")).toEqual({ ok: false, errors: [COPY.tooShort] });
    expect(await reset(token, breach.found)).toEqual({ ok: false, errors: [COPY.breached] });
    expect(await reset(token, 7)).toEqual({ ok: false, errors: [COPY.setUpFailed] });
    expect((await audits("staff.signin.password_reset_refused")).map((r) => (r.after as { reason: string }).reason)).toEqual(["mismatch", "too_short", "breached", "not_a_password"]);
    expect(await reset(token)).toMatchObject({ ok: true });
  });

  it("refuses every link that isn't a live reset link in one sentence: used, over, another kind's, or its person changed", async () => {
    const p = await una(), token = await seedStaffLink(p.id, { purpose: "reset" });
    const newcomer = await seedStaff({ email: "new@example.org", status: "invited" }), setUp = await seedStaffLink(newcomer.id);
    const other = await seedStaff({ email: "other@example.org" }); await seedStaffPassword(other.id);
    for (const bad of [unknownToken(), setUp, "", null, 7, await seedStaffLink(other.id, { purpose: "reset", expiresAt: new Date(Date.now() - 1) }), await seedStaffLink(p.id, { purpose: "reset", usedAt: new Date() })]) expect(await reset(bad)).toEqual(NO_GOOD);
    // Nor does a reset link open the set-up's page or the parents'.
    fromBrowser("", STAFF_IP);
    expect(await chooseStaffPasswordAction(token, NEW, NEW)).toEqual({ ok: false, errors: [COPY.linkNoGood] });
    expect(await choosePasswordAction("reset", token, NEW, NEW)).toMatchObject({ ok: false });
    for (const spoil of [() => storePortalSignin(false), () => db.update(staffUser).set({ status: "disabled" }).where(eq(staffUser.id, p.id)),
      () => db.update(staffAuthAccount).set({ updatedAt: new Date(Date.now() + 5000) }).where(eq(staffAuthAccount.id, p.credentialId))]) {
      await spoil();
      expect(await resetStaffPassword(token, NEW, NEW, { ip: null })).toEqual(NO_GOOD);
      await storePortalSignin(true); await db.update(staffUser).set({ status: "active" }).where(eq(staffUser.id, p.id));
    }
    expect(await audits("staff.signin.password_reset")).toEqual([]);
  });

  it("lets one of two presses at once through", async () => {
    const p = await una(), token = await seedStaffLink(p.id, { purpose: "reset" });
    const said = await Promise.all([reset(token), reset(token, "yet another four words")]);
    expect(said.filter((r) => r.ok)).toHaveLength(1);
    expect(await audits("staff.signin.password_reset")).toHaveLength(1);
  });

  it("ends a sign-in under way: a right old password waiting for its code, and one finishing at that moment", async () => {
    const p = await una();
    const { step } = await staffPasswordStep("una@example.org");
    const [row] = await db.select().from(staffAuthAccount);
    const passkey = { staffUserId: p.id, authUserId: p.authUserId, signedOutSeen: 0, passkeyId: "k", counter: 1 };
    expect(await reset(await seedStaffLink(p.id, { purpose: "reset" }))).toMatchObject({ ok: true });
    expect((await staffCodeStep(appCode(p.secret), { cookie: step })).body).toEqual({ ok: false, error: "rejected" });
    await db.insert(staffAuthSession).values([1, 2].map((n) => ({ id: `s${n}`, token: `t${n}`, userId: p.authUserId, expiresAt: new Date(Date.now() + 60_000) })));
    expect(await staffSigninStands({ ...passkey, passkeyId: undefined, credentialId: row!.id, credentialUpdatedAt: row!.updatedAt, spent: { authenticatorId: p.appId } } as never, "s1", null)).toBe(false);
    expect(await staffSigninStands(passkey, "s2", null)).toBe(false);
    expect((await audits("signin.refused")).map((r) => (r.after as { reason: string }).reason)).toEqual(["password_changed", "signed_out_everywhere", "signed_out_everywhere"]);
  });

  it("opening its page changes nothing and names nobody", async () => {
    const p = await una(), token = await seedStaffLink(p.id, { purpose: "reset" });
    const before = await links();
    const { prerender } = await import("react-dom/static");
    const html = await new Response((await prerender(await StaffResetPage({ params: Promise.resolve({ token }) }))).prelude).text();
    expect(html).toContain(COPY.savePassword);
    expect(html).not.toMatch(/una/i);
    expect([await links(), await db.select().from(auditLog), await db.select().from(rateLimitEvent)]).toEqual([before, [], []]);
  });
});

it("a passkey's sign-in is as before, and a Microsoft or Google person is mailed nothing", async () => {
  await seedProvider("staff-google", { clientId: "1-a.apps.googleusercontent.com" });
  const pat = await seedStaff({ email: "pat@example.org" }), key = await seedStaffPasskey(pat.id);
  await ask("pat@example.org");
  expect(mail.outbox).toEqual([]);
  expect((await staffPasskeySignin(key)).body).toEqual({ ok: true });
  expect(STAFF_PASSWORD).not.toBe(NEW);
});
