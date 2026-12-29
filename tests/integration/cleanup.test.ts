import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));

import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { absenceMail, accountingLink, auditLog, backupRequest, calendarMail, clubEvent, clubMessage, eventAbsence, eventAttendance, family, familyMoney, guardianRequest, registration, registrationAsk, registrationStudent, jobRun, messageFile, messageMail, messageScheduled, messageVersion, messageVersionFile, parentAuthenticator, parentAuthSession, parentBackupCode, parentAuthVerification, qboBillCheck, qboCallCount, parentDevice, parentEmailChange, parentSigninToken, staffSigninToken, rateLimitEvent, setting, signinCode, staffAuthSession, staffAuthUser, staffAuthVerification, storeItem, storePhoto, student, writeQueue } from "@/lib/db/schema";
import * as schema from "@/lib/db/schema";
import type { BuyoutState } from "@/lib/db/schema";
import { getTableName, is } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";
import { CALL_COUNT_DAYS, GUARDIAN_REQUEST_DAYS, REGISTRATION_ASK_DAYS, REGISTRATION_DAYS, STAFF_LINK_DAYS, cleanUp, runCleanup, describeCleanup, sweepExpiredChallenges, CHALLENGE_SWEEP_JOB, CLEANED_TABLES, KEPT_TABLES, CLEANUP_JOB, RETIRED_SETTINGS, FINISHED_WRITES_DAYS, HELD_MESSAGE_FILE_HOURS, HELD_STORE_PHOTO_HOURS, JOB_HISTORY_DAYS, MESSAGE_MAIL_DAYS, ABSENCE_MAIL_DAYS, CALENDAR_MAIL_DAYS, BACKUP_REQUEST_DAYS, REMINDER_CLAIM_DAYS, type CleanupCounts } from "@/lib/jobs/cleanup";
import { CHALLENGE_SWEEP_MARK, markJob, readMark } from "@/lib/jobs/marks";
import { runDueJobs } from "@/lib/jobs/runner";
import { RATE_LIMITS } from "@/lib/parents/rate-limit";
import { CODE_TTL_MS, RESEND_AFTER_MS } from "@/lib/parents/signin-codes";
import { AUTHENTICATOR_SETUP_LIFE_MS } from "@/lib/parents/authenticator";
import { EMAIL_CHANGE_TTL_MS } from "@/lib/parents/email-change";
import { ROSTER_JOB } from "@/plugins/quickbooks/books/refresh";
import { accountingOff, resetDb, seedParent, seedParentSession, seedStaff } from "../helpers/db";
import { DUES_ITEM, FAR_OFF, seedPayment } from "../helpers/bills";
import { seedBuyoutRequirement } from "../helpers/buyouts";
import { seedScheduled } from "../helpers/messages";
import { addToCache, fam } from "../helpers/roster-cache";
import { recordOfCustomer } from "../helpers/app-records";
import { QUICKBOOKS } from "@/lib/families/ids";
import { setRosterSource } from "@/plugins/quickbooks/books/source";

/** The company the roster cache is marked as read from, in the money tests: the app's records are made from it. */
const MONEY_COMPANY = "4620000000000001";

const NOW = new Date("2026-11-15T12:00:00.000Z");
const at = (ms: number) => new Date(NOW.getTime() + ms);
const SEC = 1000, DAY = 86_400_000;
const NOTHING: CleanupCounts = { staffSessions: 0, parentSessions: 0, signinCodes: 0, signinLinks: 0, staffLinks: 0, unfinishedAuthenticators: 0, spentBackupCodes: 0, rememberedDevices: 0, rateLimitEvents: 0, emailChanges: 0, familyMoney: 0, jobRuns: 0, reminderClaims: 0, writeQueue: 0, verifications: 0, retiredSettings: 0, heldMessageFiles: 0, messageMail: 0, calendarMail: 0, absenceReasons: 0, absences: 0, attendance: 0, absenceMail: 0, backupRequests: 0, heldStorePhotos: 0, shipAddresses: 0, storeMail: 0, shopBuyers: 0, callCounts: 0, billChecks: 0, guardianRequests: 0, registrationAsks: 0, registrations: 0 };
const clean = (now = NOW) => db.transaction((tx) => cleanUp(tx, now));

async function staffSession(id: string, expiresAt: Date) {
  await db.insert(staffAuthUser).values({ id: "s1", name: "Sam", email: "sam@club.org", emailVerified: true }).onConflictDoNothing();
  await db.insert(staffAuthSession).values({ id, token: `t-${id}`, userId: "s1", expiresAt });
}
const ids = async <T extends { id: unknown }>(rows: Promise<T[]>) => (await rows).map((r) => String(r.id)).sort();

describe("the daily clean-up knows every table", () => {
  it("names each table of the schema once: cleaned, or kept with a reason", () => {
    const tables = Object.values(schema).filter((v) => is(v, PgTable)).map((t) => getTableName(t as PgTable)).sort();
    const named = [...CLEANED_TABLES, ...Object.keys(KEPT_TABLES)].sort();
    expect(named).toEqual(tables);
    for (const why of Object.values(KEPT_TABLES)) expect(why.length).toBeGreaterThan(0);
  });
});

