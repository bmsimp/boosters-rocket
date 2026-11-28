// Customers with no family (stage 3's slice 10 of the app-owned families spec, open question 19): the QuickBooks
// customers the membership shape calls a family that no family record of the portal is linked to, and "Create a family
// from this", the way in for one such customer at a time. Since stage 4's slice M6 both are on the accounting links
// screen, beside its reviewed import of many (src/plugins/quickbooks/links/import-writes.ts), which runs the same narrowed import
// once per family it makes.
// The list reads every customer of the roster cache, so this module is staff code only, never imported by a parent page
// (STAFF_ONLY_IMPORTS in tests/integration/page-guards.test.ts).
import { and, eq, inArray, sql } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { qboCustomer, writeQueue, type RosterWrite } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { eachRow, type RowDone } from "@/lib/bulk";
import { connectedToAnotherCompany, familyLinkedTo, linksOfCustomers } from "@/plugins/quickbooks/links/links";
import { importRecordsFromRoster } from "@/plugins/quickbooks/links/roster-import";
import { isQboId } from "@/plugins/quickbooks/connection/client";
import { buildRoster, type Cust, type Roster } from "./model";
import { getShape, ROSTER_LOCK, shapeHolds } from "./shape";
import { getRosterSource, ofRosterCompany } from "./source";
import { beforeResend } from "../writes/write-rules";

/**
 * One customer no family is linked to, as the accounting links screen lists it (Reconciliation did until stage 4's slice
 * M6): its name (QuickBooks text, shown as text only) and
 * the student customers QuickBooks holds directly under it (layered books with a student type; none otherwise): how
 * many, how many of those are inactive in QuickBooks, and how many already have a student record of the portal (another
 * family's, or inactive), which "Create a family from this" leaves as they are.
 */
export type NoFamilyCustomer = { qboId: string; name: string; students: number; inactiveStudents: number; studentsWithRecord: number };
/**
 * The list, or why there is none: the cache names no company (`no_company`), QuickBooks is connected to a company
 * other than the roster's (`other_company`: no link of the roster's company may answer then), or there is no
 * membership shape or it names a customer type QuickBooks no longer has (`no_shape`), so nobody can say which
 * customers are families.
 */
export type NoFamilyList = { state: "listed"; customers: NoFamilyCustomer[] } | { state: "no_company" | "other_company" | "no_shape" };

/**
 * The customers of the roster cache that the membership shape calls a family (a customer of the family type in layered
 * books, a member in flat books, as the roster lists them: buildRoster()), active in QuickBooks, not under another
 * customer, of the roster's own company (the cache holds no other), that have no family link in that company; by name,
 * as the roster lists them. The students under each are those the roster lists under it, active or not, which are the
 * ones the import makes records of (src/plugins/quickbooks/links/plan.ts). A customer a waiting or stuck family's create would be
 * found as (beforeResend(): the same name, under nobody, of the same type) is left out too (stage 3's slice 9d): a
 * waiting one is about to be linked to the family the portal saved first, so nobody makes a second family of it; a
 * stuck one is tried only when staff ask, so its customer stays off the list until they try it again or give it up.
 * A given-up one is never linked: its customer is listed (Reconciliation says why: madeAfterGivingUp()). Reads every
 * customer: staff only.
 */
export async function customersWithNoFamily(tx?: Tx): Promise<NoFamilyList> {
  if ((await getRosterSource(tx)) === null) return { state: "no_company" };
  if (await connectedToAnotherCompany(tx)) return { state: "other_company" };
  const shape = await getShape(tx);
  if (shape === null || !(await shapeHolds(tx))) return { state: "no_shape" };
  const customers: Cust[] = (await (tx ?? db).select().from(qboCustomer)).map((c) =>
    ({ qboId: c.qboId, displayName: c.displayName, active: c.active, parentQboId: c.parentQboId, typeQboId: c.typeQboId, email: null, phone: null }));
  const creates = await familyCreatesOnTheQueue(tx);
  const roster = buildRoster(shape, customers);
  // The links of the candidates alone, read in one lookup; the pool then applies them.
  const families = noFamilyCandidates(roster, customers, creates);
  const links = await linksOfCustomers({ families: families.map((f) => f.customer.qboId), students: families.flatMap((f) => f.students.map((s) => s.qboId)) }, tx);
  return { state: "listed", customers: noFamilyPool(roster, customers, creates,
    { familyLinked: new Set(links.familyOfCustomer.keys()), studentLinked: new Set(links.studentOfCustomer.keys()) }) };
}

