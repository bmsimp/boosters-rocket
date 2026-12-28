// Privacy: what the session's family still owes and may pay online, and its own payments
// (docs/superpowers/specs/2026-12-21-online-dues-payment-design.md, sections 2 and 5). The family is the session's
// (ctx.familyId) and nothing else; its students are its own active ones, and only what is recorded and paid for them is
// read. A payment is looked for within the family, whoever of its guardians started it. Parent code
// (PARENT_CODE_ELSEWHERE in tests/integration/page-guards.test.ts): it imports no staff-only module.
import "server-only";
import { createHash } from "node:crypto";
import { and, asc, eq, inArray, isNotNull } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { duesPayment, duesPaymentLine, requirement, season, seasonStep } from "@/lib/db/schema";
import type { AppFamilyId, AppStudentId } from "@/lib/families/ids";
import { sessionFamily } from "@/lib/families/session-family";
import { creditUsed } from "@/lib/fundraising/standings";
import { firstName } from "@/lib/parents/first-name";
import { leftOn } from "@/lib/seasons/by-hand";
import { isUuid } from "@/lib/seasons/ids";
import { pairKey } from "@/lib/seasons/kinds";
import { subjectsOf, type SubjectsAsked } from "@/lib/seasons/progress";
import { loadCovers, loadRecorded, toRequirement } from "@/lib/seasons/recorded";
import { rowsOf, subjectOf } from "@/lib/seasons/season-rows";
import type { DuesPaymentState } from "./rules";
import { duesTakenOn } from "./service";
import { paidOnline } from "./standings";

/** One line the family still owes: a payment requirement with an amount, for the family or one of its students. */
export type DuesLine = {
  /** Made here from the family's own lines; the page sends it back, and it is looked for among them again. */
  key: string;
  requirementId: string; studentId: AppStudentId | null;
  title: string; required: boolean;
  /** The student as the page says them (a first name, or the whole name when two share one); null for the family's own. */
  forName: string | null;
  /** The first name alone, for the payment service; null when there is none to give. */
  givenName: string | null;
  leftCents: number; dueOn: string | null;
  /** The family's own payment under way for it, whose page has the way to finish or cancel it. */
  startedId: string | null;
  /** Another payment, not this family's, is under way for it, so it can't be paid now. Never whose, nor anything of it. */
  held: boolean;
};

/**
 * Every line of the current season this family still owes, in the season's order: a payment requirement with an amount
 * on it that asks them, not marked paid, not waived, and with something left on it (leftOn()). Null when its record isn't active.
 * In a transaction with `lock`, the requirements are held as they are until it ends, taken by id as the season's setup
 * takes them, so the two never wait on each other.
 */
export async function duesOwed(familyId: AppFamilyId, tx?: Tx, o: { lock?: boolean } = {}): Promise<DuesLine[] | null> {
  const mine = await sessionFamily(familyId, tx);
  if (!mine) return null;
  const read = (tx ?? db).select({ r: requirement, step: { position: seasonStep.position, at: seasonStep.createdAt } }).from(requirement).innerJoin(seasonStep, eq(seasonStep.id, requirement.stepId)).innerJoin(season, eq(season.id, seasonStep.seasonId))
    .where(and(eq(season.isCurrent, true), eq(requirement.kind, "payment"), isNotNull(requirement.owedCents)))
    .orderBy(asc(requirement.id));
  const rows = (tx && o.lock ? await read.for("share", { of: requirement }) : await read)
    .sort((x, y) => x.step.position - y.step.position || x.step.at.getTime() - y.step.at.getTime() || x.r.position - y.r.position || x.r.createdAt.getTime() - y.r.createdAt.getTime()).map((x) => x.r);
  if (rows.length === 0) return [];
  const asked: SubjectsAsked = { families: [mine.familyId], students: mine.students.map((s) => s.id) };
  const ids = rows.map((r) => r.id);
  // What is under way is read before what is paid: a payment that comes in between the two is then seen by one or both, never by neither.
  const underway = await (tx ?? db).select({ requirementId: duesPaymentLine.requirementId, familyId: duesPaymentLine.familyId, studentId: duesPaymentLine.studentId, paymentId: duesPayment.id, payer: duesPayment.familyId })
    .from(duesPaymentLine).innerJoin(duesPayment, eq(duesPayment.id, duesPaymentLine.paymentId))
    .where(and(inArray(duesPaymentLine.requirementId, ids), eq(duesPaymentLine.underway, true), rowsOf(duesPaymentLine, asked)));
  const covers = await loadCovers(rows, asked, tx), recorded = await loadRecorded(ids, asked, tx), paid = await paidOnline(ids, asked, tx), credit = await creditUsed(ids, asked, tx);
  const settled = new Set(recorded.filter((r) => r.metAt !== null || r.waivedAt !== null).map((r) => pairKey(r.requirementId, r.subjectId)));
  const started = new Map(underway.map((u) => [pairKey(u.requirementId, subjectOf(u)), String(u.payer) === String(mine.familyId) ? u.paymentId : null]));
  const given = new Map(mine.students.map((s) => [String(s.id), firstName(s.name)]));
  const calledAlike = (name: string | null) => [...given.values()].filter((g) => g === name).length > 1;
  return rows.flatMap((row) => {
    const r = toRequirement(row, covers);
    return subjectsOf(r, mine).flatMap((subject): DuesLine[] => {
      const pair = pairKey(r.id, subject), leftCents = leftOn(row.owedCents!, { paid: paid.get(pair), credit: credit.get(pair) });
      if (settled.has(pair) || leftCents <= 0) return [];
      const student = r.appliesTo === "student" ? mine.students.find((s) => s.id === subject)! : null;
      const givenName = student ? given.get(String(student.id)) ?? null : null;
      return [{
        key: `${r.id}|${student ? String(student.id) : "family"}`, requirementId: r.id, studentId: student?.id ?? null, title: r.title, required: r.required,
        forName: student ? (givenName === null || calledAlike(givenName) ? student.name : givenName) : null, givenName, leftCents, dueOn: r.dueOn,
        startedId: started.get(pair) ?? null, held: started.has(pair) && started.get(pair) === null,
      }];
    });
  });
}

