// Contact differences on the accounting links screen (conformance L.20; app-owned families spec, section 5,
// "Differences", and open questions 6, 9, 10 and 12; issue #191): for a family whose link stands, each email, phone
// and mailing address the portal holds that the roster's copy of the books holds otherwise. Staff only (STAFF_ONLY_IMPORTS
// in tests/integration/page-guards.test.ts): it reads every person's and family's details and every cached customer's.
//
// What is compared (whoseDetails(), open question 6): in books with a parent type, each open guardian's own details
// (the person's phone and address, and their sign-in address) against their guardian row's own Parent customer (an
// active customer of the parent type directly under the family's, that no other open row is linked to:
// ownParentsOf()'s rule); in books with no parent type, flat books included, the family's phone and address against the
// family's own customer, and each open guardian's sign-in address against that customer's email field. A blocked
// guardian's email is not compared; nothing is compared with a customer the books have inactive, as the portal sends
// nothing there and never makes one active (open question 12). Phones compare by their digits (phoneDigits()), and
// else, with addresses, by detailKey(); an email matches when the books' field holds the sign-in address anywhere.
//
// The list (its filters, its search, the Settle drawer) is given only which field of whom differs (`ContactKey`),
// never a value: the values are shown only by Show details, whose read is audited (./link-details.ts).
import "server-only";
import { and, eq, inArray } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { family, parent } from "@/lib/db/schema";
import { asShown, detailKey, type AddressValues, type ContactValues } from "@/lib/parents/contact-fields";
import { parseEmailField } from "@/lib/parents/emails";
import { fieldHolds } from "@/plugins/quickbooks/writes/write-rules";
import { whoseDetails } from "@/lib/parents/my-family";
import { contactSendsMayGo } from "@/lib/parents/take-in-setting";
import { recordNameWords } from "@/lib/families/words";
import type { LinkBasics } from "./mapping";

export type ContactFieldKey = "email" | "phone" | "address";
/** Which field of whom differs, as the list and the Settle drawer are given it: no value. `guardianId` null: the family's own. */
export type ContactKey = { field: ContactFieldKey; guardianId: string | null; who: string };

/** A person's or a family's phone and address, as their row's columns hold them. */
export type DetailRow = { phone: string | null; addressLine1: string | null; addressLine2: string | null; addressCity: string | null; addressRegion: string | null;
  addressPostalCode: string | null; addressCountry: string | null; contactVersion: number };
/** A customer as the roster's copy holds it, with its email field, phone and billing address. */
export type BooksRow = { qboId: string; active: boolean; email: string | null; phone: string | null; addressLine1: string | null; addressLine2: string | null;
  addressCity: string | null; addressRegion: string | null; addressPostalCode: string | null; addressCountry: string | null };

/**
 * One contact difference, with both values as Show details shows them (QuickBooks text, shown as text only):
 * `portalKey` and `booksKey` are what a press's stamp seals (the values' normal forms), and `send` and `take` whether
 * each press is offered by the defaults of issue #191: Send where the portal holds a value; Take of a phone or an
 * address where the books hold one; Take of an email only in books with a parent type, where the books' field holds
 * exactly one usable address that no other person signs in with.
 */
export type ContactDiff = ContactKey & {
  whose: "person" | "family";
  parentId: string | null;
  customerId: string;
  portal: string; books: string;
  portalKey: string; booksKey: string;
  /** For a Take of a phone or an address, the books' value as the form holds it; for a Take of an email, the one address. */
  booksValue: string | AddressValues;
  send: boolean; take: boolean;
};

/** The phone and address of a details row, as the form holds them. */
export const valuesOf = (r: Pick<DetailRow, "phone" | "addressLine1" | "addressLine2" | "addressCity" | "addressRegion" | "addressPostalCode" | "addressCountry">): ContactValues => ({
  phone: r.phone ?? "", line1: r.addressLine1 ?? "", line2: r.addressLine2 ?? "", city: r.addressCity ?? "", region: r.addressRegion ?? "",
  postalCode: r.addressPostalCode ?? "", country: r.addressCountry ?? "" });
const addressOf = (v: ContactValues): AddressValues => ({ line1: v.line1, line2: v.line2, city: v.city, region: v.region, postalCode: v.postalCode, country: v.country });
const booksAddressOf = (c: BooksRow): AddressValues => ({ line1: asShown(c.addressLine1 ?? ""), line2: asShown(c.addressLine2 ?? ""), city: asShown(c.addressCity ?? ""),
  region: asShown(c.addressRegion ?? ""), postalCode: asShown(c.addressPostalCode ?? ""), country: asShown(c.addressCountry ?? "") });

/** An address in one line, as Show details shows it: its parts that hold anything, joined with ", ". */
export const addressLine = (a: Partial<AddressValues>): string =>
  [a.line1, a.line2, a.city, [a.region, a.postalCode].filter((x) => x).join(" "), a.country].map((x) => (x ?? "").trim()).filter((x) => x !== "").join(", ");

