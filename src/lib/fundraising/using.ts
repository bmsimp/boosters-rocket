// Staff only: families' balances used on a payment, put back, and returned when a payment's amount is lowered
// (docs/superpowers/specs/2026-12-22-fundraising-credit-design.md, sections 2, 4 and 7; docs/agents/fundraising.md). It
// reads every family's balance and what each owes (STAFF_ONLY_IMPORTS in tests/integration/page-guards.test.ts). Every
// write is one transaction with its audit rows, a row for each family, under the one lock order (./setting.ts).
import "server-only";
import { and, asc, desc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { writeAudit } from "@/lib/audit/log";
import { db, type Tx } from "@/lib/db/client";
import { duesPaymentLine, family, fundraisingCredit, fundraisingUse, requirement, season, seasonStep } from "@/lib/db/schema";
import { paidOnline } from "@/lib/dues/standings";
import type { AppFamilyId } from "@/lib/families/ids";
import { recordNameWords } from "@/lib/families/words";
import { leftOn } from "@/lib/seasons/by-hand";
import { everyCover, everyRecorded } from "@/lib/seasons/everyone";
import { pairKey } from "@/lib/seasons/kinds";
import { toRequirement, type RequirementRow } from "@/lib/seasons/recorded";
import { currentRosterTag } from "@/lib/seasons/roster-lock";
import { subjectOf } from "@/lib/seasons/season-rows";
import { coveredBy, loadSeasonFamilies } from "@/lib/seasons/subjects";
import { paymentTracking } from "@/lib/settings/payments";
import { comesOff, type OwingLine } from "./rules";
import { CHANGED, CREDIT_PERMISSION, GONE, lockFamilies, lockRecords, lockToWrite, refuse, stampOf, type Done, type Op } from "./setting";
import { creditBalances, creditUsed } from "./standings";

type UseRow = typeof fundraisingUse.$inferSelect;
const cameOffFor = (u: Pick<UseRow, "forFamilyId" | "forStudentId">) => subjectOf({ familyId: u.forFamilyId, studentId: u.forStudentId });

/* ---- Using credit ---- */

/** The payments credit can come off: the current season's with an amount on them, optional ones too, in the season's order. */
export async function paymentsForCredit(): Promise<{ id: string; title: string; step: string }[]> {
  return db.select({ id: requirement.id, title: requirement.title, step: seasonStep.name }).from(requirement)
    .innerJoin(seasonStep, eq(seasonStep.id, requirement.stepId)).innerJoin(season, eq(season.id, seasonStep.seasonId))
    .where(and(eq(season.isCurrent, true), eq(requirement.kind, "payment"), isNotNull(requirement.owedCents)))
    .orderBy(asc(seasonStep.position), asc(seasonStep.createdAt), asc(requirement.position), asc(requirement.createdAt));
}

/** One line of the page: who it is for, and what `comesOff()` needs. */
export type UseLine = OwingLine & { name: string; familyName: string };
export type UsePlan = { id: string; title: string; appliesTo: "family" | "student"; lines: UseLine[]; stamp: string };

/**
 * Everyone with a balance who still owes on this payment, by family and then by name; null for a payment credit can't
 * come off. Leaves out whoever is marked paid or waived, and every inactive family. What is under way online is read
 * before what is paid, so a payment that comes in between the two is seen by one or both, never by neither.
 */
export async function loadUsePlan(requirementId: string, tx?: Tx): Promise<UsePlan | null> {
  const q = tx ?? db;
  const [found] = await q.select({ r: requirement }).from(requirement).innerJoin(seasonStep, eq(seasonStep.id, requirement.stepId)).innerJoin(season, eq(season.id, seasonStep.seasonId))
    .where(and(eq(requirement.id, requirementId), eq(season.isCurrent, true), eq(requirement.kind, "payment"), isNotNull(requirement.owedCents)));
  if (!found) return null;
  const row = found.r, ids = [row.id], tag = await currentRosterTag(tx);
  const r = toRequirement(row, await everyCover([row], tx));
  const underway = await q.select({ familyId: duesPaymentLine.familyId, studentId: duesPaymentLine.studentId }).from(duesPaymentLine)
    .where(and(eq(duesPaymentLine.requirementId, row.id), eq(duesPaymentLine.underway, true)));
  const paid = await paidOnline(ids, null, tx), credit = await creditUsed(ids, null, tx), balances = await creditBalances(null, tx);
  const settled = new Set((await everyRecorded(ids, tx)).filter((x) => x.metAt !== null || x.waivedAt !== null).map((x) => String(x.subjectId)));
  const busy = new Set(underway.map((u) => String(subjectOf(u))));
  const lines = coveredBy(r, await loadSeasonFamilies()).flatMap((s): UseLine[] => {
    const id = String(s.id), pair = pairKey(row.id, s.id), balanceCents = balances.get(s.familyId) ?? 0;
    const owesCents = leftOn(row.owedCents!, { paid: paid.get(pair), credit: credit.get(pair) });
    return balanceCents > 0 && owesCents > 0 && !settled.has(id) ? [{ id, name: s.name, familyName: s.familyName, familyId: String(s.familyId), owesCents, balanceCents, busy: busy.has(id) }] : [];
  });
  return { id: row.id, title: row.title, appliesTo: row.appliesTo, lines, stamp: stampOf(["use", tag, row.id, row.title, row.owedCents, lines.map((l) => [l.id, l.familyId, l.owesCents, l.balanceCents, l.busy])]) };
}

/**
 * Uses balances on a payment for the lines ticked: on each, the smaller of what is owed and what its family has left by
 * then (comesOff()). Everything is worked out again under the locks, and refused if it isn't what the page showed. A
 * line being paid online is refused; a dues payment starting at the same moment waits for the records' lock, and then
 * finds less owed (startDuesPayment()).
 */
export async function applyCredit(requirementId: string, ticked: readonly string[], stamp: string, o: Op): Promise<Done<{ count: number; cents: number }>> {
  if (ticked.length === 0) return refuse("Tick who to use credit for.");
  return db.transaction(async (tx) => {
    const no = await lockToWrite(tx, "use");
    if (no) return no;
    // Everyone's balance is read below, so every family with credit is held, before the payment.
    await lockFamilies(tx, (await tx.selectDistinct({ id: fundraisingCredit.familyId }).from(fundraisingCredit)).map((f) => f.id));
    const [held] = await tx.select({ id: requirement.id }).from(requirement).where(eq(requirement.id, requirementId)).for("update");
    const plan = held ? await loadUsePlan(requirementId, tx) : null;
    if (!plan || plan.stamp !== stamp) return refuse(CHANGED);
    const wanted = new Set(ticked);
    if (plan.lines.filter((l) => wanted.has(l.id) && !l.busy).length !== wanted.size) return refuse(CHANGED);
    const off = comesOff(plan.lines, wanted), uses = plan.lines.map((l) => ({ line: l, cents: off.get(l.id)!.offCents })).filter((u) => u.cents > 0);
    if (uses.length === 0) return refuse(CHANGED);
    const perFamily = new Map<string, typeof uses>();
    for (const u of uses) perFamily.set(u.line.familyId, [...(perFamily.get(u.line.familyId) ?? []), u]);
    await tx.insert(fundraisingUse).values(uses.map(({ line, cents }) => ({ familyId: line.familyId as unknown as AppFamilyId, requirementId: plan.id,
      ...(plan.appliesTo === "family" ? { forFamilyId: line.id as never } : { forStudentId: line.id as never }), cents, state: "used" as const, usedBy: o.actor.id! })));
    for (const [familyId, theirs] of perFamily) {
      const cents = theirs.reduce((n, u) => n + u.cents, 0), balanceCents = theirs[0]!.line.balanceCents;
      await writeAudit({ actor: o.actor, action: "fundraising.credit.used", permission: CREDIT_PERMISSION, targetType: "family", targetId: familyId, ip: o.ip, before: { balanceCents },
        after: { balanceCents: balanceCents - cents, cents, requirementId: plan.id, requirement: plan.title, ...(plan.appliesTo === "student" ? { students: theirs.map((u) => ({ id: u.line.id, cents: u.cents })) } : {}) } }, tx);
    }
    return { ok: true as const, count: uses.length, cents: uses.reduce((n, u) => n + u.cents, 0) };
  });
}

/* ---- Credit on one payment, and putting it back ---- */

/** Credit used on a payment for one family or student, for the payment's progress page. */
export type CreditOn = {
  id: string; cents: number;
  /** Whose balance it goes back to: the family that had it, who may not be the student's family now. */
  familyName: string;
  /** What will be owed once it is back; null while that isn't the portal's to say (marked paid, waived, or not tracked by hand). */
  thenOwedCents: number | null;
  stamp: string;
};
/** How a payment stands beside its marks, for the same page: by the subject's id as text. */
export type CreditOnPayment = { uses: Map<string, CreditOn[]>; /** What is left to pay, by hand; empty otherwise. */ left: Map<string, number>; ids: ReturnType<typeof cameOffFor>[] };

const putStamp = (u: Pick<UseRow, "id" | "cents">, thenOwedCents: number | null) => stampOf(["put_back", u.id, u.cents, thenOwedCents]);

/** What will be owed on each line of this payment, and once one of its uses is back. */
async function owedOn(r: RequirementRow, tx?: Tx) {
  const paid = await paidOnline([r.id], null, tx), credit = await creditUsed([r.id], null, tx);
  const settled = new Set((await everyRecorded([r.id], tx)).filter((x) => x.metAt !== null || x.waivedAt !== null).map((x) => String(x.subjectId)));
  const byHand = (await paymentTracking(tx)).kind === "byHand" && r.owedCents !== null;
  const less = (u: UseRow): number | null => {
    const id = cameOffFor(u), used = credit.get(pairKey(r.id, id));
    return !byHand || settled.has(String(id)) ? null : leftOn(r.owedCents!, { paid: paid.get(pairKey(r.id, id)), credit: { cents: (used?.cents ?? 0) - u.cents, byOthers: 0 } });
  };
  return { paid, credit, byHand, less };
}

/** The credit used on one payment, for staff who may see its progress. */
export async function creditOnPayment(requirementId: string): Promise<CreditOnPayment> {
  const [r] = await db.select().from(requirement).where(eq(requirement.id, requirementId));
  if (!r) return { uses: new Map(), left: new Map(), ids: [] };
  const rows = await db.select({ use: fundraisingUse, familyName: family.name }).from(fundraisingUse).innerJoin(family, eq(family.id, fundraisingUse.familyId))
    .where(and(eq(fundraisingUse.requirementId, r.id), eq(fundraisingUse.state, "used"))).orderBy(asc(fundraisingUse.createdAt), asc(fundraisingUse.id));
  const { paid, credit, byHand, less } = await owedOn(r);
  const uses = new Map<string, CreditOn[]>(), prefix = `${r.id}|`;
  for (const { use, familyName } of rows) {
    const key = String(cameOffFor(use)), thenOwedCents = less(use);
    uses.set(key, [...(uses.get(key) ?? []), { id: use.id, cents: use.cents, familyName: recordNameWords(familyName, "family"), thenOwedCents, stamp: putStamp(use, thenOwedCents) }]);
  }
  const left = !byHand ? new Map<string, number>() : new Map([...new Set([...paid.keys(), ...credit.keys()])].map((key) => [key.slice(prefix.length), leftOn(r.owedCents!, { paid: paid.get(key), credit: credit.get(key) })]));
  return { uses, left, ids: rows.map((x) => cameOffFor(x.use)) };
}

/** Marks a use put back; its family's balance then has it again. */
const endUse = (tx: Tx, useId: string, o: Op, at: Date) =>
  tx.update(fundraisingUse).set({ state: "put_back", putBackAt: at, putBackBy: o.actor.id! }).where(eq(fundraisingUse.id, useId));

/** Returns one use to the balance it came from, whoever's family the student is in now, and whatever the club tracks. */
export async function putBack(useId: string, stamp: string, o: Op): Promise<Done<{ cents: number }>> {
  return db.transaction(async (tx) => {
    await lockRecords(tx);
    const [found] = await tx.select({ familyId: fundraisingUse.familyId, requirementId: fundraisingUse.requirementId }).from(fundraisingUse).where(eq(fundraisingUse.id, useId));
    if (!found) return refuse(GONE);
    await lockFamilies(tx, [found.familyId]);
    const [r] = await tx.select().from(requirement).where(eq(requirement.id, found.requirementId)).for("update");
    const [use] = await tx.select().from(fundraisingUse).where(eq(fundraisingUse.id, useId)).for("update");
    if (use!.state !== "used" || putStamp(use!, (await owedOn(r!, tx)).less(use!)) !== stamp) return refuse(CHANGED);
    await endUse(tx, use!.id, o, new Date());
    await auditBack(tx, r!, use!.familyId, [{ use: use!, cents: use!.cents }], CREDIT_PERMISSION, o);
    return { ok: true as const, cents: use!.cents };
  });
}

/** One family's row for what went back to its balance: how much, and off whose payment. */
async function auditBack(tx: Tx, r: RequirementRow, familyId: AppFamilyId, back: readonly { use: UseRow; cents: number }[], permission: string | undefined, o: Op, why?: "amount_lowered"): Promise<void> {
  await writeAudit({ actor: o.actor, action: "fundraising.credit.put_back", ...(permission ? { permission } : {}), targetType: "family", targetId: String(familyId), ip: o.ip,
    before: { uses: back.map(({ use }) => ({ id: use.id, cents: use.cents, ...(use.forStudentId ? { studentId: String(use.forStudentId) } : {}) })) },
    after: { cents: back.reduce((n, b) => n + b.cents, 0), requirementId: r.id, requirement: r.title, ...(why ? { why } : {}) } }, tx);
}

/* ---- A payment's amount lowered, and its history ---- */

/** The first lock of a change to a payment's amount: the balances of every family with credit on it, before the payment itself. */
export async function lockCreditOn(tx: Tx, requirementId: string): Promise<void> {
  await lockRecords(tx);
  await lockFamilies(tx, (await tx.selectDistinct({ id: fundraisingUse.familyId }).from(fundraisingUse).where(and(eq(fundraisingUse.requirementId, requirementId), eq(fundraisingUse.state, "used")))).map((f) => f.id));
}

/**
 * Whether lowering a payment to this amount would return credit from a line being paid online now. That money may still
 * land, and nothing returns the credit then, so the change waits (setRequirementOwed()). No new payment can start
 * meanwhile: the records' lock is held.
 */
export async function creditAwaitsDues(tx: Tx, requirementId: string, owedCents: number): Promise<boolean> {
  const underway = await tx.select({ familyId: duesPaymentLine.familyId, studentId: duesPaymentLine.studentId, cents: duesPaymentLine.cents }).from(duesPaymentLine)
    .where(and(eq(duesPaymentLine.requirementId, requirementId), eq(duesPaymentLine.underway, true)));
  if (underway.length === 0) return false;
  const paid = await paidOnline([requirementId], null, tx), used = await creditUsed([requirementId], null, tx);
  return underway.some((l) => {
    const key = pairKey(requirementId, subjectOf(l)), credit = used.get(key)?.cents ?? 0;
    return credit > 0 && credit + (paid.get(key)?.cents ?? 0) + l.cents > owedCents;
  });
}

/**
 * What is more than a payment's new amount goes back to the balances it came from, in the same transaction: the newest
 * use first. A use holds one amount, so one that returns only a part is ended, and another is written for what still
 * counts. An amount taken away returns all of it. The locks are lockCreditOn()'s, and `r` holds the new amount. Answers
 * with the cents returned.
 */
export async function returnExcess(tx: Tx, r: RequirementRow, permission: string | undefined, o: Op): Promise<number> {
  const uses = await tx.select().from(fundraisingUse).where(and(eq(fundraisingUse.requirementId, r.id), eq(fundraisingUse.state, "used"))).orderBy(desc(fundraisingUse.createdAt), desc(fundraisingUse.id)).for("update");
  if (uses.length === 0) return 0;
  const paid = await paidOnline([r.id], null, tx), used = await creditUsed([r.id], null, tx), now = new Date();
  const over = new Map([...used].map(([key, u]) => [key, r.owedCents === null ? u.cents : Math.min(u.cents, Math.max(0, u.cents + (paid.get(key)?.cents ?? 0) - r.owedCents))]));
  const back = new Map<AppFamilyId, { use: UseRow; cents: number }[]>();
  for (const use of uses) {
    const key = pairKey(r.id, cameOffFor(use)), cents = Math.min(use.cents, over.get(key) ?? 0);
    if (cents === 0) continue;
    over.set(key, over.get(key)! - cents);
    await endUse(tx, use.id, o, now);
    back.set(use.familyId, [...(back.get(use.familyId) ?? []), { use, cents }]);
  }
  for (const [familyId, theirs] of back) {
    await auditBack(tx, r, familyId, theirs, permission, o, "amount_lowered");
    const kept = theirs.filter((b) => b.cents < b.use.cents).map(({ use, cents }) => ({ use, cents: use.cents - cents }));
    if (kept.length === 0) continue;
    await tx.insert(fundraisingUse).values(kept.map(({ use, cents }) => ({ familyId, requirementId: r.id, forFamilyId: use.forFamilyId, forStudentId: use.forStudentId, cents, state: "used" as const, usedBy: use.usedBy, createdAt: use.createdAt })));
    await writeAudit({ actor: o.actor, action: "fundraising.credit.used", ...(permission ? { permission } : {}), targetType: "family", targetId: String(familyId), ip: o.ip,
      after: { why: "amount_lowered", cents: kept.reduce((n, k) => n + k.cents, 0), requirementId: r.id, requirement: r.title, ...(r.appliesTo === "student" ? { students: kept.map((k) => ({ id: String(k.use.forStudentId), cents: k.cents })) } : {}) } }, tx);
  }
  return [...back.values()].flat().reduce((n, b) => n + b.cents, 0);
}

/** How many times credit was ever used on these requirements, put back or not: each is history. */
export async function creditHeld(requirementIds: readonly string[], tx: Tx): Promise<number> {
  if (requirementIds.length === 0) return 0;
  const [n] = await tx.select({ n: sql<number>`count(*)::int` }).from(fundraisingUse).where(inArray(fundraisingUse.requirementId, [...requirementIds]));
  return n?.n ?? 0;
}
