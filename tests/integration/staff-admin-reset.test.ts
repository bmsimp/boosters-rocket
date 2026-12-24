import { beforeEach, describe, expect, it, vi } from "vitest";
type Msg = { to: string; subject: string; text: string; html: string };
const mail = vi.hoisted(() => ({ outbox: [] as { to: string; subject: string; text: string; html: string }[], fails: false }));
vi.mock("@/lib/mail/senders", () => ({ SMTP_PASSWORD_AAD: "mail:smtp-password",
  buildSender: async () => async (m: Msg) => { if (mail.fails) throw new Error("the mail server said no"); mail.outbox.push(m); } }));
// What happens while a new password is being checked, once: the moment between a press's first look and its write.
const breach = vi.hoisted(() => ({ during: null as (() => Promise<unknown>) | null }));
vi.mock("@/lib/parents/breach-check", () => ({ checkBreach: async () => { const go = breach.during; breach.during = null; await go?.(); return { outcome: "clear" }; } }));

import { asStaff, renderPage, type Page } from "../helpers/signed-in";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { auditLog, healthReader, roleAssignment, setting, staffAuthAccount, staffAuthenticator, staffAuthPasskey, staffAuthSession, staffAuthUser, staffBackupCode, staffSigninToken, staffUser } from "@/lib/db/schema";
import { emailSetupLinkAction, resetStaffSigninAction } from "@/app/staff/(app)/settings/staff/actions";
import StaffSettings from "@/app/staff/(app)/settings/staff/page";
import StaffHome from "@/app/staff/(app)/page";
import { MAIL_STATUS_KEY } from "@/lib/mail/settings";
import { hashStaffLink, NO_MAIL, staffLinkVerdict } from "@/lib/staff/signin/links";
import { NO_OTHER_ADMIN } from "@/lib/staff/signin/last-admin";
import { recentStaffResets } from "@/lib/staff/signin/admin-reset";
import { staffSignins } from "@/lib/staff/signin/list";
import { staffSigninStands } from "@/lib/staff/signin/signin-stands";
import { resolveStaff } from "@/lib/auth/resolve";
import { changeMyPassword } from "@/lib/staff/signin/account";
import { resetStaffPassword } from "@/lib/staff/signin/reset-password";
import { RATE_LIMITS } from "@/lib/parents/rate-limit";
import { resetDb, seedStaff, seedWorkingMail } from "../helpers/db";
import { seedStaffLink, seedStaffPasskey, seedStaffPassword, staffCodeStep, staffPasskeySignin, staffPasswordStep, storePortalSignin } from "../helpers/staff-door";
import { appCode } from "../helpers/authenticator";

/** An Admin's Reset sign-in on Settings, Staff (slice 4, issue #442; section 5 of the staff sign-in spec), and what other Admins are told of it. */
const WHY = "Lost phone, called back at home";
const audits = async (...actions: string[]) => (await db.select().from(auditLog).orderBy(auditLog.id)).filter((r) => actions.includes(r.action));
const refusals = async () => (await audits("staff.signin.reset_refused")).map((r) => (r.after as { reason: string }).reason);
const person = async (id: string) => (await db.select().from(staffUser).where(eq(staffUser.id, id)))[0]!;
const reset = (id: unknown, reason: unknown = WHY, calledBack: unknown = true) => resetStaffSigninAction(id, reason, calledBack);
const admin = async (name: string) => { const s = await seedStaff({ email: `${name}@example.org`, name, admin: true }); return { ...s, ...(await seedStaffPasskey(s.id)) , id: s.id }; };
const tokenIn = (m: Msg | undefined) => /\/staff\/sign-in\/set-up\/([A-Za-z0-9_-]{43})/.exec(m?.text ?? "")?.[1] ?? "";
let ann: Awaited<ReturnType<typeof admin>>;
beforeEach(async () => {
  await resetDb(); await storePortalSignin(true); await seedWorkingMail();
  mail.outbox.length = 0; mail.fails = false;
  ann = await admin("ann"); asStaff(ann);
});