describe("the daily clean-up deletes only what is past use", () => {
  beforeEach(async () => { await resetDb(); });

  it("removes nothing from an empty portal, and nothing that is still alive", async () => {
    expect(await clean()).toEqual(NOTHING);
    const ana = await seedParent({ name: "Ana" });
    await seedParentSession(ana.authUserId, { expiresAt: at(90 * DAY) });
    await staffSession("live", at(7 * DAY));
    await db.insert(signinCode).values({ parentId: ana.id, codeHash: "h", expiresAt: at(CODE_TTL_MS), createdAt: NOW });
    await db.insert(parentSigninToken).values({ parentId: ana.id, purpose: "setup", tokenHash: "link", expiresAt: at(7 * DAY) });
    await db.insert(parentDevice).values({ parentId: ana.id, tokenHash: "device", expiresAt: at(90 * DAY) });
    // An app in force and an unspent backup code, however old: neither has a life of its own.
    await db.insert(parentAuthenticator).values({ parentId: ana.id, secretCiphertext: "sealed", secretKeyId: "k", confirmedAt: at(-400 * DAY), createdAt: at(-400 * DAY) });
    await db.insert(parentBackupCode).values({ parentId: ana.id, codeHash: "backup", createdAt: at(-400 * DAY) });
    await db.insert(rateLimitEvent).values({ kind: "code_send_ip", subject: "203.0.113.7", at: NOW });
    await db.insert(parentEmailChange).values({ parentId: ana.id, newEmail: "new@example.com", tokenHash: "tok", expiresAt: at(EMAIL_CHANGE_TTL_MS) });
    await db.insert(jobRun).values({ job: ROSTER_JOB, startedAt: NOW, finishedAt: NOW, outcome: "ok", startedBy: "worker" });
    expect(await clean()).toEqual(NOTHING);
  });

  it("sessions, both doors: one that ran out a second ago goes, one with a second left stays", async () => {
    const ana = await seedParent({ name: "Ana" });
    const gone = await seedParentSession(ana.authUserId, { expiresAt: at(-SEC) });
    const edge = await seedParentSession(ana.authUserId, { expiresAt: NOW });
    const kept = await seedParentSession(ana.authUserId, { expiresAt: at(SEC) });
    await staffSession("gone", at(-SEC)); await staffSession("edge", NOW); await staffSession("kept", at(SEC));
    expect(await clean()).toEqual({ ...NOTHING, staffSessions: 1, parentSessions: 1 });
    expect(await ids(db.select({ id: parentAuthSession.id }).from(parentAuthSession))).toEqual([edge.id, kept.id].sort());
    expect(await ids(db.select({ id: staffAuthSession.id }).from(staffAuthSession))).toEqual(["edge", "kept"]);
    expect(gone.id).not.toBe(kept.id);
  });

  it("sign-in codes: an unused one goes once expired, a spent one once a code's life has passed since it was spent", async () => {
    // A spent code is kept for a code's life after it was spent: the sign-in that spent it reads it again at its last
    // check (signinStands()) and refuses when it is gone, which only a reset means to cause. And never one young enough
    // to hold back the next send.
    const people = await Promise.all(["a", "b", "c", "d", "e", "f", "g", "h", "i"].map((n) => seedParent({ name: n })));
    const code = async (i: number, v: { expiresAt: Date; createdAt: Date; usedAt?: Date }) =>
      (await db.insert(signinCode).values({ parentId: people[i]!.id, codeHash: `h${i}`, ...v }).returning({ id: signinCode.id }))[0]!.id;
    const expiredGone = await code(0, { createdAt: at(-CODE_TTL_MS - SEC), expiresAt: at(-SEC) });
    const expiresNow = await code(1, { createdAt: at(-CODE_TTL_MS), expiresAt: NOW });
    const secondLeft = await code(2, { createdAt: at(-CODE_TTL_MS + SEC), expiresAt: at(SEC) });
    // Spent a second ago, three minutes after it was made: the sign-in that spent it may not have made its last check yet.
    const spentJustNow = await code(3, { createdAt: at(-3 * 60_000), expiresAt: at(CODE_TTL_MS - 3 * 60_000), usedAt: at(-SEC) });
    const usedYoung = await code(4, { createdAt: at(-RESEND_AFTER_MS + SEC), expiresAt: at(CODE_TTL_MS - RESEND_AFTER_MS + SEC), usedAt: at(-SEC) });
    const usedAtEdge = await code(5, { createdAt: at(-RESEND_AFTER_MS), expiresAt: at(CODE_TTL_MS - RESEND_AFTER_MS), usedAt: at(-SEC) });
    const spentLongAgo = await code(6, { createdAt: at(-CODE_TTL_MS - 2 * SEC), expiresAt: at(-2 * SEC), usedAt: at(-CODE_TTL_MS - SEC) });
    const spentALifeAgo = await code(7, { createdAt: at(-CODE_TTL_MS - 2 * SEC), expiresAt: at(-2 * SEC), usedAt: at(-CODE_TTL_MS) });
    // Spent in its last seconds and expired since: still inside a code's life from when it was spent.
    const spentThenExpired = await code(8, { createdAt: at(-CODE_TTL_MS - SEC), expiresAt: at(-SEC), usedAt: at(-2 * SEC) });
    expect(await clean()).toEqual({ ...NOTHING, signinCodes: 2 });
    const left = await ids(db.select({ id: signinCode.id }).from(signinCode));
    expect(left).toEqual([expiresNow, secondLeft, spentJustNow, usedYoung, usedAtEdge, spentALifeAgo, spentThenExpired].sort());
    expect(left).not.toContain(expiredGone); expect(left).not.toContain(spentLongAgo);
  });

  it("staff set-up links: one goes 30 days past its expiry, used or not, and stays until then", async () => {
    const link = async (n: string, expiresAt: Date, usedAt: Date | null = null) => {
      const s = await seedStaff({ email: `${n}@example.org`, status: "invited" });
      return String((await db.insert(staffSigninToken).values({ purpose: "setup", staffUserId: s.id, tokenHash: n, expiresAt, usedAt }).returning({ id: staffSigninToken.id }))[0]!.id);
    };
    await link("gone", at(-STAFF_LINK_DAYS * DAY - SEC));
    await link("used-gone", at(-STAFF_LINK_DAYS * DAY - SEC), at(-32 * DAY));
    const kept = [await link("edge", at(-STAFF_LINK_DAYS * DAY)), await link("expired", at(-SEC)), await link("used", at(DAY), at(-SEC)), await link("live", at(DAY))];
    expect(await clean()).toEqual({ ...NOTHING, staffLinks: 2 });
    expect(await ids(db.select({ id: staffSigninToken.id }).from(staffSigninToken))).toEqual(kept.sort());
  });

  it("set-up and reset links: one spent over a code's life ago goes, and an unused one that expired a second ago; one spent since (expired or not), or with a second left, stays", async () => {
    // The sign-in release's one-time links, seeded here as the request page and the link's form store them. One unused
    // link per person and purpose, so each person below holds at most one unused one of each. A spent link stays for a
    // code's life after it was spent (slice SI-3a): a set-up link's sign-in reads it again at its last check.
    const people = await Promise.all(["a", "b", "c", "d", "e"].map((n) => seedParent({ name: n })));
    const link = async (i: number, purpose: "setup" | "reset", v: { expiresAt: Date; usedAt?: Date }) =>
      String((await db.insert(parentSigninToken).values({ parentId: people[i]!.id, purpose, tokenHash: `h${i}${purpose}`, createdAt: at(-DAY), ...v })
        .returning({ id: parentSigninToken.id }))[0]!.id);
    const expiredGone = await link(0, "setup", { expiresAt: at(-SEC) });
    const usedGone = await link(1, "reset", { expiresAt: at(DAY), usedAt: at(-CODE_TTL_MS - SEC) });
    const usedAndExpired = await link(1, "setup", { expiresAt: at(-DAY), usedAt: at(-2 * DAY) });
    const expiresNow = await link(2, "setup", { expiresAt: NOW });
    const secondLeft = await link(3, "reset", { expiresAt: at(SEC) });
    const setupBesideReset = await link(3, "setup", { expiresAt: at(7 * DAY) });
    const spentJustNow = await link(4, "setup", { expiresAt: at(DAY), usedAt: at(-SEC) });
    const spentALifeAgo = await link(4, "reset", { expiresAt: at(DAY), usedAt: at(-CODE_TTL_MS) });
    // Spent a second before it expired, a second ago: its sign-in may still be reading it again, so it stays.
    const spentThenExpired = await link(2, "reset", { expiresAt: at(-SEC), usedAt: at(-2 * SEC) });
    expect(await clean()).toEqual({ ...NOTHING, signinLinks: 3 });
    const left = await ids(db.select({ id: parentSigninToken.id }).from(parentSigninToken));
    expect(left).toEqual([expiresNow, secondLeft, setupBesideReset, spentJustNow, spentALifeAgo, spentThenExpired].sort());
    for (const gone of [expiredGone, usedGone, usedAndExpired]) expect(left).not.toContain(gone);
    expect(describeCleanup({ ...NOTHING, signinLinks: 1 })).toBe("Removed 1 used or expired password link.");
    expect(describeCleanup({ ...NOTHING, signinLinks: 3 })).toBe("Removed 3 used or expired password links.");
  });

  it("remembered devices: one that expired a second ago goes, one with a second left stays, however long ago either was used", async () => {
    const ana = await seedParent({ name: "Ana" });
    const device = async (tokenHash: string, expiresAt: Date, lastUsedAt: Date) =>
      String((await db.insert(parentDevice).values({ parentId: ana.id, tokenHash, createdAt: at(-100 * DAY), lastUsedAt, expiresAt })
        .returning({ id: parentDevice.id }))[0]!.id);
    const gone = await device("d-gone", at(-SEC), at(-SEC));
    const edge = await device("d-edge", NOW, at(-90 * DAY));
    const kept = await device("d-kept", at(SEC), at(-90 * DAY));
    expect(await clean()).toEqual({ ...NOTHING, rememberedDevices: 1 });
    expect(await ids(db.select({ id: parentDevice.id }).from(parentDevice))).toEqual([edge, kept].sort());
    expect([edge, kept]).not.toContain(gone);
    expect(describeCleanup({ ...NOTHING, rememberedDevices: 2 })).toBe("Removed 2 expired remembered devices.");
  });

  it("authenticator apps: an unfinished set-up older than its life goes, one a second younger or at its edge stays, and an app in force stays however old", async () => {
    // One app per person (slice SI-6a), so each row below is another person's.
    const people = await Promise.all(["a", "b", "c", "d"].map((n) => seedParent({ name: n })));
    const app = async (i: number, v: { createdAt: Date; confirmedAt?: Date }) =>
      String((await db.insert(parentAuthenticator).values({ parentId: people[i]!.id, secretCiphertext: `sealed${i}`, secretKeyId: "k", ...v })
        .returning({ id: parentAuthenticator.id }))[0]!.id);
    const gone = await app(0, { createdAt: at(-AUTHENTICATOR_SETUP_LIFE_MS - SEC) });
    const edge = await app(1, { createdAt: at(-AUTHENTICATOR_SETUP_LIFE_MS) });
    const young = await app(2, { createdAt: at(-AUTHENTICATOR_SETUP_LIFE_MS + SEC) });
    const inForce = await app(3, { createdAt: at(-400 * DAY), confirmedAt: at(-400 * DAY + 60_000) });
    expect(await clean()).toEqual({ ...NOTHING, unfinishedAuthenticators: 1 });
    expect(await ids(db.select({ id: parentAuthenticator.id }).from(parentAuthenticator))).toEqual([edge, young, inForce].sort());
    expect([edge, young, inForce]).not.toContain(gone);
    expect(describeCleanup({ ...NOTHING, unfinishedAuthenticators: 1 })).toBe("Removed 1 unfinished authenticator app set-up.");
  });

  it("backup codes: one spent over a code's life ago goes, one spent since or at the edge stays, and an unspent one stays however old", async () => {
    // A spent backup code is kept for a code's life, as a spent sign-in code is: the sign-in that spent it reads it again
    // at its last check (signinStands()).
    const ana = await seedParent({ name: "Ana" });
    const code = async (codeHash: string, usedAt: Date | null) =>
      String((await db.insert(parentBackupCode).values({ parentId: ana.id, codeHash, createdAt: at(-100 * DAY), usedAt })
        .returning({ id: parentBackupCode.id }))[0]!.id);
    const gone = await code("b-gone", at(-CODE_TTL_MS - SEC));
    const edge = await code("b-edge", at(-CODE_TTL_MS));
    const young = await code("b-young", at(-CODE_TTL_MS + SEC));
    const unspent = await code("b-unspent", null);
    expect(await clean()).toEqual({ ...NOTHING, spentBackupCodes: 1 });
    expect(await ids(db.select({ id: parentBackupCode.id }).from(parentBackupCode))).toEqual([edge, young, unspent].sort());
    expect([edge, young, unspent]).not.toContain(gone);
    expect(describeCleanup({ ...NOTHING, spentBackupCodes: 2 })).toBe("Removed 2 used backup codes.");
  });

  it("rate-limit records: only those outside their kind's window, an unknown kind after the longest window", async () => {
    const w = RATE_LIMITS.code_send_email.windowMs;
    const longest = Math.max(...Object.values(RATE_LIMITS).map((l) => l.windowMs));
    const rows = await db.insert(rateLimitEvent).values([
      { kind: "code_send_email", subject: "ana@example.com", at: at(-w - SEC) },   // gone
      { kind: "code_send_email", subject: "ana@example.com", at: at(-w) },         // the edge: stays
      { kind: "code_send_email", subject: "ana@example.com", at: at(-w + SEC), refusalAudited: true }, // inside: stays
      { kind: "code_send_ip", subject: "203.0.113.7", at: at(-RATE_LIMITS.code_send_ip.windowMs - SEC) }, // gone
      { kind: "code_check_ip", subject: "203.0.113.7", at: at(-RATE_LIMITS.code_check_ip.windowMs + SEC) }, // stays
      { kind: "from_a_later_version", subject: "x", at: at(-longest - SEC) },      // gone
      { kind: "from_a_later_version", subject: "x", at: at(-longest + SEC) },      // stays
      // A parent's own contact edits are counted in the same table, a save over an hour: each kind goes by its own window.
      { kind: "contact_save_parent", subject: "p-1", at: at(-w - SEC) },           // past the sign-in window, inside its own: stays
      { kind: "contact_save_parent", subject: "p-1", at: at(-RATE_LIMITS.contact_save_parent.windowMs - SEC) }, // gone
      // A kind RATE_LIMITS names no more (contact_open_parent, retired) goes as an unknown one does, after the longest window.
      { kind: "contact_open_parent", subject: "p-1", at: at(-longest + SEC) },     // stays
      { kind: "contact_open_parent", subject: "p-1", at: at(-longest - SEC) },     // gone
    ]).returning({ id: rateLimitEvent.id });
    expect(RATE_LIMITS.contact_save_parent.windowMs).toBeGreaterThan(w);
    expect(await clean()).toEqual({ ...NOTHING, rateLimitEvents: 5 });
    expect(await ids(db.select({ id: rateLimitEvent.id }).from(rateLimitEvent))).toEqual([rows[1], rows[2], rows[4], rows[6], rows[7], rows[9]].map((r) => String(r!.id)).sort());
  });

  it("email changes: an expired link goes, confirmed or not; one with a second left stays", async () => {
    const people = await Promise.all(["a", "b", "c", "d"].map((n) => seedParent({ name: n })));
    const change = async (i: number, expiresAt: Date, usedAt?: Date) =>
      (await db.insert(parentEmailChange).values({ parentId: people[i]!.id, newEmail: `n${i}@example.com`, tokenHash: `t${i}`, expiresAt, usedAt }).returning({ id: parentEmailChange.id }))[0]!.id;
    await change(0, at(-SEC));
    await change(1, at(-SEC), at(-DAY));
    const edge = await change(2, NOW);
    const kept = await change(3, at(SEC), at(-SEC));
    expect(await clean()).toEqual({ ...NOTHING, emailChanges: 2 });
    expect(await ids(db.select({ id: parentEmailChange.id }).from(parentEmailChange))).toEqual([edge, kept].sort());
  });

  it("checks of who to bill: one read over a day ago goes, a newer one stays", async () => {
    const requirementId = await seedPayment(), staff = [await seedStaff({ email: "ada@club.org" }), await seedStaff({ email: "bo@club.org" })];
    const check = async (who: number, readAt: Date) => (await db.insert(qboBillCheck).values({ staffUserId: staff[who]!.id, requirementId, realmId: MONEY_COMPANY, itemQboId: DUES_ITEM, amountCents: 15000, dueOn: FAR_OFF,
      countFrom: "2026-08-01", readAt, found: {} }).returning({ id: qboBillCheck.id }))[0]!.id;
    await check(0, at(-DAY - SEC));
    const kept = await check(1, at(-DAY));
    expect(await clean()).toEqual({ ...NOTHING, billChecks: 1 });
    expect(await ids(db.select({ id: qboBillCheck.id }).from(qboBillCheck))).toEqual([kept]);
  });

  it("money: figures for a family whose customer the roster cache no longer holds go; a family still in it keeps its own", async () => {
    await db.transaction((tx) => setRosterSource(tx, MONEY_COMPANY));
    await addToCache([fam("F1", "Rivera Family"), fam("F2", "Chenoweth Family", { active: false })]);
    // Each row is kept by the app's family; F-LEFT's record is linked to a customer the cache doesn't hold, and F-ELSEWHERE's
    // only to a customer of another company (whose number the cache happens to hold).
    const [f1, f2, left] = [await recordOfCustomer("F1", "family"), await recordOfCustomer("F2", "family"), await recordOfCustomer("F-LEFT", "family")];
    const [elsewhere] = await db.insert(family).values({ name: null, active: false }).returning({ id: family.id });
    await db.insert(accountingLink).values({ system: QUICKBOOKS, realmId: "4620000000000999", customerId: "F1", familyId: elsewhere!.id, origin: "carried_over" });
    await db.insert(familyMoney).values([{ familyId: f1, totalCents: 100 }, { familyId: f2, totalCents: 200 }, { familyId: left, totalCents: 300 }, { familyId: elsewhere!.id, totalCents: 400 }]);
    expect(await clean()).toEqual({ ...NOTHING, familyMoney: 2 });
    // An inactive family (its customer and its record) is still in the cache: its row is not this job's to judge
    // (family-money.ts refuses to show it).
    expect((await db.select().from(familyMoney)).map((r) => String(r.familyId)).sort()).toEqual([String(f1), String(f2)].sort());
  });

  it("money: nothing goes while the roster cache holds no customers at all", async () => {
    await db.transaction((tx) => setRosterSource(tx, MONEY_COMPANY));
    await db.insert(familyMoney).values([{ familyId: await recordOfCustomer("F1", "family"), totalCents: 100 }]);
    expect(await clean()).toEqual(NOTHING);
    expect(await db.select().from(familyMoney)).toHaveLength(1);
  });

  it("job history: older than 90 days goes, except each job's newest run and its newest run that worked", async () => {
    const old = at(-JOB_HISTORY_DAYS * DAY - SEC), edge = at(-JOB_HISTORY_DAYS * DAY), recent = at(-JOB_HISTORY_DAYS * DAY + SEC);
    const run = async (job: string, startedAt: Date, outcome: "ok" | "failed") =>
      String((await db.insert(jobRun).values({ job, startedAt, finishedAt: startedAt, outcome, startedBy: "worker" }).returning({ id: jobRun.id }))[0]!.id);
    const goneOk = await run("roster.refresh", at(-200 * DAY), "ok");
    const lastOk = await run("roster.refresh", at(-150 * DAY), "ok");        // old, but the newest that worked: stays
    const goneFailed = await run("roster.refresh", at(-120 * DAY), "failed");
    const newestFailed = await run("roster.refresh", at(-100 * DAY), "failed"); // old, but the job's newest run: stays
    const oneSecondOver = await run("quickbooks.token_refresh", old, "ok");
    const onTheEdge = await run("quickbooks.token_refresh", edge, "ok");
    const inside = await run("quickbooks.token_refresh", recent, "ok");
    const only = await run("parents.welcome", at(-400 * DAY), "failed");     // a job's only run: stays
    expect(await clean()).toEqual({ ...NOTHING, jobRuns: 3 });
    const left = await ids(db.select({ id: jobRun.id }).from(jobRun));
    expect(left).toEqual([lastOk, newestFailed, onTheEdge, inside, only].sort());
    for (const gone of [goneOk, goneFailed, oneSecondOver]) expect(left).not.toContain(gone);
  });

  it("reminder records: claims and rounds older than a year go, one a second inside it stays; signed forms' evidence never goes", async () => {
    const year = REMINDER_CLAIM_DAYS * DAY, requirementId = crypto.randomUUID(), parentId = crypto.randomUUID();
    const [old] = await db.insert(schema.formReminderClaim).values({ requirementId, parentId, onDate: "2025-11-01", createdAt: at(-year - SEC) }).returning();
    const [edge] = await db.insert(schema.formReminderClaim).values({ requirementId, parentId, onDate: "2025-11-02", createdAt: at(-year + SEC) }).returning();
    await db.insert(schema.formReminderRound).values({ requirementId, onDate: "2025-11-01", createdAt: at(-year - SEC) });
    const [round] = await db.insert(schema.formReminderRound).values({ requirementId, onDate: "2025-11-02", createdAt: at(-year + SEC) }).returning();
    // An earlier company's, so it names no app record (signed_form_evidence_app_records): kept whatever its age.
    const [evidence] = await db.insert(schema.signedFormEvidence).values({ familyQboId: "F", subjectQboId: "F", subjectKind: "family", formTitle: "Old form", signedIn: "documenso", documentId: "envelope_oldoldold", earlierCompanyAt: at(-9 * year),
      signers: [], consents: [], originals: [], storedAt: at(-10 * year) }).returning();
    await db.insert(schema.signedFormFile).values({ evidenceId: evidence!.id, kind: "sealed_pdf", bytes: Buffer.from("%PDF-1.7 old"), size: 12, sha256: "x", createdAt: at(-10 * year) });
    expect(await clean()).toEqual({ ...NOTHING, reminderClaims: 2 });
    expect(await ids(db.select({ id: schema.formReminderClaim.id }).from(schema.formReminderClaim))).toEqual([edge!.id]);
    expect(await ids(db.select({ id: schema.formReminderRound.id }).from(schema.formReminderRound))).toEqual([round!.id]);
    expect(old).toBeTruthy();
    expect(await db.select().from(schema.signedFormEvidence)).toHaveLength(1);
    expect(await db.select().from(schema.signedFormFile)).toHaveLength(1);
  });

  it("due-date reminder claims older than a year go, one a second inside it stays", async () => {
    const year = REMINDER_CLAIM_DAYS * DAY, parentId = crypto.randomUUID();
    // A claim names the app's own family (stage 2 of the app-owned families spec), which it can't outlive.
    const [family] = await db.insert(schema.family).values({ name: "Claim Family", active: true }).returning();
    const claim = (dueOn: string, ago: number) => db.insert(schema.requirementReminder).values({ kind: "due_3", familyId: family!.id, parentId, dueOn, triedAt: at(ago), outcome: "sent", createdAt: at(ago) }).returning();
    await claim("2025-11-01", -year - SEC);
    const [edge] = await claim("2025-11-02", -year + SEC);
    const [recent] = await claim("2026-11-02", -DAY);
    expect(await clean()).toEqual({ ...NOTHING, reminderClaims: 1 });
    expect(await ids(db.select({ id: schema.requirementReminder.id }).from(schema.requirementReminder))).toEqual([edge!.id, recent!.id].sort());
  });

  it("staff roster writes: one that went through or was given up more than 30 days ago goes; one a second inside stays, and waiting and stuck ones always stay", async () => {
    const w = { op: "deactivate" as const, role: "student" as const, qboId: "12", syncToken: "0" };
    const item = async (state: "waiting" | "stuck" | "done" | "given_up", finishedAt: Date | null) => String((await db.insert(writeQueue)
      .values({ realmId: "1", request: w, targetQboId: "12", state, sent: false, finishedAt, createdAt: at(-400 * DAY), lastTriedAt: at(-400 * DAY) }).returning({ id: writeQueue.id }))[0]!.id);
    const over = at(-FINISHED_WRITES_DAYS * DAY - SEC), edge = at(-FINISHED_WRITES_DAYS * DAY), inside = at(-FINISHED_WRITES_DAYS * DAY + SEC);
    const goneDone = await item("done", over), goneGivenUp = await item("given_up", over);
    const kept = [await item("done", edge), await item("given_up", inside), await item("waiting", null), await item("stuck", null)];
    expect(await clean()).toEqual({ ...NOTHING, writeQueue: 2 });
    const left = await ids(db.select({ id: writeQueue.id }).from(writeQueue));
    expect(left).toEqual(kept.sort());
    for (const gone of [goneDone, goneGivenUp]) expect(left).not.toContain(gone);
    expect(describeCleanup({ ...NOTHING, writeQueue: 2 })).toBe("Removed 2 finished changes to QuickBooks.");
  });

  /** A write to QuickBooks finished long ago, given up unless said, that QuickBooks may have acted on. */
  const oldWrite = async (request: typeof writeQueue.$inferInsert.request, o: Partial<typeof writeQueue.$inferInsert> = {}) => String((await db.insert(writeQueue)
    .values({ realmId: "1", request, state: "given_up", sent: true, finishedAt: at(-400 * DAY), createdAt: at(-401 * DAY), ...o }).returning({ id: writeQueue.id }))[0]!.id);
  const writesLeft = () => ids(db.select({ id: writeQueue.id }).from(writeQueue));

  it("a store invoice's create stays while its order waits, however old, and goes once the order is paid, cancelled or expired", async () => {
    const [f] = await db.insert(family).values({ name: "Store Family", active: true }).returning();
    const ana = await seedParent({ name: "Ana" });
    const orders = await Promise.all([1, 2, 3].map(async (n) => (await db.insert(schema.storeOrder).values({ familyId: f!.id, placedBy: ana.id, source: "quickbooks", state: "waiting",
      totalCents: 1200, payPlugin: "quickbooks", providerRef: `order-${n}` }).returning({ id: schema.storeOrder.id }))[0]!.id));
    const items = await Promise.all(orders.map((orderId) => oldWrite({ op: "store_invoice_create", orderId, customerQboId: "12", lines: [], billEmail: "ana@example.com" })));
    // A void isn't the record of a create, and an order nobody has names nothing.
    await oldWrite({ op: "store_invoice_void", orderId: orders[0]!, customerQboId: "12", invoiceQboId: "77" });
    await oldWrite({ op: "store_invoice_create", orderId: crypto.randomUUID(), customerQboId: "12", lines: [], billEmail: "ana@example.com" });
    expect(await clean()).toEqual({ ...NOTHING, writeQueue: 2 });
    expect(await writesLeft()).toEqual([...items].sort());
    const now = new Date();
    for (const [i, state] of (["paid", "cancelled", "expired"] as const).entries()) {
      await db.update(schema.storeOrder).set({ state, closedAt: now, ...(state === "paid" ? { paidAt: now } : {}) }).where(eq(schema.storeOrder.id, orders[i]!));
      expect(await clean(), state).toEqual({ ...NOTHING, writeQueue: 1 });
      expect(await writesLeft(), state).toEqual(items.slice(i + 1).sort());
    }
  });

  it("a buy-out's invoice write given up stays while the buy-out is live and unpaid, or was ended by a change of company; one that went through goes", async () => {
    const [f] = await db.insert(family).values({ name: "Buy-out Family", active: true }).returning();
    const ana = await seedParent({ name: "Ana" });
    const withState = async (state: BuyoutState, endReason: "earlier_company" | "switched_back" | null = null) => {
      const requirementId = await seedBuyoutRequirement({ title: `${state} ${endReason}` });
      const [b] = await db.insert(schema.buyout).values({ requirementId, familyId: f!.id, customerQboId: "12", itemQboId: "4343", unitCents: 5000, units: 2, amountCents: 10000, state, endReason,
        realmId: "1", chosenBy: ana.id, chosenByLabel: "a guardian" }).returning();
      const create = { op: "invoice_create" as const, buyoutId: b!.id, customerQboId: "12", itemQboId: "4343", units: 2, unitCents: 5000 };
      const given = [await oldWrite(create), await oldWrite({ op: "invoice_void", buyoutId: b!.id, invoiceQboId: "77", customerQboId: "12", why: "switched_back" }, { sent: false })];
      await oldWrite(create, { state: "done" });
      return given;
    };
    const kept: string[] = [];
    for (const state of ["being_invoiced", "invoiced", "being_voided", "stuck"] as const) kept.push(...await withState(state));
    kept.push(...await withState("voided", "earlier_company"));
    await withState("paid"); await withState("refused"); await withState("voided", "switched_back");
    // The one done write of each of the 8, and both given up of the three nothing is left to decide for.
    expect(await clean()).toEqual({ ...NOTHING, writeQueue: 8 + 6 });
    expect(await writesLeft()).toEqual(kept.sort());
  });

  it("a family's or student's create given up after a try stays until its record is linked in that company; one never sent goes", async () => {
    const [f] = await db.insert(family).values({ name: "Quiet Family", active: true }).returning();
    const [s] = await db.insert(schema.student).values({ name: "Quinn", familyId: f!.id, active: true }).returning();
    const create = (role: "family" | "student") => ({ op: "create" as const, role, name: "Quiet", typeQboId: "1", familyQboId: null, email: null });
    const ofFamily = await oldWrite(create("family"), { familyId: f!.id }), ofStudent = await oldWrite(create("student"), { familyId: f!.id, studentId: s!.id });
    await oldWrite(create("family"), { familyId: f!.id, sent: false });
    await oldWrite(create("family"));
    expect(await clean()).toEqual({ ...NOTHING, writeQueue: 2 });
    // A link in another company says nothing of this one.
    await db.insert(accountingLink).values({ system: QUICKBOOKS, realmId: "2", customerId: "90", familyId: f!.id, origin: "confirmed" });
    expect(await clean()).toEqual(NOTHING);
    await db.delete(accountingLink);
    await db.insert(accountingLink).values({ system: QUICKBOOKS, realmId: "1", customerId: "90", familyId: f!.id, origin: "confirmed" });
    expect(await clean()).toEqual({ ...NOTHING, writeQueue: 1 });
    expect(await writesLeft()).toEqual([ofStudent]);
    expect(ofFamily).not.toBe(ofStudent);
    await db.insert(accountingLink).values({ system: QUICKBOOKS, realmId: "1", customerId: "91", studentId: s!.id, origin: "confirmed" });
    expect(await clean()).toEqual({ ...NOTHING, writeQueue: 1 });
  });

  it("Better Auth's verification rows, both doors: one that ran out a second ago goes, one with a second left stays", async () => {
    for (const [table, door] of [[staffAuthVerification, "staff"], [parentAuthVerification, "parent"]] as const) {
      await db.insert(table).values([
        { id: `${door}-gone`, identifier: "state", value: "v", expiresAt: at(-SEC) },
        { id: `${door}-edge`, identifier: "state", value: "v", expiresAt: NOW },
        { id: `${door}-kept`, identifier: "state", value: "v", expiresAt: at(SEC) },
      ]);
    }
    expect(await clean()).toEqual({ ...NOTHING, verifications: 2 });
    expect(await ids(db.select({ id: staffAuthVerification.id }).from(staffAuthVerification))).toEqual(["staff-edge", "staff-kept"]);
    expect(await ids(db.select({ id: parentAuthVerification.id }).from(parentAuthVerification))).toEqual(["parent-edge", "parent-kept"]);
    expect(describeCleanup({ ...NOTHING, verifications: 2 })).toBe("Removed 2 expired sign-in checks.");
  });

  it("store photos: one held and never saved goes after 24 hours, one a second inside stays, and one an item shows stays however old", async () => {
    const sam = await seedStaff({ email: "sam@club.org" });
    const photo = async (uploadedAt: Date, held: boolean) => String((await db.insert(storePhoto)
      .values({ type: "png", size: 4, bytes: Buffer.from("PNG"), uploadedAt, heldBy: held ? sam.id : null }).returning({ id: storePhoto.id }))[0]!.id);
    const H = HELD_STORE_PHOTO_HOURS * 3_600_000;
    const gone = await photo(at(-H - SEC), true);
    const edge = await photo(at(-H), true);
    const inside = await photo(at(-H + SEC), true);
    const shown = await photo(at(-400 * DAY), false);
    // Held by its uploader but already saved with an item (a save's own transaction clears the hold): an item names it, so it stays.
    const heldNamed = await photo(at(-H - SEC), true);
    await db.insert(storeItem).values([{ source: "portal", name: "Scarf", photoId: shown }, { source: "portal", name: "Cap", photoId: heldNamed }]);
    expect(await clean()).toEqual({ ...NOTHING, heldStorePhotos: 1 });
    const left = await ids(db.select({ id: storePhoto.id }).from(storePhoto));
    expect(left).toEqual([edge, inside, shown, heldNamed].sort());
    expect(left).not.toContain(gone);
    expect(describeCleanup({ ...NOTHING, heldStorePhotos: 1 })).toBe("Removed 1 photo uploaded for a store item and never saved.");
  });

  it("counts of calls to QuickBooks: a UTC day more than 90 days ago goes, whatever the hour and with QuickBooks off; the 90th day stays", async () => {
    const back = (days: number) => new Date(Date.parse(NOW.toISOString().slice(0, 10)) - days * DAY).toISOString().slice(0, 10);
    const count = (day: string) => ({ day, environment: "production" as const, kind: "query" as const, reason: "money_run" as const, outcome: "2xx" as const, count: 400 });
    await db.insert(qboCallCount).values([count(back(CALL_COUNT_DAYS + 1)), { ...count(back(400)), environment: "sandbox" }, count(back(CALL_COUNT_DAYS)), count(back(0))]);
    expect(CALL_COUNT_DAYS).toBe(90);
    await accountingOff();
    expect(await clean()).toEqual({ ...NOTHING, callCounts: 2 });
    expect((await db.select({ day: qboCallCount.day }).from(qboCallCount)).map((r) => r.day).sort()).toEqual([back(CALL_COUNT_DAYS), back(0)].sort());
    expect(describeCleanup({ ...NOTHING, callCounts: 2 })).toBe("Removed 2 counts of calls to QuickBooks older than 90 days.");
  });

  it("message files: one held and never posted goes after 24 hours, one a second inside stays, and a posted file stays however old", async () => {
    const sam = await seedStaff({ email: "sam@club.org" });
    const [m] = await db.insert(clubMessage).values({ postedBy: sam.id, postedAt: at(-400 * DAY) }).returning();
    const [v] = await db.insert(messageVersion).values({ messageId: m!.id, n: 1, title: "Picture day", body: { type: "doc", content: [] }, savedAt: at(-400 * DAY) }).returning();
    const file = async (name: string, uploadedAt: Date, o: { held: boolean; messageId?: string }) => String((await db.insert(messageFile)
      .values({ name, type: "pdf", size: 4, bytes: Buffer.from("%PDF"), uploadedAt, heldBy: o.held ? sam.id : null, messageId: o.messageId ?? null }).returning({ id: messageFile.id }))[0]!.id);
    const H = HELD_MESSAGE_FILE_HOURS * 3_600_000;
    const goneNew = await file("over.pdf", at(-H - SEC), { held: true });
    const goneEdit = await file("over-edit.pdf", at(-H - SEC), { held: true, messageId: m!.id });
    const edge = await file("edge.pdf", at(-H), { held: true });
    const inside = await file("inside.pdf", at(-H + SEC), { held: true });
    const posted = await file("posted.pdf", at(-400 * DAY), { held: false, messageId: m!.id });
    await db.insert(messageVersionFile).values({ versionId: v!.id, fileId: posted, position: 1 });
    expect(await clean()).toEqual({ ...NOTHING, heldMessageFiles: 2 });
    const left = await ids(db.select({ id: messageFile.id }).from(messageFile));
    expect(left).toEqual([edge, inside, posted].sort());
    for (const gone of [goneNew, goneEdit]) expect(left).not.toContain(gone);
    expect(describeCleanup({ ...NOTHING, heldMessageFiles: 2 })).toBe("Removed 2 files uploaded for messages and never posted.");
  });

  it("message files: one saved with a scheduled message stays however old, until the message is gone", async () => {
    const sam = await seedStaff({ email: "sam@club.org" });
    const { id, fileId } = await seedScheduled({ writtenBy: sam.id, title: "Next month", file: "list.pdf" });
    await db.update(messageFile).set({ uploadedAt: at(-400 * DAY) });
    expect(await clean()).toEqual(NOTHING);
    await db.update(messageScheduled).set({ fileIds: [] }).where(eq(messageScheduled.id, id)); // no longer listed: an upload never saved
    expect(await clean()).toEqual({ ...NOTHING, heldMessageFiles: 1 });
    expect(await ids(db.select({ id: messageFile.id }).from(messageFile))).not.toContain(fileId);
  });

  it("message mail: the rows of a version saved over 90 days ago go, a second inside stay, and the message and its versions stay", async () => {
    const sam = await seedStaff({ email: "sam@club.org" });
    const [m] = await db.insert(clubMessage).values({ postedBy: sam.id, postedAt: at(-400 * DAY) }).returning();
    const D = MESSAGE_MAIL_DAYS * DAY;
    const version = async (n: number, savedAt: Date) => String((await db.insert(messageVersion)
      .values({ messageId: m!.id, n, title: `Version ${n}`, body: { type: "doc", content: [] }, savedAt, emailed: true }).returning({ id: messageVersion.id }))[0]!.id);
    const old = await version(1, at(-D - SEC)), edge = await version(2, at(-D)), inside = await version(3, at(-D + SEC));
    await db.insert(messageMail).values([
      { versionId: old, address: "ana@example.com", status: "sent", tries: 1, sentAt: at(-D) },
      { versionId: old, address: "ben@example.com", status: "failed", tries: 3, reason: "refused" },
      { versionId: edge, address: "ana@example.com", status: "sent", tries: 1 },
      { versionId: inside, address: "ana@example.com" },
    ]);
    expect(await clean()).toEqual({ ...NOTHING, messageMail: 2 });
    const left = await db.select({ versionId: messageMail.versionId }).from(messageMail);
    expect(left.map((l) => l.versionId).sort()).toEqual([edge, inside].sort());
    expect(await db.select().from(messageVersion)).toHaveLength(3);
    expect(await db.select().from(clubMessage)).toHaveLength(1);
    expect(describeCleanup({ ...NOTHING, messageMail: 1 })).toBe("Removed 1 record of a message emailed over 90 days ago.");
  });

  it("calendar mail: rows queued over 90 days ago go, sent or not, a second inside stay, and the event stays", async () => {
    const sam = await seedStaff({ email: "sam@club.org" });
    const [e] = await db.insert(clubEvent).values({ seriesId: "00000000-0000-4000-8000-0000000000e1", id: "00000000-0000-4000-8000-0000000000e1", title: "Home game", kind: "game",
      startsOn: "2026-08-01", endsOn: "2026-08-01", allDay: true, createdBy: sam.id }).returning();
    const D = CALENDAR_MAIL_DAYS * DAY;
    const row = (address: string, createdAt: Date, more: Partial<typeof calendarMail.$inferInsert> = {}) =>
      ({ eventId: e!.id, kind: "cancelled" as const, eventIds: [e!.id], revision: 0, address, createdAt, ...more });
    await db.insert(calendarMail).values([
      row("ana@example.com", at(-D - SEC), { status: "sent", sentAt: at(-D) }),
      row("ben@example.com", at(-D - SEC), { status: "failed", tries: 3, reason: "refused" }),
      row("cy@example.com", at(-D)),
      row("dee@example.com", at(-D + SEC)),
    ]);
    expect(await clean()).toEqual({ ...NOTHING, calendarMail: 2 });
    expect((await db.select({ address: calendarMail.address }).from(calendarMail)).map((r) => r.address).sort()).toEqual(["cy@example.com", "dee@example.com"]);
    expect(await db.select().from(clubEvent)).toHaveLength(1);
    expect(describeCleanup({ ...NOTHING, calendarMail: 1 })).toBe("Removed 1 record of a club event emailed over 90 days ago.");
  });

  it("who can't make an event: its reasons go 14 days after it, and what was said and who came a year after it; its mail 90 days after it was queued", async () => {
    const sam = await seedStaff({ email: "sam@club.org" }), ana = await seedParent({ name: "Ana" });
    const [home] = await db.insert(family).values({ name: "Mo's family", active: true }).returning();
    const [kid] = await db.insert(student).values({ name: "Mo", familyId: home!.id, active: true }).returning();
    // NOW is 2026-11-15 on the club's date: 15 and 14 days before it, then 366 and 365.
    const days = ["2026-10-31", "2026-11-01", "2025-11-14", "2025-11-15"];
    const events = await db.insert(clubEvent).values(days.map((d, i) => ({ seriesId: `00000000-0000-4000-8000-0000000000f${i}`, id: `00000000-0000-4000-8000-0000000000f${i}`, title: d, kind: "practice" as const,
      startsOn: d, endsOn: d, allDay: true, asksAbsence: true, createdBy: sam.id }))).returning();
    await db.insert(eventAbsence).values(events.map((e) => ({ eventId: e.id, studentId: kid!.id, saidBy: ana.id, reason: "Away" })));
    await db.insert(eventAttendance).values(events.map((e) => ({ eventId: e.id, studentId: kid!.id, came: true, markedBy: sam.id })));
    await db.insert(absenceMail).values([at(-ABSENCE_MAIL_DAYS * DAY - SEC), at(-ABSENCE_MAIL_DAYS * DAY)].map((createdAt) => ({ eventId: events[0]!.id, studentId: kid!.id, kind: "said" as const, toStaffId: sam.id, createdAt })));
    expect(await clean()).toEqual({ ...NOTHING, absenceReasons: 2, absences: 1, attendance: 1, absenceMail: 1 });
    const left = await db.select({ day: clubEvent.startsOn, reason: eventAbsence.reason }).from(eventAbsence).innerJoin(clubEvent, eq(clubEvent.id, eventAbsence.eventId));
    expect(left.sort((x, y) => x.day.localeCompare(y.day))).toEqual([{ day: "2025-11-15", reason: null }, { day: "2026-10-31", reason: null }, { day: "2026-11-01", reason: "Away" }]);
  });

  it("requests to the backup service: one finished over 90 days ago goes, one a second inside and one not finished stay", async () => {
    const D = BACKUP_REQUEST_DAYS * DAY;
    await db.insert(backupRequest).values([
      { kind: "backup", requestedAt: at(-D - 5 * SEC), finishedAt: at(-D - SEC), outcome: "ok", words: "Backed up." },
      { kind: "download", requestedAt: at(-D - 5 * SEC), finishedAt: at(-D + SEC), outcome: "ok", words: "Ready to download." },
      { kind: "restore", requestedAt: at(-400 * DAY) },
    ]);
    expect(await clean()).toEqual({ ...NOTHING, backupRequests: 1 });
    expect((await db.select({ kind: backupRequest.kind }).from(backupRequest)).map((r) => r.kind).sort()).toEqual(["download", "restore"]);
    expect(describeCleanup({ ...NOTHING, backupRequests: 1 })).toBe("Removed 1 request to the backup service finished over 90 days ago.");
  });

  it("requests for another guardian: one answered or taken back over 90 days ago goes, one a second inside and a waiting one, however old, stay", async () => {
    const ana = await seedParent({ name: "Ana" });
    const staff = await seedStaff({ email: "reg@club.org" });
    const [f] = await db.insert(family).values({ name: "Rivera Family", active: true }).returning({ id: family.id });
    const ask = (name: string, answeredAt: Date | null, state: "waiting" | "added" | "declined" | "taken_back") => db.insert(guardianRequest).values({ familyId: f!.id, askedBy: ana.id, name,
      email: `${name}@example.com`, state, answeredAt, answeredBy: state === "added" || state === "declined" ? staff.id : null, createdAt: at(-400 * DAY) });
    const old = at(-GUARDIAN_REQUEST_DAYS * DAY - SEC);
    await ask("added-old", old, "added"); await ask("declined-old", old, "declined"); await ask("taken-old", old, "taken_back");
    await ask("declined-inside", at(-GUARDIAN_REQUEST_DAYS * DAY + SEC), "declined"); await ask("waiting", null, "waiting");
    expect(await clean()).toEqual({ ...NOTHING, guardianRequests: 3 });
    expect((await db.select({ name: guardianRequest.name }).from(guardianRequest)).map((r) => r.name).sort()).toEqual(["declined-inside", "waiting"]);
    expect(describeCleanup({ ...NOTHING, guardianRequests: 1 })).toBe("Removed 1 request for another guardian answered over 90 days ago.");
  });

  it("a family's registration: a link to register goes a day after it stops working, used or not; an answered registration goes after 30 days with its students, and a waiting one, however old, stays", async () => {
    const link = (email: string, expiresAt: Date, usedAt: Date | null = null) => db.insert(registrationAsk).values({ email, tokenHash: email, expiresAt, usedAt, createdAt: at(-400 * DAY) });
    await link("old@example.com", at(-REGISTRATION_ASK_DAYS * DAY - SEC)); await link("old-used@example.com", at(-REGISTRATION_ASK_DAYS * DAY - SEC), at(-3 * DAY));
    await link("inside@example.com", at(-REGISTRATION_ASK_DAYS * DAY + SEC)); await link("used-inside@example.com", at(DAY), at(-SEC));
    const staff = await seedStaff({ email: "reg@club.org" });
    const [f] = await db.insert(family).values({ name: "Rivera Family", active: true }).returning({ id: family.id });
    const sent = async (name: string, state: "waiting" | "added" | "declined" | "closed", answeredAt: Date | null) => {
      const [r] = await db.insert(registration).values({ email: `${name}@example.com`, name, familyName: name, state, answeredAt, answeredBy: answeredAt ? staff.id : null, familyId: state === "added" ? f!.id : null, createdAt: at(-400 * DAY) }).returning({ id: registration.id });
      await db.insert(registrationStudent).values({ registrationId: r!.id, position: 1, name: `${name} student` });
    };
    const old = at(-REGISTRATION_DAYS * DAY - SEC);
    await sent("added-old", "added", old); await sent("declined-old", "declined", old); await sent("closed-old", "closed", old);
    await sent("closed-inside", "closed", at(-REGISTRATION_DAYS * DAY + SEC)); await sent("waiting", "waiting", null);
    expect(await clean()).toEqual({ ...NOTHING, registrationAsks: 2, registrations: 3 });
    expect((await db.select({ email: registrationAsk.email }).from(registrationAsk)).map((r) => r.email).sort()).toEqual(["inside@example.com", "used-inside@example.com"]);
    expect((await db.select({ name: registrationStudent.name }).from(registrationStudent)).map((r) => r.name).sort()).toEqual(["closed-inside student", "waiting student"]);
    expect(describeCleanup({ ...NOTHING, registrationAsks: 1, registrations: 2 })).toBe("Removed 1 old link to register a family and 2 registrations answered over 30 days ago.");
  });

  it("never touches the audit log, however old", async () => {
    await db.insert(auditLog).values({ at: at(-3650 * DAY), door: "system", action: "signin" });
    expect(await clean()).toEqual(NOTHING);
    expect(await db.select().from(auditLog)).toHaveLength(1);
  });
});

