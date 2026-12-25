import { beforeEach, describe, expect, it, vi } from "vitest";

type Msg = { to: string; subject: string; text: string; html: string };
const mail = vi.hoisted(() => ({ outbox: [] as { to: string; subject: string; text: string; html: string }[], fails: false }));
vi.mock("@/lib/mail/senders", () => ({ SMTP_PASSWORD_AAD: "mail:smtp-password",
  buildSender: async () => async (m: Msg) => { if (mail.fails) throw new Error("the mail server said no"); mail.outbox.push(m); } }));
// This release may turn it on; a test may stand in for one that may not.
const release = vi.hoisted(() => ({ ready: true }));
vi.mock("@/lib/staff/signin/release", () => ({ get PORTAL_SIGNIN_READY() { return release.ready; } }));

import { asStaff, pageOutcome, renderPage, type Page } from "../helpers/signed-in";
import { eq, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { auditLog, authProvider, healthReader, setting, staffAuthAccount, staffAuthenticator, staffAuthPasskey, staffBackupCode, staffAuthSession, staffAuthUser, staffSigninToken, staffUser } from "@/lib/db/schema";
import { removeProvider } from "@/lib/auth/providers";
import { hashStaffLink } from "@/lib/staff/signin/links";
import { portalSigninOn } from "@/lib/staff/signin/state";
import { setStaffRoles, setStaffStatus } from "@/lib/staff/roles";
import { emailSetupLinkAction, inviteStaffAction } from "@/app/staff/(app)/settings/staff/actions";
import { turnOffPortalSigninAction, turnOnPortalSigninAction } from "@/app/staff/(app)/settings/sign-in/actions";
import SignInSettings from "@/app/staff/(app)/settings/sign-in/page";
import IntegrationsPage from "@/app/staff/(app)/settings/integrations/page";
import StaffSettings from "@/app/staff/(app)/settings/staff/page";
import StaffSignIn from "@/app/staff/sign-in/page";
import { RATE_LIMITS } from "@/lib/parents/rate-limit";
import { resetDb, seedProvider, seedStaff, seedWorkingMail, untilALockIsAwaited } from "../helpers/db";
import { staffPasskeyCounts } from "@/lib/staff/signin/old-passkeys";
import { staffSignins } from "@/lib/staff/signin/list";
import { addStaffPasskey, seedStaffLink, seedStaffPasskey, seedStaffPassword, storePortalSignin } from "../helpers/staff-door";

/**
 * Staff portal sign-in for the Admins who run it (slice 1, issue #312): the switch, which only an Admin's press turns on and
 * which can't lock every Admin out; the same for removing Microsoft or Google; the set-up link an Admin emails; and the
 * settings screens. The sign-in itself is tests/integration/staff-passkey.test.ts.
 */
const T = "11111111-1111-4111-8111-111111111111", C = "22222222-2222-4222-8222-222222222222", G = "1-a.apps.googleusercontent.com";
const OLD = "https://old.example";
const LOCKED_OUT = /^No Admin could sign in after this\./;
const audits = async (...actions: string[]) => (await db.select().from(auditLog).orderBy(auditLog.id)).filter((r) => actions.includes(r.action));
/** An Admin who has signed in with this outside account. */
async function outsideAdmin(name: string, providerId: "microsoft" | "google", status: "active" | "disabled" = "active") {
  const s = await seedStaff({ email: `${name}@example.org`, name, admin: true, status });
  await db.insert(staffAuthUser).values({ id: `u-${name}`, name, email: s.email, emailVerified: true });
  await db.insert(staffAuthAccount).values({ id: `a-${name}`, accountId: name, providerId, userId: `u-${name}` });
  await db.update(staffUser).set({ authUserId: `u-${name}` }).where(eq(staffUser.id, s.id));
  return s;
}
const form = (o: Record<string, string>) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.set(k, v); return f; };
const actor = { door: "system" as const, id: null, label: "test" };