/** A phone's digits, for comparing: a US number's leading 1 dropped. Null for one with too few to be a phone. */
export function phoneDigits(raw: string | null | undefined): string | null {
  const d = (raw ?? "").replace(/\D/g, "");
  const n = d.length === 11 && d.startsWith("1") ? d.slice(1) : d;
  return n.length >= 7 ? n : null;
}

/** Whether two phones are the same: by their digits where both have enough to be a phone, else by detailKey(). */
export function samePhone(a: string | null, b: string | null): boolean {
  const da = phoneDigits(a), db_ = phoneDigits(b);
  if (da !== null && db_ !== null) return da === db_;
  return detailKey(a ?? "") === detailKey(b ?? "");
}
/** Whether two addresses are the same, by detailKey(). */
export const sameAddress = (a: AddressValues, b: AddressValues): boolean => detailKey(a) === detailKey(b);

/** One family to compare, as contactDiffsOf() is given it. Pure input: nothing here is read. */
export type FamilyContacts = {
  whose: "person" | "family";
  /** The family's words, for a family's phone and address. */
  familyWho: string;
  /** The family's own customer, as the roster's copy holds it. */
  familyCustomer: BooksRow;
  /** The family's details (books with no parent type); null otherwise, or where its row isn't read. */
  familyDetails: DetailRow | null;
  /** Its open guardians, by name: their person's details, and in books with a parent type their own Parent customer (null for none that stands as their own). */
  guardians: readonly { id: string; parentId: string; name: string; email: string; blocked: boolean; details: DetailRow | null; own: BooksRow | null }[];
  /** Whether a person other than `parentId` signs in with this address now. */
  takenBy: (address: string, parentId: string) => boolean;
};

/** The key of a field compared, in `compared`: `<guardian row id>:<field>`, or `family:<field>` for the family's own. */
export const comparedKey = (guardianId: string | null, field: ContactFieldKey) => `${guardianId ?? "family"}:${field}`;

/**
 * The contact differences of one family whose link stands, in a fixed order: by guardian as given, each email, phone,
 * address; then the family's phone and address. `compared`, when given, gets the key of every field compared, the same
 * or not (comparedKey()), so Show details can mark each Matched or Differs. Pure.
 */
export function contactDiffsOf(f: FamilyContacts, compared?: Set<string>): ContactDiff[] {
  const out: ContactDiff[] = [];
  const details = (field: "phone" | "address", base: Omit<ContactDiff, "field" | "portal" | "books" | "portalKey" | "booksKey" | "booksValue" | "send" | "take">,
    portal: ContactValues, c: BooksRow) => {
    compared?.add(comparedKey(base.guardianId, field));
    if (field === "phone") {
      const p = portal.phone, b = asShown(c.phone ?? "");
      if (samePhone(p, b)) return;
      out.push({ ...base, field, portal: p, books: b, portalKey: detailKey(p) ?? "", booksKey: detailKey(b) ?? "", booksValue: b, send: p.trim() !== "", take: b.trim() !== "" });
      return;
    }
    const p = addressOf(portal), b = booksAddressOf(c);
    if (sameAddress(p, b)) return;
    out.push({ ...base, field, portal: addressLine(p), books: addressLine(b), portalKey: detailKey(p) ?? "", booksKey: detailKey(b) ?? "", booksValue: b,
      send: detailKey(p) !== null, take: detailKey(b) !== null });
  };
  if (f.whose === "person") {
    for (const g of f.guardians) {
      const c = g.own;
      if (c === null || !c.active) continue;
      const base = { whose: "person" as const, guardianId: g.id, parentId: g.parentId, who: g.name, customerId: c.qboId };
      if (!g.blocked) compared?.add(comparedKey(g.id, "email"));
      if (!g.blocked && !fieldHolds(c.email, g.email)) {
        const usable = parseEmailField(c.email).usable;
        const one = usable.length === 1 ? usable[0]! : null;
        out.push({ ...base, field: "email", portal: g.email, books: (c.email ?? "").trim(), portalKey: g.email.toLowerCase(), booksKey: usable.join(","), booksValue: one ?? "",
          send: true, take: one !== null && !f.takenBy(one, g.parentId) });
      }
      if (g.details === null) continue;
      const v = valuesOf(g.details);
      details("phone", base, v, c);
      details("address", base, v, c);
    }
    return out;
  }
  const c = f.familyCustomer;
  if (!c.active) return out;
  for (const g of f.guardians) {
    if (!g.blocked) compared?.add(comparedKey(g.id, "email"));
    if (g.blocked || fieldHolds(c.email, g.email)) continue;
    out.push({ whose: "family", guardianId: g.id, parentId: g.parentId, who: g.name, customerId: c.qboId, field: "email", portal: g.email, books: (c.email ?? "").trim(),
      portalKey: g.email.toLowerCase(), booksKey: parseEmailField(c.email).usable.join(","), booksValue: "", send: true, take: false });
  }
  if (f.familyDetails !== null) {
    const base = { whose: "family" as const, guardianId: null, parentId: null, who: f.familyWho, customerId: c.qboId };
    const v = valuesOf(f.familyDetails);
    details("phone", base, v, c);
    details("address", base, v, c);
  }
  return out;
}

