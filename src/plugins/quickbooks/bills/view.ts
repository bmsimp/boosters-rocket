// Staff only: what the Bill families page shows (the billing spec, section 2): the terms to start step 1 with, and for step
// 2 everyone the payment asks with where each stands. The portal's own bills say what the portal did; the person's last
// check says what QuickBooks held then. It reads every family's bills and links, and asks QuickBooks nothing.
import "server-only";
import { and, asc, desc, eq, inArray, ne } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { family, qboBill, qboBillCheck, qboItem, requirement, student, type BillFound } from "@/lib/db/schema";
import { formatMoney } from "@/lib/cents";
import { beingPaidWords } from "@/lib/dues/on-lines";
import type { AppFamilyId } from "@/lib/families/ids";
import { recordNameWords } from "@/lib/families/words";
import { getRequirementSetup } from "@/lib/seasons/setup";
import type { Tone } from "@/app/components/ui/tone";
import { getRosterSource } from "@/plugins/quickbooks/books/source";
import { mayBill } from "./press";
import { BILL_CODES, endedSince, gettingOn, whyNotMade } from "./rules";
import { billedElsewhere, customersOf, everyoneAsked, type Asked } from "./who";

type Bill = typeof qboBill.$inferSelect;
export type BillRow = {
  id: string; name: string;
  /** The student's family, for a payment asked of students; null for a family's own. */
  family: string | null; familyId: AppFamilyId;
  now: { tone: Tone; words: string };
  /** A second line: what staff do about it, or what to know before they tick it. */
  note: string | null;
  /** Where that is done: the family's link to the books, or the stuck bill. */
  fix: "link" | "stuck" | null;
  /** Whether it can be ticked, and whether it starts so: only someone not billed at all does. */
  may: boolean; ticked: boolean;
};
export type BillsView = {
  requirement: { id: string; title: string; appliesTo: "family" | "student"; dueOn: string | null; countFrom: string | null; seasonId: string };
  product: { name: string } | null;
  /** The season's or any other season's payments billed as the same product: an invoice for one counts for each. */
  sharing: string[];
  /** The person's own last check, while the payment is still what it was made for. */
  check: { id: string; amountCents: number; dueOn: string; readAt: string } | null;
  /** The amount and due date to start step 1 with. */
  start: { amountCents: number | null; dueOn: string | null };
  rows: BillRow[];
  /** How the bills asked for together last are getting on, while some are still on their way and once any has come to something. */
  underWay: string | null;
  billed: boolean;
};

const invoiceWords = (number: string | null) => (number === null ? "Invoice" : `Invoice ${number}`);
const heldWords = (f: BillFound & { number: string | null; balanceCents: number; invoices: number }): BillRow["now"] => (f.balanceCents === 0 ? { tone: "done", words: "Paid" }
  : { tone: "due", words: `${f.invoices === 1 ? invoiceWords(f.number) : `${f.invoices} invoices`}, ${formatMoney(f.balanceCents)} to pay` });

const CANT: Record<NonNullable<Asked["cant"]>, { words: string; note: string | null; fix: BillRow["fix"] }> = {
  unlinked: { words: "Not linked to QuickBooks", note: null, fix: "link" },
  inactive: { words: "Inactive in QuickBooks", note: "Make the customer active in QuickBooks to bill them.", fix: null },
  moved: { words: "In another family in QuickBooks", note: "QuickBooks has the student under a different family. Reconciliation says what is waiting.", fix: null },
};