beforeEach(async () => { await resetDb(); mail.outbox.length = 0; mail.fails = false; release.ready = true; });

describe("turning portal sign-in on", () => {
  it("is off after an update: Staff sign in is as it was, Integrations doesn't list it, and only the card offers to turn it on", async () => {
    await seedProvider("staff-google", { clientId: G });
    asStaff(await seedStaff({ email: "admin@example.org", admin: true }));
    expect(await portalSigninOn()).toBe(false);
    expect(await db.select().from(setting).where(eq(setting.key, "staff.portal_signin"))).toEqual([]);
    const door = await renderPage(StaffSignIn as Page);
    expect(door).toContain("Google");
    expect(door).not.toMatch(/passkey|password/i);
    expect(await renderPage(IntegrationsPage as Page)).not.toContain("Portal sign-in");
    const card = await renderPage(SignInSettings as Page);
    expect(card).toContain("Turn on portal sign-in");
    expect(card).toContain("Staff can use a passkey, or a password and an authenticator app.");
    expect(card).toContain("Off");
    expect(await audits("staff.portal_signin.on")).toEqual([]);
  });

  it("isn't offered, and is refused, with nothing written, in a release that isn't ready", async () => {
    release.ready = false;
    asStaff(await seedStaff({ email: "admin@example.org", admin: true }));
    expect(await portalSigninOn()).toBe(false);
    expect(await renderPage(SignInSettings as Page)).not.toContain("Portal sign-in");
    expect(await turnOnPortalSigninAction()).toEqual({ ok: false, errors: ["Portal sign-in can't be turned on in this version."] });
    expect(await portalSigninOn()).toBe(false);
    expect(await audits("staff.portal_signin.on")).toEqual([]);
  });

  it("turns on once, by an Admin's press, audited, and Integrations then lists it", async () => {
    const admin = await seedStaff({ email: "admin@example.org", admin: true });
    asStaff(admin);
    expect(await renderPage(SignInSettings as Page)).toContain("Turn on portal sign-in");
    expect(await turnOnPortalSigninAction()).toMatchObject({ ok: true });
    expect(await turnOnPortalSigninAction()).toMatchObject({ ok: true });
    expect(await portalSigninOn()).toBe(true);
    expect((await audits("staff.portal_signin.on")).map((r) => [r.actorId, r.permission, r.before, r.after])).toEqual([[admin.id, "Settings.SignIn.ReadWrite", { on: false }, { on: true }]]);
    expect(await renderPage(IntegrationsPage as Page)).toContain("Portal sign-in");
  });

  it("is an Admin's alone: someone else is refused both ways", async () => {
    asStaff(await seedStaff({ email: "helper@example.org" }));
    await expect(turnOnPortalSigninAction()).rejects.toThrow();
    await expect(turnOffPortalSigninAction()).rejects.toThrow();
    expect(await portalSigninOn()).toBe(false);
  });
});

