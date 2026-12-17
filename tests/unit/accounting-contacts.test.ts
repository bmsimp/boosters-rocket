import { describe, it, expect, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { addressLine, comparedKey, contactDiffsOf, samePhone, type BooksRow, type DetailRow, type FamilyContacts } from "@/plugins/quickbooks/links/contacts";
import { addedEmailField } from "@/plugins/quickbooks/writes/write-rules";
import { differenceKinds, differenceWords } from "@/plugins/quickbooks/links/differences";

/**
 * The contact differences of Accounting links (issue #191; conformance L.20; src/plugins/quickbooks/links/contacts.ts),
 * pure: what is compared in each shape of books, how values compare, what the list is told (no value), and which
 * presses each difference offers; and the email field a Send that may add makes (addedEmailField()).
 */
const books = (o: Partial<BooksRow> = {}): BooksRow => ({ qboId: "11", active: true, email: null, phone: null, addressLine1: null, addressLine2: null, addressCity: null,
  addressRegion: null, addressPostalCode: null, addressCountry: null, ...o });
const details = (o: Partial<DetailRow> = {}): DetailRow => ({ phone: null, addressLine1: null, addressLine2: null, addressCity: null, addressRegion: null,
  addressPostalCode: null, addressCountry: null, contactVersion: 0, ...o });
const ana = { id: "g-ana", parentId: "p-ana", name: "Ana Rivera", email: "ana@example.com", blocked: false };
const person = (o: Partial<FamilyContacts> & { guardians?: FamilyContacts["guardians"] } = {}): FamilyContacts => ({
  whose: "person", familyWho: "Rivera Family", familyCustomer: books({ qboId: "10" }), familyDetails: null,
  guardians: [{ ...ana, details: details(), own: books({ email: "ana@example.com" }) }], takenBy: () => false, ...o,
});

describe("contactDiffsOf, in books with a parent type", () => {
  it("compares a guardian's details with their own Parent customer, a phone by its digits", () => {
    expect(contactDiffsOf(person({ guardians: [{ ...ana, details: details({ phone: "(555) 010-2000" }), own: books({ email: "Ana@Example.com", phone: "1 555.010.2000" }) }] }))).toEqual([]);
    const [d, ...rest] = contactDiffsOf(person({ guardians: [{ ...ana, details: details({ phone: "555-010-9999" }), own: books({ email: "ana@example.com", phone: "555-010-2000" }) }] }));
    expect(rest).toEqual([]);
    expect(d).toMatchObject({ field: "phone", guardianId: "g-ana", parentId: "p-ana", who: "Ana Rivera", customerId: "11", portal: "555-010-9999", books: "555-010-2000", send: true, take: true });
  });

  it("compares a mailing address part by part, ignoring case and spacing", () => {
    const portal = details({ addressLine1: "1 Main St", addressCity: "Springfield", addressRegion: "IL", addressPostalCode: "62701" });
    const same = books({ email: "ana@example.com", addressLine1: "1  MAIN st", addressCity: "springfield", addressRegion: "il", addressPostalCode: "62701" });
    expect(contactDiffsOf(person({ guardians: [{ ...ana, details: portal, own: same }] }))).toEqual([]);
    const [d] = contactDiffsOf(person({ guardians: [{ ...ana, details: portal, own: books({ email: "ana@example.com", addressLine1: "2 Oak Ave", addressCity: "Springfield" }) }] }));
    expect(d).toMatchObject({ field: "address", portal: "1 Main St, Springfield, IL 62701", books: "2 Oak Ave, Springfield", send: true, take: true });
  });

  it("offers Send only where the portal holds a value, and Take only where the books do", () => {
    const [phone] = contactDiffsOf(person({ guardians: [{ ...ana, details: details(), own: books({ email: "ana@example.com", phone: "555-0101" }) }] }));
    expect(phone).toMatchObject({ field: "phone", portal: "", books: "555-0101", send: false, take: true });
    const [mine] = contactDiffsOf(person({ guardians: [{ ...ana, details: details({ phone: "555-0101" }), own: books({ email: "ana@example.com" }) }] }));
    expect(mine).toMatchObject({ field: "phone", send: true, take: false });
  });

  it("matches an email the books' field holds anywhere, and offers its Take only for one address no one else signs in with", () => {
    expect(contactDiffsOf(person({ guardians: [{ ...ana, details: details(), own: books({ email: "office@x.example, ana@example.com" }) }] }))).toEqual([]);
    const one = contactDiffsOf(person({ guardians: [{ ...ana, details: details(), own: books({ email: "ana.new@example.com" }) }] }));
    expect(one).toEqual([expect.objectContaining({ field: "email", portal: "ana@example.com", books: "ana.new@example.com", booksValue: "ana.new@example.com", send: true, take: true })]);
    const two = contactDiffsOf(person({ guardians: [{ ...ana, details: details(), own: books({ email: "a@example.com; b@example.com" }) }] }));
    expect(two[0]).toMatchObject({ field: "email", send: true, take: false });
    const taken = contactDiffsOf(person({ takenBy: (a, p) => a === "ana.new@example.com" && p === "p-ana", guardians: [{ ...ana, details: details(), own: books({ email: "ana.new@example.com" }) }] }));
    expect(taken[0]).toMatchObject({ field: "email", take: false });
    const none = contactDiffsOf(person({ guardians: [{ ...ana, details: details(), own: books() }] }));
    expect(none[0]).toMatchObject({ field: "email", books: "", send: true, take: false });
  });

  it("compares no blocked guardian's email, nothing with a customer the books have inactive, and nothing for a guardian with no own Parent customer", () => {
    expect(contactDiffsOf(person({ guardians: [{ ...ana, blocked: true, details: details(), own: books({ email: "other@example.com" }) }] }))).toEqual([]);
    expect(contactDiffsOf(person({ guardians: [{ ...ana, details: details({ phone: "555-0000" }), own: books({ active: false, email: "x@example.com", phone: "555-1111" }) }] }))).toEqual([]);
    expect(contactDiffsOf(person({ guardians: [{ ...ana, details: details({ phone: "555-0000" }), own: null }] }))).toEqual([]);
  });

  it("records every field it compares, the same or not", () => {
    const compared = new Set<string>();
    contactDiffsOf(person({ guardians: [{ ...ana, details: details({ phone: "555-0000" }), own: books({ email: "ana@example.com", phone: "555-0000" }) }] }), compared);
    expect([...compared].sort()).toEqual([comparedKey("g-ana", "address"), comparedKey("g-ana", "email"), comparedKey("g-ana", "phone")].sort());
  });
});

describe("contactDiffsOf, in books with no parent type", () => {
  const flat = (o: Partial<FamilyContacts> = {}): FamilyContacts => ({
    whose: "family", familyWho: "Rivera Family", familyCustomer: books({ qboId: "10", email: "ana@example.com" }), familyDetails: details(),
    guardians: [{ ...ana, details: null, own: null }, { id: "g-ben", parentId: "p-ben", name: "Ben Rivera", email: "ben@example.com", blocked: false, details: null, own: null }],
    takenBy: () => false, ...o,
  });

  it("compares each guardian's sign-in address with the family's field, never offering its Take", () => {
    const ds = contactDiffsOf(flat());
    expect(ds).toEqual([expect.objectContaining({ field: "email", guardianId: "g-ben", who: "Ben Rivera", customerId: "10", whose: "family", send: true, take: false })]);
  });

  it("compares the family's phone and address with the family's customer, as the family's own", () => {
    const ds = contactDiffsOf(flat({ familyCustomer: books({ qboId: "10", email: "ana@example.com, ben@example.com", phone: "555-0101" }), familyDetails: details({ phone: "555-0202" }) }));
    expect(ds).toEqual([expect.objectContaining({ field: "phone", guardianId: null, parentId: null, who: "Rivera Family", portal: "555-0202", books: "555-0101" })]);
  });

  it("compares nothing with a family customer the books have inactive", () => {
    expect(contactDiffsOf(flat({ familyCustomer: books({ qboId: "10", active: false, phone: "555-0101" }), familyDetails: details({ phone: "555-0202" }) }))).toEqual([]);
  });
});

describe("the pieces", () => {
  it("compares phones by digits where both are phones, else by their normal form", () => {
    expect(samePhone("+1 (555) 010-2000", "555.010.2000")).toBe(true);
    expect(samePhone("ext 12", "EXT  12")).toBe(true);
    expect(samePhone("", null)).toBe(true);
    expect(samePhone("555-0101", "555-0102")).toBe(false);
  });

  it("writes an address on one line, its empty parts left out", () => {
    expect(addressLine({ line1: "1 Main St", line2: "", city: "Springfield", region: "IL", postalCode: "62701", country: "USA" })).toBe("1 Main St, Springfield, IL 62701, USA");
    expect(addressLine({ line1: "", line2: "", city: "", region: "", postalCode: "", country: "" })).toBe("");
  });

  it("tells the list which field of whom differs and never a value", () => {
    const d = { kind: "contact" as const, field: "address" as const, guardianId: "g-ana", who: "Ana Rivera" };
    const w = differenceWords(d);
    expect(w.what).toBe("Ana Rivera's mailing address");
    expect(JSON.stringify(d)).not.toMatch(/Main|555/);
    expect(differenceKinds([d])).toEqual(["contact details"]);
  });
});

describe("addedEmailField", () => {
  it("puts the address first on a Parent customer's own record and last on a family's", () => {
    expect(addedEmailField(null, { role: "parent", to: "ana@example.com" })).toEqual({ ok: true, field: "ana@example.com" });
    expect(addedEmailField("old@example.com", { role: "parent", to: "ana@example.com" })).toEqual({ ok: true, field: "ana@example.com, old@example.com" });
    expect(addedEmailField("ben@example.com", { role: "family", to: "ana@example.com" })).toEqual({ ok: true, field: "ben@example.com, ana@example.com" });
    expect(addedEmailField("ben@example.com", { role: "member", to: "ana@example.com" })).toEqual({ ok: true, field: "ana@example.com, ben@example.com" });
  });

  it("refuses a field that holds the address already, or one over 100 characters", () => {
    expect(addedEmailField("x@example.com; ANA@example.com", { role: "family", to: "ana@example.com" })).toEqual({ ok: false, reason: "already_there" });
    expect(addedEmailField(`${"a".repeat(80)}@example.com`, { role: "family", to: "ana@example.com" })).toEqual({ ok: false, reason: "too_long" });
  });
});
