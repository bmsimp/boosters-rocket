// Staff and worker only: the reminders before a required payment's, checklist item's, question's or return's due date (v1 spec
// §10.1.9), and before a lent piece goes back (the lent items spec, section 4). 14 and 3 days before, each family
// that still has to do one gets one email per guardian, covering every such requirement of theirs due that day and
// every piece still out. It reads every family's standings and guardians, so it is never imported by parent code
// (STAFF_ONLY_IMPORTS in tests/integration/page-guards.test.ts). Each email is about the guardian's own family alone:
// no other family is named, and no staff note shown. Which requirements and families, and what each says, are the
// pure rules of ./due-reminder-rules.ts.
import "server-only";
import { and, asc, eq, inArray, or, sql } from "drizzle-orm";
import { env } from "@/env";
import { db, type Tx } from "@/lib/db/client";
import { family, guardian, parent, requirement, requirementReminder, season, seasonStep, setting } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { currentBrand, sendMail } from "@/lib/mail/send";
import { requirementDueMessage } from "@/lib/mail/messages";
import { mailWorking } from "@/lib/mail/settings";
import type { AppFamilyId } from "@/lib/families/ids";
import { duesToPay } from "@/lib/dues/my-dues";
import { piecesDueBack } from "@/lib/lent/due-back";
import { getParentSettings } from "@/lib/parents/settings";
import { guardianRowCounts, studentsRuleInForce } from "@/lib/parents/sessions";
import { getClubSettings } from "@/lib/settings/club";
import { partInUse } from "@/lib/settings/parts";
import { queueParentPush } from "@/lib/push/queue";
import { paymentTracking, type PaymentTracking } from "@/lib/settings/payments";
import { dateWords } from "@/lib/volunteer/clock";
import { REMINDED_KINDS, checklistVerdict, dueToday, owedReminders, paymentVerdict, type DueKind, type Verdict } from "./due-reminder-rules";
import type { SubjectId } from "./progress";
import { LENDING_OFF_WORDS } from "./kinds";
import { toRequirement } from "./recorded";
import { everyCover, everyonesFacts } from "./everyone";
import { loadSeasonFamilies } from "./subjects";

export const DUE_REMINDERS_JOB = "season.due_reminders";
/** Where the last day's look is kept, for the Health page: the club's date, when, and what was sent and failed. */
export const DUE_REMINDERS_KEY = "season.due_reminders";
/** How many emails go in one wake: a roster's worth goes out over some minutes, not in one burst. */
export const DUE_REMINDER_BATCH = 10;
/** A failed send may be claimed again after this long, while it is still the day to send it. */
export const DUE_REMINDER_RETRY_MS = 15 * 60_000;
const ACTOR: Actor = { door: "system", id: null, label: "due-date reminders" };

const base = () => env.APP_URL.replace(/\/+$/, "");

/** What the Health page reads: the club's date of the last look, when it was, that day's counts, and when an email last went or failed. */
export type DueRemindersRecord = { day: string; at: string; sent: number; failed: number; lastSentAt: string | null; lastFailedAt: string | null };

const isIso = (v: unknown): v is string => typeof v === "string" && !Number.isNaN(Date.parse(v));
/** The record, or null when there is none or it can't be read. */
export async function lastDueReminders(tx?: Tx): Promise<DueRemindersRecord | null> {
  const [row] = await (tx ?? db).select().from(setting).where(eq(setting.key, DUE_REMINDERS_KEY));
  const v = row?.value as Partial<DueRemindersRecord> | undefined;
  if (!v || typeof v.day !== "string" || !isIso(v.at) || typeof v.sent !== "number" || typeof v.failed !== "number") return null;
  return { day: v.day, at: v.at, sent: v.sent, failed: v.failed, lastSentAt: isIso(v.lastSentAt) ? v.lastSentAt : null, lastFailedAt: isIso(v.lastFailedAt) ? v.lastFailedAt : null };
}