describe("turning it off", () => {
  beforeEach(async () => { await storePortalSignin(true); });

  it("removes what its people set up and every link, in one audited write, and leaves the others alone", async () => {
    await seedProvider("staff-google", { clientId: G });
    const admin = await outsideAdmin("gail", "google");
    const pat = await seedStaff({ email: "pat@example.org" }), quinn = await seedStaff({ email: "quinn@example.org", status: "invited" });
    const una = await seedStaff({ email: "una@example.org" });
    await seedStaffPassword(una.id);
    const key = await seedStaffPasskey(pat.id);
    await db.insert(staffAuthSession).values({ id: "s", token: "t", userId: key.authUserId, expiresAt: new Date(Date.now() + 60_000) });
    await seedStaffLink(quinn.id);
    await db.insert(healthReader).values([pat, admin].map((s) => ({ staffUserId: s.id, addedBy: admin.id })));
    asStaff(admin);
    expect(await turnOffPortalSigninAction()).toEqual({ ok: true, message: "Portal sign-in is off." });
    expect(await portalSigninOn()).toBe(false);
    for (const t of [staffAuthPasskey, staffAuthSession, staffSigninToken, staffAuthenticator, staffBackupCode]) expect(await db.select().from(t)).toEqual([]);
    expect((await db.select().from(staffAuthUser)).map((u) => u.id)).toEqual(["u-gail"]);
    expect((await db.select().from(staffUser).where(eq(staffUser.id, pat.id)))[0]).toMatchObject({ authUserId: null, status: "invited" });
    expect((await db.select().from(staffUser).where(eq(staffUser.id, una.id)))[0]).toMatchObject({ authUserId: null, status: "invited" });
    expect((await db.select().from(staffAuthAccount)).map((a) => a.providerId)).toEqual(["google"]);
    // No longer active staff, so no longer a reader of students' health details either.
    expect((await db.select().from(healthReader)).map((r) => r.staffUserId)).toEqual([admin.id]);
    expect((await audits("health.reader.remove")).map((r) => r.targetId)).toEqual([pat.id]);
    expect((await audits("staff.portal_signin.off")).map((r) => [r.before, r.after])).toEqual([[{ on: true, people: expect.toSatisfy((p: string[]) => [...p].sort().join() === [pat.id, una.id].sort().join()) }, { on: false, linksRemoved: 1 }]]);
  });

  it("holds its people in id order, as a save of who can read health details does, so the two never wait in a ring", async () => {
    await seedProvider("staff-google", { clientId: G });
    const admin = await outsideAdmin("gail", "google");
    const [low, high] = ["00000000-0000-4000-8000-000000000001", "ffffffff-ffff-4fff-8fff-ffffffffffff"];
    // The higher id is stored first, so an unordered read would hold it first.
    for (const [email, id] of [["high@example.org", high], ["low@example.org", low]] as const) {
      await db.update(staffUser).set({ id }).where(eq(staffUser.id, (await seedStaff({ email })).id));
      await seedStaffPasskey(id);
    }
    asStaff(admin);
    let off: ReturnType<typeof turnOffPortalSigninAction> | undefined;
    await db.transaction(async (tx) => {
      await tx.select().from(staffUser).where(eq(staffUser.id, low)).for("share");
      off = turnOffPortalSigninAction();
      await untilALockIsAwaited();
      expect(await tx.select({ id: staffUser.id }).from(staffUser).where(eq(staffUser.id, high)).for("share", { skipLocked: true })).toEqual([{ id: high }]);
    });
    expect(await off).toMatchObject({ ok: true });
  });

  it("is refused when no active Admin has signed in with an outside account that works, and changes nothing", async () => {
    const pat = await seedStaff({ email: "pat@example.org", admin: true });
    await seedStaffPasskey(pat.id);
    asStaff(pat);
    const refused = async () => { expect(await turnOffPortalSigninAction()).toEqual({ ok: false, errors: [expect.stringMatching(LOCKED_OUT)] }); expect(await portalSigninOn()).toBe(true); };
    await refused(); // no outside account set up at all
    await seedProvider("staff-google", { clientId: G });
    await refused(); // set up, but nobody has used it
    await outsideAdmin("off", "google", "disabled");
    await refused(); // the one who has is turned off
    await outsideAdmin("mia", "microsoft");
    await refused(); // hers is Microsoft, which isn't set up
    await seedStaff({ email: "new@example.org", admin: true });
    await refused(); // added, never signed in
    expect(await db.select().from(staffAuthPasskey)).toHaveLength(1);
    expect((await audits("staff.portal_signin.off_refused")).map((r) => r.after)).toEqual(Array(5).fill({ reason: "no_admin_could_sign_in" }));
    await outsideAdmin("gail", "google");
    expect(await turnOffPortalSigninAction()).toMatchObject({ ok: true });
  });
});

