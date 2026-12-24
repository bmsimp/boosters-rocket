// Staff only: a lent piece that is lost (docs/superpowers/specs/2026-12-22-lent-items-design.md, section 5; the rules are
// in docs/agents/lent-items.md, "Lost"). Marking one as lost, which charges nothing; putting it back in use; and, by a
// press of its own while payments are tracked by hand, asking the family of the student who had it last to pay. It names
// students of every family: parent code never imports it (STAFF_ONLY_IMPORTS in tests/integration/page-guards.test.ts).
// Each write is one transaction with its audit row, names the loan and never the piece, and takes its locks in the one
// order: the switch, the item, the piece. The ask's come after the records' lock and the settings payments depend on.
import "server-only";
import { and, desc, eq, sql } from "drizzle-orm";
import { formatMoney } from "@/lib/cents";
import { db, type Tx } from "@/lib/db/client";
import { family, lentLoan, lentPiece, requirement, season, seasonStep, student } from "@/lib/db/schema";
import { writeAudit } from "@/lib/audit/log";
import { recordNameWords } from "@/lib/families/words";
import { heldByHand, lockRecords } from "@/lib/fundraising/setting";
import { MAX_OWED_CENTS } from "@/lib/seasons/by-hand";
import { addPaymentForStudent, typedCents } from "@/lib/seasons/setup";
import { clubToday } from "@/lib/settings/club";
import { paymentTracking, type PaymentTracking } from "@/lib/settings/payments";
import { calledWords, openLoans, said } from "./hand-out";
import { ITEM_RETIRED, LENDING_OFF, lendingHeld, type LentOp } from "./items";
import { STATE_WORDS, pieceMidWords } from "./rules";
import { LOAN_GONE, heldLoans, type HeldLoan } from "./take-back";

type Done = { ok: true; message: string } | { ok: false; errors: string[] };
const refuse = (...errors: string[]) => ({ ok: false as const, errors });

/** The loan a lost piece was lost on: its latest that ended as lost. */
async function lostOn(tx: Tx | typeof db, pieceId: string): Promise<string | null> {
  const [l] = await tx.select({ id: lentLoan.id }).from(lentLoan).where(and(eq(lentLoan.pieceId, pieceId), eq(lentLoan.endedHow, "lost")))
    .orderBy(desc(lentLoan.updatedAt), desc(lentLoan.createdAt)).limit(1);
  return l?.id ?? null;
}

// ---- What the page shows ----

export type LostPiece = {
  /** The loan it was lost on, which each press names; the student who had it, in full and as they are called. */
  loanId: string; student: string; called: string;
  payments: PaymentTracking["kind"];
  /** The payment its family was asked for, wherever it is now. */
  asked: { requirementId: string; seasonId: string } | null;
  /** The current season's steps, in order, for the ask; or, in words, why nobody can be asked. */
  ask: { steps: { id: string; name: string }[] } | { why: string };
};

/** What a lost piece's page says of who had it and of asking to pay, or null for a piece with no loan that ended as lost. Not audited, as the piece's page isn't. */
export async function lostPiece(pieceId: string): Promise<LostPiece | null> {
  const loanId = await lostOn(db, pieceId);
  if (loanId === null) return null;
  const [[l], [asked], steps, tracking] = await Promise.all([
    db.select({ name: student.name, studentActive: student.active, familyActive: family.active, number: lentPiece.number }).from(lentLoan)
      .innerJoin(lentPiece, eq(lentPiece.id, lentLoan.pieceId)).innerJoin(student, eq(student.id, lentLoan.studentId)).leftJoin(family, eq(family.id, student.familyId)).where(eq(lentLoan.id, loanId)),
    askedFor(db, loanId),
    db.select({ seasonId: season.id, id: seasonStep.id, name: seasonStep.name }).from(season).leftJoin(seasonStep, eq(seasonStep.seasonId, season.id))
      .where(eq(season.isCurrent, true)).orderBy(seasonStep.position, seasonStep.createdAt),
    paymentTracking(),
  ]);
  const name = recordNameWords(l!.name, "student"), called = calledWords(name);
  const there = steps.flatMap((s) => (s.id === null || s.name === null ? [] : [{ id: s.id, name: s.name }]));
  const because = whyNot({ called, studentActive: l!.studentActive, familyActive: l!.familyActive === true, season: steps.length > 0, steps: there.length });
  return { loanId, student: name, called, payments: tracking.kind, asked: asked ?? null, ask: because === null ? { steps: there } : { why: `${because}, so ${called}'s family can't be asked to pay for ${l!.number}.` } };
}