/** Two wakes noting at once take turns: each reads the record the other wrote, so neither's counts are lost. */
const RECORD_LOCK = sql`SELECT pg_advisory_xact_lock(hashtext('booster.due_reminders_record'))`;

/**
 * Notes the day's look, in a transaction of its own that the caller opens: once when the club's day is new, and again
 * when this wake sent or failed something. It reads and writes the record holding RECORD_LOCK until that transaction
 * ends, so two wakes at once add up. sendDueReminders() is its caller (exported for the test of two wakes at once).
 */
export async function noteLook(tx: Tx, today: string, counts: { sent: number; failed: number }, now: Date): Promise<void> {
  await tx.execute(RECORD_LOCK);
  const last = await lastDueReminders(tx);
  if (last?.day === today && counts.sent + counts.failed === 0) return;
  const sameDay = last?.day === today;
  const value: DueRemindersRecord = {
    day: today, at: now.toISOString(),
    sent: (sameDay ? last!.sent : 0) + counts.sent, failed: (sameDay ? last!.failed : 0) + counts.failed,
    lastSentAt: counts.sent > 0 ? now.toISOString() : (last?.lastSentAt ?? null),
    lastFailedAt: counts.failed > 0 ? now.toISOString() : (last?.lastFailedAt ?? null),
  };
  await tx.insert(setting).values({ key: DUE_REMINDERS_KEY, value }).onConflictDoUpdate({ target: setting.key, set: { value, updatedAt: new Date() } });
}

/** One email's claim: a kind of reminder, to one guardian of one family (the app's own record), about one due date. */
type Claim = { kind: DueKind; familyId: AppFamilyId; dueOn: string; parentId: string };

/**
 * Takes one email for sending, in one statement: it succeeds for one wake only, and again only after a failure that is
 * at least DUE_REMINDER_RETRY_MS old. A row with no outcome is a send under way.
 */
async function claim(e: Claim, now: Date): Promise<string | null> {
  const [row] = await db.insert(requirementReminder).values({ ...e, triedAt: now })
    .onConflictDoUpdate({ target: [requirementReminder.kind, requirementReminder.familyId, requirementReminder.dueOn, requirementReminder.parentId], set: { triedAt: now, outcome: null },
      setWhere: sql`${requirementReminder.outcome} = 'failed' and ${requirementReminder.triedAt} < ${new Date(now.getTime() - DUE_REMINDER_RETRY_MS).toISOString()}::timestamptz` })
    .returning({ id: requirementReminder.id });
  return row?.id ?? null;
}
const settle = (id: string, ok: boolean) => db.update(requirementReminder).set({ outcome: ok ? "sent" : "failed" }).where(eq(requirementReminder.id, id));

/** The claims already made for these due dates: sent, under way, or failed too recently to try again. Keyed as emailKey(). */
async function taken(dueOns: string[], now: Date): Promise<Set<string>> {
  const rows = await db.select().from(requirementReminder).where(inArray(requirementReminder.dueOn, dueOns));
  return new Set(rows.filter((r) => r.outcome !== "failed" || r.triedAt.getTime() >= now.getTime() - DUE_REMINDER_RETRY_MS).map(emailKey));
}
const emailKey = (e: Claim) => `${e.kind}|${String(e.familyId)}|${e.dueOn}|${e.parentId}`;

/**
 * What each family still has to do for the current season's required payments, checklist items, questions and lent items to bring back due on these days,
 * judged as the parent's pages judge them. A checklist item by its tick; a question by its answer; a payment by the figures QuickBooks last gave
 * the family, its amount only from figures within freshSeconds, and nothing at all when they can't tell (paymentVerdict).
 * A waiver, whatever its reason, sends nothing; the reason itself is never read into an email. With no accounting system
 * on (stage 5's slice P5b), a payment tracked by hand is reminded while it isn't marked paid, in the words a parent reads
 * ("$150.00 owed"), and one the club doesn't track sends nothing. A mark's staff note is never read here. The lent
 * pieces still out that go back on these days join them, whether or not there is a season or anything of it is due, but
 * for those a requirement to bring lent items back speaks for (src/lib/lent/return-rules.ts): an optional one is read for
 * that alone. While lending is off neither is read.
 */
