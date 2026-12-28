// Staff and worker only: everyone a payment is asked of, as billing needs them (the billing spec, sections 2 and 6): each
// family or student with the customer an invoice would be raised on, why one can't be billed, and the address its invoice
// would carry. The one place that says who may be billed: the check reads it before QuickBooks is asked, Bill reads it
// again under the roster lock, and a send reads it once more for its own bill (./writes.ts).
import "server-only";
import { and, asc, eq, gt, inArray, isNotNull, isNull, ne, or } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { family, guardian, parent, qboBill, qboCustomer, requirement, student } from "@/lib/db/schema";
import { duesOnRequirement, type UnderWay } from "@/lib/dues/on-lines";
import { paidOnline } from "@/lib/dues/standings";
import type { AppFamilyId, AppStudentId } from "@/lib/families/ids";
import { recordNameWords } from "@/lib/families/words";
import { creditUsed } from "@/lib/fundraising/standings";
import { markedStandings, partStanding } from "@/lib/seasons/by-hand";
import { everyCover, everyRecorded } from "@/lib/seasons/everyone";
import { pairKey } from "@/lib/seasons/kinds";
import { isCovered, type Standing } from "@/lib/seasons/progress";
import { toRequirement } from "@/lib/seasons/recorded";
import { BILL_CODES, endedSince } from "./rules";
import { isBillEmail } from "@/plugins/quickbooks/connection/client";
import { connectedToAnotherCompany, linksOf } from "@/plugins/quickbooks/links/links";
import { familiesCustomers } from "@/plugins/quickbooks/money/stored";

/** Why someone asked for a payment can't be billed: no link, its customer inactive, or its customer under another family in QuickBooks. */
export type CantBill = "unlinked" | "inactive" | "moved";
export type Asked = {
  /** The app's own family or student, as the payment is asked of it. */
  id: string; familyId: AppFamilyId; studentId: AppStudentId | null; name: string; familyName: string;
  /** Who an invoice is raised on, or null with why not. */
  customerQboId: string | null; cant: CantBill | null;
  /** The customers whose invoices are the family's, the family's own first: all of them count for a family's payment. */
  familyCustomers: string[];
  waived: boolean;
  /**
   * What was paid outside QuickBooks, in the season's own words: marked by hand, paid online or by fundraising credit,
   * from before QuickBooks was on or beside it. Met, nobody bills them for it again. Null for nothing.
   */
  paidElsewhere: Standing | null;
  /** An online payment for it begun before QuickBooks was on, and not finished: it may still come in, so they can't be billed yet. */
  payingOnline: UnderWay | null;
  /** The customer's own address in QuickBooks, else the sign-in address of the guardian added first; null for neither, and then no Pay link. */
  email: string | null;
};

const COLLATOR = new Intl.Collator("en", { sensitivity: "base" });
/** The first address QuickBooks can take in a customer's email field, which may hold several. */
const firstUsable = (field: string | null | undefined) => field?.split(/[\s,;]+/).find(isBillEmail) ?? null;

