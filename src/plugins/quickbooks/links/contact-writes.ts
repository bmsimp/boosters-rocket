// The presses of a contact difference in Show details on Accounting links (issue #191; conformance L.20): Send the
// app's to QuickBooks and Take QuickBooks' into the app, for a guardian's or a family's email, phone or mailing address.
// Staff only (STAFF_ONLY_IMPORTS in tests/integration/page-guards.test.ts): it reads and changes any family's and
// person's details. Nothing about the difference comes from the browser but which one it is (the family, the guardian
// row, the field) and the stamp Show details sealed it with: each press works the difference out again from the
// portal's records and the roster's copy now (./contacts.ts), and refuses one that changed, or another family's, in the
// screen's existing words.
//
// - Send queues the existing change for that one record, by the queue's own rules (src/plugins/quickbooks/parent/contact-queue.ts):
//   a phone or an address as a contact change (sent by qboUpdateCustomerContact()), an email as a change of sign-in email
//   (qboUpdateCustomerEmail()) that may add the address where the field holds none to replace (`add`). The worker sends
//   it at its next wake; nothing is sent at the press. Audited `accounting.link.contact.send` in the queue's transaction.
// - Take of a phone or an address saves the books' value into the portal's own details through the one save
//   (saveDetails()), audited there (`parent.details.save`); the parent is not told (the owner's decision 3).
// - Take of an email runs issue #192's staff change of a sign-in email, filled in with the books' one address, under all
//   of its rules: at once for someone who has never set up their sign-in, by link (the call-back tick and a reason) for
//   someone who has, Admin only at Strict (the owner's decision 2). It never changes a sign-in any other way.
import "server-only";
import { and, eq, inArray, sql } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { family, parent, writeQueue } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { isUuid } from "@/lib/seasons/ids";
import { formVersion } from "@/lib/parents/contact-fields";
import { saveDetails } from "@/lib/parents/contact-edits";
import { parseEmailField } from "@/lib/parents/emails";
import { askEmailChange, changeEmailAtOnce, signinEmailState, type EmailOp } from "@/lib/parents/staff-email-change";
import { emailAskedWords, emailChangedWords, emailRefusedWords } from "@/lib/parents/staff-email-words";
import { STAFF_DETAILS_COPY } from "@/lib/parents/staff-details";
import type { AppFamilyId } from "@/lib/families/ids";
import { queueContactChange, queueEmailChange } from "@/plugins/quickbooks/parent/contact-queue";
import { SEND_CHANGED, TAKE_CHANGED } from "@/plugins/quickbooks/writes/writes";
import { contactsOfFamily, readContactFacts, valuesOf, type ContactDiff, type ContactFacts, type ContactFieldKey } from "./contacts";
import { readLinkBasics } from "./mapping";
import { contactStampHolds } from "./stamp";
import { linkStanding } from "./status";

export const CONTACT_FIELDS = ["email", "phone", "address"] as const;
export const isContactField = (v: unknown): v is ContactFieldKey => typeof v === "string" && (CONTACT_FIELDS as readonly string[]).includes(v);

/** Said by an email's Take, only where the change would go by link (the brief's approved words). */
export const TAKE_EMAIL_BY_LINK = "This mails a link to the address in QuickBooks. The sign-in changes only once it is confirmed.";
/** Said when Send has queued its change: the words a family's page says for a change waiting to be sent. */
export const CONTACT_SENT = "Saved. It will be sent to QuickBooks shortly.";

export type ContactDone = { ok: true; message: string } | { ok: false; errors: string[] };
type Who = { actor: Actor; ip: string | null; permission: string; staffUserId: string };

/** A record's change on the queue, by its customer, its guardian row (none for the family's own) and its kind. */
export const openKey = (d: Pick<ContactDiff, "customerId" | "guardianId" | "field">) => `${d.customerId}:${d.guardianId ?? ""}:${d.field === "email" ? "email" : "contact"}`;

/**
 * The changes of these differences' records already on the queue, waiting, stuck or kept (openKey()): such a change is
 * settled on Reconciliation, so Send is neither offered nor taken beside it (a second one would only replace it, and
 * carry its before-value, which the books no longer hold).
 */
export async function openContactChanges(q: Tx | typeof db, ds: readonly ContactDiff[]): Promise<Set<string>> {
  const ids = [...new Set(ds.map((d) => d.customerId))];
  if (ids.length === 0) return new Set();
  const rows = await q.select({ qboId: writeQueue.targetQboId, op: sql<string>`${writeQueue.request}->>'op'`, guardianId: sql<string | null>`${writeQueue.request}->>'guardianId'` })
    .from(writeQueue).where(and(inArray(writeQueue.targetQboId, ids), inArray(writeQueue.state, ["waiting", "stuck", "refused"]), sql`${writeQueue.request}->>'op' in ('contact', 'email')`));
  return new Set(rows.map((r) => `${r.qboId}:${r.guardianId ?? ""}:${r.op}`));
}