describe("removing Microsoft or Google", () => {
  const remove = (key: "staff-microsoft" | "staff-google") => removeProvider(key, { actor, ip: null });

  it("is refused when the Admins left couldn't sign in with what remains", async () => {
    await seedProvider("staff-microsoft", { tenantId: T, clientId: C });
    await seedProvider("staff-google", { clientId: G });
    await outsideAdmin("mia", "microsoft");
    expect(await remove("staff-microsoft")).toEqual({ ok: false, errors: [expect.stringMatching(LOCKED_OUT)] });
    expect(await db.select().from(authProvider)).toHaveLength(2);
    expect((await audits("setup.provider.remove.refused")).map((r) => r.after)).toEqual([{ reason: "no_admin_could_sign_in" }]);
    expect(await remove("staff-google")).toEqual({ ok: true });
  });

  it("counts an Admin's passkey while portal sign-in is on, and only one made at the portal's address", async () => {
    await seedProvider("staff-google", { clientId: G });
    await outsideAdmin("gail", "google");
    const pat = await seedStaff({ email: "pat@example.org", admin: true });
    const key = await seedStaffPasskey(pat.id, { origin: "https://old.example" });
    expect(await remove("staff-google")).toEqual({ ok: false, errors: ["This would leave no way for staff to sign in."] });
    await storePortalSignin(true);
    expect(await remove("staff-google")).toEqual({ ok: false, errors: [expect.stringMatching(LOCKED_OUT)] });
    await db.delete(staffAuthUser).where(eq(staffAuthUser.id, key.authUserId));
    await seedStaffPasskey(pat.id);
    expect(await remove("staff-google")).toEqual({ ok: true });
  });

  it("counts an Admin's password only with an app the portal can open", async () => {
    await seedProvider("staff-google", { clientId: G });
    await outsideAdmin("gail", "google");
    const pat = await seedStaff({ email: "pat@example.org", admin: true });
    const { appId } = await seedStaffPassword(pat.id);
    await storePortalSignin(true);
    const [app] = await db.select().from(staffAuthenticator);
    await db.update(staffAuthenticator).set({ secretKeyId: "deadbeef" });
    expect(await remove("staff-google")).toEqual({ ok: false, errors: [expect.stringMatching(LOCKED_OUT)] });
    await db.delete(staffAuthenticator);
    expect(await remove("staff-google")).toEqual({ ok: false, errors: [expect.stringMatching(LOCKED_OUT)] });
    await db.insert(staffAuthenticator).values({ ...app!, id: appId });
    expect(await remove("staff-google")).toEqual({ ok: true });
  });

  it("the last two ways, removed at the same moment, don't both go", async () => {
    await storePortalSignin(true);
    await seedProvider("staff-google", { clientId: G });
    const gail = await outsideAdmin("gail", "google");
    await seedStaffPasskey((await seedStaff({ email: "pat@example.org", admin: true })).id);
    asStaff(gail);
    const said = await Promise.all([remove("staff-google"), turnOffPortalSigninAction()]);
    expect(said.filter((r) => r.ok)).toHaveLength(1);
  });
});

describe("changing who is an Admin while portal sign-in is on", () => {
  it("never takes the last Admin who could get in, by role or by turning them off, and lets anyone else go", async () => {
    await storePortalSignin(true);
    await seedProvider("staff-google", { clientId: G });
    const gail = await outsideAdmin("gail", "google"), pat = await seedStaff({ email: "pat@example.org", admin: true });
    await seedStaffPasskey(pat.id);
    const opts = { actor: { door: "staff" as const, id: gail.id, label: "gail" }, ip: null };
    expect(await removeProvider("staff-google", { actor, ip: null })).toEqual({ ok: true });
    // Gail's session goes on for hours, but Pat is now the only Admin who could sign in.
    const refused = { ok: false, error: expect.stringMatching(/^No other Admin could sign in after this\./) };
    expect(await setStaffStatus(pat.id, "disabled", opts.actor, null)).toEqual(refused);
    expect(await setStaffRoles(pat.id, [], { ...opts, actorStaffUserId: gail.id })).toEqual(refused);
    expect((await audits("staff.status.refused", "role.unassign.refused")).map((r) => r.after)).toEqual(Array(2).fill({ reason: "no_admin_could_sign_in" }));
    expect(await setStaffRoles(gail.id, [], { ...opts, actorStaffUserId: gail.id })).toEqual({ ok: true });
  });

  it("after it is turned off, an Admin who used it doesn't count until they sign in again", async () => {
    await storePortalSignin(true);
    await seedProvider("staff-google", { clientId: G });
    const gail = await outsideAdmin("gail", "google"), pat = await seedStaff({ email: "pat@example.org", admin: true });
    await seedStaffPasskey(pat.id);
    asStaff(gail);
    expect(await turnOffPortalSigninAction()).toMatchObject({ ok: true });
    expect(await setStaffRoles(gail.id, [], { actor: { door: "staff", id: gail.id, label: "gail" }, actorStaffUserId: gail.id, ip: null })).toMatchObject({ ok: false });
  });
});