/** The family's and member's creates waiting or stuck on the write queue, whose customers the list leaves out (beforeResend()). */
export async function familyCreatesOnTheQueue(tx?: Tx): Promise<RosterWrite[]> {
  return (await familyCreatesFiled(tx)).map((c) => c.write);
}
/**
 * The same creates, each with the family record it is filed under (`write_queue.family_id`; null for one queued before
 * stage 3's slice 9d, which names none), in one query: the accounting links screen leaves such a family out of Confirm
 * all exact email matches, as a press refuses it (familyCreateWaiting(), src/plugins/quickbooks/writes/writes.ts).
 */
export async function familyCreatesFiled(tx?: Tx): Promise<{ write: RosterWrite; familyId: string | null }[]> {
  return (await (tx ?? db).select({ request: writeQueue.request, familyId: writeQueue.familyId }).from(writeQueue)
    .where(and(inArray(writeQueue.state, ["waiting", "stuck"]), ofRosterCompany, sql`${writeQueue.request}->>'op' = 'create'`, sql`${writeQueue.request}->>'role' in ('family', 'member')`)))
    .map((r) => ({ write: r.request as RosterWrite, familyId: r.familyId === null ? null : String(r.familyId) }));
}

/**
 * The customers the roster lists as families (members in flat books) that may be on the list before the links are
 * asked about: active, under no other customer, and not one a waiting or stuck family create would be found as. Pure.
 */
export function noFamilyCandidates(roster: Roster, customers: readonly Cust[], creates: readonly RosterWrite[]): { customer: Cust; students: Cust[] }[] {
  const listed: { customer: Cust; students: Cust[] }[] = roster.kind === "flat"
    ? roster.members.map((m) => ({ customer: m, students: [] })) : roster.families.map((f) => ({ customer: f.customer, students: f.students }));
  const cached = customers.map((c) => ({ ...c, syncToken: "" }));
  const aboutToBeLinked = new Set(creates.flatMap((w) => { const seen = beforeResend(w, cached); return seen.is === "done" ? [seen.qboId] : []; }));
  return listed.filter((f) => f.customer.active && f.customer.parentQboId === null && !aboutToBeLinked.has(f.customer.qboId));
}

/**
 * The customers no family is linked to, from what the list is read from: the roster (buildRoster() of the shape and the
 * cache), the cache's customers, the family creates on the queue and which customers have a family link and a student
 * link in the roster's company. Pure: the one rule, for the list (customersWithNoFamily(), Reconciliation's count) and
 * the accounting links screen's own part, chooser and suggestions (src/plugins/quickbooks/links/mapping.ts) alike.
 */
export function noFamilyPool(roster: Roster, customers: readonly Cust[], creates: readonly RosterWrite[],
  links: { familyLinked: ReadonlySet<string>; studentLinked: ReadonlySet<string> }): NoFamilyCustomer[] {
  return noFamilyCandidates(roster, customers, creates).filter((f) => !links.familyLinked.has(f.customer.qboId)).map((f) => ({
    qboId: f.customer.qboId, name: f.customer.displayName, students: f.students.length,
    inactiveStudents: f.students.filter((s) => !s.active).length,
    studentsWithRecord: f.students.filter((s) => links.studentLinked.has(s.qboId)).length,
  }));
}