/** Which difference a press names: the family's app id, the guardian row (null for the family's own), the field. */
export type ContactAsk = { familyId: string; guardianId: string | null; field: ContactFieldKey; stamp: string };

/**
 * The difference a press names, worked out again now: the family's link must stand (Linked, Carried over, or either with
 * differences), and the difference must be there, of that guardian row and field. Null otherwise, with nothing read
 * of another family's.
 */
export async function contactDifferenceNow(ask: Omit<ContactAsk, "stamp">): Promise<{ d: ContactDiff; facts: ContactFacts; familyKey: string; familyId: AppFamilyId } | null> {
  if (!isUuid(ask.familyId) || (ask.guardianId !== null && !isUuid(ask.guardianId)) || !isContactField(ask.field)) return null;
  const b = await readLinkBasics();
  if (b.state !== "listed") return null;
  const familyKey = ask.familyId.toLowerCase();
  const link = b.linkOfFamily.get(familyKey);
  const record = b.families.find((f) => String(f.id) === familyKey);
  if (link === undefined || record === undefined) return null;
  const customer = b.customerById.get(link.customerId);
  if (customer === undefined || linkStanding(customer, { cacheHasCustomers: b.customers.length > 0, listedAsFamily: b.listedAsFamily }).is !== "stands") return null;
  const facts = await readContactFacts(b, [familyKey]);
  const guardianId = ask.guardianId === null ? null : ask.guardianId.toLowerCase();
  const d = contactsOfFamily(b, facts, familyKey, link.customerId).find((x) => x.field === ask.field && x.guardianId === guardianId);
  return d === undefined ? null : { d, facts, familyKey, familyId: record.id };
}

const holds = (press: "send" | "take", ask: ContactAsk, d: ContactDiff) =>
  typeof ask.stamp === "string" && contactStampHolds(press, ask.familyId, d.guardianId, d.field, d.customerId, d.portalKey, d.booksKey, ask.stamp);

/** The details row a difference is of: the person's (books with a parent type) or the family's. */
const detailsRowOf = (d: ContactDiff, facts: ContactFacts, familyKey: string) => (d.whose === "person" ? (d.parentId === null ? undefined : facts.people.get(d.parentId)) : facts.families.get(familyKey));

/**
 * Send the app's to QuickBooks: queues the change of that one record (its guardian row's own Parent customer, or the
 * family's customer), audited in the same transaction. Refused, with nothing queued, for a difference that changed or
 * isn't there, or one whose record the queue's rules would send nothing to now.
 */
export async function sendContact(ask: ContactAsk, who: Who): Promise<ContactDone> {
  const refuse: ContactDone = { ok: false, errors: [SEND_CHANGED] };
  const found = await contactDifferenceNow(ask);
  if (found === null || !found.d.send || !holds("send", ask, found.d)) return refuse;
  const { d, facts, familyKey, familyId } = found;
  const only = { guardianId: d.guardianId, qboId: d.customerId };
  const queueAs = { askedBy: who.staffUserId, nextTryAt: new Date() };
  const ids = await db.transaction(async (tx) => {
    // The record's row first (the queue's lock order), then the values the press was drawn from, again under it: a save
    // or a confirmed change of sign-in email since is refused rather than replaced by this older value.
    const row = detailsRowOf(d, facts, familyKey);
    if (d.whose === "person") {
      if (d.parentId === null) return null;
      const [p] = await tx.select({ email: parent.email, version: parent.contactVersion }).from(parent).where(eq(parent.id, d.parentId)).for("update");
      if (p === undefined || (d.field === "email" ? p.email !== d.portal : row === undefined || p.version !== row.contactVersion)) return null;
    } else {
      const [f] = await tx.select({ version: family.contactVersion }).from(family).where(eq(family.id, familyId)).for("update");
      if (f === undefined || (d.field !== "email" && (row === undefined || f.version !== row.contactVersion))) return null;
      if (d.field === "email" && d.parentId !== null) {
        const [p] = await tx.select({ email: parent.email }).from(parent).where(eq(parent.id, d.parentId)).for("update");
        if (p === undefined || p.email !== d.portal) return null;
      }
    }
    if ((await openContactChanges(tx, [d])).size > 0) return null;
    let queued: string[];
    if (d.field === "email") {
      if (d.parentId === null) return null;
      // What the field holds where the person's sign-in is read (a Parent customer's own record's first address), replaced
      // by theirs; in a family's field, where every guardian's address is, theirs is added (`add`).
      const from = d.whose === "person" ? parseEmailField(d.books).usable[0] ?? "" : "";
      queued = await queueEmailChange(tx, d.parentId, { from, to: d.portal }, { actor: who.actor, ip: who.ip }, { ...only, add: true });
    } else {
      if (row === undefined) return null;
      const v = valuesOf(row);
      const now = { phone: v.phone, address: { line1: v.line1, line2: v.line2, city: v.city, region: v.region, postalCode: v.postalCode, country: v.country } };
      const of = d.whose === "person" ? { kind: "person" as const, parentId: d.parentId! } : { kind: "family" as const, familyId };
      queued = await queueContactChange(tx, of, d.field === "phone"
        ? { change: { phone: now.phone }, was: { phone: d.booksValue as string }, now }
        : { change: { address: now.address }, was: { address: d.booksValue as Exclude<ContactDiff["booksValue"], string> }, now }, { actor: who.actor, ip: who.ip, queueAs }, only);
    }
    if (queued.length === 0) return null;
    await writeAudit({ actor: who.actor, action: "accounting.link.contact.send", permission: who.permission, targetType: "family", targetId: familyKey,
      after: { field: d.field, ...(d.guardianId !== null ? { guardianId: d.guardianId } : {}), customerId: d.customerId, queueIds: queued }, ip: who.ip }, tx);
    return queued;
  });
  return ids === null ? refuse : { ok: true, message: CONTACT_SENT };
}