describe("Reset sign-in", () => {
  it("removes everything they sign in with, keeps who they are, mails a new set-up link and audits the reason", async () => {
    const bo = await seedStaff({ email: "bo@example.org", name: "Bo" }), had = await seedStaffPassword(bo.id);
    await db.insert(staffAuthSession).values({ id: "s", token: "t", userId: had.authUserId, expiresAt: new Date(Date.now() + 60_000) });
    await seedStaffLink(bo.id, { purpose: "reset" });
    await db.insert(healthReader).values({ staffUserId: bo.id, addedBy: ann.id });
    const roles = await db.select().from(roleAssignment);
    expect(await reset(bo.id, `  ${WHY} `)).toEqual({ ok: true, message: expect.stringMatching(/^Bo's sign-in is reset\. We've emailed bo@example\.org a link/) });
    expect(await person(bo.id)).toMatchObject({ name: "Bo", email: "bo@example.org", status: "invited", authUserId: null });
    expect(await db.select().from(roleAssignment)).toEqual(roles);
    for (const t of [staffAuthSession, staffAuthenticator, staffBackupCode, staffAuthAccount, healthReader]) expect(await db.select().from(t)).toEqual([]);
    expect(mail.outbox.map((m) => [m.to, m.subject])).toEqual([["bo@example.org", expect.stringMatching(/staff sign-in was reset$/)]]);
    expect(mail.outbox[0]!.text).not.toContain(WHY);
    const token = tokenIn(mail.outbox[0]);
    expect(await staffLinkVerdict(hashStaffLink(token))).toMatchObject({ ok: true, link: { staffUserId: bo.id } });
    expect(await db.select().from(staffSigninToken)).toHaveLength(1);
    const [row] = await audits("staff.signin.reset");
    expect(row).toMatchObject({ actorId: ann.id, targetId: bo.id, permission: "Staff.Users.ReadWrite", before: { status: "active" },
      after: { status: "invited", reason: WHY, calledBack: true, passkeys: 0, password: true, app: true, backupCodes: 10, accounts: [], sessionsEnded: 1, linksRemoved: 1 } });
    expect((await staffPasswordStep("bo@example.org")).body).toEqual({ ok: false, error: "rejected" });
  });

  it("lets go of a Microsoft or Google account", async () => {
    const mia = await seedStaff({ email: "mia@example.org", name: "Mia" });
    await db.insert(staffAuthUser).values({ id: "u", name: "Mia", email: mia.email, emailVerified: true });
    await db.insert(staffAuthAccount).values({ id: "a", accountId: "m", providerId: "microsoft", userId: "u" });
    await db.update(staffUser).set({ authUserId: "u" }).where(eq(staffUser.id, mia.id));
    expect(await reset(mia.id)).toMatchObject({ ok: true });
    expect(await db.select().from(staffAuthAccount)).toEqual([]);
    expect((await audits("staff.signin.reset"))[0]!.after).toMatchObject({ accounts: ["microsoft"] });
  });

  it("takes any account of their address that nobody is bound to, so its old session never becomes theirs, and nobody else's", async () => {
    const bo = await seedStaff({ email: "bo@example.org", name: "Bo" }); await seedStaffPasskey(bo.id);
    // Refused before Bo was on the list, and still signed in to nothing.
    await db.insert(staffAuthUser).values([{ id: "left", name: "Bo", email: "Bo@example.org", emailVerified: true }, { id: "other", name: "Cy", email: "cy@example.org", emailVerified: true }]);
    await db.insert(staffAuthAccount).values({ id: "g", accountId: "g", providerId: "google", userId: "left" });
    await db.insert(staffAuthSession).values({ id: "old", token: "old", userId: "left", expiresAt: new Date(Date.now() + 60_000) });
    expect(await reset(bo.id)).toMatchObject({ ok: true });
    expect(await resolveStaff("left")).toBeNull();
    expect(await db.select().from(staffAuthSession)).toEqual([]);
    expect(await person(bo.id)).toMatchObject({ authUserId: null, status: "invited" });
    expect(await staffLinkVerdict(hashStaffLink(tokenIn(mail.outbox[0])))).toMatchObject({ ok: true });
    expect((await db.select().from(staffAuthUser)).map((u) => u.id)).toContain("other");
    expect((await audits("staff.signin.reset"))[0]!.after).toMatchObject({ unusedAccountsRemoved: 1 });
  });

  it("counts only a reset that went through toward the day's three", async () => {
    const bo = await seedStaff({ email: "bo@example.org", name: "Bo", status: "disabled" }); await seedStaffPasskey(bo.id);
    await db.update(staffUser).set({ status: "disabled" }).where(eq(staffUser.id, bo.id));
    for (let i = 0; i <= RATE_LIMITS.staff_reset_person.max; i++) expect(await reset(bo.id)).toEqual({ ok: false, errors: [expect.stringMatching(/^Their sign-in is turned off/)] });
    await db.update(staffUser).set({ status: "active" }).where(eq(staffUser.id, bo.id));
    expect(await reset(bo.id)).toMatchObject({ ok: true });
  });

  it("needs a reason and the call back, on the server too, and never one's own or anyone it can't be", async () => {
    const bo = await seedStaff({ email: "bo@example.org", name: "Bo" }); await seedStaffPasskey(bo.id);
    for (const [why, called] of [["", true], ["  ", true], ["x".repeat(501), true], [7, true], [WHY, false], [WHY, "true"], [WHY, undefined]] as const) expect(await resetStaffSigninAction(bo.id, why, called)).toMatchObject({ ok: false });
    for (const id of ["nobody", 7, null]) expect(await reset(id)).toMatchObject({ ok: false });
    expect(await reset(ann.id)).toEqual({ ok: false, errors: [expect.stringMatching(/^You can't reset your own/)] });
    expect(await reset(ann.id.toUpperCase())).toMatchObject({ ok: false });
    expect(await reset("99999999-9999-4999-8999-999999999999")).toMatchObject({ ok: false });
    const fresh = await seedStaff({ email: "new@example.org", status: "invited" });
    expect(await reset(fresh.id)).toMatchObject({ ok: false });
    await db.update(staffUser).set({ status: "disabled" }).where(eq(staffUser.id, bo.id));
    expect(await reset(bo.id)).toMatchObject({ ok: false });
    await db.update(staffUser).set({ status: "active" }).where(eq(staffUser.id, bo.id));
    await storePortalSignin(false);
    expect(await reset(bo.id)).toMatchObject({ ok: false });
    expect(await refusals()).toEqual([...Array<string>(7).fill("invalid"), "own_sign_in", "own_sign_in", "gone", "no_sign_in", "turned_off", "portal_signin_off"]);
    expect(await db.select().from(staffAuthPasskey)).toHaveLength(2);
    expect([mail.outbox, await audits("staff.signin.reset")]).toEqual([[], []]);
    asStaff(await seedStaff({ email: "helper@example.org" }));
    await expect(reset(bo.id)).rejects.toThrow();
  });

  it("three in a day for one person", async () => {
    const bo = await seedStaff({ email: "bo@example.org", name: "Bo" });
    for (let i = 0; i < 3; i++) { await seedStaffPasskey(bo.id); expect(await reset(bo.id)).toMatchObject({ ok: true }); }
    await seedStaffPasskey(bo.id);
    expect(await reset(bo.id.toUpperCase())).toMatchObject({ ok: false, errors: [expect.stringContaining("several times today")] });
    expect(await refusals()).toEqual(["rate_limited"]);
  });

  it("is refused before anything goes when mail isn't working; a mail that fails leaves the reset, says so, and Email a new link follows", async () => {
    const bo = await seedStaff({ email: "bo@example.org", name: "Bo" }); await seedStaffPasskey(bo.id);
    const [works] = await db.select().from(setting).where(eq(setting.key, MAIL_STATUS_KEY));
    await db.delete(setting).where(eq(setting.key, MAIL_STATUS_KEY));
    expect(await reset(bo.id)).toEqual({ ok: false, errors: [NO_MAIL] });
    expect((await person(bo.id)).authUserId).not.toBeNull();
    await db.insert(setting).values(works!);
    mail.fails = true;
    expect(await reset(bo.id)).toEqual({ ok: true, status: "attention", message: expect.stringMatching(/^Bo's sign-in is reset, but the email with their new link didn't go\..*Use Email a new link on their row/) });
    expect((await person(bo.id)).authUserId).toBeNull();
    const html = await renderPage(StaffSettings as Page);
    expect(html).toContain("Sign-in reset. No new link emailed yet.");
    expect(html).toContain("Email a new link");
    mail.fails = false;
    expect(await emailSetupLinkAction(bo.id)).toMatchObject({ ok: true });
    expect(await renderPage(StaffSettings as Page)).not.toContain("No new link emailed yet");
  });

  it("never leaves no other Admin who could get in, with two resetting each other at once too", async () => {
    const bea = await seedStaff({ email: "bea@example.org", name: "Bea", admin: true });
    await seedStaffPasskey(bea.id);
    // Ann's own passkey is from an old address, so only Bea could get in after Ann is counted out.
    await db.update(staffAuthPasskey).set({ origin: "https://old.example" }).where(eq(staffAuthPasskey.id, ann.rowId));
    expect(await reset(bea.id)).toEqual({ ok: false, errors: [NO_OTHER_ADMIN] });
    await db.update(staffAuthPasskey).set({ origin: (await db.select().from(staffAuthPasskey).where(eq(staffAuthPasskey.userId, (await person(bea.id)).authUserId!)))[0]!.origin }).where(eq(staffAuthPasskey.id, ann.rowId));
    const { resetStaffSignin } = await import("@/lib/staff/signin/admin-reset");
    const by = (a: { id: string; email: string }, b: string) => resetStaffSignin(b, { reason: WHY, calledBack: true }, { actor: { door: "staff", id: a.id, label: a.email }, ip: null });
    const both = await Promise.all([by(ann, bea.id), by(bea, ann.id)]);
    expect(both.filter((r) => r.ok)).toHaveLength(1);
    expect([(await person(ann.id)).authUserId, (await person(bea.id)).authUserId].filter((x) => x !== null)).toHaveLength(1);
  });

  it("ends what was under way: a sign-in at its code, one finishing, and a set-up link sent before", async () => {
    const bo = await seedStaff({ email: "bo@example.org", name: "Bo" }), had = await seedStaffPassword(bo.id);
    const { step } = await staffPasswordStep("bo@example.org");
    expect(step).not.toBe("");
    expect(await reset(bo.id)).toMatchObject({ ok: true });
    expect((await staffCodeStep(appCode(had.secret), { cookie: step })).body).toEqual({ ok: false, error: "rejected" });
    expect(await staffSigninStands({ staffUserId: bo.id, authUserId: had.authUserId, signedOutSeen: 0, passkeyId: "k", counter: 1 }, "s", null)).toBe(false);
    const first = tokenIn(mail.outbox[0]);
    const key = await seedStaffPasskey(bo.id);
    expect(await reset(bo.id)).toMatchObject({ ok: true });
    expect(await staffLinkVerdict(hashStaffLink(first))).toMatchObject({ ok: false, reason: "unknown" });
    expect((await staffPasskeySignin(key)).body).toEqual({ ok: false, error: "rejected" });
  });

  it("ends a change on Your account and a password reset that had got past their first look", async () => {
    const bo = await seedStaff({ email: "bo@example.org", name: "Bo" }), next = "eight copper kettles uphill";
    const had = await seedStaffPassword(bo.id);
    await db.insert(staffAuthSession).values({ id: "s", token: "t", userId: had.authUserId, expiresAt: new Date(Date.now() + 60_000), provedAt: new Date() });
    breach.during = () => reset(bo.id);
    expect(await changeMyPassword({ staffUserId: bo.id, sessionId: "s", email: "bo@example.org", ip: null }, next, next)).toMatchObject({ ok: false });
    expect(await person(bo.id)).toMatchObject({ authUserId: null });
    await seedStaffPassword(bo.id);
    const token = await seedStaffLink(bo.id, { purpose: "reset" });
    breach.during = () => reset(bo.id);
    expect(await resetStaffPassword(token, next, next, { ip: null })).toMatchObject({ ok: false });
    expect(await person(bo.id)).toMatchObject({ authUserId: null, status: "invited" });
    expect(await audits("staff.signin.reset")).toHaveLength(2);
    expect(await audits("staff.signin.password_change", "staff.signin.password_reset")).toEqual([]);
  });
});

describe("the row, and what other Admins see", () => {
  it("says a sign-in was reset only while that is how they stand: not once they set up again, nor after portal sign-in was off", async () => {
    const bo = await seedStaff({ email: "bo@example.org", name: "Bo" }); await seedStaffPasskey(bo.id);
    mail.fails = true;
    await reset(bo.id);
    const says = async () => (await staffSignins()).get(bo.id)!.wasReset;
    expect(await says()).toBe(true);
    const wrote = (action: string, targetId: string) => db.insert(auditLog).values({ door: "staff", action, targetType: "x", targetId });
    await wrote("staff.portal_signin.off", "staff.portal_signin");
    expect(await says()).toBe(false);
    await wrote("staff.signin.reset", bo.id);
    expect(await says()).toBe(true);
    await wrote("staff.signin.set_up", bo.id);
    expect(await says()).toBe(false);
  });

  it("offers the reset for anyone else with a sign-in while portal sign-in is on, and asks for a second Admin when there is one", async () => {
    const bo = await seedStaff({ email: "bo@example.org", name: "Bo" }); await seedStaffPasskey(bo.id);
    await seedStaff({ email: "new@example.org", name: "Newby", status: "invited" });
    const on = await renderPage(StaffSettings as Page);
    expect(on).toContain("Reset sign-in<span class=\"visually-hidden\">: Bo</span>");
    for (const other of ["ann", "Newby"]) expect(on).not.toContain(`Reset sign-in<span class="visually-hidden">: ${other}</span>`);
    expect(on).toContain("Add a second Admin, so one of you can always let the other back in.");
    await admin("bea");
    expect(await renderPage(StaffSettings as Page)).not.toContain("Add a second Admin");
    await storePortalSignin(false);
    const off = await renderPage(StaffSettings as Page);
    for (const words of ["Reset sign-in", "Add a second Admin", "passkey"]) expect(off).not.toContain(words);
  });

  it("tells the other Admins for a week who reset whose, never why, and not the one who did it or anyone else", async () => {
    const bo = await seedStaff({ email: "bo@example.org", name: "Bo" }); await seedStaffPasskey(bo.id);
    await reset(bo.id);
    expect(await renderPage(StaffHome as Page)).not.toContain("Staff sign-ins reset");
    asStaff(await admin("bea"));
    const html = await renderPage(StaffHome as Page);
    expect(html.replaceAll("&#x27;", "'").replaceAll("<!-- -->", "")).toContain("ann reset Bo's sign-in");
    expect(html).toContain("action=staff.signin.reset");
    expect(html).not.toContain(WHY);
    asStaff(await seedStaff({ email: "helper@example.org" }));
    expect(await renderPage(StaffHome as Page)).not.toContain("Staff sign-ins reset");
    expect(await recentStaffResets(bo.id, new Date(Date.now() + 8 * 86_400_000))).toEqual({ resets: [], more: false });
  });
});
