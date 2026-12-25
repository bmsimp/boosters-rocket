import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { asParent, asStaff, pageOutcome, renderPage } from "../helpers/signed-in";

type Msg = { to: string; subject: string; text: string; html: string };
const outbox = vi.hoisted(() => [] as Msg[]);
vi.mock("@/lib/mail/senders", () => ({ SMTP_PASSWORD_AAD: "mail:smtp-password", buildSender: async () => async (m: Msg) => { outbox.push(m); } }));

import { renderToStaticMarkup } from "react-dom/server";
import { and, eq, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { auditLog, family, healthReader, healthSheet, qboCustomer, role, roleAssignment, roleRule, setting, staffUser, student, studentHealth } from "@/lib/db/schema";
import { env } from "@/env";
import { createSecretBox } from "@/lib/crypto/secret-box";
import { AccessDenied } from "@/lib/guards";
import { GRANTABLE } from "@/lib/permissions/registry";
import { setStaffStatus } from "@/lib/staff/roles";
import { changeByHand, moveByHand } from "@/lib/families/by-hand";
import type { AppStudentId } from "@/lib/families/ids";
import { calendarDayIn, clubToday, getClubSettings } from "@/lib/settings/club";
import { daysAfter } from "@/lib/volunteer/clock";
import { healthOn, storedHealth } from "@/lib/student-health/state";
import { dropHealthReader } from "@/lib/student-health/readers";
import { runHealthJob } from "@/lib/student-health/job";
import { openHealth } from "@/lib/student-health/seal";
import { BOTH, LEFT_BLANK, NO_DETAILS, NOTHING_TO_TELL } from "@/lib/student-health/rules";
import { confirmHealthAction, deleteHealthAction, saveHealthAction } from "@/app/(parent)/family/health/[studentId]/actions";
import GuardianPage from "@/app/(parent)/family/health/[studentId]/page";
import ParentHome from "@/app/(parent)/page";
import FamilyPage from "@/app/(parent)/family/page";
import SettingsPage from "@/app/staff/(app)/settings/student-health/page";
import { changeHealthDateAction, changeHealthReadersAction, turnOffHealthAction, turnOnHealthAction } from "@/app/staff/(app)/settings/student-health/actions";
import ReadersPage from "@/app/staff/(app)/student-health/page";
import OneStudentPage from "@/app/staff/(app)/student-health/[studentId]/page";
import SheetPage from "@/app/staff/(app)/student-health/sheets/[sheetId]/page";
import { destroyedAction, makeSheetAction } from "@/app/staff/(app)/student-health/actions";
import { HealthNote } from "@/app/staff/(app)/roster/health-note";
import StaffHome from "@/app/staff/(app)/page";
import RosterEntryPage from "@/app/staff/(app)/roster/[id]/page";
import { accountingOff, resetDb, seedStaff, seedWorkingMail, untilALockIsAwaited } from "../helpers/db";
import { recordOfCustomer, syncAppRecords } from "../helpers/app-records";
import { seedClubEvent, seedClubGroup } from "../helpers/calendar";
import { FAMILY_A, FAMILY_B, seedSignedInParent, type SeededParent } from "../helpers/parent";
import { detailsOf, healthSwitchedOn, healthWords, seedHealth } from "../helpers/student-health";

/**
 * Students' health details (docs/superpowers/specs/2026-12-21-health-details-design.md, issue #306): off until an Admin
 * says a lawyer has answered, picks a delete date and names a reader; written by a guardian for their own family's
 * students; read by the named readers alone, each read audited first; never in a mail, an audit row or a log; and deleted
 * when a student leaves, when a guardian or an Admin says so, and on the club's date.
 */
const WORD = "Quandelberry";
const mine = detailsOf(WORD);
let a: SeededParent, b: SeededParent;
let aurelio: AppStudentId, azalea: AppStudentId, barnaby: AppStudentId;
let admin: typeof staffUser.$inferSelect, reader: typeof staffUser.$inferSelect;
const audits = async (action: string) => db.select().from(auditLog).where(eq(auditLog.action, action)).orderBy(auditLog.id);
const row = async (id: AppStudentId) => (await db.select().from(studentHealth).where(eq(studentHealth.studentId, id)))[0];
const stored = async (id: AppStudentId) => { const r = await row(id); return r ? openHealth({ ciphertext: r.detailsCiphertext, keyId: r.detailsKeyId }, r.studentId, r.familyId) : null; };
const seedMine = (id = aurelio, checkedAt?: Date) => seedHealth({ familyId: a.identity.familyId, studentId: id, parentId: a.identity.parentId, checkedAt }, mine);
const seedTheirs = () => seedHealth({ familyId: b.identity.familyId, studentId: barnaby, parentId: b.identity.parentId }, detailsOf("Thistlewick"));
const guardianPage = (id: string) => ({ params: { studentId: id } });
const op = () => ({ actor: { door: "staff" as const, id: admin.id, label: admin.email }, ip: null, permission: "Roster.Family.ReadWrite" });

/** Who is on the list of readers now, whatever their status. */
const listed = async () => (await db.select().from(healthReader)).map((r) => r.staffUserId).sort();

const said: string[] = [];
beforeEach(async () => {
  await resetDb();
  outbox.length = 0; said.length = 0;
  for (const m of ["log", "info", "warn", "error", "debug"] as const) vi.spyOn(console, m).mockImplementation((...x) => { said.push(x.map((v) => (v instanceof Error ? `${v.message} ${v.stack}` : JSON.stringify(v))).join(" ")); });
  a = await seedSignedInParent(FAMILY_A);
  b = await seedSignedInParent(FAMILY_B);
  aurelio = await recordOfCustomer(FAMILY_A.students[0]!.qboId, "student");
  azalea = await recordOfCustomer(FAMILY_A.students[1]!.qboId, "student");
  barnaby = await recordOfCustomer(FAMILY_B.students[0]!.qboId, "student");
  admin = await seedStaff({ email: "admin@club.org", name: "Ada Admin", admin: true });
  reader = await seedStaff({ email: "reader@club.org", name: "Rae Reader" });
});
afterEach(() => vi.restoreAllMocks());

describe("the club's switch", () => {
  const turnOn = async (o: { lawyer?: unknown; day?: unknown; readers?: unknown; seen?: unknown } = {}) =>
    turnOnHealthAction("lawyer" in o ? o.lawyer : true, "day" in o ? o.day : daysAfter(await clubToday(), 90), "readers" in o ? o.readers : [reader.id], "seen" in o ? o.seen : await listed());

  it("is off for a new club, and turns on only with a lawyer's answers, a date within a year and a reader", async () => {
    asStaff(admin);
    expect(await healthOn()).toBe(false);
    const today = await clubToday();
    for (const bad of [{ lawyer: false }, { lawyer: "true" }, { lawyer: undefined }, { day: "" }, { day: null }, { day: "2027-02-30" }, { day: today }, { day: daysAfter(today, 400) },
      { readers: [] }, { readers: "all" }, { readers: [crypto.randomUUID()] }, { readers: [{ id: reader.id }] }, { seen: undefined }, { seen: "none" }, { seen: ["none"] }]) {
      expect(await turnOn(bad), JSON.stringify(bad)).toMatchObject({ ok: false });
      expect(await healthOn()).toBe(false);
      expect(await db.select().from(healthReader)).toEqual([]);
    }
    expect(await audits("health.reader.add")).toHaveLength(0);
    expect(await turnOn()).toMatchObject({ ok: true });
    expect(await healthOn()).toBe(true);
    const [changed] = await audits("settings.health.change");
    expect(changed).toMatchObject({ actorId: admin.id, permission: "Settings.StudentHealth.ReadWrite", before: { on: false }, after: { on: true, lawyer: { by: admin.id, name: "Ada Admin", on: today } } });
    expect((await audits("health.reader.add")).map((r) => r.targetId)).toEqual([reader.id]);
    expect(await turnOn()).toMatchObject({ ok: false }); // on already
  });

  it("is an Admin's alone: the widest custom role can neither see its page nor change it, and nor can a parent", async () => {
    const wide = await seedStaff({ email: "wide@club.org" });
    const [r] = await db.insert(role).values({ key: "wide", name: "Wide" }).returning();
    await db.insert(roleRule).values([...GRANTABLE, "*", "Settings.*"].map((pattern) => ({ roleId: r!.id, kind: "include" as const, pattern })));
    await db.insert(roleAssignment).values({ roleId: r!.id, staffUserId: wide.id });
    await healthSwitchedOn({ readers: [reader] });
    await seedMine();
    for (const signIn of [() => asStaff(wide), () => asStaff(reader), () => asParent(a.identity)]) {
      signIn();
      await expect(turnOn()).rejects.toBeInstanceOf(AccessDenied);
      await expect(changeHealthReadersAction([wide.id], [reader.id])).rejects.toBeInstanceOf(AccessDenied);
      await expect(changeHealthDateAction(daysAfter(await clubToday(), 5))).rejects.toBeInstanceOf(AccessDenied);
      await expect(turnOffHealthAction()).rejects.toBeInstanceOf(AccessDenied);
    }
    asStaff(wide);
    expect("html" in await pageOutcome(SettingsPage)).toBe(false);
    expect(await row(aurelio)).toBeDefined();
  });

  it("shows an Admin who can read, the date and who confirmed the lawyer's answers, and no student", async () => {
    asStaff(admin);
    expect(await renderPage(SettingsPage)).toContain("Turn on student health details");
    await healthSwitchedOn({ readers: [reader] });
    await seedMine();
    const on = await renderPage(SettingsPage);
    expect(on).toContain("Rae Reader");
    expect(on).toContain("Confirmed by Ada Admin");
    for (const w of [...healthWords(WORD), "Aurelio", String(aurelio)]) expect(on).not.toContain(w);
  });

  it("emails every other Admin when a reader is added, naming the reader and no student", async () => {
    await seedWorkingMail();
    const second = await seedStaff({ email: "second@club.org", name: "Sol Second", admin: true });
    await seedStaff({ email: "gone@club.org", status: "disabled", admin: true });
    asStaff(admin);
    await turnOn();
    expect(outbox.map((m) => m.to)).toEqual([second.email]);
    expect(outbox[0]!.text).toContain("Rae Reader");
    expect(outbox[0]!.text).toContain("Ada Admin");
    outbox.length = 0;
    expect(await changeHealthReadersAction([admin.id], [reader.id])).toMatchObject({ ok: true });
    expect(outbox.map((m) => m.to)).toEqual([second.email]);
    expect((await db.select().from(healthReader)).map((r) => r.staffUserId)).toEqual([admin.id]);
    expect((await audits("health.reader.remove")).map((r) => r.targetId)).toEqual([reader.id]);
    outbox.length = 0;
    expect(await changeHealthReadersAction([admin.id], [admin.id])).toEqual({ ok: true, message: "Nothing changed." });
    expect(outbox).toEqual([]);
    // The last one can be taken off while it is on, as the leak runbook asks: then nobody reads any.
    expect(await changeHealthReadersAction([], [admin.id])).toMatchObject({ ok: true });
    expect(await healthOn()).toBe(true);
    expect(await pageOutcome(ReadersPage)).toEqual({ notFound: true });
    expect(await renderPage(SettingsPage)).toContain("Nobody can read them now.");
  });

  it("turning it off deletes everyone's at once, and nothing comes back when it is on again", async () => {
    await healthSwitchedOn({ readers: [reader] });
    await seedMine(); await seedTheirs();
    asStaff(admin);
    expect(await turnOffHealthAction()).toMatchObject({ ok: true });
    expect(await db.select().from(studentHealth)).toEqual([]);
    const [gone] = await audits("health.delete");
    expect(gone).toMatchObject({ actorId: admin.id, after: { reason: "turned_off", students: 2 } });
    expect(new Set((gone!.after as { studentIds: string[] }).studentIds)).toEqual(new Set([String(aurelio), String(barnaby)]));
    // Kept past the club's date because the worker was stopped: never shown by turning it on again, and the Admins are told.
    await seedWorkingMail();
    outbox.length = 0;
    await healthSwitchedOn({ readers: [reader], deletesOn: await clubToday() });
    await seedMine();
    expect(await healthOn()).toBe(false);
    expect(await turnOn()).toMatchObject({ ok: true });
    expect(await row(aurelio)).toBeUndefined();
    expect(outbox.map((m) => [m.to, m.subject])).toEqual([[admin.email, "Students' health details were deleted"]]);
    expect(outbox[0]!.text).toContain("An Admin has turned them on again since.");
    await runHealthJob();
    expect(outbox).toHaveLength(1);
  });

  it("a staff member whose sign-in is turned off is no reader any more, and isn't one when it is turned on again", async () => {
    await healthSwitchedOn({ readers: [reader] });
    const actor = { door: "staff" as const, id: admin.id, label: admin.email };
    expect(await setStaffStatus(reader.id, "disabled", actor, null)).toEqual({ ok: true });
    expect(await db.select().from(healthReader)).toEqual([]);
    expect(await setStaffStatus(reader.id, "active", actor, null)).toEqual({ ok: true });
    asStaff(reader);
    expect(await pageOutcome(ReadersPage)).toEqual({ notFound: true });
  });
});

describe("the list of readers, changed by two people at once", () => {
  const CHANGED = { ok: false, changed: true, errors: [expect.stringMatching(/^Who can read them changed since you opened this page, so nothing was saved\./)] };
  const actor = () => ({ door: "staff" as const, id: admin.id, label: admin.email });
  let other: typeof staffUser.$inferSelect;
  beforeEach(async () => {
    await seedWorkingMail();
    await seedStaff({ email: "second@club.org", name: "Sol Second", admin: true }); // who a save that went through would email
    other = await seedStaff({ email: "other@club.org", name: "Ola Other" });
    asStaff(admin);
  });
  /** What a refused save must leave as it was. */
  const untouched = async () => ({ listed: await listed(), added: (await audits("health.reader.add")).length, removed: (await audits("health.reader.remove")).length, mails: outbox.length });

  it("a save from before someone was taken off never puts them back", async () => {
    await healthSwitchedOn();
    expect(await changeHealthReadersAction([reader.id], [])).toMatchObject({ ok: true });
    expect(await changeHealthReadersAction([], [reader.id])).toMatchObject({ ok: true });
    const before = await untouched();
    expect(before.listed).toEqual([]);
    expect(await changeHealthReadersAction([reader.id, other.id], [reader.id])).toEqual(CHANGED);
    expect(await untouched()).toEqual(before);
    expect(await changeHealthReadersAction([other.id], [])).toMatchObject({ ok: true }); // from the list as it is
    expect(await listed()).toEqual([other.id]);
  });

  it("a save from before someone was added never takes them off", async () => {
    await healthSwitchedOn({ readers: [reader] });
    expect(await changeHealthReadersAction([reader.id, other.id], [reader.id])).toMatchObject({ ok: true });
    const before = await untouched();
    expect(await changeHealthReadersAction([reader.id, admin.id], [reader.id])).toEqual(CHANGED);
    expect(await changeHealthReadersAction([reader.id], [reader.id])).toEqual(CHANGED); // a press that changed nothing on its own page
    expect(await untouched()).toEqual(before);
    expect(before.listed).toEqual([reader.id, other.id].sort());
  });

  it("turning them on from an older list is refused the same way, and leaves them off", async () => {
    await healthSwitchedOn({ readers: [reader] });
    expect(await turnOffHealthAction()).toMatchObject({ ok: true }); // the readers stay on the list
    const day = daysAfter(await clubToday(), 90), before = await untouched();
    expect(await turnOnHealthAction(true, day, [other.id], [])).toEqual(CHANGED);
    expect(await turnOnHealthAction(true, day, [reader.id], [reader.id, other.id])).toEqual(CHANGED);
    expect(await healthOn()).toBe(false);
    expect(await untouched()).toEqual(before);
    expect(await turnOnHealthAction(true, day, [reader.id], [reader.id])).toMatchObject({ ok: true });
  });

  it("two saves from the same list: one is kept, and the other is told", async () => {
    await healthSwitchedOn();
    const both = await Promise.all([changeHealthReadersAction([reader.id], []), changeHealthReadersAction([other.id], [])]);
    expect(both.map((r) => r.ok).sort()).toEqual([false, true]);
    expect(await listed()).toHaveLength(1);
  });

  it("a save that waited behind a reader's sign-in being turned off is refused, and they aren't on the list", async () => {
    await healthSwitchedOn();
    /** A save pressed while `who` is being turned off: it has to wait for that, and answers once it is done. */
    const behind = async (save: () => Promise<{ ok: boolean }>, who = reader.id) => {
      let answered = false, said: Promise<{ ok: boolean }> | undefined;
      await db.transaction(async (tx) => {
        await tx.update(staffUser).set({ status: "disabled" }).where(eq(staffUser.id, who)); // as setStaffStatus() does
        await dropHealthReader(tx, who, { actor: actor(), ip: null });
        said = save().finally(() => { answered = true; });
        await Promise.race([untilALockIsAwaited(), said]);
        expect(answered).toBe(false);
      });
      return said!;
    };
    expect(await behind(() => changeHealthReadersAction([reader.id], []))).toMatchObject({ ok: false, errors: [expect.stringContaining("isn't active staff any more")] });
    expect(await listed()).toEqual([]);
    // The same when they were a reader already: the list the page was drawn with is gone.
    await db.update(staffUser).set({ status: "active" }).where(eq(staffUser.id, reader.id));
    await db.insert(healthReader).values({ staffUserId: reader.id, addedBy: admin.id });
    expect(await behind(() => changeHealthReadersAction([reader.id, other.id], [reader.id]))).toEqual(CHANGED);
    expect(await listed()).toEqual([]);
    // And when it is the Admin who pressed that is turned off: they name nobody.
    expect(await behind(() => changeHealthReadersAction([other.id], []), admin.id)).toMatchObject({ ok: false });
    expect(await listed()).toEqual([]);
    expect(outbox).toEqual([]);
  });

  it("someone turned off who was left on the list goes at the next save, and is no reader when let back in", async () => {
    await healthSwitchedOn({ readers: [reader] });
    await db.update(staffUser).set({ status: "disabled" }).where(eq(staffUser.id, reader.id)); // left by a save before this rule
    expect(await changeHealthReadersAction([other.id], [])).toMatchObject({ ok: true }); // the page never showed them
    expect(await listed()).toEqual([other.id]);
    expect((await audits("health.reader.remove")).map((r) => [r.targetId, r.after])).toEqual([[reader.id, { reason: "not_active" }]]);
    expect(await setStaffStatus(reader.id, "active", actor(), null)).toEqual({ ok: true });
    asStaff(reader);
    expect(await pageOutcome(ReadersPage)).toEqual({ notFound: true });
  });
});

describe("a guardian", () => {
  beforeEach(async () => { await healthSwitchedOn({ readers: [reader] }); });

  it("adds, reads, changes, confirms and deletes their own student's, sealed in the database and audited without a word of it", async () => {
    asParent(a.identity);
    expect(await renderPage(ParentHome)).toContain("Add Aurelio&#x27;s health details");
    const r = await saveHealthAction(String(aurelio), null, mine);
    expect(r).toMatchObject({ ok: true, saved: { details: mine } });
    const kept = await row(aurelio);
    expect(JSON.stringify(kept)).not.toMatch(new RegExp(WORD));
    expect(await stored(aurelio)).toEqual(mine);
    const page = await renderPage(GuardianPage, guardianPage(String(aurelio)));
    expect(page).toContain(`${WORD}-cashews`);
    expect(await renderPage(ParentHome)).not.toContain("Add Aurelio");
    const boxes = await renderPage(FamilyPage);
    expect(boxes).toContain(`href="/family/health/${String(aurelio)}"`);
    expect(boxes).toContain("Not added yet"); // the other student's
    for (const w of healthWords(WORD)) expect(boxes).not.toContain(w);

    await db.update(studentHealth).set({ checkedAt: new Date("2026-01-05T12:00:00Z") });
    expect(await confirmHealthAction(String(aurelio), kept!.version)).toMatchObject({ ok: true });
    expect((await row(aurelio))!.checkedAt.getTime()).toBeGreaterThan(Date.now() - 60_000);
    expect(await deleteHealthAction(String(aurelio))).toMatchObject({ ok: true });
    expect(await row(aurelio)).toBeUndefined();
    for (const action of ["health.save", "health.check", "health.delete"]) {
      expect(await audits(action), action).toEqual([expect.objectContaining({ door: "parent", actorId: a.identity.parentId, targetType: "student", targetId: String(aurelio) })]);
    }
  });

  it("says nothing to tell only by ticking it, and an empty box is said to be left blank, never none", async () => {
    asParent(a.identity);
    const contacts = mine.contacts;
    expect(await saveHealthAction(String(aurelio), null, { ...NO_DETAILS, contacts })).toMatchObject({ ok: false });
    expect(await saveHealthAction(String(aurelio), null, { ...mine, nothing: true })).toMatchObject({ ok: false, errors: [BOTH], fields: {} });
    expect(await saveHealthAction(String(aurelio), null, { ...mine, contacts: NO_DETAILS.contacts })).toMatchObject({ ok: false,
      fields: { "contact-0-name": "Enter the name of the emergency contact.", "contact-0-phone": "Enter a phone number for the emergency contact." } });
    expect(await row(aurelio)).toBeUndefined();
    expect(await saveHealthAction(String(aurelio), null, { ...mine, medicines: "", other: " \n" })).toMatchObject({ ok: true });
    for (const html of [await renderPage(GuardianPage, guardianPage(String(aurelio))), (asStaff(reader), await renderPage(OneStudentPage, guardianPage(String(aurelio))))]) {
      expect(html.split(LEFT_BLANK)).toHaveLength(3);
      expect(html).not.toMatch(/>\s*(None|N\/A|No medicines)\s*</i);
    }
    asParent(a.identity);
    expect(await saveHealthAction(String(azalea), null, { ...NO_DETAILS, nothing: true, contacts })).toMatchObject({ ok: true });
    asStaff(reader);
    expect(await renderPage(OneStudentPage, guardianPage(String(azalea)))).toContain(NOTHING_TO_TELL);
  });

  it("is refused anything that isn't the form's shape", async () => {
    asParent(a.identity);
    for (const bad of [null, "text", [], {}, { ...mine, allergies: 7 }, { ...mine, nothing: "no" }, { ...mine, contacts: [] }, { ...mine, contacts: [...mine.contacts, ...mine.contacts, ...mine.contacts] },
      { ...mine, contacts: [null] }, { ...mine, other: "x".repeat(1001) }, { ...mine, other: "x".repeat(9000) }, { ...mine, contacts: [{ ...mine.contacts[0], phone: "none" }] }]) {
      expect(await saveHealthAction(String(aurelio), null, bad)).toMatchObject({ ok: false });
    }
    for (const version of ["", 1, {}, crypto.randomUUID()]) expect(await saveHealthAction(String(aurelio), version, mine)).toMatchObject({ ok: false });
    expect(await db.select().from(studentHealth)).toEqual([]);
  });

  it("never overwrites what another guardian saved meanwhile: it is shown, and saving again replaces it", async () => {
    asParent(a.identity);
    const first = await saveHealthAction(String(aurelio), null, mine);
    if (!first.ok) throw new Error("not saved");
    const theirs = { ...mine, allergies: "Theirs" }, ours = { ...mine, allergies: "Ours" };
    expect(await saveHealthAction(String(aurelio), first.saved!.version, theirs)).toMatchObject({ ok: true });
    const refused = await saveHealthAction(String(aurelio), first.saved!.version, ours);
    expect(refused).toMatchObject({ ok: false, current: { details: theirs } });
    expect((await stored(aurelio))!.allergies).toBe("Theirs");
    expect(await saveHealthAction(String(aurelio), null, ours)).toMatchObject({ ok: false }); // opened before any was there
    expect(await confirmHealthAction(String(aurelio), first.saved!.version)).toMatchObject({ ok: false, current: { details: theirs } });
    const again = refused.ok ? "" : refused.current!.version;
    expect(await saveHealthAction(String(aurelio), again, ours)).toMatchObject({ ok: true });
    await deleteHealthAction(String(aurelio));
    expect(await saveHealthAction(String(aurelio), again, ours)).toMatchObject({ ok: false, current: null });
  });

  it("two saves at once: one is kept, and the other is told", async () => {
    asParent(a.identity);
    const both = await Promise.all([saveHealthAction(String(aurelio), null, { ...mine, allergies: "One" }), saveHealthAction(String(aurelio), null, { ...mine, allergies: "Two" })]);
    expect(both.map((r) => r.ok).sort()).toEqual([false, true]);
  });

  it("more saves waiting at once than the portal has connections all finish once they may", async () => {
    asParent(a.identity);
    let free = () => {};
    const waiting = new Promise<void>((done) => { free = done; });
    const holder = db.transaction(async (tx) => {
      await tx.select().from(student).where(eq(student.id, aurelio)).for("update");
      await waiting;
    });
    const saves = Promise.all(Array.from({ length: 12 }, () => saveHealthAction(String(aurelio), null, mine)));
    await new Promise((r) => setTimeout(r, 1500)); // time enough for each to take a connection and wait
    free();
    await holder;
    expect((await saves).filter((r) => r.ok)).toHaveLength(1);
  });

  it("a save that waited behind the family being made inactive, or the student moving, is refused and keeps nothing", async () => {
    asParent(a.identity);
    const behind = async (change: Parameters<typeof db.transaction>[0]) => {
      let save: Promise<{ ok: boolean }> | undefined;
      await db.transaction(async (tx) => {
        await change(tx);
        save = saveHealthAction(String(aurelio), null, mine);
        await new Promise((r) => setTimeout(r, 1000));
      });
      expect(await save).toMatchObject({ ok: false });
      expect(await row(aurelio)).toBeUndefined();
    };
    await behind(async (tx) => { await tx.update(family).set({ active: false }).where(eq(family.id, a.identity.familyId)); }); // the family's row alone
    await db.update(family).set({ active: true }).where(eq(family.id, a.identity.familyId));
    await behind(async (tx) => { await tx.update(student).set({ familyId: b.identity.familyId }).where(eq(student.id, aurelio)); });
  });

  it("with another family's student's id in every field, reads and changes nothing", async () => {
    await seedTheirs();
    const before = await row(barnaby);
    asParent(a.identity);
    for (const id of [String(barnaby), String(barnaby).toUpperCase(), String(b.identity.familyId), "", "1", null, {}, [String(barnaby)]]) {
      for (const r of [await saveHealthAction(id, null, mine), await saveHealthAction(id, before!.version, mine), await confirmHealthAction(id, before!.version), await deleteHealthAction(id)]) {
        expect(r).toMatchObject({ ok: false });
        expect(JSON.stringify(r)).not.toMatch(/Thistlewick|Barnaby/);
        expect(r).not.toHaveProperty("current");
      }
    }
    expect(await pageOutcome(GuardianPage, guardianPage(String(barnaby)))).toEqual({ notFound: true });
    expect(await row(barnaby)).toEqual(before);
    expect(await audits("health.save")).toEqual([]);
  });

  it("finds nothing while it is off, on or after its date, or for a student who isn't active", async () => {
    await seedMine();
    asParent(a.identity);
    const refusedNow = async () => {
      expect(await pageOutcome(GuardianPage, guardianPage(String(aurelio)))).toEqual({ notFound: true });
      expect(await saveHealthAction(String(aurelio), (await row(aurelio))?.version ?? null, mine)).toMatchObject({ ok: false });
      expect(await deleteHealthAction(String(aurelio))).toMatchObject({ ok: false });
    };
    await healthSwitchedOn({ deletesOn: await clubToday() });
    await refusedNow();
    expect(await renderPage(ParentHome)).not.toMatch(/health details/i);
    expect(await renderPage(FamilyPage)).not.toMatch(/health details/i);
    await db.delete(setting).where(eq(setting.key, "student_health"));
    await refusedNow();
    await healthSwitchedOn();
    await db.update(student).set({ active: false }).where(eq(student.id, aurelio));
    await refusedNow();
  });
});

describe("the readers", () => {
  beforeEach(async () => { await healthSwitchedOn({ readers: [reader] }); await seedMine(); await seedTheirs(); });

  const everyPage = async () => {
    const [s] = await db.insert(healthSheet).values({ tripName: "Contest", tripOn: await clubToday(), tripEndsOn: await clubToday(), studentIds: [String(aurelio)], printedBy: reader.id }).returning();
    return { sheet: s!.id, pages: [() => pageOutcome(ReadersPage), () => pageOutcome(OneStudentPage, guardianPage(String(aurelio))), () => pageOutcome(SheetPage, { params: { sheetId: s!.id } })] };
  };

  it("are the only ones: an Admin gets Not found on every page and is refused by every action, each recorded", async () => {
    const { sheet, pages } = await everyPage();
    asStaff(admin);
    for (const page of pages) expect(await page()).toEqual({ notFound: true });
    await expect(makeSheetAction({ eventId: null, name: "Trip", day: await clubToday(), studentIds: [String(aurelio)] })).rejects.toBeInstanceOf(AccessDenied);
    await expect(destroyedAction(sheet)).rejects.toBeInstanceOf(AccessDenied);
    expect((await audits("access.refused")).filter((r) => (r.after as { reason?: string }).reason === "not_health_reader")).toHaveLength(5);
    expect(await audits("health.read")).toEqual([]);
    asParent(a.identity);
    await expect(destroyedAction(sheet)).rejects.toBeInstanceOf(AccessDenied);
    asStaff(reader); // who holds no role at all
    for (const page of pages) expect(await page()).toHaveProperty("html");
    await db.delete(healthReader);
    for (const page of pages) expect(await page()).toEqual({ notFound: true });
  });

  it("see in the list who has added theirs and when, and nothing of what they hold", async () => {
    asStaff(reader);
    const html = await renderPage(ReadersPage);
    for (const name of ["Aurelio Alderquist", "Azalea Alderquist", "Barnaby Brackenmoor"]) expect(html).toContain(name);
    expect(html).toContain("Not added yet");
    for (const w of [...healthWords(WORD), ...healthWords("Thistlewick")]) expect(html).not.toContain(w);
    expect(await audits("health.read")).toEqual([]);
  });

  it("open one student's, audited by the student's id before it is read, and see one not added as not added", async () => {
    asStaff(reader);
    const html = await renderPage(OneStudentPage, guardianPage(String(aurelio)));
    expect(html).toContain(`${WORD}-inhaler`);
    expect(html).not.toContain("Thistlewick");
    expect(await audits("health.read")).toEqual([expect.objectContaining({ actorId: reader.id, targetType: "student", targetId: String(aurelio) })]);
    expect(await renderPage(OneStudentPage, guardianPage(String(azalea)))).toContain("Not added yet");
    for (const id of ["x", crypto.randomUUID()]) expect(await pageOutcome(OneStudentPage, guardianPage(id))).toEqual({ notFound: true });
    expect(await audits("health.read")).toHaveLength(2);
  });

  it("read nothing when the audit row can't be written", async () => {
    asStaff(reader);
    await db.execute(sql`CREATE FUNCTION refuse_health_read() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action = 'health.read' THEN RAISE EXCEPTION 'no audit'; END IF; RETURN NEW; END $$`);
    await db.execute(sql`CREATE TRIGGER refuse_health_read BEFORE INSERT ON audit_log FOR EACH ROW EXECUTE FUNCTION refuse_health_read()`);
    try { await expect(renderPage(OneStudentPage, guardianPage(String(aurelio)))).rejects.toThrow(); } finally {
      await db.execute(sql`DROP TRIGGER refuse_health_read ON audit_log`); await db.execute(sql`DROP FUNCTION refuse_health_read()`);
    }
  });

  it("are told when a student's can't be opened, which is never shown as nothing", async () => {
    await db.update(studentHealth).set({ detailsKeyId: "00000000" }).where(eq(studentHealth.studentId, aurelio));
    asStaff(reader);
    expect(await renderPage(OneStudentPage, guardianPage(String(aurelio)))).toContain("The portal can&#x27;t open these. Ask the family.");
    asParent(a.identity);
    const page = await renderPage(GuardianPage, guardianPage(String(aurelio)));
    expect(page).toContain("can&#x27;t open what was saved before");
    expect(page).toContain("Delete Aurelio&#x27;s health details");
    // The lists don't pass it off as in order: Family asks for it again, Home reminds, and the readers' list says so.
    expect(await renderPage(FamilyPage)).toContain("Please write these again");
    expect(await renderPage(ParentHome)).toMatch(/Aurelio&#x27;s health details/);
    asStaff(reader);
    expect(await renderPage(ReadersPage)).toContain("Can&#x27;t be opened");
    asParent(a.identity);
    // A row put under another student or family doesn't open either.
    const theirs = (await row(barnaby))!;
    await db.update(studentHealth).set({ detailsCiphertext: theirs.detailsCiphertext, detailsKeyId: theirs.detailsKeyId }).where(eq(studentHealth.studentId, aurelio));
    expect(await stored(aurelio)).toBeNull();
  });
});

describe("trip sheets", () => {
  beforeEach(async () => { await healthSwitchedOn({ readers: [reader] }); await seedMine(); await seedTheirs(); asStaff(reader); });

  it("a calendar event fills in its groups' students; the sheet has a block for each one ticked, audited as printed and read", async () => {
    const group = await seedClubGroup("Drumline", [FAMILY_A.students[0]!.qboId]);
    const event = await seedClubEvent({ title: "Marching contest", inDays: 9, groups: [group], createdBy: admin.id });
    expect(await renderPage(ReadersPage, { searchParams: { sheet: "1" } })).toContain("Marching contest");
    const made = await makeSheetAction({ eventId: event, name: "ignored", day: "ignored", studentIds: [String(aurelio), String(azalea)] });
    if (!made.ok) throw new Error(made.errors.join());
    expect(await renderPage(ReadersPage)).toContain(`href="/staff/student-health/sheets/${made.id}"`); // the way back to it, until the trip is over
    const html = await renderPage(SheetPage, { params: { sheetId: made.id } });
    for (const w of ["Marching contest", "Rae Reader", "Destroy this after the trip.", `${WORD}-cashews`, "Not added. Ask the family before the trip."]) expect(html).toContain(w);
    expect(html).not.toContain("Thistlewick");
    const [printed] = await audits("health.sheet.print");
    expect(printed).toMatchObject({ actorId: reader.id, targetId: made.id, after: { trip: "Marching contest", studentIds: [String(aurelio), String(azalea)] } });
    expect((await audits("health.read")).map((r) => [r.targetId, (r.after as { sheet: string }).sheet]).sort()).toEqual([[String(aurelio), made.id], [String(azalea), made.id]].sort());
    const [kept] = await db.select().from(healthSheet);
    expect(JSON.stringify(kept)).not.toContain(WORD);
  });

  it("refuses no students, one who isn't active, a past day and an event that isn't coming", async () => {
    const today = await clubToday(), ids = [String(aurelio)];
    await db.update(student).set({ active: false }).where(eq(student.id, azalea));
    for (const bad of [null, {}, { eventId: null, name: "Trip", day: today, studentIds: [] }, { eventId: null, name: "Trip", day: today, studentIds: [String(azalea)] }, { eventId: null, name: "Trip", day: today, studentIds: ["x"] },
      { eventId: null, name: " ", day: today, studentIds: ids }, { eventId: null, name: "Trip", day: daysAfter(today, -1), studentIds: ids }, { eventId: null, name: "Trip", day: "2027-13-01", studentIds: ids },
      { eventId: null, name: "Trip", day: "2027-02-30", studentIds: ids }, { eventId: null, name: "Trip", day: daysAfter(today, 400), studentIds: ids },
      { eventId: crypto.randomUUID(), studentIds: ids }]) expect(await makeSheetAction(bad), JSON.stringify(bad)).toMatchObject({ ok: false });
    expect(await db.select().from(healthSheet)).toEqual([]);
  });

  it("from the day after the trip it opens no more and waits on the reader's home until marked destroyed, even once health details are off", async () => {
    const today = await clubToday();
    const made = await makeSheetAction({ eventId: null, name: "Bowl trip", day: today, studentIds: [String(aurelio)] });
    if (!made.ok) throw new Error(made.errors.join());
    expect(await destroyedAction(made.id)).toMatchObject({ ok: false }); // the trip isn't over
    expect(await renderPage(StaffHome)).not.toContain("to destroy");
    await db.update(healthSheet).set({ tripOn: daysAfter(today, -1), tripEndsOn: daysAfter(today, -1) });
    expect(await pageOutcome(SheetPage, { params: { sheetId: made.id } })).toEqual({ notFound: true });
    expect(await renderPage(StaffHome)).toContain("1 trip sheet to destroy");
    expect(await renderPage(ReadersPage)).not.toContain(`/student-health/sheets/${made.id}`);
    await db.delete(setting).where(eq(setting.key, "student_health"));
    const list = await renderPage(ReadersPage);
    expect(list).toContain("Bowl trip");
    expect(list).not.toContain("Aurelio");
    expect(await makeSheetAction({ eventId: null, name: "Again", day: today, studentIds: [String(aurelio)] })).toMatchObject({ ok: false });
    asStaff(admin);
    expect(await renderPage(StaffHome)).not.toContain("to destroy");
    asStaff(reader);
    expect(await destroyedAction(made.id)).toMatchObject({ ok: true });
    expect(await destroyedAction(made.id)).toMatchObject({ ok: false });
    expect((await db.select().from(healthSheet))[0]).toMatchObject({ destroyedBy: reader.id });
    expect(await audits("health.sheet.destroyed")).toHaveLength(1);
    expect(await pageOutcome(ReadersPage)).toEqual({ notFound: true }); // nothing left to show
  });
});

describe("deleting", () => {
  beforeEach(async () => { await healthSwitchedOn({ readers: [reader] }); await seedMine(); await seedMine(azalea); await seedTheirs(); });
  const reasons = async () => (await audits("health.delete")).map((r) => [r.targetId, (r.after as { reason: string }).reason]);

  it("a student made inactive by hand loses theirs in the same change, and nobody else does", async () => {
    await accountingOff();
    expect(await changeByHand({ op: "deactivate_student", studentId: String(aurelio) }, op())).toMatchObject({ ok: true });
    expect(await row(aurelio)).toBeUndefined();
    expect(await row(azalea)).toBeDefined();
    expect(await reasons()).toEqual([[String(aurelio), "inactive"]]);
  });

  it("a family made inactive by hand loses all of theirs", async () => {
    await accountingOff();
    expect(await changeByHand({ op: "deactivate_family", familyId: String(a.identity.familyId) }, op())).toMatchObject({ ok: true });
    expect((await db.select().from(studentHealth)).map((r) => r.studentId)).toEqual([barnaby]);
  });

  it("a student moved to another family loses theirs: the new family's guardians never see what the old one's wrote", async () => {
    await accountingOff();
    expect(await moveByHand(String(aurelio), String(b.identity.familyId), op())).toMatchObject({ ok: true });
    expect(await row(aurelio)).toBeUndefined();
    expect(await reasons()).toEqual([[String(aurelio), "moved"]]);
    asParent(b.identity);
    const html = await renderPage(GuardianPage, guardianPage(String(aurelio)));
    for (const w of healthWords(WORD)) expect(html).not.toContain(w);
  });

  it("the roster's import does the same for one the books made inactive or moved", async () => {
    const [s1, s2] = FAMILY_A.students;
    await db.update(qboCustomer).set({ active: false }).where(eq(qboCustomer.qboId, s1!.qboId));
    await db.update(qboCustomer).set({ parentQboId: FAMILY_B.family.qboId }).where(eq(qboCustomer.qboId, s2!.qboId));
    await syncAppRecords();
    expect(await db.select({ active: student.active }).from(student).where(eq(student.id, aurelio))).toEqual([{ active: false }]);
    expect(await reasons()).toEqual(expect.arrayContaining([[String(aurelio), "inactive"], [String(azalea), "moved"]]));
    expect((await db.select().from(studentHealth)).map((r) => r.studentId)).toEqual([barnaby]);
  });

  it("the screens that do it say so for every student alike, and only while health details are on", async () => {
    await accountingOff();
    await db.delete(studentHealth).where(eq(studentHealth.studentId, aurelio));
    asStaff(admin);
    const page = () => renderPage(RosterEntryPage, { params: { id: String(a.identity.familyId) } });
    const html = await page(); // the moves are in the open; the make-inactives say it once pressed (tests/unit/health-forgotten.test.ts holds each to it)
    expect(html.split("Any health details for this student are deleted.")).toHaveLength(1 + FAMILY_A.students.length);
    expect(renderToStaticMarkup(await HealthNote({ of: "its students" }))).toContain("Any health details for its students are deleted.");
    for (const w of healthWords(WORD)) expect(html).not.toContain(w);
    await db.delete(setting).where(eq(setting.key, "student_health"));
    expect(await page()).not.toContain("health details");
  });

  it("the club's date begins at the club's own midnight, not the server's", async () => {
    const until = (await storedHealth()).deletesOn!;
    const { timeZone } = await getClubSettings();
    // The first instant of that day in the club's zone, to the minute.
    let at = Date.parse(`${until}T00:00:00Z`) - 14 * 3_600_000;
    while (calendarDayIn(timeZone, new Date(at)) < until) at += 60_000;
    expect(await runHealthJob(new Date(at - 1000))).toMatchObject({ deleted: 0 });
    expect(await runHealthJob(new Date(at))).toMatchObject({ deleted: 3 });
  });

  it("on the club's date the worker deletes everyone's, turns it off and tells the Admins once", async () => {
    await seedWorkingMail();
    const until = (await storedHealth()).deletesOn!;
    const at = (day: string) => new Date(`${day}T18:00:00Z`);
    expect(await runHealthJob(at(daysAfter(until, -1)))).toEqual({ deleted: 0, resealed: 0, unreadable: 0 });
    expect(await runHealthJob(at(until))).toEqual({ deleted: 3, resealed: 0, unreadable: 0 });
    expect(await db.select().from(studentHealth)).toEqual([]);
    expect((await storedHealth()).on).toBe(false);
    expect(outbox.map((m) => m.to)).toEqual([admin.email]);
    expect(await reasons()).toEqual([["student_health", "date"]]);
    await runHealthJob(at(daysAfter(until, 1)));
    expect(outbox).toHaveLength(1);
  });

  it("the worker clears what a restored backup brings back: a student's who has left since, and everyone's once it is off", async () => {
    await db.update(student).set({ active: false }).where(eq(student.id, aurelio));
    await db.update(studentHealth).set({ familyId: b.identity.familyId }).where(eq(studentHealth.studentId, azalea));
    expect(await runHealthJob()).toMatchObject({ deleted: 2 });
    expect((await db.select().from(studentHealth)).map((r) => r.studentId)).toEqual([barnaby]);
    await db.delete(setting).where(eq(setting.key, "student_health"));
    expect(await runHealthJob()).toMatchObject({ deleted: 1 });
  });
});

describe("what a family wrote stays where it belongs", () => {
  it("is in no email, audit row, log or table but the one sealed value, after everything that can be done with it", async () => {
    await seedWorkingMail();
    asStaff(admin);
    const day = daysAfter(await clubToday(), 30);
    await turnOnHealthAction(true, day, [reader.id], []);
    asParent(a.identity);
    const r = await saveHealthAction(String(aurelio), null, mine);
    if (!r.ok) throw new Error(r.errors.join());
    await saveHealthAction(String(aurelio), null, mine); // refused
    await saveHealthAction(String(barnaby), null, mine); // refused
    await saveHealthAction(String(aurelio), r.saved!.version, { ...mine, nothing: true }); // refused
    await confirmHealthAction(String(aurelio), r.saved!.version);
    await saveHealthAction(String(azalea), null, mine);
    asStaff(reader);
    await renderPage(OneStudentPage, guardianPage(String(aurelio)));
    const made = await makeSheetAction({ eventId: null, name: "Trip", day: await clubToday(), studentIds: [String(aurelio), String(azalea)] });
    if (made.ok) await renderPage(SheetPage, { params: { sheetId: made.id } });
    asParent(a.identity);
    await deleteHealthAction(String(azalea));
    await runHealthJob(new Date(`${daysAfter(day, -1)}T18:00:00Z`));

    const tables = await db.execute<{ name: string }>(sql`SELECT quote_ident(c.relname) AS name FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'`);
    const everything: string[] = [...said, ...outbox.map((m) => JSON.stringify(m))];
    for (const t of tables) everything.push(...(await db.execute<{ r: string }>(sql.raw(`SELECT t::text AS r FROM ${t.name} t`))).map((x) => `${t.name}: ${x.r}`));
    expect(everything.length).toBeGreaterThan(20);
    const found = everything.filter((text) => [WORD, "red pouch", "512-555-0147"].some((w) => text.includes(w)));
    expect(found).toEqual([]);
    expect(await stored(aurelio)).toEqual(mine); // still there to be found, sealed
    expect(createSecretBox({ current: env.SETTINGS_ENCRYPTION_KEY }).currentKeyId).toBe((await row(aurelio))!.detailsKeyId);
    expect(await db.select().from(auditLog).where(and(eq(auditLog.action, "health.save")))).toHaveLength(2);
  });
});