/**
 * Take QuickBooks' into the app, for a phone or an address: the books' value saved into the portal's own details by the
 * one save (saveDetails()), at the version just read, so a save meanwhile refuses it. Audited by the save.
 */
export async function takeContact(ask: ContactAsk, who: Who): Promise<ContactDone> {
  const refuse: ContactDone = { ok: false, errors: [TAKE_CHANGED] };
  if (ask.field === "email") return refuse;
  const found = await contactDifferenceNow(ask);
  if (found === null || !found.d.take || !holds("take", ask, found.d)) return refuse;
  const { d, facts, familyKey, familyId } = found;
  const row = detailsRowOf(d, facts, familyKey);
  if (row === undefined) return refuse;
  const v = valuesOf(row);
  const values = d.field === "phone" ? { ...v, phone: d.booksValue as string } : { ...v, ...(d.booksValue as Exclude<ContactDiff["booksValue"], string>) };
  const of = d.whose === "person" ? { kind: "person" as const, parentId: d.parentId! } : { kind: "family" as const, familyId };
  const r = await saveDetails(of, { values, version: formVersion(d.whose, row.contactVersion) }, { actor: who.actor, ip: who.ip, permission: who.permission, queueAs: { askedBy: who.staffUserId, nextTryAt: new Date() } });
  if (r.is === "invalid") return { ok: false, errors: r.errors };
  if (r.is === "saved") return { ok: true, message: d.whose === "person" ? STAFF_DETAILS_COPY.savedPerson : STAFF_DETAILS_COPY.savedFamily };
  if (r.is === "unchanged") return { ok: true, message: STAFF_DETAILS_COPY.unchanged };
  return refuse;
}

/** How an email's Take would go now for a person: at once (never set up), or by link (set up). */
export async function emailTakeMode(parentId: string): Promise<"at_once" | "by_link"> {
  return (await signinEmailState(parentId)).setUp ? "by_link" : "at_once";
}

/**
 * Take QuickBooks' into the app, for an email: issue #192's change of the person's sign-in email to the one address the
 * books' field holds, by the way the page showed (`mode`), which the change itself checks again under the person's lock
 * (a person who set up meanwhile is refused as stale). By link it needs the call-back tick and a reason, as on the
 * person's page. The same mails, audit rows and permissions as that change.
 */
export async function takeContactEmail(ask: ContactAsk & { mode: "at_once" | "by_link"; reason: string; calledBack: boolean }, o: EmailOp): Promise<ContactDone> {
  const refuse: ContactDone = { ok: false, errors: [TAKE_CHANGED] };
  if (ask.field !== "email") return refuse;
  const found = await contactDifferenceNow(ask);
  if (found === null || !found.d.take || found.d.parentId === null || !holds("take", ask, found.d)) return refuse;
  const { d } = found;
  const email = d.booksValue as string;
  if (ask.mode === "at_once") {
    const r = await changeEmailAtOnce(d.parentId!, email, o);
    return r.ok ? { ok: true, message: emailChangedWords(r.name, r.email) } : { ok: false, errors: [emailRefusedWords(r)] };
  }
  const r = await askEmailChange(d.parentId!, { email, reason: ask.reason, calledBack: ask.calledBack }, o);
  return r.ok ? { ok: true, message: emailAskedWords(r.email) } : { ok: false, errors: [emailRefusedWords(r)] };
}