const askedFor = (tx: Tx | typeof db, loanId: string) => tx.select({ requirementId: requirement.id, seasonId: seasonStep.seasonId }).from(requirement)
  .innerJoin(seasonStep, eq(seasonStep.id, requirement.stepId)).where(eq(requirement.lentLoanId, loanId));

/** Why a family can't be asked, as the start of a sentence, for the page and the press alike; null when it can. */
function whyNot(o: { called: string; studentActive: boolean; familyActive: boolean; season: boolean; steps: number }): string | null {
  if (!o.studentActive) return `${o.called} is no longer active`;
  if (!o.familyActive) return `${o.called}'s family is no longer active`;
  if (!o.season) return "There's no current season";
  return o.steps === 0 ? "The current season has no steps yet" : null;
}

// ---- The writes ----

const nameOf = (l: HeldLoan) => `${l.piece.item} ${l.piece.number}`;

/** Ends a loan as lost, and marks its piece lost. Nothing is charged, and nobody is told. */
export async function markLost(loanId: string, o: LentOp): Promise<Done> {
  const today = await clubToday();
  return db.transaction(async (tx) => {
    if (!(await lendingHeld(tx))) return refuse(LENDING_OFF);
    const [l] = await heldLoans(tx, eq(lentLoan.id, loanId));
    if (!l) return refuse(LOAN_GONE);
    if (!l.open) {
      const [now] = await openLoans(tx, [l.piece.id]);
      if (now) return refuse(`${nameOf(l)} is back already and is lent to ${recordNameWords(now.name, "student")} now, so nothing changed. Reload the page.`);
      if (l.endedHow === "lost" && l.state === "lost") return { ok: true as const, message: `${nameOf(l)} is marked as lost already, so nothing changed.` };
      return refuse(l.endedHow === "returned" ? `${nameOf(l)} is back already, so nothing changed. Reload the page.` : `${nameOf(l)} isn't lent to ${calledWords(l.student)} any more, so nothing changed. Reload the page.`);
    }
    await tx.update(lentLoan).set({ endedOn: today, endedHow: "lost", endedBy: o.actor.id, updatedAt: sql`now()` }).where(eq(lentLoan.id, l.id));
    await tx.update(lentPiece).set({ state: "lost", updatedAt: new Date() }).where(eq(lentPiece.id, l.piece.id));
    await writeAudit({ actor: o.actor, action: "lent.loan.lost", permission: o.permission, targetType: "student", targetId: l.studentId, ip: o.ip,
      before: { student: l.student, loanId: l.id, ...said(l.piece), state: l.state }, after: { how: "lost", state: "lost" } }, tx);
    return { ok: true as const, message: `${nameOf(l)} is marked as lost. Nothing was charged.` };
  });
}

/** What a press on a lost piece finds: still lost on that loan (null), or what became of it since. */
async function movedOn(tx: Tx, l: HeldLoan): Promise<{ back: boolean; words: string } | null> {
  if (l.state === "lost" && l.endedHow === "lost" && (await lostOn(tx, l.piece.id)) === l.id) return null;
  const [now] = await openLoans(tx, [l.piece.id]);
  if (now) return { back: false, words: `${nameOf(l)} is lent to ${recordNameWords(now.name, "student")} now` };
  if (l.endedHow === "lost" && l.state === "ready") return { back: true, words: `${nameOf(l)} is back in use already` };
  return { back: false, words: l.state === "set_aside" || l.state === "retired" ? `${nameOf(l)} is ${STATE_WORDS[l.state]} now` : `${nameOf(l)} has changed since the page was opened` };
}

/**
 * Makes a lost piece ready to lend. Its loan stays ended as lost, and a payment its family was asked for stays as it is,
 * which the answer says: the page it was pressed on may be older than the asking, and nothing here names it afterward.
 */