describe("the set-up link an Admin emails", () => {
  let admin: Awaited<ReturnType<typeof seedStaff>>, pat: typeof admin;
  beforeEach(async () => {
    await storePortalSignin(true); await seedWorkingMail();
    admin = await seedStaff({ email: "admin@example.org", admin: true }); pat = await seedStaff({ email: "pat@example.org", name: "Pat", status: "invited" });
    asStaff(admin);
  });
  const tokenIn = (m: Msg) => /\/staff\/sign-in\/set-up\/([A-Za-z0-9_-]{43})/.exec(m.text)![1]!;

  it("is mailed once, stored hashed, for 3 days, and audited without the link; a new one ends the last", async () => {
    expect(await emailSetupLinkAction(pat.id)).toMatchObject({ ok: true });
    expect(await emailSetupLinkAction(pat.id)).toMatchObject({ ok: true });
    expect(mail.outbox.map((m) => [m.to, m.subject])).toEqual(Array(2).fill(["pat@example.org", expect.any(String)]));
    const [first, second] = mail.outbox.map(tokenIn);
    const rows = await db.select().from(staffSigninToken);
    expect(rows.map((r) => r.tokenHash)).toEqual([hashStaffLink(second!)]);
    expect(rows[0]!.expiresAt.getTime() - rows[0]!.createdAt.getTime()).toBe(3 * 86_400_000);
    expect((await audits("staff.signin_link.send")).map((r) => [r.actorId, r.targetId, r.after])).toEqual([0, 1].map((replaced) => [admin.id, pat.id, { expiresAt: expect.any(String), replaced }]));
    const everything = JSON.stringify([await db.select().from(auditLog), rows], (_, v: unknown) => (typeof v === "bigint" ? String(v) : v));
    for (const t of [first!, second!]) expect(everything).not.toContain(t);
  });

  it("a mail that fails leaves the link they have working, and says so", async () => {
    const token = await seedStaffLink(pat.id);
    mail.fails = true;
    expect(await emailSetupLinkAction(pat.id)).toMatchObject({ ok: false });
    expect((await db.select().from(staffSigninToken)).map((r) => r.tokenHash)).toEqual([hashStaffLink(token)]);
    expect((await audits("staff.signin_link.refused")).map((r) => r.after)).toEqual([{ reason: "mail_failed" }]);
  });

  it("goes to nobody who has a sign-in, is turned off or isn't on the list, nor while it is off, nor from someone who isn't an Admin", async () => {
    const has = await seedStaff({ email: "has@example.org" }), off = await seedStaff({ email: "off@example.org", status: "disabled" });
    await seedStaffPasskey(has.id);
    const reasons = ["has_sign_in", "turned_off", "gone", "portal_signin_off"];
    for (const id of [has.id, off.id, "00000000-0000-4000-8000-000000000000"]) expect(await emailSetupLinkAction(id)).toMatchObject({ ok: false });
    await storePortalSignin(false);
    expect(await emailSetupLinkAction(pat.id)).toMatchObject({ ok: false });
    for (const bad of [undefined, 5, "x", {}]) expect(await emailSetupLinkAction(bad)).toMatchObject({ ok: false });
    expect((await audits("staff.signin_link.refused")).map((r) => (r.after as { reason: string }).reason)).toEqual(reasons);
    await storePortalSignin(true);
    asStaff(await seedStaff({ email: "helper@example.org" }));
    await expect(emailSetupLinkAction(pat.id)).rejects.toThrow();
    expect(mail.outbox).toEqual([]);
  });

  it("stops at five an hour for one person", async () => {
    for (let i = 0; i < RATE_LIMITS.staff_link_person.max; i++) expect(await emailSetupLinkAction(pat.id)).toMatchObject({ ok: true });
    for (let i = 0; i < 2; i++) expect(await emailSetupLinkAction(pat.id)).toMatchObject({ ok: false });
    expect(mail.outbox).toHaveLength(5);
    expect(await audits("staff.signin_link.refused")).toHaveLength(1);
  });

  it("adding someone emails it when that is how they'll sign in, and asks only a club with both kinds", async () => {
    expect(await inviteStaffAction(form({ name: "Quinn", email: "quinn@example.org" }))).toMatchObject({ ok: true, message: expect.stringContaining("quinn@example.org") });
    expect(mail.outbox.map((m) => m.to)).toEqual(["quinn@example.org"]);
    await seedProvider("staff-google", { clientId: G });
    expect(await inviteStaffAction(form({ name: "Rae", email: "rae@example.org" }))).toMatchObject({ ok: false });
    expect(await inviteStaffAction(form({ name: "Rae", email: "rae@example.org", way: "outside" }))).toEqual({ ok: true, id: expect.any(String), message: "Added. They can sign in now." });
    expect(await inviteStaffAction(form({ name: "Sol", email: "sol@example.org", way: "portal" }))).toMatchObject({ ok: true });
    expect(mail.outbox.map((m) => m.to)).toEqual(["quinn@example.org", "sol@example.org"]);
    await db.execute(sql`DELETE FROM setting WHERE key IN ('mail', 'mail.status')`);
    expect(await inviteStaffAction(form({ name: "Tam", email: "tam@example.org", way: "portal" }))).toMatchObject({ ok: false });
    expect(await db.select().from(staffUser).where(eq(staffUser.email, "tam@example.org"))).toEqual([]);
  });
});