async function owedToday(due: { kind: DueKind; days: number; dueOn: string }[], how: PaymentTracking) {
  const tracking = how.kind;
  const lent = await piecesDueBack(due.map((d) => d.dueOn));
  const rows = await db.select({ r: requirement }).from(requirement).innerJoin(seasonStep, eq(seasonStep.id, requirement.stepId)).innerJoin(season, eq(season.id, seasonStep.seasonId))
    .where(and(eq(season.isCurrent, true), inArray(requirement.kind, [...REMINDED_KINDS]), or(eq(requirement.required, true), eq(requirement.kind, "return")), inArray(requirement.dueOn, due.map((d) => d.dueOn))))
    .orderBy(asc(seasonStep.position), asc(requirement.position), asc(requirement.createdAt));
  if (rows.length === 0 && lent.length === 0) return [];
  const families = await loadSeasonFamilies();
  if (families.length === 0) return [];
  if (rows.length === 0) return owedReminders({ due, requirements: [], families, lent, verdict: () => ({ remind: false }) });
  const covers = await everyCover(rows.map((x) => x.r));
  const lending = await partInUse("lending");
  const requirements = rows.filter((x) => (x.r.kind !== "payment" || tracking !== "none") && (x.r.kind !== "return" || lending)).map((x) => toRequirement(x.r, covers));
  const payments = tracking === "books" && requirements.some((r) => r.kind === "payment");
  // As a parent's page sees it: a payment's amount only from figures read within freshSeconds. A payment with no figures
  // that may be shown has no standing of its own, and reads as "No invoice yet", which sends nothing (paymentVerdict).
  // The figures are kept by the app's family, so a family and each of its students read the family's row by its id
  // (when the books' plugin last read them: its `seasons.paymentSource`).
  const [{ facts }, figures] = await Promise.all([
    everyonesFacts(requirements, { amounts: "fresh", parentId: null }),
    how.kind === "books" && payments ? how.source.figuresReadAt(families.map((f) => f.id)) : new Map<AppFamilyId, Date | null>(),
  ]);
  const familyOf = new Map(families.flatMap((f) => [[String(f.id), f.id] as const, ...f.students.map((s) => [String(s.id), f.id] as const)]));
  const readAtOf = (subject: SubjectId): Date | null => {
    const family = familyOf.get(String(subject));
    return family === undefined ? null : figures.get(family) ?? null;
  };
  // The figures' age is judged by the real time, whatever day the wake is deciding for.
  const nowMs = Date.now();
  // Lending turned off since it was read above: the kind's rule then answers staff's words, which no family is sent.
  const offSince = (r: (typeof requirements)[number], subject: SubjectId) => r.kind === "return" && facts.standing(r, subject).words === LENDING_OFF_WORDS;
  const verdict = (r: (typeof requirements)[number], subject: SubjectId): Verdict => offSince(r, subject) ? { remind: false } : r.kind !== "payment" || tracking === "byHand"
    ? checklistVerdict(facts.standing(r, subject), facts.waived(r.id, subject))
    : paymentVerdict({ standing: facts.standing(r, subject), readAt: readAtOf(subject), waived: facts.waived(r.id, subject), nowMs });
  return owedReminders({ due, requirements, families, lent, verdict, waived: (r, subject) => facts.waived(r.id, subject) });
}

/**
 * One wake's due-date reminders, from 9:00 on the club's clock, while parent sign-ins and welcome emails are both
 * switched on (the Admin's sign that the club is ready to email families) and outgoing mail works. At most
 * DUE_REMINDER_BATCH emails a wake, each claimed before it is sent, to the family's guardians whose row counts at the
 * gate (guardianRowCounts()) and who aren't blocked; each wake that sent or failed something is audited with the counts, never an address.
 */
