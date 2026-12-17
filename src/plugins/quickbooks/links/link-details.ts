import { eq, inArray, or } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { guardian, parent, qboCustomer } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { parseEmailField } from "@/lib/parents/emails";
import { nameKey } from "@/plugins/quickbooks/books/names";
import { getShape, type MembershipShape } from "@/plugins/quickbooks/books/shape";
import { isUuid } from "@/lib/seasons/ids";
import { whoseDetails } from "@/lib/parents/my-family";
import { loadAccountingLinks, readLinkBasics, type LinkRow } from "./mapping";
import { addressLine, comparedKey, contactsOfFamily, phoneDigits, readContactFacts, valuesOf, type ContactFieldKey } from "./contacts";
import { emailTakeMode, openContactChanges, openKey } from "./contact-writes";
import { contactStamp } from "./stamp";
import type { Proposals } from "./proposals";

export { phoneDigits };

/**
 * Show details on the accounting links screen (the links redesign the owner approved on 2026-11-27): one family beside
 * its record in the books, side by side, loaded only when a staff member asks for that one row. It shows one family's
 * contact details (its guardians' sign-in addresses, phones and mailing addresses, and the books' email, phone and
 * mailing address), so it is a staff read of one family's data, audited (`accounting.link.details.read`) before
 * anything is returned. Staff only: the list itself never carries a phone or an address, and this reads any family's.
 *
 * Since issue #191, a family whose link stands has its contact details compared field by field (./contacts.ts): each
 * that differs is listed in `contacts` with both values and the presses beside it, Send the app's to QuickBooks and Take
 * QuickBooks' into the app, each with its stamp, drawn only for a staff member who may press it (`may`).
 *
 * Each item is marked by how it compares: `matched` (the same on both sides: an address, a phone by its digits, a
 * record by its name), `differs` (both sides hold one and they don't agree), or `only_books` (a record under the
 * family's in the books that the portal has no one for). Unmarked where there is nothing to compare.
 */
export type DetailMark = "matched" | "differs" | "only_books";
export type LinkDetails = {
  family: string;
  portal: {
    /** Whose phone and mailing address the portal keeps (whoseDetails()): each person's, or the family's. */
    whose: "person" | "family";
    /** Each guardian's sign-in address and, where the details are each person's, their phone and mailing address (null for none). */
    guardians: { id: string; name: string; email: string; emailMark: DetailMark | null; phone: string | null; phoneMark: DetailMark | null; address: string | null; addressMark: DetailMark | null; blocked: boolean }[];
    /** The family's own phone and mailing address, where the details are the family's; null otherwise. */
    own: { phone: string | null; phoneMark: DetailMark | null; address: string | null; addressMark: DetailMark | null } | null;
    students: { name: string; mark: DetailMark | null }[];
  };
  /** The family's record in the books (linked or suggested), as the roster's copy holds it; null for none. */
  books: {
    name: string; email: string | null; emailMark: DetailMark | null; phone: string | null; phoneMark: DetailMark | null; address: string | null; addressMark: DetailMark | null;
    under: { name: string; kind: "student" | "parent" | null; active: boolean; mark: DetailMark | null }[];
  } | null;
  /** Each contact difference (issue #191), with both values and the presses this staff member may make. */
  contacts: ContactShown[];
  /** A Several possible row's candidates, by name. */
  possible: string[];
  /** What the row's main press would link, in one line; null where it has none. */
  confirms: string | null;
};

/**
 * A contact difference as Show details draws it: whose (`guardianId`, null for the family's own), the field, both
 * values as text (`books` as the books' field holds it), and each press offered with the stamp it carries: Send, and
 * Take, which for an email goes at once or by link (`mode`) as issue #192's change would now.
 */
export type ContactShown = {
  guardianId: string | null; field: ContactFieldKey; who: string; books: string;
  send: { stamp: string } | null;
  take: { stamp: string; mode: "plain" | "at_once" | "by_link" } | null;
};

/** Which presses this staff member may make (the action decides from their permissions). */
export type ContactMay = { details: boolean; emailTake: boolean };

/** Said for a family Show details can't show now (not one the screen lists, or no family's id): the same words whatever the reason. */
export const DETAILS_GONE = "That family's details can't be shown now. Show every family again and try once more.";