/** What this family can pay online now, for Home and Season, and where their one button goes; `button` is null when there is nothing to pay or see. */
export type DuesToPay = { lines: DuesLine[]; button: { to: "pay" | "payment" | "payments"; href: string } | null };

/**
 * The lines behind the one button on Home and on Season; none when no service takes dues. One with the family's own
 * payment under way counts: while something else can be paid the button is the way to pay it, and once everything left
 * is being paid it is the way to that payment.
 */
export async function duesToPay(familyId: AppFamilyId): Promise<DuesToPay> {
  const lines = (await duesTakenOn()) ? ((await duesOwed(familyId)) ?? []).filter((l) => !l.held) : [];
  const under = [...new Set(lines.flatMap((l) => l.startedId ?? []))];
  const button = lines.some((l) => l.startedId === null) ? { to: "pay" as const, href: "/season/pay" }
    : under.length === 0 ? null : under.length === 1 ? { to: "payment" as const, href: `/season/pay/${under[0]}` } : { to: "payments" as const, href: "/season/pay" };
  return { lines, button };
}

/** What the page showed, as one short word: the service, the online fee, and each line with what is left on it. A payment for anything else is refused. */
export const duesStamp = (service: string, lines: readonly DuesLine[], feeCents = 0): string =>
  createHash("sha256").update(JSON.stringify([service, feeCents, lines.map((l) => [l.key, l.title, l.leftCents, l.startedId !== null || l.held])])).digest("base64url").slice(0, 24);

/** One of the family's payments as its page draws it: only what it shows. */
export type MyDuesPayment = {
  id: string; state: DuesPaymentState; feeCents: number; totalCents: number; plugin: string; payUrl: string | null;
  /** `leftCents`: what this family still owes on the line now; null when nothing, or when it isn't theirs to pay any more. */
  lines: { id: string; title: string; forName: string | null; cents: number; leftCents: number | null }[];
};

/** One of the session family's own payments, or null for any other id. */
export async function myDuesPayment(familyId: AppFamilyId, paymentId: string): Promise<MyDuesPayment | null> {
  if (!isUuid(paymentId)) return null;
  const [p] = await db.select().from(duesPayment).where(and(eq(duesPayment.id, paymentId), eq(duesPayment.familyId, familyId)));
  if (!p) return null;
  const owed = await duesOwed(familyId);
  if (owed === null) return null;
  const left = new Map(owed.map((l) => [l.key, l.leftCents]));
  const lines = await db.select().from(duesPaymentLine).where(eq(duesPaymentLine.paymentId, p.id)).orderBy(asc(duesPaymentLine.position));
  return {
    id: p.id, state: p.state, feeCents: p.feeCents, totalCents: p.totalCents, plugin: p.plugin, payUrl: p.state === "open" ? p.payUrl : null,
    lines: lines.map((l) => ({ id: l.id, title: l.title, forName: l.forName, cents: l.cents,
      leftCents: left.get(`${l.requirementId}|${l.studentId ? String(l.studentId) : "family"}`) ?? null })),
  };
}