export async function sendDueReminders(now: Date = new Date()): Promise<{ sent: number; failed: number }> {
  const none = { sent: 0, failed: 0 };
  const settings = await getParentSettings();
  if (!settings.signin || !settings.welcome || !(await mailWorking())) return none;
  const day = dueToday((await getClubSettings()).timeZone, now);
  if (!day) return none;
  const how = await paymentTracking();
  const tracking = how.kind;
  const owed = await owedToday(day.due, how);
  // Each family's guardians by its membership rows (guardian.family_id, the app's own family), only those the gate
  // would let in: a reminder asks them to sign in.
  const people = owed.length === 0 ? [] : await db.select({ familyId: guardian.familyId, parentId: parent.id, email: parent.email }).from(guardian).innerJoin(parent, eq(parent.id, guardian.parentId))
    .where(and(inArray(guardian.familyId, [...new Set(owed.map((o) => o.familyId))]), guardianRowCounts(await studentsRuleInForce()), eq(parent.blocked, false)))
    .orderBy(asc(guardian.familyId), asc(parent.createdAt), asc(parent.id));
  const emails = owed.flatMap((o) => people.filter((p) => p.familyId === o.familyId).map((p) => ({ ...o, parentId: p.parentId, email: p.email })));
  const done = emails.length === 0 ? new Set<string>() : await taken(day.due.map((d) => d.dueOn), now);
  // The Family name field: each owed family's own name, read only for the families already owed.
  const names = emails.length === 0 ? new Map<string, string | null>()
    : new Map((await db.select({ id: family.id, name: family.name }).from(family).where(inArray(family.id, [...new Set(owed.map((o) => o.familyId))]))).map((f) => [String(f.id), f.name]));
  let sent = 0, failed = 0, tried = 0;
  const brand = emails.length === 0 ? null : await currentBrand();
  for (const e of emails.filter((x) => !done.has(emailKey(x)))) {
    if (tried >= DUE_REMINDER_BATCH) break;
    const id = await claim({ kind: e.kind, familyId: e.familyId, dueOn: e.dueOn, parentId: e.parentId }, now);
    if (!id) continue;
    tried++;
    // The season page shows no lent piece, so an email about pieces alone leads to Family, and so does its push. One with
    // a requirement to bring them back has both ways, since Family names what it counts.
    const pieces = e.items.some((i) => i.kind === "lent" || i.kind === "return"), onlyPieces = e.items.every((i) => i.kind === "lent");
    // The Payments page is the books'. By hand, a payment is on the season page, and Pay your dues while one of these can be paid online.
    const dues = tracking === "byHand" && e.items.some((i) => i.kind === "payment") ? await duesToPay(e.familyId) : null;
    const pay = dues?.button && dues.lines.some((l) => e.items.some((i) => i.kind === "payment" && i.requirementId === l.requirementId)) ? `${base()}${dues.button.href}` : null;
    const message = requirementDueMessage(brand!, e.email, {
      familyName: names.get(String(e.familyId)) ?? null,
      dueWords: dateWords(e.dueOn), daysLeft: e.days, items: e.items.map((i) => (i.kind === "lent" ? { title: i.title, forName: i.forName, lent: true as const } : { title: i.title, forName: i.forName, standing: i.words })),
      season: onlyPieces ? null : `${base()}/season`, family: pieces ? `${base()}/family` : null, payments: tracking === "books" && e.items.some((i) => i.kind === "payment") ? `${base()}/payments` : null, pay,
    });
    const out = await sendMail(message, { purpose: "due_reminder", actor: ACTOR });
    await settle(id, out.ok);
    if (out.ok) sent++; else failed++;
    // Once the email has gone, the guardian's devices that chose due dates are told too (docs/agents/push.md).
    if (out.ok) await queueParentPush(e.parentId, "due", onlyPieces ? "/family" : "/season");
  }
  if (sent + failed > 0) await writeAudit({ actor: ACTOR, action: "season.due_reminders.sent", targetType: "requirement_reminder", after: { clubDate: day.today, sent, failed } });
  await db.transaction((tx) => noteLook(tx, day.today, { sent, failed }, now));
  return { sent, failed };
}