/** Everyone this payment is asked of now, waived ones too, by name; with `only`, that family's or student's own answer alone. */
export async function everyoneAsked(r: typeof requirement.$inferSelect, tx?: Tx, only?: { familyId: AppFamilyId; studentId: AppStudentId | null }): Promise<Asked[]> {
  if (await connectedToAnotherCompany(tx)) return [];
  const q = tx ?? db;
  const families = await q.select({ id: family.id, name: family.name }).from(family).where(and(eq(family.active, true), only ? eq(family.id, only.familyId) : undefined));
  const familyName = new Map(families.map((f) => [String(f.id), recordNameWords(f.name, "family")]));
  const students = r.appliesTo === "family" ? [] : (await q.select({ id: student.id, familyId: student.familyId, name: student.name }).from(student)
    .where(and(eq(student.active, true), isNotNull(student.familyId), only?.studentId ? eq(student.id, only.studentId) : undefined))).filter((s) => familyName.has(String(s.familyId)));
  const covers = await everyCover([r], tx), asked = toRequirement(r, covers);
  const recorded = await everyRecorded([r.id], tx), waived = new Set(recorded.filter((x) => x.waivedAt !== null).map((x) => String(x.subjectId)));
  // What is under way is read before what is paid, so one that comes in between is seen (docs/agents/dues.md, "Locks").
  const online = await duesOnRequirement(r.id, tx), paid = await paidOnline([r.id], null, tx), credit = await creditUsed([r.id], null, tx), marked = markedStandings(recorded);
  const paidElsewhere = (id: AppFamilyId | AppStudentId): Standing | null => {
    const key = pairKey(r.id, id), off = { paid: paid.get(key), credit: credit.get(key) };
    return marked.get(key) ?? (off.paid || off.credit ? partStanding(r, off, "staff") : null);
  };
  const links = await linksOf({ families: families.map((f) => f.id), students: students.map((s) => s.id) }, tx);
  const trees = await familiesCustomers([...links.customerOfFamily.values()], tx);
  const customerIds = [...new Set([...links.customerOfFamily.values(), ...links.customerOfStudent.values()])];
  const customers = new Map((customerIds.length ? await q.select({ qboId: qboCustomer.qboId, active: qboCustomer.active, email: qboCustomer.email }).from(qboCustomer).where(inArray(qboCustomer.qboId, customerIds)) : [])
    .map((c) => [c.qboId, c]));
  const guardians = families.length === 0 ? [] : await q.select({ familyId: guardian.familyId, email: parent.email }).from(guardian).innerJoin(parent, eq(parent.id, guardian.parentId))
    .where(and(inArray(guardian.familyId, families.map((f) => f.id)), ne(guardian.status, "disabled"), eq(parent.blocked, false))).orderBy(asc(guardian.createdAt), asc(guardian.id));
  const firstGuardian = new Map<string, string>();
  for (const g of guardians) if (!firstGuardian.has(String(g.familyId)) && isBillEmail(g.email)) firstGuardian.set(String(g.familyId), g.email);

  const of = (who: { id: AppFamilyId | AppStudentId; familyId: AppFamilyId; studentId: AppStudentId | null; name: string }): Asked => {
    const familyCustomer = links.customerOfFamily.get(who.familyId) ?? null, tree = familyCustomer === null ? undefined : trees.get(familyCustomer);
    const own = who.studentId === null ? familyCustomer : links.customerOfStudent.get(who.studentId) ?? null;
    const cant: CantBill | null = familyCustomer === null || own === null ? "unlinked" : !tree || !customers.get(own)?.active ? "inactive" : !tree.customers.has(own) ? "moved" : null;
    return { id: String(who.id), familyId: who.familyId, studentId: who.studentId, name: who.name, familyName: familyName.get(String(who.familyId))!, customerQboId: cant === null ? own : null, cant,
      familyCustomers: tree ? [...tree.customers.keys()] : [], waived: waived.has(String(who.id)), paidElsewhere: paidElsewhere(who.id), payingOnline: online.get(String(who.id))?.underWay ?? null,
      email: cant === null ? firstUsable(customers.get(own!)?.email) ?? firstGuardian.get(String(who.familyId)) ?? null : null };
  };
  const everyone = r.appliesTo === "family" ? families.map((f) => ({ id: f.id, familyId: f.id, studentId: null, name: familyName.get(String(f.id))! }))
    : students.map((s) => ({ id: s.id, familyId: s.familyId!, studentId: s.id, name: recordNameWords(s.name, "student") }));
  return everyone.filter((w) => isCovered(asked, w.id)).map(of)
    .sort((a, b) => COLLATOR.compare(a.name, b.name) || COLLATOR.compare(a.familyName, b.familyName) || (a.id < b.id ? -1 : 1));
}

/** The customers whose invoices say whether someone may be billed: a family's are all of its own, a student's their own and then the family's, which staff look at. */
export const customersOf = (a: Asked): string[] => (a.studentId === null ? [...a.familyCustomers].sort() : [a.customerQboId, ...a.familyCustomers.slice(0, 1)].filter((id) => id !== null));

/**
 * The customers another payment's bill for the same product is on its way to, with that payment's title: an invoice for
 * one counts for both, and QuickBooks doesn't have this one yet, or didn't when `since` was read. `ended`: it was given
 * up since, or too shortly before for a send under way to have shown (endedSince()), so its invoice may be there after all.
 */
export async function billedElsewhere(p: { requirementId: string; itemQboId: string; realmId: string; since: Date }, tx?: Tx): Promise<Map<string, { title: string; ended: boolean }>> {
  const rows = await (tx ?? db).select({ customer: qboBill.customerQboId, title: requirement.title, state: qboBill.state, lastCode: qboBill.lastCode, updatedAt: qboBill.updatedAt }).from(qboBill).leftJoin(requirement, eq(requirement.id, qboBill.requirementId))
    .where(and(eq(qboBill.realmId, p.realmId), eq(qboBill.itemQboId, p.itemQboId), or(ne(qboBill.requirementId, p.requirementId), isNull(qboBill.requirementId)),
      or(inArray(qboBill.state, ["being_made", "being_voided", "stuck"]), and(eq(qboBill.state, "made"), gt(qboBill.updatedAt, p.since)),
        and(eq(qboBill.state, "refused"), eq(qboBill.lastCode, BILL_CODES.givenUp)))));
  const out = new Map<string, { title: string; ended: boolean }>();
  for (const r of rows) {
    const ended = r.state === "refused";
    if (ended && (!endedSince(r, p.since) || out.has(r.customer))) continue;
    out.set(r.customer, { title: r.title ?? "another payment", ended }); // one still on its way says more than one given up
  }
  return out;
}