describe("the settings of retired features", () => {
  beforeEach(async () => { await resetDb(); });

  // The two the retired reviews left (the previous company's snapshot, the review notice's mark) were deleted by
  // migration 0046 (tests/integration/migrate-retired-records.test.ts). None is listed now, so the clean-up deletes no
  // setting, whatever is stored; the mechanism waits for a feature retired later. While the list is empty its delete
  // of a listed key runs in no test: the slice that lists one adds back a case that stores it and expects it deleted
  // and counted (`retiredSettings: 1`).
  it("are none now, and every setting is kept", async () => {
    await db.insert(setting).values([
      { key: "parents.previous_company", value: { realmId: "1", people: [{ name: "Old Name", email: "old@example.com" }] } },
      { key: "parents.settings", value: { signin: true, everEnabled: true, welcome: false, requireActiveStudents: false } },
    ]);
    expect(RETIRED_SETTINGS).toEqual([]);
    expect(await clean()).toEqual(NOTHING);
    expect((await db.select({ key: setting.key }).from(setting)).map((r) => r.key).sort()).toEqual(["parents.previous_company", "parents.settings", "parts.in_use", "plugins.on"]);
    expect(describeCleanup({ ...NOTHING, retiredSettings: 2 })).toBe("Removed 2 settings of retired features.");
  });
});