function rowOf(a: Asked, bill: Bill | undefined, check: typeof qboBillCheck.$inferSelect | null, elsewhere: Awaited<ReturnType<typeof billedElsewhere>>): BillRow {
  const base = { id: a.id, name: a.name, family: a.studentId === null ? null : a.familyName, familyId: a.familyId, note: null, fix: null, may: false, ticked: false } satisfies Partial<BillRow>;
  const made = bill?.state === "made" ? bill : null, found = check?.found[a.id];
  if (a.waived) return { ...base, now: { tone: "neutral", words: "Waived" }, note: made ? `${made.invoiceNumber === null ? "Their invoice" : `Invoice ${made.invoiceNumber}`} stays in QuickBooks until you void it.` : null };
  if (bill?.state === "being_made") return { ...base, now: { tone: "info", words: "Being made" } };
  if (bill?.state === "stuck" || bill?.state === "being_voided") return { ...base, now: { tone: "late", words: "Stuck on its way to QuickBooks" }, fix: "stuck" };
  if (found?.as === "invoiced") return { ...base, now: heldWords(found) };
  // Made since the check, or for someone who has made none.
  if (made) return { ...base, now: { tone: "due", words: `${invoiceWords(made.invoiceNumber)} for ${formatMoney(made.amountCents)}` },
    note: made.lastCode === BILL_CODES.otherTotal ? "QuickBooks made it for a different amount, perhaps with sales tax. Look at it there." : null };
  // Paid outside QuickBooks, or being paid: an invoice would ask for it a second time.
  if (a.payingOnline) return { ...base, now: { tone: "info", words: beingPaidWords(a.payingOnline) } };
  if (a.paidElsewhere?.met) return { ...base, now: { tone: "done", words: a.paidElsewhere.words } };
  if (a.cant !== null) return { ...base, now: { tone: "neutral", words: CANT[a.cant].words }, note: CANT[a.cant].note, fix: CANT[a.cant].fix };
  const refused = bill?.state === "refused" ? { tone: "late" as const, words: "Couldn't be made" } : null, why = refused && whyNotMade(bill!.lastCode);
  const notes = (...n: (string | false | null)[]) => [why, ...n].filter(Boolean).join(" ") || null;
  const other = customersOf(a).map((id) => elsewhere.get(id)).filter((x) => x !== undefined), onItsWay = other.find((x) => !x.ended);
  if (onItsWay) return { ...base, now: { tone: "info", words: "Being billed" }, note: `For ${onItsWay.title}, billed as the same product, so that invoice counts for this too.` };
  if (!mayBill(found) || other.length > 0 || found!.read.join() !== customersOf(a).join() || (bill && check && endedSince(bill, check.readAt))) {
    return { ...base, now: refused ?? { tone: "neutral", words: "Not checked yet" }, note: notes(check !== null && "Check who to bill again to bill them.") };
  }
  const noLink = a.email === null ? "No email address is on file, so their invoice won't have a Pay button." : null;
  if (found!.as === "on_family") {
    return { ...base, now: refused ?? { tone: "due", words: `On the family: ${heldWords(found as Extract<BillFound, { as: "on_family" }>).words}` }, may: true,
      note: notes("The family itself has an invoice for this. Tick them only if it was for someone else.", noLink) };
  }
  // A part paid: staff say what is still billed, so nobody starts ticked for the whole amount.
  if (a.paidElsewhere) return { ...base, now: refused ?? { tone: "due", words: a.paidElsewhere.words }, note: notes(noLink), may: true };
  return { ...base, now: refused ?? { tone: "neutral", words: "Not billed" }, note: notes(noLink), may: true, ticked: refused === null };
}

/** Bills that didn't go through for someone no longer asked (they moved, or were made inactive): their rows still say why. */
async function noLongerAsked(bills: readonly Bill[], asked: ReadonlySet<string>): Promise<BillRow[]> {
  const left = bills.filter((b) => !asked.has(String(b.studentId ?? b.familyId)) && (b.state === "stuck" || b.state === "being_made" || b.state === "made" || (b.state === "refused" && b.lastCode !== BILL_CODES.givenUp)));
  if (left.length === 0) return [];
  const [families, students] = await Promise.all([
    db.select({ id: family.id, name: family.name }).from(family).where(inArray(family.id, left.map((b) => b.familyId))),
    db.select({ id: student.id, name: student.name }).from(student).where(inArray(student.id, left.flatMap((b) => (b.studentId ? [b.studentId] : [])))),
  ]);
  const familyName = new Map(families.map((f) => [String(f.id), recordNameWords(f.name, "family")])), studentName = new Map(students.map((s) => [String(s.id), recordNameWords(s.name, "student")]));
  return left.map((b) => ({ id: String(b.studentId ?? b.familyId), name: b.studentId ? studentName.get(String(b.studentId))! : familyName.get(String(b.familyId))!, family: b.studentId ? familyName.get(String(b.familyId))! : null,
    familyId: b.familyId, may: false, ticked: false, fix: b.state === "stuck" ? "stuck" as const : null, note: b.state === "refused" ? whyNotMade(b.lastCode) : "This payment isn't asked of them any more.",
    now: b.state === "made" ? { tone: "due" as const, words: `${invoiceWords(b.invoiceNumber)} for ${formatMoney(b.amountCents)}` } : b.state === "being_made" ? { tone: "info" as const, words: "Being made" }
      : b.state === "stuck" ? { tone: "late" as const, words: "Stuck on its way to QuickBooks" } : { tone: "late" as const, words: "Couldn't be made" } }));
}