export async function putBackInUse(loanId: string, o: LentOp): Promise<Done> {
  return db.transaction(async (tx) => {
    if (!(await lendingHeld(tx))) return refuse(LENDING_OFF);
    const [l] = await heldLoans(tx, eq(lentLoan.id, loanId));
    if (!l) return refuse(LOAN_GONE);
    if (!l.itemActive) return refuse(ITEM_RETIRED);
    const since = await movedOn(tx, l);
    if (since) return since.back ? { ok: true as const, message: `${since.words}, so nothing changed.` } : refuse(`${since.words}, so nothing changed. Reload the page.`);
    await tx.update(lentPiece).set({ state: "ready", updatedAt: new Date() }).where(eq(lentPiece.id, l.piece.id));
    await writeAudit({ actor: o.actor, action: "lent.loan.found", permission: o.permission, targetType: "student", targetId: l.studentId, ip: o.ip,
      before: { student: l.student, loanId: l.id, ...said(l.piece), state: "lost" }, after: { state: "ready" } }, tx);
    const owed = (await paymentTracking(tx)).kind === "byHand" && (await askedFor(tx, l.id)).length > 0;
    return { ok: true as const, message: `Number ${l.piece.number} is ready to lend.${owed ? ` ${calledWords(l.student)}'s family was asked to pay for it. That payment stays until you remove it from the season.` : ""}` };
  });
}

/** What Ask Maya's family to pay sends: the title and amount as typed, and the step's id. */
export type AskFields = { title: string; amount: string; stepId: string };

/**
 * Asks the family of the student who lost a piece to pay for it: one required payment in a step of the current season,
 * asked of that student alone from the moment it exists, all in one transaction. The student is the loan's. A loan is
 * asked for once (`requirement.lent_loan_id`, unique), which the piece's lock makes two presses find in turn; it can be
 * asked for again once staff remove that payment. After that it is a payment like any other.
 */
export async function askFamilyToPay(loanId: string, f: AskFields, o: LentOp): Promise<Done> {
  const cents = typedCents(f.amount);
  if (cents === null || cents > MAX_OWED_CENTS) return refuse("Enter the amount in dollars and cents, such as 185 or 185.00, up to $100,000.");
  const today = await clubToday();
  return db.transaction(async (tx) => {
    await lockRecords(tx); // first, as every write of a family's money: nobody moves or is made inactive meanwhile
    if (!(await heldByHand(tx))) return refuse("Payments aren't tracked by hand now, so nobody was asked. Reload the page.");
    if (!(await lendingHeld(tx))) return refuse(LENDING_OFF);
    const [l] = await heldLoans(tx, eq(lentLoan.id, loanId));
    if (!l) return refuse(LOAN_GONE);
    if (!l.itemActive) return refuse(ITEM_RETIRED);
    const since = await movedOn(tx, l);
    if (since) return refuse(`${since.words}, so nobody was asked. Reload the page.`);
    const called = calledWords(l.student);
    if ((await askedFor(tx, l.id)).length > 0) return { ok: true as const, message: `${called}'s family was asked to pay for ${l.piece.number} already, so nothing changed.` };
    const [who] = await tx.select({ id: student.id, active: student.active, familyId: student.familyId }).from(student).where(eq(student.id, sql`${l.studentId}`)).for("share");
    const [home] = who?.familyId ? await tx.select({ active: family.active }).from(family).where(eq(family.id, who.familyId)).for("share") : [];
    // Read again when none is found: a switch of seasons this read waited for shows the new one only to the next read.
    const currentHeld = () => tx.select({ id: season.id }).from(season).where(eq(season.isCurrent, true)).for("share");
    const current = (await currentHeld())[0] ?? (await currentHeld())[0];
    const because = whyNot({ called, studentActive: who?.active === true, familyActive: home?.active === true, season: current !== undefined, steps: 1 });
    if (because !== null || !who || !current) return refuse(`${because}, so nobody was asked.`);
    const made = await addPaymentForStudent(tx, { seasonId: current.id, stepId: f.stepId }, { title: f.title, owedCents: cents, studentId: who.id, lentLoanId: l.id, countInvoicesFrom: today }, o);
    if (!made.ok) return made;
    return { ok: true as const, message: `${called}'s family is asked to pay ${formatMoney(cents)} for ${pieceMidWords(l.piece.item, l.piece.number)}, in ${made.step}.` };
  });
}