describe("the screens", () => {
  it("while it is off, the staff pages say nothing of it", async () => {
    await seedProvider("staff-google", { clientId: G });
    await seedStaff({ email: "pat@example.org", name: "Pat", status: "invited" });
    asStaff(await outsideAdmin("gail", "google"));
    const staff = await renderPage(StaffSettings as Page);
    expect(staff).toContain("They sign in with their Microsoft or Google account using this email.");
    for (const words of ["passkey", "set-up link", "How will they sign in?"]) expect(staff).not.toContain(words);
    const door = await pageOutcome(StaffSignIn as Page);
    expect("html" in door && door.html).toContain("Sign in with the account the boosters added you with.");
    expect("html" in door && door.html).not.toContain("passkey");
  });

  it("while it is on, each person's line says how they stand, and the sign-in page has the passkey button", async () => {
    await storePortalSignin(true);
    await seedProvider("staff-google", { clientId: G });
    await seedStaffPasskey((await seedStaff({ email: "pat@example.org", name: "Pat" })).id);
    await seedStaffPassword((await seedStaff({ email: "una@example.org", name: "Una" })).id);
    await seedStaffLink((await seedStaff({ email: "quinn@example.org", name: "Quinn", status: "invited" })).id);
    await seedStaff({ email: "rae@example.org", name: "Rae", status: "invited" });
    asStaff(await outsideAdmin("gail", "google"));
    const staff = (await renderPage(StaffSettings as Page)).replaceAll("&#x27;", "'");
    expect(staff).toContain("Can sign in. Signs in with a passkey.");
    expect(staff).toContain("Can sign in. Signs in with a password and an authenticator app.");
    expect(staff).toContain("With a passkey or a password");
    expect(staff).toContain("Hasn't set up yet. Link emailed ");
    expect(staff).toContain("Email a new link<span");
    expect(staff).toContain("Email a set-up link<span");
    expect(staff).toContain("How will they sign in?");
    // The choice it opens on, in the words of what this club has.
    expect(staff).toContain("They sign in with their Google account using this email.");
    const settings = await renderPage(SignInSettings as Page);
    expect(settings).toContain("On. 2 people sign in this way.");
    expect(settings).toContain("Turn off portal sign-in");
    expect(settings).not.toContain("before turning this off");
    const door = await pageOutcome(StaffSignIn as Page);
    expect("html" in door && door.html).toContain("Sign in with a passkey");
    expect("html" in door && door.html).toContain('autoComplete="current-password"');
  });

  it("a row whose passkeys were all made at another address says so, and the rows that can't sign in are the ones Health counts", async () => {
    await storePortalSignin(true);
    const person = async (name: string) => (await seedStaff({ email: `${name.toLowerCase()}@example.org`, name })).id;
    const pat = await person("Pat"), una = await person("Una"), vic = await person("Vic"), wes = await person("Wes"), off = await person("Off");
    await seedStaffPasskey(pat, { origin: OLD });
    const both = await seedStaffPasskey(vic, { origin: OLD });
    await addStaffPasskey(both.authUserId);
    // One with a password too, and one whose app this server can't open.
    await addStaffPasskey((await seedStaffPassword(una)).authUserId, OLD);
    const lost = await seedStaffPassword(wes);
    await addStaffPasskey(lost.authUserId, OLD); await addStaffPasskey(lost.authUserId, OLD);
    await db.update(staffAuthenticator).set({ secretKeyId: "deadbeef" }).where(eq(staffAuthenticator.id, lost.appId));
    await seedStaffPasskey(off, { origin: OLD });
    await db.update(staffUser).set({ status: "disabled" }).where(eq(staffUser.id, off));
    asStaff(await seedStaff({ email: "admin@example.org", name: "Ada", admin: true }));
    const page = (await renderPage(StaffSettings as Page)).replaceAll("&#x27;", "'").replaceAll("<!-- -->", "");
    const row = (name: string) => page.split('<li class="staff-person">').find((r) => r.includes(`<b>${name}</b>`))!;
    for (const name of ["Pat", "Wes"]) expect(row(name)).toMatch(/status-icon.*Can't sign in now</);
    expect(row("Pat")).toContain("Their passkey was made at another web address, so it doesn't work.");
    expect(row("Una")).toContain("Can sign in. Signs in with a password and an authenticator app. Their passkey was made at another web address and doesn't work now.");
    expect(row("Vic")).toContain("Can sign in. Signs in with a passkey.");
    expect(row("Vic")).not.toContain("another web address");
    expect(row("Wes")).toContain("Their passkeys were made at another web address, and this server can't read their authenticator app. If they have a backup code left, it still works.");
    for (const name of ["Pat", "Una", "Wes"]) expect(row(name)).not.toContain("Signs in with a passkey");
    expect(row("Off")).toContain("Sign-in turned off");
    expect(row("Off")).not.toContain("another web address");
    expect((await staffSignins()).get(off)).toMatchObject({ oldPasskeys: 0, lockedOut: false });
    expect(await staffPasskeyCounts()).toEqual({ passkeys: 5, people: 4, lockedOut: page.split("Can't sign in now").length - 1, onlyHere: 1 });
  });

  it("with no Microsoft or Google set up, the card says what comes before turning it off, with no button that would be refused", async () => {
    await storePortalSignin(true);
    const pat = await seedStaff({ email: "pat@example.org", name: "Pat", admin: true });
    await seedStaffPasskey(pat.id);
    asStaff(pat);
    const settings = await renderPage(SignInSettings as Page);
    expect(settings).toContain("Set up Microsoft or Google before turning this off.");
    expect(settings).not.toContain("Turn off portal sign-in");
  });
});
