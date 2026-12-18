import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import { asStaff, renderPage } from "../helpers/signed-in";

// Every request goes to the QuickBooks stub, never Intuit.
const stubBase = vi.hoisted(() => ({ url: "" }));
vi.mock("@/plugins/quickbooks/connection/endpoints", async (original) => {
  const m = await original<typeof import("@/plugins/quickbooks/connection/endpoints")>();
  return { ...m, qboEndpoints: () => ({ authorize: `${stubBase.url}/authorize`, token: `${stubBase.url}/token`, revoke: `${stubBase.url}/revoke`,
    api: { sandbox: stubBase.url, production: stubBase.url } }) };
});
type Msg = { to: string; subject: string; text: string; html: string };
const mail = vi.hoisted(() => ({ outbox: [] as Msg[] }));
vi.mock("@/lib/mail/senders", () => ({ SMTP_PASSWORD_AAD: "mail:smtp-password", buildSender: async () => async (m: Msg) => { mail.outbox.push(m); } }));

import { asc, eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { auditLog, parent, parentEmailChange, setting, writeQueue, type RosterWrite } from "@/lib/db/schema";
import { TAKE_IN_KEY } from "@/lib/parents/take-in-setting";
import type { AppFamilyId } from "@/lib/families/ids";
import { AccessDenied } from "@/lib/guards";
import { factorCounts, setLevel } from "@/lib/parents/switches";
import { writeAudit } from "@/lib/audit/log";
import { loadAccountingLinks } from "@/plugins/quickbooks/links/mapping";
import { SEND_CHANGED, TAKE_CHANGED } from "@/plugins/quickbooks/writes/writes";
import { runWriteQueue } from "@/plugins/quickbooks/writes/queue";
import { refreshRoster } from "@/plugins/quickbooks/books/refresh";
import { saveShape } from "@/plugins/quickbooks/books/shape";
import { linkDetailsAction, sendContactAction, takeContactAction, takeContactEmailAction } from "@/app/staff/(app)/links/actions";
import AccountingLinksPage from "@/app/staff/(app)/links/page";
import { resetDb, seedStaff, seedWorkingMail } from "../helpers/db";
import { startQboStub, type QboStub } from "../helpers/qbo-stub";
import { inQuickBooks, setFamilyDetails, setPersonDetails, takeInDone } from "../helpers/contact";
import { auditsOf, connectRoster, seedAnaRivera, staffWith, WORKER } from "../helpers/roster-writes";
import { recordOfCustomer } from "../helpers/app-records";
import { SIGNINS_ON, seedParentSettings } from "../helpers/roster-cache";

/**
 * Contact differences on Accounting links (issue #191; conformance L.20; src/plugins/quickbooks/links/contacts.ts and
 * contact-writes.ts): a linked family whose email, phone or mailing address differs from its records in the books is
 * Linked, with differences, with no value on the list; Show details shows both, and Send the app's to QuickBooks and Take
 * QuickBooks' into the app settle each. Over the FZN-shaped stub company, where Ana Rivera's own Parent customer is 11,
 * under the Rivera Family, 10, holding " Ana@Example.com " and the phone 555-0101.
 */
vi.setConfig({ testTimeout: 30_000 });

let stub: QboStub;
beforeAll(async () => { stub = await startQboStub(); stubBase.url = stub.base; });
afterAll(() => stub.close());

const MIN = 60_000;
const wake = () => runWriteQueue(new Date(Date.now() + 2 * MIN));
const readAgain = async () => { const r = await refreshRoster(WORKER); if (!r.ok) throw new Error(JSON.stringify(r)); };
const items = () => db.select().from(writeQueue).orderBy(asc(writeQueue.createdAt));
const person = async (id: string) => (await db.select().from(parent).where(eq(parent.id, id)))[0]!;

let settler: Awaited<ReturnType<typeof staffWith>>;
let rivera: AppFamilyId;
let seeded: Awaited<ReturnType<typeof seedAnaRivera>>;
beforeEach(async () => {
  await resetDb(); stub.reset(); mail.outbox.length = 0;
  await connectRoster(stub);
  // The take-in has run after a read under this shape: the portal's phones and addresses are compared, and sent on.
  await takeInDone();
  await seedWorkingMail();
  await seedParentSettings(SIGNINS_ON);
  settler = await staffWith("settler@club.org", ["Roster.Read", "Accounting.Link.ReadWrite", "Parents.ReadWrite", "Roster.Family.ReadWrite"]);
  seeded = await seedAnaRivera({ status: "active" });
  rivera = await recordOfCustomer("10", "family");
  stub.calls.length = 0;
  asStaff(settler);
});

const rowOf = async () => (await loadAccountingLinks()).rows.find((r) => r.familyId === rivera)!;
async function details() {
  const r = await linkDetailsAction(String(rivera));
  if (!r.ok) throw new Error(r.errors.join(" "));
  return r.details;
}
const contactOf = async (field: "email" | "phone" | "address") => (await details()).contacts.find((c) => c.field === field)!;

describe("the list", () => {
  it("makes a linked family whose phone differs Linked, with differences, counted, with no value in the page and no audit row", async () => {
    await setPersonDetails(seeded.ana.id, { phone: "512-555-0199", line1: "1 Main St", city: "Springfield" }, 1);
    const row = await rowOf();
    expect(row.status.key).toBe("with_differences");
    expect(row.differences.filter((d) => d.kind === "contact")).toEqual([
      { kind: "contact", field: "phone", guardianId: seeded.row.id, who: "Ana Rivera" }, { kind: "contact", field: "address", guardianId: seeded.row.id, who: "Ana Rivera" }]);
    expect(row.sends).toEqual([]);
    expect(row.takes).toEqual([]);
    const html = (await renderPage(AccountingLinksPage, { searchParams: { review: String(rivera) } })).replaceAll("<!-- -->", "");
    for (const value of ["512-555-0199", "555-0101", "1 Main St", "Springfield"]) expect(html, value).not.toContain(value);
    expect(html).toContain("Ana Rivera&#x27;s phone differs.");
    expect(await renderPage(AccountingLinksPage, { searchParams: { status: "with_differences" } })).toContain("Rivera Family");
    expect(await auditsOf("accounting.link.details.read")).toEqual([]);
  });

  it("compares no phone or address until the take-in has run, and no email the books' field holds", async () => {
    await setPersonDetails(seeded.ana.id, { phone: "512-555-0199" }, 1);
    await db.delete(setting).where(eq(setting.key, TAKE_IN_KEY));
    expect((await rowOf()).differences.filter((d) => d.kind === "contact")).toEqual([]);
  });

  it("is passed over by Send the app's for all", async () => {
    await setPersonDetails(seeded.ana.id, { phone: "512-555-0199" }, 1);
    const view = await loadAccountingLinks({ mayChange: true });
    expect(view.sendAll({ status: null, q: "" })).toMatchObject({ count: 0, stamp: null });
  });
});

describe("Show details", () => {
  it("shows the mailing address on both sides and the presses beside each difference, audited before it answers", async () => {
    await setPersonDetails(seeded.ana.id, { phone: "512-555-0199", line1: "1 Main St", city: "Springfield" }, 1);
    const d = await details();
    expect(d.portal.whose).toBe("person");
    expect(d.portal.guardians[0]).toMatchObject({ id: seeded.row.id, phone: "512-555-0199", phoneMark: "differs", address: "1 Main St, Springfield", addressMark: "differs", emailMark: "matched" });
    expect(d.books).toMatchObject({ address: null, addressMark: null });
    expect(d.contacts).toEqual([
      { guardianId: seeded.row.id, field: "phone", who: "Ana Rivera", books: "555-0101", send: { stamp: expect.any(String) }, take: { stamp: expect.any(String), mode: "plain" } },
      { guardianId: seeded.row.id, field: "address", who: "Ana Rivera", books: "", send: { stamp: expect.any(String) }, take: null },
    ]);
    expect(await auditsOf("accounting.link.details.read")).toHaveLength(1);
  });

  it("draws no press for someone who may only link", async () => {
    await setPersonDetails(seeded.ana.id, { phone: "512-555-0199" }, 1);
    asStaff(await staffWith("linker@club.org", ["Roster.Read", "Accounting.Link.ReadWrite"]));
    const c = await contactOf("phone");
    expect(c).toMatchObject({ send: null, take: null });
  });
});

describe("Send the app's to QuickBooks", () => {
  it("queues the phone for Ana's own Parent customer alone, audited, and the worker sends it", async () => {
    await setPersonDetails(seeded.ana.id, { phone: "512-555-0199" }, 1);
    const c = await contactOf("phone");
    expect(await sendContactAction(String(rivera), seeded.row.id, "phone", c.send!.stamp)).toMatchObject({ ok: true });
    const [item] = await items();
    expect(item).toMatchObject({ state: "waiting", targetQboId: "11", familyId: rivera });
    expect(item!.request).toMatchObject({ op: "contact", qboId: "11", change: { phone: "512-555-0199" }, was: { phone: "555-0101" }, guardianId: seeded.row.id });
    const [audit] = await auditsOf("accounting.link.contact.send");
    expect(audit).toMatchObject({ actorId: settler.id, targetType: "family", targetId: String(rivera), permission: "Accounting.Link.ReadWrite" });
    expect(audit!.after).toMatchObject({ field: "phone", guardianId: seeded.row.id, customerId: "11", queueIds: [item!.id] });
    await wake();
    expect(inQuickBooks(stub, "11")).toMatchObject({ PrimaryPhone: { FreeFormNumber: "512-555-0199" } });
    expect((await items())[0]!.state).toBe("done");
  });

  it("queues Ana's sign-in email over the address her own record holds, and the worker sends it", async () => {
    Object.assign(inQuickBooks(stub, "11"), { PrimaryEmailAddr: { Address: "ana.old@example.com" } });
    await readAgain();
    const c = await contactOf("email");
    expect(c).toMatchObject({ books: "ana.old@example.com" });
    expect(await sendContactAction(String(rivera), seeded.row.id, "email", c.send!.stamp)).toMatchObject({ ok: true });
    expect((await items())[0]!.request).toMatchObject({ op: "email", qboId: "11", from: "ana.old@example.com", to: "ana@example.com", add: true } satisfies Partial<RosterWrite>);
    await wake();
    expect(inQuickBooks(stub, "11")).toMatchObject({ PrimaryEmailAddr: { Address: "ana@example.com" } });
  });

  it("adds Ana's sign-in email where her own record holds none", async () => {
    delete inQuickBooks(stub, "11").PrimaryEmailAddr;
    await readAgain();
    const c = await contactOf("email");
    expect(await sendContactAction(String(rivera), seeded.row.id, "email", c.send!.stamp)).toMatchObject({ ok: true });
    await wake();
    expect(inQuickBooks(stub, "11")).toMatchObject({ PrimaryEmailAddr: { Address: "ana@example.com" } });
  });
});

describe("a change already on the queue", () => {
  it("leaves Send out, and refuses it, while a change of that record waits, with the staff member's name on the one queued", async () => {
    await setPersonDetails(seeded.ana.id, { phone: "512-555-0199" }, 1);
    const c = await contactOf("phone");
    expect(await sendContactAction(String(rivera), seeded.row.id, "phone", c.send!.stamp)).toMatchObject({ ok: true });
    expect((await items())[0]).toMatchObject({ askedBy: settler.id });
    // Still a difference until it is sent, but settled on Reconciliation: no Send beside it, and a second press refused.
    expect((await contactOf("phone")).send).toBeNull();
    expect(await sendContactAction(String(rivera), seeded.row.id, "phone", c.send!.stamp)).toEqual({ ok: false, errors: [SEND_CHANGED] });
    expect(await items()).toHaveLength(1);
    expect(await auditsOf("accounting.link.contact.send")).toHaveLength(1);
  });
});

describe("books with no parent type", () => {
  beforeEach(async () => {
    await saveShape({ kind: "layered", familyTypeId: "1", studentTypeId: "3", parentTypeId: null }, { actor: WORKER.actor, ip: null });
    await readAgain();
    await takeInDone();
    rivera = await recordOfCustomer("10", "family");
  });

  it("adds a guardian's sign-in email to the end of the family's field, and offers no Take of it", async () => {
    Object.assign(inQuickBooks(stub, "10"), { PrimaryEmailAddr: { Address: "other@example.com" } });
    await readAgain();
    const c = await contactOf("email");
    expect(c).toMatchObject({ guardianId: seeded.row.id, books: "other@example.com", take: null });
    expect(await sendContactAction(String(rivera), seeded.row.id, "email", c.send!.stamp)).toMatchObject({ ok: true });
    expect((await items())[0]!.request).toMatchObject({ op: "email", qboId: "10", add: true });
    await wake();
    const held = String((inQuickBooks(stub, "10").PrimaryEmailAddr as { Address: string }).Address);
    expect(held.startsWith("other@example.com")).toBe(true);
    expect(held).toContain("ana@example.com");
  });

  it("sends and takes the family's own phone", async () => {
    Object.assign(inQuickBooks(stub, "10"), { PrimaryPhone: { FreeFormNumber: "555-0110" } });
    await readAgain();
    await setFamilyDetails(rivera, { phone: "512-555-0177" }, 1);
    const c = await contactOf("phone");
    expect(c).toMatchObject({ guardianId: null, books: "555-0110" });
    expect(await sendContactAction(String(rivera), "", "phone", c.send!.stamp)).toMatchObject({ ok: true });
    expect((await items())[0]!.request).toMatchObject({ op: "contact", qboId: "10", change: { phone: "512-555-0177" } });
    // Take is still offered beside a waiting send, and its save takes that send's place.
    expect(await takeContactAction(String(rivera), "", "phone", (await contactOf("phone")).take!.stamp)).toMatchObject({ ok: true });
    expect((await rowOf()).differences.filter((d) => d.kind === "contact" && d.field === "phone")).toEqual([]);
  });
});

describe("Take QuickBooks' into the app", () => {
  it("saves the books' phone into Ana's own details, audited, and mails no one", async () => {
    await setPersonDetails(seeded.ana.id, { phone: "512-555-0199" }, 1);
    const c = await contactOf("phone");
    expect(await takeContactAction(String(rivera), seeded.row.id, "phone", c.take!.stamp)).toMatchObject({ ok: true });
    expect((await person(seeded.ana.id)).phone).toBe("555-0101");
    const [save] = await auditsOf("parent.details.save");
    expect(save).toMatchObject({ actorId: settler.id, targetType: "parent", targetId: seeded.ana.id, permission: "Parents.ReadWrite" });
    expect(mail.outbox).toEqual([]);
    expect((await rowOf()).differences.filter((d) => d.kind === "contact")).toEqual([]);
  });

  it("changes a sign-in email at once, by issue #192's change, for someone who never set up", async () => {
    Object.assign(inQuickBooks(stub, "11"), { PrimaryEmailAddr: { Address: "ana.new@example.com" } });
    await readAgain();
    const c = await contactOf("email");
    expect(c.take).toMatchObject({ mode: "at_once" });
    expect(await takeContactEmailAction(String(rivera), seeded.row.id, c.take!.stamp, "at_once", "", false))
      .toEqual({ ok: true, message: "Changed. Ana Rivera's sign-in email is now ana.new@example.com." });
    expect((await person(seeded.ana.id)).email).toBe("ana.new@example.com");
    expect(await auditsOf("parent.email.staff_change")).toHaveLength(1);
  });

  it("asks by link, with the call-back tick and a reason, for someone who has set up, and changes nothing until it is confirmed", async () => {
    await writeAudit({ actor: { door: "parent", id: seeded.ana.id, label: "ana@example.com" }, action: "signin", targetType: "parent", targetId: seeded.ana.id });
    Object.assign(inQuickBooks(stub, "11"), { PrimaryEmailAddr: { Address: "ana.new@example.com" } });
    await readAgain();
    const c = await contactOf("email");
    expect(c.take).toMatchObject({ mode: "by_link" });
    // No tick, no reason: refused in #192's words, and nothing asked.
    expect(await takeContactEmailAction(String(rivera), seeded.row.id, c.take!.stamp, "by_link", "", false))
      .toEqual({ ok: false, errors: ["Tick the box to say you called them back, and say why, in a few words. Only staff see it."] });
    // The way the page showed must be the way it goes now.
    expect(await takeContactEmailAction(String(rivera), seeded.row.id, c.take!.stamp, "at_once", "", false))
      .toEqual({ ok: false, errors: ["That didn't go through. Reload the page and try again."] });
    expect(await takeContactEmailAction(String(rivera), seeded.row.id, c.take!.stamp, "by_link", "Her mailbox moved; called back.", true))
      .toEqual({ ok: true, message: "Sent to ana.new@example.com. The link works for 24 hours." });
    expect((await person(seeded.ana.id)).email).toBe("ana@example.com");
    expect(await db.select().from(parentEmailChange)).toHaveLength(1);
    expect(mail.outbox.map((m) => m.to)).toEqual(["ana.new@example.com", "ana@example.com"]);
  });

  it("is an Admin's alone at Strict for someone who has set up", async () => {
    const admin = await seedStaff({ email: "ada@club.org", name: "Ada Admin", admin: true });
    await setLevel("strict", (await factorCounts()).neither, { actor: { door: "staff", id: admin.id, label: admin.email }, ip: null, permission: "Settings.Parents.ReadWrite" });
    await writeAudit({ actor: { door: "parent", id: seeded.ana.id, label: "ana@example.com" }, action: "signin", targetType: "parent", targetId: seeded.ana.id });
    Object.assign(inQuickBooks(stub, "11"), { PrimaryEmailAddr: { Address: "ana.new@example.com" } });
    await readAgain();
    const c = await contactOf("email");
    expect(await takeContactEmailAction(String(rivera), seeded.row.id, c.take!.stamp, "by_link", "Called back.", true))
      .toEqual({ ok: false, errors: ["Only an Admin can change this while the club is at Strict."] });
    expect((await person(seeded.ana.id)).email).toBe("ana@example.com");
  });

  it("offers no Take of an email whose field holds two addresses, and refuses one pressed anyway", async () => {
    Object.assign(inQuickBooks(stub, "11"), { PrimaryEmailAddr: { Address: "a@example.com; b@example.com" } });
    await readAgain();
    const c = await contactOf("email");
    expect(c.take).toBeNull();
    expect(await takeContactEmailAction(String(rivera), seeded.row.id, c.send!.stamp, "at_once", "", false)).toEqual({ ok: false, errors: [TAKE_CHANGED] });
    expect((await person(seeded.ana.id)).email).toBe("ana@example.com");
  });
});

describe("every press checks its family, guardian and stamp again", () => {
  it("refuses a stale stamp, another family's id, another guardian's id and a field it can't take, changing nothing", async () => {
    await setPersonDetails(seeded.ana.id, { phone: "512-555-0199" }, 1);
    const c = await contactOf("phone");
    const chen = await recordOfCustomer("20", "family");
    expect(await sendContactAction(String(chen), seeded.row.id, "phone", c.send!.stamp)).toEqual({ ok: false, errors: [SEND_CHANGED] });
    expect(await sendContactAction(String(rivera), crypto.randomUUID(), "phone", c.send!.stamp)).toEqual({ ok: false, errors: [SEND_CHANGED] });
    expect(await sendContactAction(String(rivera), seeded.row.id, "phone", c.take!.stamp)).toEqual({ ok: false, errors: [SEND_CHANGED] });
    expect(await takeContactAction(String(rivera), seeded.row.id, "phone", c.send!.stamp)).toEqual({ ok: false, errors: [TAKE_CHANGED] });
    // The portal's phone changed since Show details: both stamps are stale.
    await setPersonDetails(seeded.ana.id, { phone: "512-555-0123" }, 2);
    expect(await sendContactAction(String(rivera), seeded.row.id, "phone", c.send!.stamp)).toEqual({ ok: false, errors: [SEND_CHANGED] });
    expect(await takeContactAction(String(rivera), seeded.row.id, "phone", c.take!.stamp)).toEqual({ ok: false, errors: [TAKE_CHANGED] });
    expect((await takeContactAction(String(rivera), seeded.row.id, "email", c.take!.stamp)).ok).toBe(false);
    for (const bad of [["not-an-id", seeded.row.id, "phone"], [String(rivera), "x", "phone"], [String(rivera), seeded.row.id, "fax"]] as const) {
      expect((await sendContactAction(bad[0], bad[1], bad[2], c.send!.stamp)).ok).toBe(false);
    }
    expect(await items()).toEqual([]);
    expect((await person(seeded.ana.id)).phone).toBe("512-555-0123");
    expect(await auditsOf("accounting.link.contact.send")).toEqual([]);
  });

  it("is refused to staff without the permission that changes those details", async () => {
    await setPersonDetails(seeded.ana.id, { phone: "512-555-0199" }, 1);
    const c = await contactOf("phone");
    asStaff(await staffWith("linker@club.org", ["Roster.Read", "Accounting.Link.ReadWrite", "Roster.Family.ReadWrite"]));
    await expect(sendContactAction(String(rivera), seeded.row.id, "phone", c.send!.stamp)).rejects.toBeInstanceOf(AccessDenied);
    await expect(takeContactAction(String(rivera), seeded.row.id, "phone", c.take!.stamp)).rejects.toBeInstanceOf(AccessDenied);
    asStaff(await staffWith("half@club.org", ["Roster.Read", "Accounting.Link.ReadWrite", "Parents.ReadWrite"]));
    await expect(takeContactEmailAction(String(rivera), seeded.row.id, c.take!.stamp, "at_once", "", false)).rejects.toBeInstanceOf(AccessDenied);
    expect(await items()).toEqual([]);
    expect(await db.select().from(auditLog).where(eq(auditLog.action, "parent.details.save"))).toEqual([]);
  });
});