type Done = { ok: true; message: string } | { ok: false; errors: string[] };
const no = (...errors: string[]): Done => ({ ok: false, errors });
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Names up to a handful (five), then how many more: "A, B and C", "A, B, C, D, E and 2 more". Names are shown as text. */
export function handful(names: readonly string[], most = 5): string {
  if (names.length > most) return `${names.slice(0, most).join(", ")} and ${names.length - most} more`;
  return names.length <= 1 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/**
 * Why a customer no family is linked to is meant for a family the portal has already (stage 4's slice M3a2), so
 * "Create a family from this" would make a second family beside it: the accounting links screen suggests it for these
 * families (`suggested`) or lists it as a possible customer of them (`several`), or a create of this family, saved in the
 * portal first and given up after a try, made it (`given_up`). The families by name, as text.
 */
export type AimedAt = { why: "suggested" | "several"; families: string[] } | { why: "given_up"; families: [string]; pickable: boolean };
/**
 * How familyFromCustomer() asks whether a customer is meant for a family the portal has: given the press's own
 * transaction, after its exclusive roster lock. Its one implementation is the accounting links screen's rule
 * (customerAimedAt(), src/plugins/quickbooks/links/link-writes.ts), passed in by the press's action, since that screen's modules
 * import this one and this one may not import them back.
 */
export type AimedAtFinder = (tx: Tx, customerId: string) => Promise<AimedAt | null>;

/** What staff read when a family isn't made, in words. Nothing is ever made in these cases. */
export const NO_FAMILY_COPY = {
  notFromPage: "That didn't go through. Reload the page and try again.",
  already: "This customer has a family in the portal already, so nothing was made. Find it under Families.",
  notOffered: "The portal can't make a family from this customer now: in QuickBooks it may have been made inactive, put under another customer or given another type. Nothing was made. Reload the page to see the list as it is now.",
  no_company: "The portal hasn't read the club's QuickBooks yet, so there are no customers to make a family from. Nothing was made.",
  other_company: "QuickBooks is connected to a different company than the one the roster was read from, so nothing was made. An Admin can see why under Settings, QuickBooks.",
  no_shape: "The membership shape isn't chosen, or names a customer type QuickBooks no longer has, so the portal can't tell which customers are families. Nothing was made. An Admin can choose it under Settings, QuickBooks.",
  /** A customer the accounting links screen suggests for, or lists as a possible customer of, families the portal has. */
  suggestedFor: (families: readonly string[]) => `Accounting links suggests this customer for, or lists it as a possible customer of, ${handful(families)}, ${families.length === 1 ? "a family the portal has already" : "families the portal has already"}, so no second family was made. ${families.length === 1 ? "Link the two on Accounting links." : "Link it to the right one on Accounting links."}`,
  /** A customer a given-up create of a family the portal saved first made. */
  givenUpFor: (family: string, pickable: boolean) => `The portal saved ${family} first, and QuickBooks made this customer for it before making it was given up, so no second family was made. ${pickable
    ? "If it is that family's, pick it for that family on Accounting links."
    : "Accounting links suggests another customer for that family: confirm that one there if it is the family's, or, if this one is, leave the family unlinked there first, then pick this one for it."}`,
} as const;

/**
 * Who adds a made family's guardians, said to the reader: the family's page offers the add only to staff who may change
 * families (Roster.Family.ReadWrite), which the linking permission doesn't bring.
 */
export const guardiansAddedBy = (mayChangeFamilies: boolean): string => (mayChangeFamilies
  ? "add its guardians on its page, under Families."
  : "someone who may change families adds its guardians on its page, under Families.");

/** The unique index on a customer's family link: the last line against making a second family of one customer. */
const FAMILY_LINK_UQ = "accounting_link_family_customer_uq";
/** The import found a family record of the customer after the list said it had none: nothing is kept. */
class HasFamilyAlready extends Error {}
/**
 * Whether the database refused a second family link of the customer: a unique violation of that index, anywhere in the
 * causes (the import wraps what it throws in AppRecordsFailed, and drizzle the database's error). A unique violation
 * that names any other constraint, or none, is not this one, and is thrown.
 */
export const isSecondFamilyLink = (e: unknown): boolean => {
  if (typeof e !== "object" || e === null) return false;
  const pg = e as { code?: unknown; constraint_name?: unknown; cause?: unknown };
  if (pg.code === "23505") return pg.constraint_name === FAMILY_LINK_UQ;
  return isSecondFamilyLink(pg.cause);
};

/**
 * "Create a family from this": makes, in one transaction under the roster lock held exclusively, a family record named
 * as the customer and active, with its family link to that customer, and a student record in that family for each
 * customer directly under it that the shape calls a student, named and active as its customer is, each with its
 * student link; every link `confirmed` by the staff member who asked. It runs the import of the app's records
 * (importRecordsFromRoster(), src/plugins/quickbooks/links/roster-import.ts) narrowed to the one family, so the rules for which
 * customers are a family's students and what each record is named are the import's own. It makes no guardian and gives
 * nobody a sign-in, and sends nothing to QuickBooks.
 *
 * `customerId` comes from the page: it must be digits (isQboId()), and under the lock the customer must still be one the
 * list offers (customersWithNoFamily(): of the roster's company, active, a family by the shape, under nobody, with no
 * family link). A student customer under it that already has a student record (another family's, or inactive) is left
 * exactly as it is, and counted in the answer and the audit row. A second press, or two at once, makes one family: the
 * second finds the link the first made. The unique index on a customer's family link is the last line, answered in
 * words. One audit row (`accounting.family.from_customer`) in the same transaction, naming the app's new family.
 * `mayChangeFamilies` says whether the staff member may add the guardians themself, so the answer says who does.
 *
 * Since stage 4's slice M3a2 it also refuses, in words and making nothing, a customer meant for a family the portal has
 * already (`aimedAt`, required so no caller can leave it out: the accounting links screen's suggestion or candidate for
 * a family, or the customer a given-up create of an active family with no family link made). A customer only a Left
 * unlinked family's guardians match is aimed at by nobody (that family is given to no matcher), so it is made.
 */
export async function familyFromCustomer(customerId: string, o: { actor: Actor; ip: string | null; permission: string; staffUserId: string; mayChangeFamilies: boolean },
  aimedAt: AimedAtFinder): Promise<Done> {
  if (typeof customerId !== "string" || !isQboId(customerId)) return no(NO_FAMILY_COPY.notFromPage);
  try {
    return await db.transaction(async (tx): Promise<Done> => {
      await tx.execute(sql`select pg_advisory_xact_lock(${ROSTER_LOCK})`);
      const list = await customersWithNoFamily(tx);
      if (list.state !== "listed") return no(NO_FAMILY_COPY[list.state]);
      const offered = list.customers.find((c) => c.qboId === customerId);
      if (!offered) return no((await familyLinkedTo(customerId, tx)) !== null ? NO_FAMILY_COPY.already : NO_FAMILY_COPY.notOffered);
      // A customer the accounting links screen aims at a family the portal has (stage 4's slice M3a2) is linked there,
      // never made a second family of: worked out now, under this transaction's lock, by that screen's own rule.
      const aim = await aimedAt(tx, customerId);
      if (aim !== null) return no(aim.why === "given_up" ? NO_FAMILY_COPY.givenUpFor(aim.families[0], aim.pickable) : NO_FAMILY_COPY.suggestedFor(aim.families));
      const realmId = (await getRosterSource(tx))!;
      const made = await importRecordsFromRoster(tx, { familyCustomerId: customerId, linkedBy: o.staffUserId });
      // The list offered it, so the import's plan holds its family record and it had none. Had it found one after all,
      // anything it made would be filed under that family: thrown, so the transaction keeps nothing.
      if (made.family === null) throw new HasFamilyAlready();
      const [c] = await tx.select({ displayName: qboCustomer.displayName }).from(qboCustomer).where(eq(qboCustomer.qboId, customerId));
      await writeAudit({ actor: o.actor, action: "accounting.family.from_customer", permission: o.permission, targetType: "family", targetId: String(made.family), ip: o.ip,
        after: { familyId: String(made.family), name: c?.displayName ?? offered.name, customerQboId: customerId, realmId,
          studentsMade: made.students.made.map((s) => ({ studentId: String(s.id), customerQboId: s.customerId })),
          studentsLeftAlone: made.students.leftAlone.map((s) => ({ studentId: String(s.id), customerQboId: s.customerId })),
          appRecords: made.changes } }, tx);
      const students = made.students.made.length, left = made.students.leftAlone.length;
      return { ok: true, message: `${offered.name} is a family in the portal now, linked to its QuickBooks customer${students ? `, with ${plural(students, "student", "students")}` : ""}.`
        + (left ? ` ${plural(left, "student", "students")} under it in QuickBooks already had a record in the portal and ${left === 1 ? "was" : "were"} left as ${left === 1 ? "it was" : "they were"}.` : "")
        + ` Nobody can sign in for it yet: ${guardiansAddedBy(o.mayChangeFamilies)}` };
    });
  } catch (e) {
    if (e instanceof HasFamilyAlready || isSecondFamilyLink(e)) return no(NO_FAMILY_COPY.already);
    throw e;
  }
}

/**
 * Create families, the bulk "Create a family from this" on the selection of the customers no family is linked to
 * (src/lib/bulk.ts): each customer id ticked, made a family by the single press's own function (familyFromCustomer()),
 * each in its own transaction under the roster lock with its own `accounting.family.from_customer` row, so one refused
 * never undoes another: a customer with a family already, no longer offered, or aimed at a family the portal has is a
 * row skipped with the single press's words. The books named no company, connected to another or with no shape skip
 * the rest untried. At most PRESS_MAX rows; the rest are handed back.
 */
export async function familiesFromCustomers(customerIds: readonly string[], o: Parameters<typeof familyFromCustomer>[1], aimedAt: AimedAtFinder): Promise<{ rows: RowDone[]; left: string[] }> {
  const stops = new Set<string>([NO_FAMILY_COPY.no_company, NO_FAMILY_COPY.other_company, NO_FAMILY_COPY.no_shape]);
  return eachRow(customerIds, (id) => id, (id) => familyFromCustomer(id, o, aimedAt), { stop: (errors) => errors.some((e) => stops.has(e)) });
}