describe("a run of the clean-up", () => {
  beforeEach(async () => { await resetDb(); });
  const audits = async () => (await db.select().from(auditLog)).filter((r) => r.action === "cleanup.run");
  const runs = async () => (await db.select().from(jobRun).where(eq(jobRun.job, CLEANUP_JOB))).sort((a, b) => a.id - b.id);

  it("that removed something writes one audit row with the counts and says so in the job history", async () => {
    const ana = await seedParent({ name: "Ana" });
    await seedParentSession(ana.authUserId, { expiresAt: new Date(Date.now() - SEC) });
    await seedParentSession(ana.authUserId, { expiresAt: new Date(Date.now() - DAY) });
    await db.insert(rateLimitEvent).values({ kind: "code_send_ip", subject: "203.0.113.7", at: new Date(Date.now() - DAY) });
    const r = await runCleanup();
    expect(r).toEqual({ ok: true, counts: { ...NOTHING, parentSessions: 2, rateLimitEvents: 1 } });
    const [run] = await runs();
    expect(run).toMatchObject({ outcome: "ok", startedBy: "worker", detail: "Removed 2 expired parent sessions and 1 rate-limit record." });
    const rows = await audits();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ door: "system", actorLabel: "worker", targetType: "job_run", targetId: String(run!.id), after: { ...NOTHING, parentSessions: 2, rateLimitEvents: 1 }, ip: null });
  });

  it("that removed nothing writes no audit row, and is still in the job history", async () => {
    expect(await runCleanup()).toEqual({ ok: true, counts: NOTHING });
    expect(await audits()).toHaveLength(0);
    expect((await runs())[0]).toMatchObject({ outcome: "ok", detail: "Nothing to remove." });
  });

  it("happens once a day from the worker, connected to QuickBooks or not, and is quiet unless it removed something", async () => {
    const ana = await seedParent({ name: "Ana" });
    expect(await runDueJobs()).toEqual({ ran: [] });
    expect(await runs()).toHaveLength(1);
    await seedParentSession(ana.authUserId, { expiresAt: new Date(Date.now() - SEC) });
    const live = await seedParentSession(ana.authUserId, { expiresAt: new Date(Date.now() + 26 * 3_600_000) });
    expect(await runDueJobs(new Date(Date.now() + 23 * 3_600_000))).toEqual({ ran: [] });
    expect(await db.select().from(parentAuthSession)).toHaveLength(2);
    // A day on by the worker's clock. What has expired is still judged by the real time: the session that runs out
    // in 26 hours is not removed by a wake that was told it is 25 hours from now.
    expect(await runDueJobs(new Date(Date.now() + 25 * 3_600_000))).toEqual({ ran: [{ job: CLEANUP_JOB, ok: true }] });
    expect((await db.select().from(parentAuthSession)).map((s) => s.id)).toEqual([live.id]);
    expect(await runs()).toHaveLength(2);
    expect(await audits()).toHaveLength(1);
  });

  it("says what it removed in plain words", () => {
    expect(describeCleanup(NOTHING)).toBe("Nothing to remove.");
    expect(describeCleanup({ ...NOTHING, staffSessions: 1 })).toBe("Removed 1 expired staff session.");
    expect(describeCleanup({ staffSessions: 2, parentSessions: 1, signinCodes: 3, signinLinks: 0, staffLinks: 0, unfinishedAuthenticators: 0, spentBackupCodes: 0, rememberedDevices: 0, rateLimitEvents: 4, emailChanges: 1, familyMoney: 1, jobRuns: 5, reminderClaims: 0, writeQueue: 0, verifications: 0, retiredSettings: 0, heldMessageFiles: 0, messageMail: 0, calendarMail: 0, absenceReasons: 0, absences: 0, attendance: 0, absenceMail: 0, backupRequests: 0, heldStorePhotos: 0, shipAddresses: 0, storeMail: 0, shopBuyers: 0, callCounts: 0, billChecks: 0, guardianRequests: 0, registrationAsks: 0, registrations: 0 }))
      .toBe("Removed 2 expired staff sessions, 1 expired parent session, 3 sign-in codes, 4 rate-limit records, 1 expired email change, 1 set of figures for a family no longer in the roster and 5 old job records.");
    expect(describeCleanup({ ...NOTHING, reminderClaims: 3 })).toBe("Removed 3 reminder records older than a year.");
  });
});

