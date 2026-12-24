import { describe, it, expect, vi, beforeAll, afterAll, afterEach, beforeEach } from "vitest";
import { asStaff, pageOutcome, renderPage } from "../helpers/signed-in";

// QuickBooks is the stub: nothing here can reach Intuit.
const stubBase = vi.hoisted(() => ({ url: "" }));
vi.mock("@/plugins/quickbooks/connection/endpoints", async (original) => {
  const m = await original<typeof import("@/plugins/quickbooks/connection/endpoints")>();
  return { ...m, qboEndpoints: () => ({ authorize: `${stubBase.url}/authorize`, token: `${stubBase.url}/token`, revoke: `${stubBase.url}/revoke`,
    api: { sandbox: stubBase.url, production: stubBase.url } }) };
});

import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { auditLog, buyout, emailTemplateVersion, family, jobRun, parentAuthPasskey, qboConnection, qboCustomerType, qboRelay, role, roleAssignment, roleRule, setting, staffAuthenticator, staffAuthPasskey, staffAuthUser, staffUser, writeQueue } from "@/lib/db/schema";
import HealthPage from "@/app/staff/(app)/settings/health/page";
import QuickBooksSettingsPage from "@/app/staff/(app)/settings/quickbooks/page";
import QuickBooksSetupPage from "@/app/staff/(app)/settings/quickbooks/setup/page";
import { writeAudit } from "@/lib/audit/log";
import { QUICKBOOKS_USE, QUICKBOOKS_USE_TEXT, QUICKBOOKS_WRITE_ACTION } from "@/plugins/quickbooks/connection/what-it-does";
import { GET as liveness } from "@/app/api/health/route";
import { healthReport, BACKUP_OLD_MS, MONEY_OLD_MS, SIGNIN_ADDRESS_LOOKBACK_MS, SWEEP_FAILED, WORKER_LATE_MS, type HealthLine } from "@/lib/health/report";
import { env } from "@/env";
import { defaultTemplate, emailByKey } from "@/lib/email-templates/catalog";
import { BACKUP_KEY } from "@/lib/health/backup";
import { BUILD_VERSION } from "@/lib/health/version";
import { runDueJobs, WAKE_KEY } from "@/lib/jobs/runner";
import { CLEANUP_JOB } from "@/lib/jobs/cleanup";
import { BUYOUT_CHECK_MARK, CHALLENGE_SWEEP_MARK, markJob, readMark, REMINDERS_MARK, WELCOME_MARK } from "@/lib/jobs/marks";
import { BUYOUT_CHECK_LATE_MS } from "@/plugins/quickbooks/buyouts/check-line";
import { getMailStatus, patchMailStatus } from "@/lib/mail/settings";
import { ADMIN_ONLY } from "@/lib/permissions/registry";
import { noteApiOk } from "@/plugins/documenso/settings";
import { MONEY_JOB } from "@/plugins/quickbooks/money/run-keys";
import { DUE_REMINDERS_KEY } from "@/lib/seasons/due-reminders";
import { BREACH_MARK, markBreachCheck, readBreachMark } from "@/lib/parents/breach-mark";
import { readRelayMark, RELAY_MARK } from "@/plugins/quickbooks/connection/relay";
import { removeOldAddressPasskeys } from "@/lib/parents/signin-reset";
import SetupPage from "@/app/setup/page";
import { updateSetupState } from "@/lib/setup/state";
import { addStaffPasskey, seedStaffPasskey, seedStaffPassword, storePortalSignin } from "../helpers/staff-door";
import { seedPasskey } from "../helpers/passkey";
import { seedAuthenticator } from "../helpers/authenticator";
import { HEALTH_MARK } from "@/lib/student-health/job";
import { healthSwitchedOn } from "../helpers/student-health";
import { resetDb, seedGuardianInFamily, seedParent, seedStaff, seedWorkingMail, untilALockIsAwaited } from "../helpers/db";
import { connectForms } from "../helpers/forms";
import { seedBuyout, seedBuyoutRequirement } from "../helpers/buyouts";
import { seedParentSettings, SIGNINS_ON } from "../helpers/roster-cache";
import { startQboStub, seedConnected, fznCompany, type QboStub } from "../helpers/qbo-stub";

let stub: QboStub;
beforeAll(async () => { stub = await startQboStub(); stubBase.url = stub.base; });
afterAll(() => stub.close());

const NOW = new Date();
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();
const put = (key: string, value: unknown) => db.insert(setting).values({ key, value }).onConflictDoUpdate({ target: setting.key, set: { value } });
const line = (lines: HealthLine[], key: HealthLine["key"]) => lines.find((l) => l.key === key)!;
const at = (l: HealthLine, label: string) => l.times.find((t) => t.label === label)?.at;
async function admin() { const s = await seedStaff({ email: "admin@club.org", name: "Ada Admin", admin: true }); asStaff(s); return s; }