const DETAIL_COLS = <T extends typeof parent | typeof family>(t: T) => ({ id: t.id, phone: t.phone, addressLine1: t.addressLine1, addressLine2: t.addressLine2, addressCity: t.addressCity,
  addressRegion: t.addressRegion, addressPostalCode: t.addressPostalCode, addressCountry: t.addressCountry, contactVersion: t.contactVersion });

/** The people's and families' details the comparison reads, for the families given (every active one when none is named). */
export type ContactFacts = { people: ReadonlyMap<string, DetailRow>; families: ReadonlyMap<string, DetailRow>; holders: ReadonlyMap<string, string> };

/**
 * Reads, for the families given, their guardians' details (books with a parent type) or the families' own (books with
 * none), and which person signs in with each address one of their customers' email fields holds (for a Take of an email).
 */
export async function readContactFacts(b: LinkBasics, familyKeys: readonly string[], tx?: Tx): Promise<ContactFacts> {
  const q = tx ?? db;
  // Phones and addresses are compared only once the take-in has run (contactSendsMayGo()): before it the portal holds
  // none of them, and every customer that has one would read as a difference the take-in is about to settle.
  const detailsKnown = tx !== undefined ? await contactSendsMayGo(tx) : await db.transaction((t) => contactSendsMayGo(t));
  const whose = whoseDetails(b.shape);
  const parentIds = [...new Set(familyKeys.flatMap((k) => (b.guardiansOf.get(k) ?? []).map((g) => g.parentId)))];
  const booksAddresses = whose !== "person" ? [] : [...new Set(familyKeys.flatMap((k) => b.ownParentsOf(k)).flatMap((g) => parseEmailField(b.customerById.get(g.customerId)?.email ?? null).usable))];
  const [people, families, holders] = await Promise.all([
    !detailsKnown || whose !== "person" || parentIds.length === 0 ? Promise.resolve([]) : q.select(DETAIL_COLS(parent)).from(parent).where(inArray(parent.id, parentIds)),
    !detailsKnown || whose !== "family" || familyKeys.length === 0 ? Promise.resolve([]) : q.select(DETAIL_COLS(family)).from(family).where(and(inArray(family.id, b.families.filter((f) => familyKeys.includes(String(f.id))).map((f) => f.id)), eq(family.active, true))),
    booksAddresses.length === 0 ? Promise.resolve([]) : q.select({ id: parent.id, email: parent.email }).from(parent).where(inArray(parent.email, booksAddresses)),
  ]);
  return { people: new Map(people.map((p) => [p.id, p])), families: new Map(families.map((f) => [String(f.id), f])), holders: new Map(holders.map((h) => [h.email, h.id])) };
}

/**
 * The contact differences of one family whose link to `customerId` stands, from the screen's reads (readLinkBasics())
 * and the facts read for it. A family whose customer the cache doesn't hold has none.
 */
const rowsOfBasics = new WeakMap<LinkBasics, Map<string, LinkBasics["customerRows"][number]>>();
export function contactsOfFamily(b: LinkBasics, facts: ContactFacts, familyKey: string, customerId: string, compared?: Set<string>): ContactDiff[] {
  let rows = rowsOfBasics.get(b);
  if (rows === undefined) { rows = new Map(b.customerRows.map((c) => [c.qboId, c])); rowsOfBasics.set(b, rows); }
  const familyCustomer = rows.get(customerId);
  if (familyCustomer === undefined || b.shape === null) return [];
  const whose = whoseDetails(b.shape);
  const parentTypeId = b.parentTypeId;
  // A guardian row's own Parent customer: its link's customer, of the parent type, directly under the family's, no other open row on it.
  const own = new Map(b.ownParentsOf(familyKey).filter((g) => g.open && g.alone).flatMap((g): [string, BooksRow][] => {
    const c = rows.get(g.customerId);
    return c !== undefined && parentTypeId !== null && c.typeQboId === parentTypeId && c.parentQboId === customerId ? [[g.guardianId, c]] : [];
  }));
  const guardians = [...(b.guardiansOf.get(familyKey) ?? [])].sort((x, y) => x.name.localeCompare(y.name, "en") || x.id.localeCompare(y.id))
    .map((g) => ({ id: g.id, parentId: g.parentId, name: g.name, email: g.email, blocked: g.blocked, details: facts.people.get(g.parentId) ?? null, own: own.get(g.id) ?? null }));
  const familyRow = b.families.find((f) => String(f.id) === familyKey);
  return contactDiffsOf({
    whose, familyWho: recordNameWords(familyRow?.name ?? null, "family"), familyCustomer, familyDetails: facts.families.get(familyKey) ?? null, guardians,
    takenBy: (address, parentId) => { const holder = facts.holders.get(address); return holder !== undefined && holder !== parentId; },
  }, compared);
}

/** The keys the list is given: which field of whom differs, never a value. */
export const contactKeysOf = (ds: readonly ContactDiff[]): ContactKey[] => ds.map((d) => ({ field: d.field, guardianId: d.guardianId, who: d.who }));