describe("the sweep of expired passkey challenges at every wake (slice SI-7a)", () => {
  beforeEach(async () => { await resetDb(); });
  const challenge = (id: string, expiresAt: Date) => ({ id, identifier: "passkey-challenge", value: "v", expiresAt });
  const left = () => ids(db.select({ id: parentAuthVerification.id }).from(parentAuthVerification));

  it("removes a challenge that ran out a second ago and keeps one at its end and one with a second left, at both doors", async () => {
    await db.insert(parentAuthVerification).values([challenge("gone", at(-SEC)), challenge("edge", NOW), challenge("kept", at(SEC))]);
    await db.insert(staffAuthVerification).values([{ id: "staff-gone", identifier: "state", value: "v", expiresAt: at(-SEC) }, { ...challenge("staff-edge", NOW) }, { ...challenge("staff-kept", at(SEC)) }]);
    expect(await sweepExpiredChallenges(NOW)).toBe(2);
    expect(await left()).toEqual(["edge", "kept"]);
    expect(await ids(db.select({ id: staffAuthVerification.id }).from(staffAuthVerification))).toEqual(["staff-edge", "staff-kept"]);
    expect(await sweepExpiredChallenges(NOW)).toBe(0);
  });

  it("runs at every wake, not only when the daily clean-up is due, and is in the wake's answer and its mark only when it removed some", async () => {
    // The daily clean-up has just run, so it isn't due at this wake.
    expect(await runDueJobs()).toEqual({ ran: [] });
    expect(await readMark(CHALLENGE_SWEEP_MARK)).toBeNull();
    await db.insert(parentAuthVerification).values([challenge("gone", new Date(Date.now() - SEC)), challenge("kept", new Date(Date.now() + 5 * 60 * SEC))]);
    const auditedBefore = (await db.select().from(auditLog)).length;
    expect(await runDueJobs()).toEqual({ ran: [{ job: CHALLENGE_SWEEP_JOB, ok: true }] });
    expect(await left()).toEqual(["kept"]);
    expect((await readMark(CHALLENGE_SWEEP_MARK))?.did).toEqual({ challenges: 1 });
    // Nothing of it is audited: the rows are the library's.
    expect((await db.select().from(auditLog)).length).toBe(auditedBefore);
  });

  it("after a sweep that failed, marks the next one that works even when it removed nothing, so the Health page's clean-up line clears", async () => {
    expect(await runDueJobs()).toEqual({ ran: [] });
    await markJob(CHALLENGE_SWEEP_MARK, "threw");
    expect(await runDueJobs()).toEqual({ ran: [] });
    expect(await readMark(CHALLENGE_SWEEP_MARK)).toMatchObject({ failedLast: false, did: null });
  });
});