describe("the health page", () => {
  beforeEach(async () => { await resetDb(); stub.reset(); Object.assign(stub, fznCompany()); });

  it("is Admin only: the widest custom role is refused, and a visitor is sent to sign in", async () => {
    expect(ADMIN_ONLY).toContain("Admin.Health.Read");
    expect(await pageOutcome(HealthPage)).toEqual({ redirect: "/staff/sign-in" });
    const s = await seedStaff({ email: "wide@club.org" });
    const [r] = await db.insert(role).values({ key: "everything", name: "Everything" }).returning();
    await db.insert(roleRule).values([{ roleId: r!.id, kind: "include", pattern: "*" }, { roleId: r!.id, kind: "include", pattern: "Admin.*" }, { roleId: r!.id, kind: "include", pattern: "Admin.Health.Read" }]);
    await db.insert(roleAssignment).values({ roleId: r!.id, staffUserId: s.id });
    asStaff(s);
    expect(await pageOutcome(HealthPage)).toEqual({ redirect: "/refused" });
    expect((await db.select().from(auditLog)).filter((a) => a.action === "access.refused")).toMatchObject([{ actorId: s.id, permission: "Admin.Health.Read" }]);
  });

  it("on a portal that was just installed, says in plain words what isn't set up yet", async () => {
    await admin();
    const lines = await healthReport(NOW);
    expect(lines.map((l) => l.key)).toEqual(["database", "worker", "cleanup", "quickbooks", "money", "buyout_check", "quickbooks_calls", "mail", "volunteer_reminders", "volunteer_waitlist", "parents", "breach_check", "due_reminders", "push", "backup", "backup_agent", "version"]);
    expect(line(lines, "database")).toMatchObject({ state: "ok", word: "Working" });
    expect(line(lines, "worker")).toMatchObject({ state: "attention", times: [{ label: "Last woke", at: null }] });
    expect(line(lines, "worker").says).toMatch(/has never checked in/);
    expect(line(lines, "cleanup")).toMatchObject({ state: "off", word: "Not yet run" });
    expect(line(lines, "quickbooks")).toMatchObject({ state: "off", word: "Not set up" });
    expect(line(lines, "money")).toMatchObject({ state: "off", word: "Not running" });
    expect(line(lines, "mail")).toMatchObject({ state: "attention", word: "Not set up" });
    expect(line(lines, "parents")).toMatchObject({ state: "off", word: "Off" });
    expect(line(lines, "breach_check")).toMatchObject({ state: "off", word: "Not used yet", times: [{ label: "Last answered", at: null }, { label: "Last failed", at: null }] });
    expect(line(lines, "due_reminders")).toMatchObject({ state: "off", word: "Off", fix: { href: "/staff/settings/parents" } });
    // The worker hasn't woken, so the notification keys aren't made yet: not a fault of its own (tests/integration/push-health.test.ts).
    expect(line(lines, "push")).toMatchObject({ state: "off", word: "Not ready" });
    expect(line(lines, "backup")).toMatchObject({ state: "attention", word: "None recorded" });
    expect(line(lines, "backup").says).toMatch(/Back up now on Settings, Backups/);
    expect(line(lines, "backup_agent")).toMatchObject({ state: "attention", word: "Not answering", fix: { href: "/staff/settings/backups" } });
    expect(line(lines, "version").says).toBe(`Running ${BUILD_VERSION}.`);

    const html = await renderPage(HealthPage);
    expect(html).toContain("4 things need attention.");
    expect(html).toContain("The worker has never checked in.");
    expect(html).toContain("Last woke: never");
    expect(html).toContain(`Running ${BUILD_VERSION}.`);
    // The address the portal believes it has, as text. The browser adds whether it was reached there (tests/e2e/health.spec.ts).
    expect(html).toContain("This portal&#x27;s address is <code>http://localhost:3000</code>");
    expect(html).toContain("Choose it for good: passkeys work only at this address, so changing it stops every one already made.");
    for (const secret of [process.env.BETTER_AUTH_SECRET!, process.env.SETTINGS_ENCRYPTION_KEY!, "postgres://"]) expect(html).not.toContain(secret);
  });

  it("when everything works, says so, with when each part last worked", async () => {
    await admin();
    await seedConnected(stub);
    await seedWorkingMail();
    await patchMailStatus({ lastSuccessAt: ago(60_000) });
    // Welcome emails on too, which the reminders before a due date need (their line is off without them).
    await seedParentSettings({ ...SIGNINS_ON, welcome: true });
    await put(BACKUP_KEY, { at: ago(3_600_000), file: "booster-rocket-20261115T030000Z.dump", bytes: 3 * 1024 * 1024 });
    // The backup service on the server answering (tests/integration/backups-staff.test.ts has its line's other states).
    await put("backup.agent", { at: new Date().toISOString(), version: 1, freeBytes: 40 * 1024 ** 3, nextAt: null, schedule: "03:00", keep: 14, zone: "UTC" });
    // Forms set up, and Documenso answered a call (tests/integration/forms-staff.test.ts has the line's other states).
    await connectForms({ origin: "https://sign.club.example", token: "api_made_up_for_the_health_page" });
    await noteApiOk();
    // The read of every family's invoices needs a membership shape, which this company has none of: one is recorded as
    // done, and the wake's check of the buy-out invoices follows it.
    await db.insert(jobRun).values({ job: MONEY_JOB, finishedAt: new Date(), outcome: "ok", startedBy: "worker" });
    await runDueJobs(); // a wake: the clean-up, the token refresh, the roster read, the volunteer reminders and the buy-out check all run
    // A parent chose a password and the breach service answered (tests/integration/password-links.test.ts asks it for real).
    await markBreachCheck({ outcome: "not_found" });
    const lines = await healthReport();
    for (const l of lines) expect(l.state, `${l.key}: ${l.says} ${l.notes.join(" ")}`).toBe("ok");
    expect(line(lines, "worker").says).toBe("Waking every minute to run the scheduled jobs.");
    expect(Date.parse(at(line(lines, "worker"), "Last woke")!)).toBeGreaterThan(Date.now() - 60_000);
    expect(line(lines, "cleanup")).toMatchObject({ word: "Working", notes: ["Nothing to remove."] });
    expect(line(lines, "quickbooks").says).toMatch(/^Connected to .+ \(an Intuit sandbox, not the club's real books\), with the club's own Intuit app\.$/);
    expect(Date.parse(at(line(lines, "quickbooks"), "Last token refresh")!)).toBeGreaterThan(Date.now() - 60_000);
    expect(Date.parse(at(line(lines, "quickbooks"), "Last roster read")!)).toBeGreaterThan(Date.now() - 60_000);
    expect(line(lines, "mail")).toMatchObject({ word: "Working", says: "Tested and working, sending through Microsoft 365.", times: [{ label: "Last sent", at: ago(60_000) }, { label: "Last failure", at: null }] });
    expect(line(lines, "parents")).toMatchObject({ word: "On" });
    expect(line(lines, "forms")).toMatchObject({ word: "Connected", says: "Connected to Documenso at https://sign.club.example." });
    expect(line(lines, "backup")).toMatchObject({ word: "Recent", notes: ["booster-rocket-20261115T030000Z.dump, 3.0 MB"], times: [{ label: "Last backup", at: ago(3_600_000) }] });

    const html = await renderPage(HealthPage);
    expect(html).toContain("Everything that is set up is working.");
    expect(html).toContain("Last failure: never");
    // Nothing of the connection but its name: no client id, no token, no company id.
    const [conn] = await db.select().from(qboConnection);
    for (const hidden of [conn!.clientId, conn!.realmId!, conn!.accessTokenCiphertext!, conn!.refreshTokenCiphertext!]) expect(html).not.toContain(hidden);
  });

  it("says, as needing attention, how many changes the portal keeps that QuickBooks didn't take (stage 3's slice 9e), pointing at Reconciliation", async () => {
    await admin();
    await seedConnected(stub);
    // Read from that company: Health counts the roster's company's items only (stage 4's slice M7a3).
    await put("roster.source", { realmId: "9130000000000001" });
    const refused = { realmId: "9130000000000001", state: "refused" as const, sent: false, lastCode: "fault_5010", nextTryAt: null, askedByLabel: "registrar@club.org" };
    await db.insert(writeQueue).values([
      { ...refused, request: { op: "rename", role: "family", qboId: "10", syncToken: "0", name: "Rivera Household", was: "Rivera Family" }, targetQboId: "10" },
      { ...refused, request: { op: "rename", role: "student", qboId: "12", syncToken: "0", name: "Leon Rivera", was: "Leo Rivera" }, targetQboId: "12" },
    ]);
    const quickbooks = line(await healthReport(NOW), "quickbooks");
    expect(quickbooks.state).toBe("attention");
    expect(quickbooks.notes).toContain("2 changes are kept in the portal that QuickBooks didn't take: the portal keeps its own value until someone sends it again or gives it up on the Reconciliation page.");
    // One reads as one, and the note on waiting and stuck changes isn't drawn for refused ones alone.
    await db.delete(writeQueue).where(eq(writeQueue.targetQboId, "12"));
    const one = line(await healthReport(NOW), "quickbooks");
    expect(one.notes).toContain("1 change is kept in the portal that QuickBooks didn't take: the portal keeps its own value until someone sends it again or gives it up on the Reconciliation page.");
    expect(one.notes.join(" ")).not.toContain("Changes waiting for QuickBooks");
  });

  it("says how the daily read of every family's invoices stands: never run, stopped part way, too old, working", async () => {
    await seedConnected(stub);
    const money = async () => line(await healthReport(NOW), "money");
    expect(await money()).toMatchObject({ state: "off", word: "Not yet run", fix: null });
    const finished = (ms: number, outcome: "ok" | "failed", detail: string | null = null) =>
      db.insert(jobRun).values({ job: MONEY_JOB, startedAt: new Date(Date.parse(ago(ms)) - 60_000), finishedAt: new Date(ago(ms)), outcome, detail, startedBy: "worker" });
    await finished(MONEY_OLD_MS - 1000, "ok");
    expect(await money()).toMatchObject({ state: "ok", word: "Working", times: [{ label: "Last finished", at: ago(MONEY_OLD_MS - 1000) }, { label: "Last stopped", at: null }] });
    await db.delete(jobRun).where(eq(jobRun.job, MONEY_JOB));
    await finished(MONEY_OLD_MS + 1000, "ok");
    expect(await money()).toMatchObject({ state: "attention", word: "Needs attention", fix: { href: "/staff/balances" } });
    await finished(60_000, "failed", "Read 3 families of 9, then stopped: QuickBooks didn't answer. The next run carries on from there.");
    const stopped = await money();
    expect(stopped).toMatchObject({ state: "attention", word: "Needs attention", notes: ["Read 3 families of 9, then stopped: QuickBooks didn't answer. The next run carries on from there."] });
    expect(stopped.says).toMatch(/stopped part way/);
  });

  it("warns when the worker has not woken for too long: a second inside the limit is fine, a second past it is not", async () => {
    await put(WAKE_KEY, { at: ago(WORKER_LATE_MS - 1000) });
    expect(line(await healthReport(NOW), "worker")).toMatchObject({ state: "ok", word: "Working" });
    await put(WAKE_KEY, { at: ago(WORKER_LATE_MS + 1000) });
    const late = line(await healthReport(NOW), "worker");
    expect(late).toMatchObject({ state: "attention", word: "Needs attention", times: [{ label: "Last woke", at: ago(WORKER_LATE_MS + 1000) }] });
    expect(late.says).toMatch(/has stopped checking in/);
  });

  it("warns when the last backup is more than two days old, and reads a value it can't trust as no backup", async () => {
    await put(BACKUP_KEY, { at: ago(BACKUP_OLD_MS - 1000), file: "booster-rocket-x.dump", bytes: 2048 });
    expect(line(await healthReport(NOW), "backup")).toMatchObject({ state: "ok", notes: ["booster-rocket-x.dump, 2 KB"] });
    await put(BACKUP_KEY, { at: ago(BACKUP_OLD_MS + 1000), file: "booster-rocket-x.dump", bytes: 2048 });
    expect(line(await healthReport(NOW), "backup")).toMatchObject({ state: "attention", word: "Needs attention" });
    for (const bad of [{ at: "not a time" }, { file: "x" }, "yesterday", 5, { at: 12345 }]) {
      await put(BACKUP_KEY, bad);
      expect(line(await healthReport(NOW), "backup"), JSON.stringify(bad)).toMatchObject({ state: "attention", word: "None recorded", times: [{ label: "Last backup", at: null }] });
    }
  });

  it("says whether Documenso's database was part of the last backup, as backup.sh recorded it", async () => {
    const at1 = ago(3_600_000);
    await put(BACKUP_KEY, { at: at1, file: "booster-rocket-x.dump", bytes: 2048, documenso: { file: "documenso-x.dump", bytes: 3 * 1024 * 1024 } });
    expect(line(await healthReport(NOW), "backup")).toMatchObject({ state: "ok", notes: ["booster-rocket-x.dump, 2 KB", "Documenso's database too: documenso-x.dump, 3.0 MB"] });
    await put(BACKUP_KEY, { at: at1, file: "booster-rocket-x.dump", bytes: 2048, documenso: null });
    expect(line(await healthReport(NOW), "backup").notes).toEqual(["booster-rocket-x.dump, 2 KB", "Documenso's database wasn't part of this backup."]);
    // With forms signed in Documenso, a backup without its database is said plainly; the state is still the backup's age.
    await connectForms({ origin: "https://sign.club.example", token: "api_made_up_for_the_health_page" });
    const withForms = line(await healthReport(NOW), "backup");
    expect(withForms.state).toBe("ok");
    expect(withForms.notes[1]).toMatch(/^Documenso's database wasn't part of this backup, though forms are signed in Documenso\./);
    // A record from before backup.sh knew of Documenso says nothing about it, and one it can't read is the same.
    for (const documenso of [undefined, "yes", { bytes: 5 }]) {
      await put(BACKUP_KEY, { at: at1, file: "booster-rocket-x.dump", bytes: 2048, ...(documenso === undefined ? {} : { documenso }) });
      expect(line(await healthReport(NOW), "backup").notes, JSON.stringify(documenso)).toEqual(["booster-rocket-x.dump, 2 KB"]);
    }
  });

  it("says when mail is untested, and when the last send failed", async () => {
    await put("mail", { method: "graph", mailbox: "webmaster@example.org" });
    expect(line(await healthReport(NOW), "mail")).toMatchObject({ state: "attention", word: "Not tested" });
    await db.delete(setting).where(eq(setting.key, "mail"));
    await seedWorkingMail();
    await patchMailStatus({ lastSuccessAt: ago(120_000), lastFailureAt: ago(60_000), lastError: "The mail server refused the sign-in. (auth)" });
    expect(line(await healthReport(NOW), "mail")).toMatchObject({ state: "attention", word: "Needs attention", notes: ["The mail server refused the sign-in. (auth)"],
      times: [{ label: "Last sent", at: ago(120_000) }, { label: "Last failure", at: ago(60_000) }] });
    await patchMailStatus({ lastSuccessAt: ago(30_000) });
    expect(line(await healthReport(NOW), "mail")).toMatchObject({ state: "ok" });
  });

  it("says when QuickBooks is set up but not connected, and passes on what needs attention when it is", async () => {
    await seedConnected(stub);
    await db.update(qboConnection).set({ lastError: "Intuit refused the refresh. (invalid_grant)", lastErrorAt: new Date() });
    const broken = line(await healthReport(), "quickbooks");
    expect(broken).toMatchObject({ state: "attention", word: "Needs attention", fix: { href: "/staff/settings/quickbooks" } });
    expect(broken.notes.join(" ")).toContain("Intuit refused the refresh. (invalid_grant)");
    await db.update(qboConnection).set({ realmId: null, refreshTokenCiphertext: null, accessTokenCiphertext: null, lastError: null });
    expect(line(await healthReport(), "quickbooks")).toMatchObject({ state: "attention", word: "Not connected" });
  });

  it("says what the portal does with QuickBooks in two sentences, the words the QuickBooks settings pages use", async () => {
    await admin();
    await seedConnected(stub);
    const connected = line(await healthReport(), "quickbooks");
    expect(connected.notes).toContain(QUICKBOOKS_USE_TEXT);
    // No change has been made in QuickBooks here.
    expect(connected.times).toContainEqual({ label: "Last change made in QuickBooks", at: null });
    const health = await renderPage(HealthPage);
    const settings = await renderPage(QuickBooksSettingsPage);
    const setup = await renderPage(QuickBooksSetupPage, { searchParams: { step: "connect" } });
    const said = (words: string) => words.replaceAll("'", "&#x27;");
    // The two sentences on every page, and nothing folded away under them (the owner's choice of 2026-11-25).
    for (const html of [health, settings, setup]) {
      expect(html).toContain(said(QUICKBOOKS_USE.summary));
      expect(html).not.toMatch(/changes nothing (there|in QuickBooks)|only reads/);
    }
    expect(QUICKBOOKS_USE.summary).toMatch(/families, members and what each family owes.*only when someone asks it to.*never deletes anything or touches payments/);
    expect(health).toContain("Last change made in QuickBooks: never");

    // A parent's save, and a staff change to the roster, are audited under these actions (tests/integration/contact-edits.test.ts,
    // roster-writes.test.ts): the newest one is the time shown, and a refusal is not one.
    const actor = { door: "parent" as const, id: "p-1", label: "ana@example.com" };
    await writeAudit({ actor, action: "parent.contact.save", targetType: "qbo_customer", targetId: "11" });
    await writeAudit({ actor, action: "parent.contact.save.failed", targetType: "qbo_customer", targetId: "11", after: { code: "timeout" } });
    const [saved] = (await db.select().from(auditLog)).filter((a) => a.action === "parent.contact.save");
    expect(at(line(await healthReport(), "quickbooks"), "Last change made in QuickBooks")).toBe(saved!.at.toISOString());
    const staff = { door: "staff" as const, id: null, label: "registrar@club.org" };
    await writeAudit({ actor: staff, action: "roster.customer.rename", targetType: "qbo_customer", targetId: "12" });
    await writeAudit({ actor: staff, action: "roster.write.refused", targetType: "qbo_customer", targetId: "12", after: { code: "fault_6240" } });
    const [renamed] = (await db.select().from(auditLog)).filter((a) => a.action === "roster.customer.rename");
    // A parent's change of sign-in email is the portal's alone since stage 3's slice 11d: it marks no change in QuickBooks.
    expect(QUICKBOOKS_WRITE_ACTION).not.toContain("parent.email.save");
    expect(QUICKBOOKS_WRITE_ACTION).toEqual(expect.arrayContaining(["parent.contact.save", "roster.customer.create", "roster.customer.rename", "roster.student.move", "roster.customer.deactivate"]));
    expect(at(line(await healthReport(), "quickbooks"), "Last change made in QuickBooks")).toBe(renamed!.at.toISOString());

    // Not connected: the page says what parents can't do meanwhile, too.
    await db.update(qboConnection).set({ realmId: null, refreshTokenCiphertext: null, accessTokenCiphertext: null });
    const off = line(await healthReport(), "quickbooks");
    expect(off.says).toMatch(/can't read the roster or what families owe until an Admin connects/);
    expect(off.says).not.toMatch(/email/);
    expect(off.notes).toEqual([QUICKBOOKS_USE_TEXT]);
  });

  it("says on the QuickBooks line, while the one-time copy of parents' phones and addresses hasn't run, what it waits for, and nothing once it has", async () => {
    const notes = async () => line(await healthReport(NOW), "quickbooks").notes.join(" ");
    const said = "Parents' phones and mailing addresses haven't been copied from QuickBooks into the portal yet.";
    const meanwhile = "Meanwhile a parent can type their own on their Family page, and the copy never replaces what a parent has typed.";
    // No setting (a database migration 0044 never wrote it into): nothing.
    expect(await notes()).not.toContain(said);
    await put("parents.contact_take_in", { after: ago(60_000) });
    // Not set up, then connected but with no shape, then with a shape and a read still to come.
    expect(await notes()).toContain(`${said} It copies them once an Admin connects QuickBooks and the roster has been read. ${meanwhile}`);
    await seedConnected(stub);
    expect(await notes()).toContain("It copies them once the membership shape names only customer types QuickBooks has, at the roster read after the shape is saved.");
    await put("membership.shape", { kind: "flat", memberTypeIds: ["1"] });
    await put("roster.source", { realmId: "9130000000000001" });
    await db.insert(qboCustomerType).values({ qboId: "1", name: "Family", active: true });
    expect(await notes()).toContain("It copies them after the worker's next successful read of the roster, which it tries at once and then once an hour until one works.");
    // The connection only an Admin can mend.
    await db.update(qboConnection).set({ lastError: "Intuit refused the refresh. (invalid_grant)", lastErrorAt: new Date() });
    expect(await notes()).toContain("It copies them once an Admin connects QuickBooks again");
    await db.update(qboConnection).set({ lastError: null, lastErrorAt: null });
    // A read that kept the addresses: only the next wake. The line's state is not changed by the note.
    await put("parents.contact_take_in", { after: ago(60_000), addressesReadAt: ago(30_000) });
    expect(await notes()).toContain("The roster has been read, so the worker copies them when it next wakes, within a minute.");
    // Done: nothing.
    await put("parents.contact_take_in", { after: ago(60_000), addressesReadAt: ago(30_000), doneAt: ago(10_000) });
    expect(await notes()).not.toContain(said);
  });

  it("says when the last clean-up failed", async () => {
    await db.insert(jobRun).values({ job: CLEANUP_JOB, startedBy: "worker", finishedAt: new Date(), outcome: "failed", detail: "The clean-up couldn't finish. Nothing was removed. (unexpected)" });
    expect(line(await healthReport(), "cleanup")).toMatchObject({ state: "attention", times: [{ label: "Last tried" }] });
  });

  it("says on the clean-up line when the sweep of expired passkey challenges at every wake last failed, until one works (slice SI-7a)", async () => {
    await markJob(CHALLENGE_SWEEP_MARK, "threw");
    const failedAt = (await readMark(CHALLENGE_SWEEP_MARK))!.failedAt;
    expect(line(await healthReport(), "cleanup")).toMatchObject({ state: "attention", word: "Needs attention", says: SWEEP_FAILED,
      times: [{ label: "Last ran", at: null }, { label: "Challenge sweep last failed", at: failedAt }] });
    // The daily clean-up failing too: its own words, and the sweep's beside them.
    await db.insert(jobRun).values({ job: CLEANUP_JOB, startedBy: "worker", finishedAt: new Date(), outcome: "failed", detail: "The clean-up couldn't finish. Nothing was removed. (unexpected)" });
    expect(line(await healthReport(), "cleanup")).toMatchObject({ state: "attention", says: "The last clean-up couldn't finish. The worker tries again in 15 minutes.",
      notes: ["The clean-up couldn't finish. Nothing was removed. (unexpected)", SWEEP_FAILED] });
    await db.delete(jobRun);
    // A sweep that works, even one that removed nothing, clears it.
    await markJob(CHALLENGE_SWEEP_MARK, { counts: { challenges: 0 }, failed: 0 });
    expect(line(await healthReport(), "cleanup")).toMatchObject({ state: "off", word: "Not yet run", notes: [], times: [{ label: "Last ran", at: null }] });
  });

  it("says when the reminders before a due date last looked, what they sent, and when the last one failed", async () => {
    const due = async () => line(await healthReport(NOW), "due_reminders");
    await seedParentSettings(SIGNINS_ON);
    expect(await due()).toMatchObject({ state: "off", word: "Off" });
    expect((await due()).says).toMatch(/only while parent sign-ins and welcome emails are both switched on/);
    await seedParentSettings({ welcome: true });
    // Switched on, but outgoing mail isn't set up and tested: the worker sends nothing, and the line says so.
    expect(await due()).toMatchObject({ state: "off", word: "Waiting for mail", fix: { href: "/staff/settings/mail" } });
    await seedWorkingMail();
    expect(await due()).toMatchObject({ state: "ok", word: "On", notes: ["It hasn't looked yet. It looks each day from 9:00 club time."],
      times: [{ label: "Last looked", at: null }, { label: "Last sent", at: null }, { label: "Last failure", at: null }] });
    await put(DUE_REMINDERS_KEY, { day: "2027-03-10", at: ago(3_600_000), sent: 0, failed: 0, lastSentAt: null, lastFailedAt: null });
    expect((await due()).notes).toEqual(["On Wednesday, March 10, 2027, the last day it looked, no family was owed a reminder."]);
    await put(DUE_REMINDERS_KEY, { day: "2027-03-10", at: ago(60_000), sent: 3, failed: 0, lastSentAt: ago(60_000), lastFailedAt: ago(86_400_000) });
    expect(await due()).toMatchObject({ state: "ok", notes: ["On Wednesday, March 10, 2027, the last day it looked: 3 reminders sent."],
      times: [{ label: "Last looked", at: ago(60_000) }, { label: "Last sent", at: ago(60_000) }, { label: "Last failure", at: ago(86_400_000) }] });
    // The newest send failed: someone should look at mail.
    await put(DUE_REMINDERS_KEY, { day: "2027-03-10", at: ago(30_000), sent: 3, failed: 1, lastSentAt: ago(60_000), lastFailedAt: ago(30_000) });
    const failing = await due();
    expect(failing).toMatchObject({ state: "attention", word: "Needs attention", fix: { href: "/staff/settings/mail" },
      notes: ["On Wednesday, March 10, 2027, the last day it looked: 3 reminders sent, and 1 email couldn't be sent."] });
    expect(failing.says).toMatch(/couldn't be sent/);
    // A value it can't read is no record at all.
    await put(DUE_REMINDERS_KEY, { day: 5, at: "not a time" });
    expect(await due()).toMatchObject({ state: "ok", times: [{ label: "Last looked", at: null }, { label: "Last sent", at: null }, { label: "Last failure", at: null }] });
  });

  it("says when the latest sign-ins came with no address, and that it is the header when one is named", async () => {
    const setting = env.CLIENT_IP_HEADER;
    try {
      await seedParentSettings(SIGNINS_ON);
      const signin = (ip: string | null, atMs: number) => db.insert(auditLog).values({ at: new Date(NOW.getTime() - atMs), door: "parent", actorLabel: "ana@example.com", action: "signin.code_sent", ip });
      // No sign-ins yet: nothing to go on.
      expect(line(await healthReport(NOW), "parents")).toMatchObject({ state: "ok", notes: [] });
      // An address, then none since: not yet a sign that the header is missing.
      await signin("203.0.113.7", 3_600_000); await signin(null, 60_000);
      expect(line(await healthReport(NOW), "parents")).toMatchObject({ state: "ok", notes: [] });
      // Only sign-ins with no address in the last two weeks: the proxy doesn't send the header the portal reads.
      await db.delete(auditLog); await signin("203.0.113.7", SIGNIN_ADDRESS_LOOKBACK_MS + 60_000); await signin(null, 60_000);
      const missing = line(await healthReport(NOW), "parents");
      expect(missing).toMatchObject({ state: "attention", word: "Needs attention" });
      expect(missing.notes.join(" ")).toMatch(/doesn't send the header cf-connecting-ip\. Set CLIENT_IP_HEADER/);
      // Chosen: said, not a fault.
      env.CLIENT_IP_HEADER = "none";
      const chosen = line(await healthReport(NOW), "parents");
      expect(chosen).toMatchObject({ state: "ok", word: "On" });
      expect(chosen.notes.join(" ")).toMatch(/addresses aren't recorded, because CLIENT_IP_HEADER is none/);
    } finally { env.CLIENT_IP_HEADER = setting; }
  });

  it("says when welcome emails are waiting because mail is failing, and stops once a welcome goes", async () => {
    await seedParentSettings({ ...SIGNINS_ON, welcome: true });
    await seedWorkingMail(); // tested: the worker would really try
    const owedOne = await seedParent({ name: "Owed One", welcomeOwed: true });
    const row = await seedGuardianInFamily({ parentId: owedOne.id, familyQboId: "10", status: "invited" });
    // Owed but with no guardian row, so no wake tries them: not counted.
    await seedParent({ name: "Owed No Row", welcomeOwed: true });
    const parents = async () => line(await healthReport(NOW), "parents");
    expect(await parents()).toMatchObject({ state: "ok", notes: [] });
    // The worker's last welcome failed: while it is so, it tries one person a wake (sendOwedWelcomes()).
    await markJob(WELCOME_MARK, { counts: { sent: 0, recipientRefused: 0, linkNotInPlace: 0 }, failed: 1 });
    const waiting = await parents();
    expect(waiting).toMatchObject({ state: "attention", word: "Needs attention", fix: { href: "/staff/settings/mail" } });
    expect(waiting.notes).toEqual(["Welcome emails are waiting because mail is failing: 1 person is owed a welcome or a link to choose a password, and the last one the worker tried to send failed. Until a send works, it tries one person a minute instead of five."]);
    // A passkey from an earlier address beside it (slice SI-9b): both are said, the mail's first, and the fix stays the
    // mail's, which nothing else can mend.
    await seedPasskey(owedOne.id, { origin: "https://old.example.org" });
    const both = await parents();
    expect(both).toMatchObject({ state: "attention", fix: { href: "/staff/settings/mail" } });
    expect(both.notes).toEqual([waiting.notes[0], "1 passkey of 1 person was made at an address other than the portal's address now, so it no longer works. An Admin can remove it under Settings, Parent sign-ins."]);
    await db.delete(parentAuthPasskey);
    // Mail settings saved but not tested: the worker tries nobody, so the note says nothing (the mail line says why).
    const tested = (await getMailStatus()).verifiedHash;
    await patchMailStatus({ verifiedHash: "saved-since-and-not-tested" });
    expect(await parents()).toMatchObject({ state: "ok", notes: [], fix: null });
    expect(line(await healthReport(NOW), "mail")).toMatchObject({ word: "Not tested" });
    await patchMailStatus({ verifiedHash: tested });
    expect((await parents()).notes).toHaveLength(1);
    // Their family made inactive: they stay owed but can't sign in, so no wake tries anyone and the mark stays failed,
    // yet nobody is waiting to be sent to, and the note goes.
    await db.update(family).set({ active: false }).where(eq(family.id, row.familyId!));
    expect(await parents()).toMatchObject({ state: "ok", notes: [], fix: null });
    await db.update(family).set({ active: true }).where(eq(family.id, row.familyId!));
    expect((await parents()).notes).toHaveLength(1);
    // Nobody owed, or welcome emails off: nothing is waiting.
    await seedParentSettings({ ...SIGNINS_ON, welcome: false });
    expect(await parents()).toMatchObject({ state: "ok", notes: [] });
    await seedParentSettings({ ...SIGNINS_ON, welcome: true });
    await markJob(WELCOME_MARK, { counts: { sent: 1, recipientRefused: 0, linkNotInPlace: 0 }, failed: 0 });
    expect(await parents()).toMatchObject({ state: "ok", notes: [], fix: null });
  });

  it("says when passkeys were made at an address other than the portal's now, with sign-ins on and off, and links to the press (slice SI-9b)", async () => {
    const parents = async () => line(await healthReport(NOW), "parents");
    const ana = await seedParent({ name: "Ana", email: "ana@example.com" });
    const ben = await seedParent({ name: "Ben", email: "ben@example.com" });
    await seedPasskey(ana.id);
    // Off, and on: a current passkey is nothing to say.
    expect(await parents()).toMatchObject({ state: "off", notes: [], fix: { href: "/staff/settings/parents", label: "Open parent sign-ins" } });
    await seedParentSettings(SIGNINS_ON);
    expect(await parents()).toMatchObject({ state: "ok", word: "On", notes: [], fix: null });
    // One from an earlier address.
    await seedPasskey(ana.id, { origin: "https://old.example.org" });
    expect(await parents()).toEqual(expect.objectContaining({ state: "attention", word: "Needs attention", fix: { href: "/staff/settings/parents", label: "Open parent sign-ins" },
      notes: ["1 passkey of 1 person was made at an address other than the portal's address now, so it no longer works. An Admin can remove it under Settings, Parent sign-ins."] }));
    // More, of more people, one the portal never recorded.
    await seedPasskey(ben.id, { origin: null }); await seedAuthenticator(ben.id);
    const two = ["2 passkeys of 2 people were made at an address other than the portal's address now, so they no longer work. An Admin can remove them under Settings, Parent sign-ins."];
    expect(await parents()).toMatchObject({ state: "attention", notes: two, fix: { href: "/staff/settings/parents" } });
    // With sign-ins off the line stays off, and says it all the same.
    await seedParentSettings({ signin: false });
    expect(await parents()).toMatchObject({ state: "off", word: "Off", notes: two, fix: { href: "/staff/settings/parents", label: "Open parent sign-ins" } });
    // Removed: nothing to say.
    await seedParentSettings(SIGNINS_ON);
    expect((await removeOldAddressPasskeys(2, { actor: { door: "staff", id: null, label: "admin@club.org" }, ip: null })).ok).toBe(true);
    expect(await parents()).toMatchObject({ state: "ok", word: "On", notes: [], fix: null });
  });

  it("has a Boosters Rocket line only in relay mode, read from the relay's mark, and never calls the relay (slice 4)", async () => {
    const relayLine = async () => (await healthReport(NOW)).find((l) => l.key === "quickbooks_relay");
    // The club's own app, connected: no line, and the QuickBooks line says how it connects.
    await seedConnected(stub);
    expect(await relayLine()).toBeUndefined();
    expect(line(await healthReport(NOW), "quickbooks").says).toMatch(/, with the club's own Intuit app\.$/);
    // Relay chosen for the next Connect, the portal not registered: still no line. Its key made, no id: waiting.
    await db.update(qboConnection).set({ connectMode: "relay" });
    expect(await relayLine()).toBeUndefined();
    await db.insert(qboRelay).values({ publicKey: "p".repeat(43), privateKeyCiphertext: "sealed", privateKeyKeyId: "00000000", keyMadeAt: NOW });
    expect(await relayLine()).toMatchObject({ state: "off", word: "Waiting for the id", fix: { href: "/staff/settings/quickbooks" } });
    expect((await relayLine())!.says).toContain("Until then the portal connects with the club's own Intuit app.");
    // Registered, and the tokens held issued through it: the mode, the last renewal, and when the relay last answered.
    await db.update(qboRelay).set({ portalId: "brp_test0portal0id01", portalIdSavedAt: NOW });
    await db.update(qboConnection).set({ tokenMode: "relay", relayEnvironment: "sandbox", clientId: null, clientSecretCiphertext: null, clientSecretKeyId: null });
    expect(line(await healthReport(NOW), "quickbooks").says).toMatch(/, through Boosters Rocket\.$/);
    expect(await relayLine()).toMatchObject({ state: "off", word: "Not used yet", fix: null });
    const keys = (await healthReport(NOW)).map((l) => l.key);
    expect(keys.indexOf("quickbooks_relay")).toBe(keys.indexOf("quickbooks") + 1);
    const t1 = ago(3_600_000), t2 = ago(60_000);
    await put(RELAY_MARK, { lastOkAt: t1, lastFailAt: null, lastFailWord: null });
    const ok = (await relayLine())!;
    expect(ok).toMatchObject({ state: "ok", word: "Answering", notes: [], fix: null });
    expect(ok.says).toMatch(/^The portal connects to QuickBooks through Boosters Rocket, at https?:\/\/\S+\. It answered/);
    expect(at(ok, "Last answered")).toBe(t1);
    expect(at(ok, "Last renewed through it")).not.toBeNull();
    // A failure with no answer since: attention, with its fix and, for a refusal, the clock and the email.
    const words: [string, string][] = [["unauthorized", "Check that the server's clock is right, then email support@boostersrocket.com."],
      ["busy", "If this stays for more than a day, email support@boostersrocket.com."], ["unreachable", "The portal's server must be able to reach Boosters Rocket on the internet."],
      ["relay_error", "The worker tries again at its next renewal."]];
    for (const [word, note] of words) {
      await put(RELAY_MARK, { lastOkAt: t1, lastFailAt: t2, lastFailWord: word });
      const failing = (await relayLine())!;
      expect(failing).toMatchObject({ state: "attention", word: "Needs attention", fix: { href: "/staff/settings/quickbooks", label: "Open QuickBooks settings" } });
      expect(failing.notes.join(" ")).toContain(note);
      expect(at(failing, "Last failed")).toBe(t2);
    }
    // An answer after the failure is the latest word again.
    await put(RELAY_MARK, { lastOkAt: ago(1000), lastFailAt: t2, lastFailWord: "unreachable" });
    expect(await relayLine()).toMatchObject({ state: "ok", word: "Answering" });
    // The page read the mark only: nothing here ever reached a relay (none is running, and no signed call was made).
    expect((await readRelayMark())?.lastOkAt).toBe(ago(1000));
    // Not connected through the relay any more: the QuickBooks line says the portal is registered, not that keys are saved.
    await db.update(qboConnection).set({ realmId: null, refreshTokenCiphertext: null, refreshTokenKeyId: null, accessTokenCiphertext: null, tokenMode: null });
    const off = line(await healthReport(NOW), "quickbooks");
    expect(off).toMatchObject({ state: "attention", word: "Not connected" });
    expect(off.says).toBe("Not connected. The portal is registered with Boosters Rocket, but the portal can't read the roster or what families owe until an Admin connects.");
    expect(await relayLine()).toMatchObject({ key: "quickbooks_relay", state: "ok" });
  });

  it("says how the password breach check stands: not used yet, working, and a failure the latest word, with why", async () => {
    const breach = async () => line(await healthReport(NOW), "breach_check");
    expect(await breach()).toMatchObject({ state: "off", word: "Not used yet", fix: null });
    expect((await breach()).says).toMatch(/^Not used yet./);
    const t1 = new Date(NOW.getTime() - 3_600_000), t2 = new Date(NOW.getTime() - 60_000), t3 = new Date(NOW.getTime() - 1000);
    await markBreachCheck({ outcome: "found" }, t1);
    expect(await breach()).toMatchObject({ state: "ok", word: "Working", notes: [], times: [{ label: "Last answered", at: t1.toISOString() }, { label: "Last failed", at: null }] });
    await markBreachCheck({ outcome: "not_checked", why: "timeout" }, t2);
    const failed = await breach();
    expect(failed).toMatchObject({ state: "attention", word: "Needs attention", notes: ["The last time it didn't answer within 3 seconds."],
      times: [{ label: "Last answered", at: t1.toISOString() }, { label: "Last failed", at: t2.toISOString() }] });
    expect(failed.says).toMatch(/passwords chosen since then were accepted without the check/);
    expect(failed.says).toMatch(/server must be able to reach the service/);
    for (const why of ["unreachable", "bad_answer"] as const) {
      await markBreachCheck({ outcome: "not_checked", why }, t2);
      expect((await breach()).notes).toEqual([why === "unreachable" ? "The last time it couldn't be reached." : "The last time its answer couldn't be read."]);
    }
    // An answer after the failure is the latest word again, even at the same instant.
    await markBreachCheck({ outcome: "not_found" }, t2);
    expect(await breach()).toMatchObject({ state: "ok", times: [{ label: "Last answered", at: t2.toISOString() }, { label: "Last failed", at: t2.toISOString() }] });
    await markBreachCheck({ outcome: "not_found" }, t3);
    expect((await readBreachMark())).toEqual({ answeredAt: t3.toISOString(), failedAt: t2.toISOString(), failure: "bad_answer", failedLast: false });
    // The mark is counts and times only.
    const [row] = await db.select().from(setting).where(eq(setting.key, BREACH_MARK));
    expect(Object.keys(row!.value as object).sort()).toEqual(["answeredAt", "failedAt", "failedLast", "failure"]);
  });

  it("leaves /api/health a bare liveness check that says nothing else", async () => {
    await admin();
    const res = await liveness();
    expect(await res.text()).toBe('{"ok":true}');
    expect([...res.headers.keys()].sort()).toEqual(["cache-control", "content-type"]);
  });
});

describe("the lines for the worker's jobs with no run history of their own", () => {
  beforeEach(async () => { await resetDb(); stub.reset(); Object.assign(stub, fznCompany()); });

  it("says how the volunteer reminders stand: off with sign-ins, waiting for mail, never run, working, and what failed", async () => {
    const reminders = async () => line(await healthReport(NOW), "volunteer_reminders");
    expect(await reminders()).toMatchObject({ state: "off", word: "Off", fix: { href: "/staff/settings/parents" } });
    await seedParentSettings(SIGNINS_ON);
    expect(await reminders()).toMatchObject({ state: "off", word: "Waiting for mail", fix: { href: "/staff/settings/mail" } });
    await seedWorkingMail();
    expect(await reminders()).toMatchObject({ state: "off", word: "Not yet run", times: [{ label: "Last looked", at: null }, { label: "Last sent", at: null }, { label: "Last failure", at: null }] });
    await runDueJobs(); // a wake looks, and has nothing to send
    const looked = await reminders();
    expect(looked).toMatchObject({ state: "ok", word: "Working", times: [{ label: "Last looked", at: expect.any(String) }, { label: "Last sent", at: null }, { label: "Last failure", at: null }] });
    expect(looked.notes).toEqual(["The nudges before a volunteer due date wait until welcome emails are switched on; the reminders the day before a shift go."]);

    // Later wakes, each a second after the one before.
    const start = Date.now(), wake = (n: number) => new Date(start + n * 1000);
    await markJob(REMINDERS_MARK, { counts: { sent: 3 }, failed: 2 }, wake(1));
    const failing = await reminders();
    expect(failing).toMatchObject({ state: "attention", word: "Needs attention", fix: { href: "/staff/settings/mail" }, notes: expect.arrayContaining(["The last ones that went: 3 reminders."]) });
    expect(failing.says).toMatch(/^2 volunteer reminders couldn't be sent at the last try\./);
    expect(at(failing, "Last sent")).toBe(wake(1).toISOString());
    // The wakes after a failed send send nothing (a failed reminder waits 15 minutes): they say nothing about mail, so
    // the failure stands until a send goes through.
    await markJob(REMINDERS_MARK, { counts: { sent: 0 }, failed: 0 }, wake(1.5));
    expect(await reminders()).toMatchObject({ state: "attention", word: "Needs attention" });
    await markJob(REMINDERS_MARK, "threw", wake(2));
    expect((await reminders()).says).toBe("The last try to send volunteer reminders stopped with an error. The worker tries again at its next wake, a minute later.");
    // A later look with nothing failing is working again; the failure keeps its time.
    await markJob(REMINDERS_MARK, { counts: { sent: 0 }, failed: 0 }, wake(3));
    expect(await reminders()).toMatchObject({ state: "ok", times: [{ label: "Last looked", at: wake(3).toISOString() }, { label: "Last sent", at: wake(1).toISOString() }, { label: "Last failure", at: wake(2).toISOString() }] });
    // Some failed again; an idle wake leaves it failing, and a wake that sends with nothing failing is working again.
    await markJob(REMINDERS_MARK, { counts: { sent: 0 }, failed: 1 }, wake(4));
    await markJob(REMINDERS_MARK, { counts: { sent: 0 }, failed: 0 }, wake(5));
    expect((await reminders()).says).toMatch(/^1 volunteer reminder couldn't be sent at the last try\./);
    await markJob(REMINDERS_MARK, { counts: { sent: 1 }, failed: 0 }, wake(6));
    expect(await reminders()).toMatchObject({ state: "ok", word: "Working" });
  });

  it("takes the latest word from the mark itself: two wakes in one millisecond, and two marking at once", async () => {
    await seedParentSettings(SIGNINS_ON);
    await seedWorkingMail();
    const reminders = async () => line(await healthReport(NOW), "volunteer_reminders");
    // One millisecond, in either order: equal times can't say which came last, the mark does.
    const t = new Date();
    await markJob(REMINDERS_MARK, { counts: { sent: 1 }, failed: 0 }, t);
    await markJob(REMINDERS_MARK, { counts: { sent: 0 }, failed: 1 }, t);
    expect(await reminders()).toMatchObject({ state: "attention", word: "Needs attention" });
    await markJob(REMINDERS_MARK, { counts: { sent: 1 }, failed: 0 }, t);
    expect(await reminders()).toMatchObject({ state: "ok", word: "Working" });

    // Two wakes at once, with the mark's row held so both are at it before either writes: neither's mark is lost.
    let release!: () => void, holding!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const holds = new Promise<void>((resolve) => { holding = resolve; });
    const holder = db.transaction(async (tx) => {
      await tx.select().from(setting).where(eq(setting.key, REMINDERS_MARK)).for("update");
      holding();
      await held;
    });
    await holds;
    const later = (s: number) => new Date(t.getTime() + s * 1000);
    const sending = markJob(REMINDERS_MARK, { counts: { sent: 2 }, failed: 0 }, later(1));
    const throwing = markJob(REMINDERS_MARK, "threw", later(2));
    await untilALockIsAwaited(15_000, 2);
    release();
    await Promise.all([holder, sending, throwing]);
    expect(await readMark(REMINDERS_MARK)).toMatchObject({ didAt: later(1).toISOString(), did: { sent: 2 }, failedAt: later(2).toISOString(), failure: { kind: "threw" } });
  });

  it("says how the daily check of the buy-out invoices stands: not running, never run, behind a read, working, and what it found", async () => {
    const check = async () => line(await healthReport(NOW), "buyout_check");
    expect(await check()).toMatchObject({ state: "off", word: "Not running" });
    await seedConnected(stub);
    expect(await check()).toMatchObject({ state: "off", word: "Not yet run", times: [{ label: "Last checked", at: null }, { label: "Last failure", at: null }] });
    // A read of every family finished a while ago, and the check hasn't followed it.
    await db.insert(jobRun).values({ job: MONEY_JOB, startedAt: new Date(NOW.getTime() - BUYOUT_CHECK_LATE_MS - 120_000), finishedAt: new Date(NOW.getTime() - BUYOUT_CHECK_LATE_MS - 1000), outcome: "ok", startedBy: "worker" });
    const behind = await check();
    expect(behind).toMatchObject({ state: "attention", word: "Needs attention" });
    expect(behind.says).toMatch(/haven't been checked against it/);
    await runDueJobs(); // the wake's check follows that read
    const working = await check();
    expect(working).toMatchObject({ state: "ok", word: "Working", notes: ["It has found nothing to change so far."] });
    expect(Date.parse(at(working, "Last checked")!)).toBeGreaterThan(Date.now() - 60_000);

    // What it did last, in words, and a flag of its own waiting for the treasurer.
    await markJob(BUYOUT_CHECK_MARK, { counts: { paid: 2, flagged: 1, voided: 0, voiding: 0, unflagged: 0 }, failed: 0 }, new Date(Date.now() + 1000));
    const requirementId = await seedBuyoutRequirement();
    await seedBuyout({ requirementId, familyQboId: "10", chosenBy: randomUUID(), flag: "missing" });
    // And one whose student the check found no longer under the family, with no void tried; one a void was tried for is the treasurer's, not counted.
    await seedBuyout({ requirementId: await seedBuyoutRequirement({ title: "Gate shifts" }), familyQboId: "10", chosenBy: randomUUID(), flag: "student_moved" });
    const voidTried = await seedBuyout({ requirementId: await seedBuyoutRequirement({ title: "Clean-up shifts" }), familyQboId: "10", chosenBy: randomUUID(), flag: "student_moved" });
    await db.update(buyout).set({ lastCode: "paid" }).where(eq(buyout.id, voidTried.id));
    const flagged = await check();
    expect(flagged).toMatchObject({ state: "attention", fix: { href: "/staff/reconciliation" } });
    expect(flagged.notes).toEqual([
      "2 buy-out invoices are flagged and waiting for the club: QuickBooks no longer shows them, shows them on another customer, or no longer holds the student billed under the family. The Reconciliation page lists them.",
      "The last time it changed something: 2 marked paid, 1 flagged for the club.",
    ]);
    await markJob(BUYOUT_CHECK_MARK, "threw", new Date(Date.now() + 2000));
    expect((await check()).says).toBe("The last check of the buy-out invoices stopped with an error. The worker tries again at its next wake, a minute later.");
  });
});

describe("the line for the club's email words set aside", () => {
  /** Saved words for an email that no longer pass this release's rules (here, an empty body), as a release that changed it leaves them. */
  const setAside = async (key: string, by: string) => db.insert(emailTemplateVersion).values({ emailKey: key, n: 1, subject: "Old words", body: { type: "doc", content: [{ type: "paragraph" }] }, savedBy: by });

  it("is there only while some email's saved words are set aside, with their count, and leads to Settings, Emails", async () => {
    const s = await admin();
    expect((await healthReport(NOW)).map((l) => l.key)).not.toContain("email_words");
    // Words the club saved that still fit: no line.
    await db.insert(emailTemplateVersion).values({ emailKey: "form_reminder", n: 1, subject: "Sign {Form name}", body: defaultTemplate(emailByKey("form_reminder")!).body, savedBy: s.id });
    expect((await healthReport(NOW)).map((l) => l.key)).not.toContain("email_words");
    await setAside("volunteer_due", s.id);
    let lines = await healthReport(NOW);
    expect(lines.map((l) => l.key).indexOf("email_words")).toBe(lines.map((l) => l.key).indexOf("mail") + 1);
    expect(line(lines, "email_words")).toEqual({ key: "email_words", title: "Email words", state: "attention", word: "Needs a look", times: [], notes: [],
      says: "The club's words for 1 email no longer fit this version of the portal, so their default words are sent until someone looks at them.",
      fix: { href: "/staff/settings/emails", label: "Open emails" } });
    await setAside("requirement_due", s.id);
    lines = await healthReport(NOW);
    expect(line(lines, "email_words").says).toBe("The club's words for 2 emails no longer fit this version of the portal, so their default words are sent until someone looks at them.");
    const html = await renderPage(HealthPage);
    expect(html).toContain("Email words");
    expect(html).toContain("Needs a look");
    expect(html).toContain("/staff/settings/emails");
    expect(html).toContain("Open emails");
  });
});

describe("the line for students' health details", () => {
  beforeEach(resetDb);

  it("is there while the club keeps them or the worker's last look failed, with counts and no student", async () => {
    await admin();
    const says = async () => { const l = (await healthReport(NOW)).find((x) => x.key === "student_health"); return l && { state: l.state, says: l.says }; };
    expect(await says()).toBeUndefined();
    await healthSwitchedOn();
    expect(await says()).toEqual({ state: "off", says: "The worker hasn't looked at them yet." });
    await markJob(HEALTH_MARK, { counts: { looked: 1, deleted: 0, resealed: 0 }, failed: 0 });
    expect(await says()).toEqual({ state: "ok", says: "The worker deletes everyone's on the club's date." });
    await markJob(HEALTH_MARK, { counts: { looked: 1, deleted: 0, resealed: 0 }, failed: 2 });
    expect(await says()).toEqual({ state: "attention", says: "2 students' health details can't be opened with this server's encryption key." });
    await runDueJobs(NOW); // none is there to be unreadable any more
    expect((await says())!.state).toBe("ok");
    await db.delete(setting).where(eq(setting.key, "student_health"));
    await markJob(HEALTH_MARK, "threw");
    expect((await says())!.state).toBe("attention");
    expect(await renderPage(HealthPage)).toContain("/staff/settings/student-health");
  });
});

/**
 * Staff passkeys after a change of the portal's address (the staff sign-in spec, section 8; issue #454): the counts on the
 * Staff sign-in line, and the address box's sentence before a change. The address is really changed here: APP_URL, as a
 * restart with a new one leaves it, with everything made at the old one.
 */
describe("staff passkeys and the portal's address", () => {
  const was = env.APP_URL;
  const moveTo = (address: string) => { Object.assign(env, { APP_URL: address }); };
  beforeEach(async () => { await resetDb(); await storePortalSignin(true); });
  afterEach(() => moveTo(was));
  const person = async (name: string) => (await seedStaff({ email: `${name}@club.org`, name })).id;
  const staffLine = async () => line(await healthReport(), "staff_signin");
  const box = async () => /id="health-address-h"[\s\S]*?<\/section>/.exec((await renderPage(HealthPage)).replaceAll("&#x27;", "'"))![0];

  it("counts, once the address has changed, what stopped, whose, and who has nothing else, by the last-Admin rule", async () => {
    const pat = await person("Pat"), vic = await person("Vic"), una = await person("Una"), wes = await person("Wes"), off = await person("Off");
    await seedStaffPasskey(pat);
    const vics = await seedStaffPasskey(vic);
    await addStaffPasskey((await seedStaffPassword(una)).authUserId);
    const lost = await seedStaffPassword(wes);
    await addStaffPasskey(lost.authUserId);
    await seedStaffPasskey(off);
    await db.update(staffUser).set({ status: "disabled" }).where(eq(staffUser.id, off));
    expect(await staffLine()).toMatchObject({ state: "ok", notes: [], fix: null });

    moveTo("https://new.example");
    await addStaffPasskey(vics.authUserId, "https://new.example");
    // One old only, one old and new, one old and a password with an app. Not the one turned off.
    await db.delete(staffAuthUser).where(eq(staffAuthUser.id, lost.authUserId));
    expect(await staffLine()).toMatchObject({ state: "attention", word: "Needs attention", fix: { href: "/staff/settings/staff", label: "Open staff settings" },
      notes: ["3 people have 3 staff passkeys made at another address, so they don't work now. 1 of them has no other way in. Reset their sign-in in Settings, Staff."] });
    // An app sealed under a key the portal no longer has is no way in.
    await db.update(staffAuthenticator).set({ secretKeyId: "deadbeef" });
    const before = await db.select().from(auditLog);
    const said = await staffLine();
    expect(said.notes).toEqual(["3 people have 3 staff passkeys made at another address, so they don't work now. 2 of them have no other way in. Reset each one's sign-in in Settings, Staff."]);
    expect(JSON.stringify(said)).not.toMatch(/Pat|Vic|Una|Wes|Off|club\.org/);
    expect(await db.select().from(auditLog)).toEqual(before);

    // Pat and Una reset leaves Vic, who has another way in; with the old one removed there is nothing left to say.
    for (const id of [pat, una]) {
      const [p] = await db.select().from(staffUser).where(eq(staffUser.id, id));
      await db.update(staffUser).set({ authUserId: null, status: "invited" }).where(eq(staffUser.id, id));
      await db.delete(staffAuthUser).where(eq(staffAuthUser.id, p!.authUserId!));
    }
    expect(await staffLine()).toMatchObject({ state: "ok", word: "Working", fix: null, notes: ["1 person has 1 staff passkey made at another address, so it doesn't work now. They have another way in."] });
    await db.delete(staffAuthPasskey).where(eq(staffAuthPasskey.id, vics.rowId));
    expect(await staffLine()).toMatchObject({ state: "ok", notes: [] });
  });

  it("counts a passkey whose address was never recorded, and says when nobody has another way in", async () => {
    const pat = await seedStaffPasskey(await person("Pat"), { origin: "https://old.example" });
    await seedStaffPasskey(await person("Vic"), { origin: "https://old.example" });
    await addStaffPasskey(pat.authUserId, null);
    expect((await staffLine()).notes).toEqual(["2 people have 3 staff passkeys made at another address, so they don't work now. None of them has another way in. Reset each one's sign-in in Settings, Staff."]);
  });

  it("keeps the parents' count and the staff's apart", async () => {
    await seedParentSettings(SIGNINS_ON);
    await seedStaffPasskey(await person("Pat"), { origin: "https://old.example" });
    expect(line(await healthReport(), "parents").notes.join()).not.toContain("passkey");
    await resetDb(); await storePortalSignin(true); await seedParentSettings(SIGNINS_ON);
    await seedPasskey((await seedParent({ name: "Ana", email: "ana@example.org" })).id, { origin: "https://old.example" });
    const lines = await healthReport();
    expect(line(lines, "staff_signin").notes).toEqual([]);
    expect(line(lines, "parents").notes.join()).toContain("1 passkey of 1 person was made at an address other than the portal's address now");
  });

  it("the address box says how many a change would lock out, on Health alone and only when there are any", async () => {
    await admin();
    const una = await person("Una");
    await addStaffPasskey((await seedStaffPassword(una)).authUserId);
    expect(await box()).not.toContain("lock them out");
    await seedStaffPasskey(await person("Pat"));
    expect(await box()).toContain("1 staff member has only a passkey made at this address, so changing it would lock them out. Give them another way in first: reset their sign-in in Settings, Staff, and have them choose a password. If it's you, another Admin has to do it.");
    await seedStaffPasskey(await person("Vic"));
    expect(await box()).toContain("2 staff members have only a passkey made at this address, so changing it would lock them out. Give each of them another way in first:");
    // Setup's box, drawn before the setup code is entered, is the shared one, which reads no person.
    await updateSetupState({ status: "open" });
    const setup = await renderPage(SetupPage);
    expect(setup).toContain("Choose it for good");
    expect(setup).not.toContain("staff member");
    await storePortalSignin(false);
    expect(await box()).not.toContain("lock them out");
  });
});