/** The page of one payment, for one staff member; null for anything that isn't a payment. */
export async function billsView(requirementId: string, staffUserId: string): Promise<BillsView | null> {
  const setup = await getRequirementSetup(requirementId);
  if (!setup || setup.requirement.kind !== "payment") return null;
  const [[r], realmId, [kept], bills] = await Promise.all([
    db.select().from(requirement).where(eq(requirement.id, requirementId)), getRosterSource(),
    db.select().from(qboBillCheck).where(and(eq(qboBillCheck.requirementId, requirementId), eq(qboBillCheck.staffUserId, staffUserId))),
    db.select().from(qboBill).where(eq(qboBill.requirementId, requirementId)).orderBy(desc(qboBill.createdAt), desc(qboBill.id)),
  ]);
  if (!r) return null;
  const [[item], sharing, everyone] = await Promise.all([
    r.itemQboId === null || realmId === null ? [] : db.select({ name: qboItem.name }).from(qboItem).where(and(eq(qboItem.qboId, r.itemQboId), eq(qboItem.realmId, realmId))),
    r.itemQboId === null ? [] : db.select({ title: requirement.title }).from(requirement).where(and(eq(requirement.itemQboId, r.itemQboId), ne(requirement.id, r.id))).orderBy(asc(requirement.title)),
    everyoneAsked(r),
  ]);
  const check = kept && kept.realmId === realmId && kept.itemQboId === r.itemQboId && kept.countFrom === r.countInvoicesFrom && kept.paymentDueOn === r.dueOn ? kept : null;
  const elsewhere = realmId === null || r.itemQboId === null ? new Map() : await billedElsewhere({ requirementId: r.id, itemQboId: r.itemQboId, realmId, since: check?.readAt ?? new Date() });
  // The newest bill of each: a live one is always it, since nobody with one can be billed again.
  const newest = new Map<string, Bill>();
  for (const b of bills) if (!newest.has(String(b.studentId ?? b.familyId))) newest.set(String(b.studentId ?? b.familyId), b);
  const last = bills.filter((b) => b.createdAt.getTime() === bills[0]!.createdAt.getTime()), inState = (s: Bill["state"]) => last.filter((b) => b.state === s).length;
  return {
    requirement: { id: r.id, title: r.title, appliesTo: r.appliesTo, dueOn: r.dueOn, countFrom: r.countInvoicesFrom, seasonId: setup.season.id },
    product: item ? { name: item.name } : null, sharing: [...new Set(sharing.map((s) => s.title))],
    check: check && { id: check.id, amountCents: check.amountCents, dueOn: check.dueOn, readAt: check.readAt.toISOString() },
    start: { amountCents: kept?.amountCents ?? bills[0]?.amountCents ?? r.owedCents, dueOn: check?.dueOn ?? r.dueOn },
    rows: [...everyone.map((a) => rowOf(a, newest.get(a.id), check, elsewhere)), ...(await noLongerAsked([...newest.values()], new Set(everyone.map((a) => a.id))))],
    underWay: gettingOn(last.length, { left: inState("being_made"), refused: inState("refused"), stuck: inState("stuck") }),
    billed: bills.length > 0,
  };
}