const listed = (names: readonly string[]) => (names.length <= 1 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`);

/** What Confirm would link, in one line, from the proposals the row's press is bound to. */
export function confirmsLine(p: Proposals): string {
  const students = p.pairs.map((x) => x.recordName);
  const guardians = p.guardians.map((g) => g.who);
  const parts = [students.length > 0 ? listed(students) : null, guardians.length > 0 ? `${listed(guardians)} with ${guardians.length === 1 ? "their parent record" : "their parent records"}` : null]
    .filter((x): x is string => x !== null);
  const left = p.customersLeft.map((c) => c.name);
  return `${parts.length === 0 ? "Confirm links the family alone." : `Confirm links ${parts.join(", and ")}.`}${left.length === 0 ? "" : ` ${listed(left)} ${left.length === 1 ? "stays" : "stay"} unlinked.`}`;
}

const kindOf = (shape: MembershipShape | null, typeQboId: string | null): "student" | "parent" | null =>
  shape?.kind !== "layered" || typeQboId === null ? null : typeQboId === shape.studentTypeId ? "student" : typeQboId === shape.parentTypeId ? "parent" : null;

/** The comparison of one row with its customer and the records under it in the roster's copy, and its guardians' phones. Pure. */
export function detailsOf(row: LinkRow, o: {
  phones: ReadonlyMap<string, string | null>; shape: MembershipShape | null;
  customer: { displayName: string; email: string | null; phone: string | null; address?: string | null } | null;
  under: readonly { displayName: string; typeQboId: string | null; active: boolean; email: string | null; phone: string | null }[];
  /**
   * Issue #191, for a link that stands: whose details the portal keeps, every field compared (comparedKey()), the
   * differences shown, each guardian's mailing address (books with a parent type) and the family's own phone and address
   * (books with none). None given, nothing of it is compared or shown.
   */
  contact?: { whose: "person" | "family"; compared: ReadonlySet<string>; shown: readonly ContactShown[]; addresses: ReadonlyMap<string, string | null>;
    own: { phone: string | null; address: string | null } | null };
}): LinkDetails {
  const { customer, under, shape, contact } = o;
  const whose = contact?.whose ?? "person";
  // A field compared field by field (issue #191) is Matched or Differs by that; any other keeps the loose marks below.
  const markOf = (guardianId: string | null, field: ContactFieldKey): DetailMark | null | undefined =>
    contact === undefined || !contact.compared.has(comparedKey(guardianId, field)) ? undefined
      : contact.shown.some((c) => c.guardianId === guardianId && c.field === field) ? "differs" : "matched";
  const fieldAddresses = new Set(parseEmailField(customer?.email ?? null).usable);
  const underAddresses = new Set(under.flatMap((c) => parseEmailField(c.email).usable));
  const booksPhones = new Set([customer?.phone, ...under.map((c) => c.phone)].map(phoneDigits).filter((d): d is string => d !== null));
  const guardians = row.guardians.map((g) => {
    const email = g.email.toLowerCase();
    const phone = o.phones.get(g.id) ?? null;
    const digits = phoneDigits(phone);
    const perPerson = whose === "person";
    const address = perPerson ? contact?.addresses.get(g.id) ?? null : null;
    return {
      id: g.id, name: g.name, email: g.email,
      emailMark: markOf(g.id, "email") ?? (customer === null ? null : fieldAddresses.has(email) || underAddresses.has(email) ? "matched" as const : null),
      phone: perPerson ? phone : null,
      phoneMark: !perPerson ? null : markOf(g.id, "phone") ?? (customer === null || digits === null ? null : booksPhones.has(digits) ? "matched" as const : null),
      address, addressMark: !perPerson ? null : markOf(g.id, "address") ?? null,
      blocked: g.blocked,
    };
  });
  const portalAddresses = new Set(row.guardians.filter((g) => !g.blocked).map((g) => g.email.toLowerCase()));
  const portalPhones = new Set([...guardians.map((g) => g.phone), contact?.own?.phone ?? null].map((p) => phoneDigits(p)).filter((d): d is string => d !== null));
  const studentNames = new Set(row.students.map((s) => nameKey(s.name)));
  const guardianNames = new Set(row.guardians.map((g) => nameKey(g.name)));
  const underShown = under.map((c) => {
    const kind = kindOf(shape, c.typeQboId);
    const key = nameKey(c.displayName);
    const known = kind === "parent" ? guardianNames.has(key) : kind === "student" ? studentNames.has(key) : studentNames.has(key) || guardianNames.has(key);
    return { name: c.displayName, kind, active: c.active, mark: known ? "matched" as const : "only_books" as const };
  });
  const studentsUnder = new Set(under.filter((c) => kindOf(shape, c.typeQboId) !== "parent").map((c) => nameKey(c.displayName)));
  const booksPhone = phoneDigits(customer?.phone);
  const familyOwn = whose === "family";
  const books = customer === null ? null : {
    name: customer.displayName, email: customer.email, phone: customer.phone, address: customer.address ?? null,
    emailMark: fieldAddresses.size === 0 ? null : [...fieldAddresses].some((a) => portalAddresses.has(a)) ? "matched" as const : portalAddresses.size > 0 ? "differs" as const : null,
    phoneMark: (familyOwn ? markOf(null, "phone") : undefined) ?? (booksPhone === null ? null : portalPhones.has(booksPhone) ? "matched" as const : portalPhones.size > 0 ? "differs" as const : null),
    addressMark: (familyOwn ? markOf(null, "address") : undefined) ?? null,
    under: underShown,
  };
  const own = !familyOwn || contact?.own === undefined || contact.own === null ? null
    : { phone: contact.own.phone, phoneMark: markOf(null, "phone") ?? null, address: contact.own.address, addressMark: markOf(null, "address") ?? null };
  const confirms = row.confirm !== null ? confirmsLine(row.confirm.proposals)
    : row.review !== null ? `Confirm this link marks it as checked${row.review.confirms.length === 0 ? "" : `, with ${listed(row.review.confirms.map((c) => c.name))}`}.`
    : null;
  return {
    family: row.name,
    portal: { whose, guardians, own, students: row.students.map((s) => ({ name: s.name, mark: customer !== null && studentsUnder.has(nameKey(s.name)) ? "matched" as const : null })) },
    books,
    contacts: [...(contact?.shown ?? [])],
    possible: row.status.key === "several" ? row.status.candidates.map((c) => c.name) : [],
    confirms,
  };
}

/**
 * One family's details, for Show details: the family must be a row the screen lists now (any other id, or one that
 * isn't an app family's uuid, gets null, with nothing read of it and no audit row); the read is audited before it is
 * returned, naming the app's family.
 */
export async function loadLinkDetails(familyId: unknown, who: { actor: Actor; ip: string | null; permission: string; may?: ContactMay }): Promise<LinkDetails | null> {
  if (!isUuid(familyId)) return null;
  const view = await loadAccountingLinks();
  const row = view.rows.find((r) => String(r.familyId) === familyId.toLowerCase());
  if (row === undefined) return null;
  const ids = row.guardians.map((g) => g.id);
  const [phoneRows, cached, shape] = await Promise.all([
    ids.length === 0 ? Promise.resolve([]) : db.select({ id: guardian.id, phone: parent.phone }).from(guardian).innerJoin(parent, eq(guardian.parentId, parent.id)).where(inArray(guardian.id, ids)),
    row.customerId === null ? Promise.resolve([]) : db.select().from(qboCustomer).where(or(eq(qboCustomer.qboId, row.customerId), eq(qboCustomer.parentQboId, row.customerId))),
    getShape(),
  ]);
  const customer = cached.find((c) => c.qboId === row.customerId) ?? null;
  const under = cached.filter((c) => c.parentQboId === row.customerId && c.qboId !== row.customerId).sort((a, b) => a.displayName.localeCompare(b.displayName, "en"));
  const contact = await contactOf(row, who.may ?? { details: false, emailTake: false });
  await writeAudit({ actor: who.actor, action: "accounting.link.details.read", permission: who.permission, targetType: "family", targetId: String(row.familyId), ip: who.ip });
  return detailsOf(row, { phones: new Map(phoneRows.map((p) => [p.id, p.phone])), shape,
    customer: customer === null ? null : { ...customer, address: addressLine(valuesOf(customer)) || null }, under, ...(contact ? { contact } : {}) });
}

const STANDS = new Set(["linked", "carried_over", "with_differences"]);

/**
 * The contact comparison of a row whose link stands (issue #191), from the screen's reads and the facts read for this
 * family alone: every field compared, the differences with their values and the presses `may` allows, each guardian's
 * mailing address and the family's own details. Null for any other row.
 */
async function contactOf(row: LinkRow, may: ContactMay): Promise<NonNullable<Parameters<typeof detailsOf>[1]["contact"]> | null> {
  if (!STANDS.has(row.status.key) || row.customerId === null) return null;
  const b = await readLinkBasics();
  if (b.state !== "listed") return null;
  const key = String(row.familyId);
  const facts = await readContactFacts(b, [key]);
  const compared = new Set<string>();
  const diffs = contactsOfFamily(b, facts, key, row.customerId, compared);
  const whose = whoseDetails(b.shape);
  // A change of the record already on the queue (waiting, stuck or kept) is settled on Reconciliation: no Send beside it.
  const pending = await openContactChanges(db, diffs);
  const shown = await Promise.all(diffs.map(async (d): Promise<ContactShown> => {
    const stamp = (press: "send" | "take") => contactStamp(press, key, d.guardianId, d.field, d.customerId, d.portalKey, d.booksKey);
    const take = !d.take ? null
      : d.field !== "email" ? (may.details ? { stamp: stamp("take"), mode: "plain" as const } : null)
      : may.emailTake && d.parentId !== null ? { stamp: stamp("take"), mode: await emailTakeMode(d.parentId) } : null;
    const send = d.send && may.details && !pending.has(openKey(d)) ? { stamp: stamp("send") } : null;
    return { guardianId: d.guardianId, field: d.field, who: d.who, books: d.books, send, take };
  }));
  const parentOf = new Map(row.guardians.map((g) => [g.id, (b.guardiansOf.get(key) ?? []).find((x) => x.id === g.id)?.parentId ?? null]));
  const addresses = new Map(row.guardians.map((g) => {
    const d = facts.people.get(parentOf.get(g.id) ?? "");
    return [g.id, d === undefined ? null : addressLine(valuesOf(d)) || null];
  }));
  const fam = facts.families.get(key);
  const own = whose === "family" && fam !== undefined ? { phone: fam.phone, address: addressLine(valuesOf(fam)) || null } : null;
  return { whose, compared, shown, addresses, own };
}
