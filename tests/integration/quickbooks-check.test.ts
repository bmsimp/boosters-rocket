import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import { asParent, asStaff, pageOutcome, renderPage } from "../helpers/signed-in";

// The check sends every request the portal makes: here to the stub, never to Intuit.
const stubBase = vi.hoisted(() => ({ url: "" }));
vi.mock("@/plugins/quickbooks/connection/endpoints", async (original) => {
  const m = await original<typeof import("@/plugins/quickbooks/connection/endpoints")>();
  return { ...m, qboEndpoints: () => ({ authorize: `${stubBase.url}/authorize`, token: `${stubBase.url}/token`, revoke: `${stubBase.url}/revoke`,
    api: { sandbox: stubBase.url, production: stubBase.url } }) };
});

import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { accountingLink, auditLog, guardian, qboCheckRecord, qboCheckRun, qboConnection, qboCustomer } from "@/lib/db/schema";
import { runCheckAction } from "@/app/staff/(app)/settings/quickbooks/check/actions";
import CheckRequestsPage from "@/app/staff/(app)/settings/quickbooks/check/page";
import QuickBooksSettingsPage from "@/app/staff/(app)/settings/quickbooks/page";
import { AccessDenied } from "@/lib/guards";
import { EXPECTATIONS, notRunWords } from "@/plugins/quickbooks/sandbox-check/expectations";
import { lastCheck, lastCheckWords } from "@/plugins/quickbooks/sandbox-check/view";
import { runSandboxCheck } from "@/plugins/quickbooks/sandbox-check/run";
import {
  checkCreateBillInvoice, checkCreateCustomer, checkCreateInvoice, checkCreateStoreInvoice, checkMove, checkRename, checkSetActive, checkUpdateContact, checkUpdateEmail, checkVoidInvoice, type CheckRun,
} from "@/plugins/quickbooks/sandbox-check/writes";
import { healthReport } from "@/lib/health/report";
import { refreshRoster } from "@/plugins/quickbooks/books/refresh";
import { beginSwitchConnect, completeConnect, disconnect } from "@/plugins/quickbooks/connection/connection";
import { resetDb, seedStaff } from "../helpers/db";
import { startQboStub, type QboStub } from "../helpers/qbo-stub";
import { REALM, staffWith, WORKER } from "../helpers/roster-writes";
import { holdTheRosterLock } from "../helpers/reconcile";
import { checkCompany, lastRun, readInvoice, recordsOf } from "../helpers/sandbox-check";
import { seedSignedInParent } from "../helpers/parent";

let stub: QboStub;
beforeAll(async () => { stub = await startQboStub(); stubBase.url = stub.base; });
afterAll(() => stub.close());

let admin: Awaited<ReturnType<typeof seedStaff>>;
beforeEach(async () => {
  await resetDb(); stub.reset();
  admin = await seedStaff({ email: "admin@club.org", name: "Admin Person", admin: true });
});

const posts = () => stub.apiCalls().filter((c) => c.method === "POST");
const audits = async (action: string) => db.select().from(auditLog).where(eq(auditLog.action, action));
const run = (writes = true) => runSandboxCheck({ staffUserId: admin.id, label: admin.email, ip: "203.0.113.9", writes });
/** The ids of the customers the stub holds that the check made: every one named "Boosters Rocket check". */
const checkCustomers = () => stub.customers.filter((c) => String(c.DisplayName).startsWith("Boosters Rocket check"));
const WRITE_KEYS = EXPECTATIONS.filter((x) => x.group === "writes").map((x) => x.key);
/** The three invoices of a code, shipping and a bill, by the names the page lists them under. */
const THREE = ["A discount code on a store order's invoice", "Making a shipped store order's invoice", "Making a bill's invoice"];
const READ_KEYS = EXPECTATIONS.filter((x) => x.group === "reads").map((x) => x.key);

describe("the check of the portal's requests against an Intuit sandbox company (roadmap step 7)", () => {
  it("finds every request answering as the portal expects, and leaves every record it made inactive", async () => {
    await checkCompany(stub);
    const answer = await run();
    expect(answer).toMatchObject({ ok: true, outcome: "passed" });
    const { run: r, byKey } = await lastRun();
    expect(r.results.map((x) => x.key)).toEqual(EXPECTATIONS.map((x) => x.key));
    const odd = r.results.filter((x) => x.outcome !== "as_expected" && x.outcome !== "learned");
    expect(odd).toEqual([]);
    expect(byKey.invoices_list_form!.learned).toMatchObject({ form: "list" });
    expect(byKey.pay_links!.learned).toMatchObject({ hosts: ["connect.intuit.com"], unsafe: 0 });
    expect(byKey.empty_answer!.learned).toMatchObject({ shape: "empty", accepted: true });
    // As the sandbox answered on 2026-11-17, and what the portal now relies on.
    expect(byKey.inactive_with_balance).toMatchObject({ outcome: "as_expected", learned: { code: "fault_6220" } });
    expect(byKey.family_inactive_while_under).toMatchObject({ outcome: "as_expected", learned: { code: "fault_800" } });
    expect(byKey.family_inactive_after).toMatchObject({ outcome: "as_expected", learned: { code: "accepted", familyVersionRose: false } });
    // The Pay link probe: made as a buy-out invoice is made, no link; with a bill-to email address, a link; nothing emailed.
    expect(byKey.pay_link_probe).toMatchObject({ outcome: "learned", learned: { found: true, plainLinked: false, emailLinked: true, emailStatus: "NotSet" } });
    expect(byKey.pay_links).toMatchObject({ outcome: "learned", learned: { ownLinked: false } });
    const invoicePosts = posts().filter((p) => p.path.endsWith("/invoice") && p.query.get("operation") === null).map((p) => JSON.parse(p.body) as Record<string, unknown>);
    // The third is the store order's invoice (slice P3): two lines, the check's own address as its bill-to.
    const own = { Address: expect.stringMatching(/^check-parent-[a-z0-9-]+@example\.com$/) };
    // The last two are the check of a repeated request ID: one invoice create sent twice, exactly as it was.
    expect(invoicePosts.map((b) => b.BillEmail ?? null)).toEqual([null, own, own, own, own, own, null, null]);
    expect(invoicePosts[7]).toEqual(invoicePosts[6]);
    // The fifth is a shipped order's (slice H4 of the shipping spec): shipping last, and the check's made-up address.
    expect((invoicePosts[4]!.Line as { Description: string }[]).at(-1)!.Description).toBe("Shipping");
    expect(invoicePosts.map((b) => b.ShipAddr !== undefined)).toEqual([false, false, false, false, true, false, false, false]);
    expect(byKey.store_invoice_shipped).toMatchObject({ outcome: "as_expected", learned: { wrong: [], found: true, lines: 2, linked: true, beforeTax: 300, tax: 0 } });
    // The sixth is a bill's (the billing spec, slice B2): due 45 days after the day it is dated, no card payment.
    const bill = invoicePosts[5]!;
    expect((Date.parse(String(bill.DueDate)) - Date.parse(String(bill.TxnDate))) / 86_400_000).toBe(45);
    expect(bill).toMatchObject({ AllowOnlineACHPayment: true, AllowOnlineCreditCardPayment: false, PrivateNote: expect.stringMatching(/^Boosters Rocket bill [0-9a-f-]{36}$/) });
    expect(byKey.bill_invoice_create).toMatchObject({ outcome: "as_expected", learned: { wrong: [], found: true, linked: true, emailStatus: "NotSet" } });
    expect((invoicePosts[2]!.Line as unknown[]).length).toBe(2);
    expect(byKey.store_invoice_create).toMatchObject({ outcome: "as_expected", learned: { wrong: [], found: true, linked: true, emailStatus: "NotSet" } });
    // The fourth is the same with a discount code's line, last (issue #467): QuickBooks takes it off, and it is voided with the rest.
    expect((invoicePosts[3]!.Line as { DetailType: string }[]).map((l) => l.DetailType)).toEqual(["SalesItemLineDetail", "SalesItemLineDetail", "DiscountLineDetail"]);
    expect(byKey.store_invoice_discount).toMatchObject({ outcome: "as_expected", learned: { allowed: "yes", code: "accepted", found: true, line: true, total: "right", taxed: false, linked: true, emailStatus: "NotSet" } });
    expect(invoicePosts.every((b) => b.EmailStatus === "NotSet")).toBe(true);
    expect(r).toMatchObject({ environment: "sandbox", writes: true, realmId: REALM, outcome: "passed", stopCode: null });
    // Two families, a student and a parent, all named for the check, and six invoices (the buy-out, the Pay link probe, the store order, one with a discount, one shipped and the bill): every one closed.
    // The name already in use made nothing: its row is closed with no id. So did the parent of the same name under the
    // second family, which this stub (as QuickBooks is understood to) refuses as a name in use (stage 3's slice 9h).
    const all = await recordsOf(r.id), made = all.filter((m) => m.qboId !== null);
    expect(all.filter((m) => m.qboId === null).map((m) => [m.kind, m.lastCode, m.closedAt !== null]).sort()).toEqual([["family", "fault_6240", true], ["parent", "fault_6240", true]]);
    expect(byKey.duplicate_name_other_parent).toMatchObject({ outcome: "learned", learned: { code: "fault_6240" } });
    // This stub, as QuickBooks may, makes a second invoice for the repeat: the check voids both (repeat_request_id).
    expect(made.map((m) => m.kind).sort()).toEqual(["family", "family", "invoice", "invoice", "invoice", "invoice", "invoice", "invoice", "invoice", "invoice", "parent", "student"]);
    expect(byKey.repeat_request_id).toMatchObject({ outcome: "learned", code: null, learned: { second: "accepted", sameRecord: false, made: 2 } });
    expect(made.every((m) => m.closedAt !== null)).toBe(true);
    expect(checkCustomers()).toHaveLength(4);
    expect(checkCustomers().every((c) => c.Active === false)).toBe(true);
    expect(checkCustomers().every((c) => String(c.DisplayName).includes(r.tag))).toBe(true);
    for (const m of made.filter((x) => x.kind === "invoice")) expect(stub.invoices.find((i) => i.Id === m.qboId)).toMatchObject({ TotalAmt: 0, Balance: 0 });
    // Every write went to a record the check made, or made one.
    const mine = new Set(made.map((m) => m.qboId));
    for (const p of posts()) {
      const body = JSON.parse(p.body) as { Id?: string; CustomerRef?: { value: string }; ParentRef?: { value: string } };
      if (body.Id !== undefined) expect(mine.has(body.Id), p.body).toBe(true);
      if (body.CustomerRef) expect(mine.has(body.CustomerRef.value)).toBe(true);
      if (body.ParentRef) expect(mine.has(body.ParentRef.value)).toBe(true);
    }
    // The real customers are as they were.
    expect(stub.customers.filter((c) => !checkCustomers().includes(c)).every((c) => c.SyncToken === "0")).toBe(true);
    // Audited when it starts and ends, with counts.
    expect(await audits("quickbooks.check.start")).toHaveLength(1);
    const [end] = await audits("quickbooks.check.end");
    expect(end!.after).toMatchObject({ outcome: "passed", notAsExpected: 0, made: 12, open: 0 });
  });

  it("shows a discount code's invoice, a shipped order's and a bill's as rows of their own, each answered in a sandbox", async () => {
    await checkCompany(stub);
    await run();
    const { byKey } = await lastRun();
    asStaff(admin);
    const html = await renderPage(CheckRequestsPage);
    for (const title of THREE) {
      expect(html).toContain(title.replaceAll("'", "&#x27;"));
      expect(byKey[EXPECTATIONS.find((x) => x.title === title)!.key]!.outcome, title).toBe("as_expected");
    }
  });

  it("sends every write with a request ID, the same one only for the repeat of one request, and learns what QuickBooks does with it", async () => {
    await checkCompany(stub);
    // This stub answers a repeated ID with its first answer, as QuickBooks may (not known of it: the check says).
    stub.quirks.replayRequestIds = true;
    expect(await run()).toMatchObject({ ok: true, outcome: "passed" });
    const { run: r, byKey } = await lastRun();
    const ids = posts().map((p) => p.query.get("requestid"));
    expect(ids.every((id) => id !== null && /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id))).toBe(true);
    // One ID twice, for the one request sent twice; every other write its own.
    const twice = ids.filter((id, i) => ids.indexOf(id) !== i);
    expect(twice).toHaveLength(1);
    const repeated = posts().filter((p) => p.query.get("requestid") === twice[0]);
    expect(repeated.map((p) => p.path)).toEqual([`/v3/company/${REALM}/invoice`, `/v3/company/${REALM}/invoice`]);
    expect(repeated[1]!.body).toBe(repeated[0]!.body);
    expect(byKey.repeat_request_id).toMatchObject({ outcome: "learned", learned: { second: "accepted", sameRecord: true, made: 1 } });
    expect(EXPECTATIONS.find((x) => x.key === "repeat_request_id")!.learned(byKey.repeat_request_id!.learned)).toContain("it remembers a request by its ID");
    // The second answer named the first invoice: its row is closed with no id, and that invoice is voided once.
    const rows = (await recordsOf(r.id)).filter((m) => m.kind === "invoice");
    expect(rows.filter((m) => m.qboId === null).map((m) => m.lastCode)).toEqual(["same_record"]);
    expect(rows.filter((m) => m.qboId !== null)).toHaveLength(7);
    expect(rows.every((m) => m.closedAt !== null)).toBe(true);
  });

  it("voids a second invoice of the repeat whose answer was lost, giving its open row the invoice's id first, then stops as for any lost answer", async () => {
    await checkCompany(stub);
    // The eighth invoice create is the repeat's second: QuickBooks makes it and its answer is lost.
    let creates = 0;
    stub.onApiRequest = (c) => {
      const create = c.method === "POST" && c.path.endsWith("/invoice") && c.query.get("operation") === null;
      if (create) creates++;
      stub.loseInvoiceAnswer = create && creates === 8;
    };
    expect(await run()).toMatchObject({ ok: true, outcome: "stopped" });
    stub.onApiRequest = null;
    const { run: r, byKey } = await lastRun();
    expect(r).toMatchObject({ outcome: "stopped", stopCode: "unreachable" });
    expect(byKey.repeat_request_id).toMatchObject({ outcome: "not_run", code: "stopped" });
    // Both of the repeat's invoices were made, and both are voided and closed, the second by the id read back.
    const rows = (await recordsOf(r.id)).filter((m) => m.kind === "invoice");
    expect(rows).toHaveLength(8);
    expect(rows.every((m) => m.qboId !== null && m.closedAt !== null)).toBe(true);
    for (const m of rows) expect(stub.invoices.find((i) => i.Id === m.qboId)).toMatchObject({ TotalAmt: 0, Balance: 0 });
  });

  it("shows a step a run was made before as not part of that run, never as stopped (stage 3's slice 9h)", async () => {
    await checkCompany(stub);
    expect(await run()).toMatchObject({ ok: true, outcome: "passed" });
    // A run stored before the check learned the step holds no result for it.
    const { run: r } = await lastRun();
    await db.update(qboCheckRun).set({ results: r.results.filter((x) => x.key !== "duplicate_name_other_parent") }).where(eq(qboCheckRun.id, r.id));
    asStaff(admin);
    const html = await renderPage(CheckRequestsPage);
    expect(html).toContain("Not part of this run: the check learned this request after it ran.");
    expect(html).not.toContain("the check stopped before it got here");
  });

  it("keeps no QuickBooks text but its own names: no family's name, amount or address", async () => {
    await checkCompany(stub);
    stub.customers = stub.customers.map((c) => ({ ...c, Balance: 123.45 }));
    await run();
    const { run: r } = await lastRun();
    const kept = JSON.stringify(r.results);
    for (const c of stub.customers.filter((x) => !checkCustomers().includes(x))) expect(kept).not.toContain(String(c.DisplayName));
    expect(kept).not.toMatch(/123\.45|12345|Ana@|example\.com|scs-v1|Check Street|555-/i);
  });

  it("never makes its records portal families: a roster refresh afterwards gives them no sign-in and lists them as inactive", async () => {
    await checkCompany(stub);
    await run();
    const r = await refreshRoster(WORKER);
    expect(r.ok).toBe(true);
    const ids = checkCustomers().map((c) => String(c.Id));
    const cached = await db.select().from(qboCustomer);
    const theirs = cached.filter((c) => ids.includes(c.qboId));
    expect(theirs).toHaveLength(4);
    expect(theirs.every((c) => !c.active && c.displayName.startsWith("Boosters Rocket check"))).toBe(true);
    // No guardian row is linked to one, or in a family record linked to one.
    const theirLinks = (await db.select().from(accountingLink)).filter((l) => ids.includes(l.customerId));
    expect(theirLinks.filter((l) => l.guardianId !== null)).toEqual([]);
    const theirFamilies = theirLinks.flatMap((l) => (l.familyId === null ? [] : [String(l.familyId)]));
    expect((await db.select().from(guardian)).filter((g) => g.familyId !== null && theirFamilies.includes(String(g.familyId)))).toEqual([]);
  });

  it("checks pass links, empty answers and the list form without a write when the writes are off", async () => {
    await checkCompany(stub);
    await run(false);
    const { byKey } = await lastRun();
    for (const k of READ_KEYS) expect(byKey[k]!.outcome, k).not.toBe("not_as_expected");
    for (const k of WRITE_KEYS) expect(byKey[k]!.outcome, k).toBe("not_run");
    expect(posts()).toEqual([]);
  });
});

/** One way QuickBooks might answer otherwise, and the requests that must then read "not as expected". */
type Case = { name: string; set: (stub: QboStub) => void; fails: string[] };
const CASES: Case[] = [
  { name: "the customer types aren't a list", set: (s) => { s.oddRosterAnswer = { types: { QueryResponse: { CustomerType: {} } } }; }, fails: ["customer_types"] },
  { name: "the customers aren't a list", set: (s) => { s.oddRosterAnswer = { customers: { QueryResponse: { Customer: {} } } }; }, fails: ["customers"] },
  { name: "the item query answers a Fault", set: (s) => { s.oddItemAnswer = { body: { Fault: { Error: [{ code: "4000" }] } } }; }, fails: ["items"] },
  { name: "the list form answers other customers' invoices", set: (s) => { s.oddInvoiceAnswer = { body: { QueryResponse: { Invoice: [readInvoice("950", "30")] } }, inFormOnly: true }; }, fails: ["invoices_list_form"] },
  // With every invoice query answered oddly the check can't find its own invoices to void them, so the student still
  // owes and QuickBooks refuses to make it inactive (6220), and its family after it (800): the check rightly says its
  // records aren't all inactive.
  { name: "the one-customer form answers other customers' invoices", set: (s) => { s.oddInvoiceAnswer = { body: { QueryResponse: { Invoice: [readInvoice("950", "30")] } } }; }, fails: ["invoices_one_form", "all_inactive"] },
  { name: "an empty answer has another shape", set: (s) => { s.oddInvoiceAnswer = { body: { QueryResponse: { Invoice: {} } } }; }, fails: ["empty_answer", "all_inactive"] },
  { name: "an invoice has no due date", set: (s) => { s.invoices.push(readInvoice("903", "10", { DueDate: undefined })); }, fails: ["invoice_fields"] },
  { name: "an invoice line names a product that isn't on the list", set: (s) => { s.invoices.push(readInvoice("903", "10", { Line: [{ DetailType: "SalesItemLineDetail", Amount: 5, SalesItemLineDetail: { ItemRef: { value: "99" } } }] })); }, fails: ["invoice_items"] },
  { name: "a bill's due date gives way to the customer's terms", set: (s) => { s.quirks.keepDueDate = false; }, fails: ["bill_invoice_create"] },
  { name: "pay links are on another host", set: (s) => { s.invoices.push(readInvoice("903", "10", { InvoiceLink: "https://pay.example.net/t/903" })); }, fails: ["pay_links"] },
  { name: "no balance comes with a customer", set: (s) => { s.quirks.balances = false; }, fails: ["balance_with_jobs", "own_balance"] },
  { name: "a create leaves out the customer type", set: (s) => { s.quirks.createDrops = ["CustomerTypeRef"]; }, fails: ["create_family"] },
  { name: "a student isn't billed with its family", set: (s) => { s.quirks.createDrops = ["BillWithParent"]; }, fails: ["create_student"] },
  { name: "a parent's email isn't kept on a create", set: (s) => { s.quirks.createDrops = ["PrimaryEmailAddr"]; }, fails: ["create_parent"] },
  { name: "a name in use gives another code", set: (s) => { s.quirks.duplicateCode = "6000"; }, fails: ["duplicate_name"] },
  { name: "a phone change changes another field", set: (s) => { s.onApiRequest = changeAlongside(s, "555-0100"); }, fails: ["contact_phone"] },
  { name: "an address change changes another field", set: (s) => { s.onApiRequest = changeAlongside(s, "1 Check Street"); }, fails: ["contact_address"] },
  { name: "an email change changes a customer under the family", set: (s) => { s.onApiRequest = changeAlongside(s, "check-family-", true); }, fails: ["email_update"] },
  { name: "a rename changes another field", set: (s) => { s.onApiRequest = changeAlongside(s, "family A renamed"); }, fails: ["rename"] },
  { name: "a move changes another field", set: (s) => { s.onApiRequest = changeAlongside(s, "\"ParentRef\"", false, true); }, fails: ["move"] },
  { name: "an old version gives another code", set: (s) => { s.quirks.staleCode = "5000"; }, fails: ["contact_stale", "email_stale", "rename_stale", "void_stale"] },
  { name: "a phone of 30 characters is refused", set: (s) => { s.quirks.limits["PrimaryPhone.FreeFormNumber"] = 25; }, fails: ["phone_limit"] },
  { name: "a phone of 31 characters is taken", set: (s) => { delete s.quirks.limits["PrimaryPhone.FreeFormNumber"]; }, fails: ["phone_limit"] },
  { name: "a city of 100 characters is refused", set: (s) => { s.quirks.limits["BillAddr.City"] = 50; }, fails: ["address_limits"] },
  { name: "an empty value keeps what was there", set: (s) => { s.quirks.emptyKeeps = true; }, fails: ["clear_fields"] },
  { name: "an email field of two addresses keeps only the first", set: (s) => { s.quirks.emailFirstOnly = true; }, fails: ["email_several"] },
  { name: "an email field of 100 characters is refused", set: (s) => { s.quirks.limits["PrimaryEmailAddr.Address"] = 80; }, fails: ["email_length"] },
  { name: "an email field that isn't an address is taken", set: (s) => { s.quirks.checkEmail = false; }, fails: ["email_invalid"] },
  { name: "an invoice create is refused", set: (s) => { s.invoiceFault = "6000"; }, fails: ["invoice_create"] },
  { name: "a discount's line is ignored", set: (s) => { s.quirks.discountLine = "drops"; }, fails: ["store_invoice_discount"] },
  { name: "a discount is refused though the company allows them", set: (s) => { s.quirks.discountLine = "6000"; }, fails: ["store_invoice_discount"] },
  { name: "a discounted invoice comes to another total", set: (s) => { s.onApiRequest = (c) => { s.quirks.invoiceTotalCents = c.body.includes("DiscountLineDetail") ? 1 : null; }; }, fails: ["store_invoice_discount"] },
  { name: "the private note isn't kept", set: (s) => { s.quirks.keepPrivateNote = false; }, fails: ["invoice_note"] },
  { name: "the invoice is emailed", set: (s) => { s.quirks.invoiceEmailStatus = "EmailSent"; }, fails: ["invoice_no_email"] },
  { name: "a void is refused", set: (s) => { s.onApiRequest = (c) => { s.invoiceFault = c.query.get("operation") === "void" ? "6000" : null; }; }, fails: ["invoice_void", "all_inactive"] },
  { name: "a customer with an open balance is made inactive", set: (s) => { s.quirks.inactiveWithBalance = null; }, fails: ["inactive_with_balance"] },
  { name: "a family is made inactive while a customer under it is active", set: (s) => { s.quirks.inactiveWithActiveUnder = null; }, fails: ["family_inactive_while_under"] },
  { name: "the invoice with a bill-to email carries a link that isn't to QuickBooks' payment page", set: (s) => { s.quirks.invoiceLinkHost = "pay.example.net"; }, fails: ["pay_link_probe"] },
  { name: "a family can't be made inactive", set: (s) => { s.onApiRequest = (c) => { s.updateFault = /"Active":false/.test(c.body) && nameOf(s, c.body)?.endsWith("family B") ? "6000" : null; }; }, fails: ["all_inactive"] },
];

/** The name of the customer a write's body names by Id. */
const nameOf = (s: QboStub, body: string): string | undefined => {
  const id = (JSON.parse(body || "{}") as { Id?: unknown }).Id;
  return s.customers.find((c) => c.Id === id)?.DisplayName as string | undefined;
};
/**
 * As a write whose body holds `marker` arrives, someone changes another field of the record in QuickBooks: the record
 * then holds more than the write meant to change. `sub`: a customer under it changes instead. `student`: only on a write
 * to the check's student.
 */
function changeAlongside(s: QboStub, marker: string, sub = false, student = false) {
  return (c: { method: string; body: string }) => {
    if (c.method !== "POST" || !c.body.includes(marker)) return;
    const id = (JSON.parse(c.body) as { Id?: unknown }).Id;
    if (student && !nameOf(s, c.body)?.endsWith("student")) return;
    const target = sub ? s.customers.find((x) => (x.ParentRef as { value?: unknown } | undefined)?.value === id) : s.customers.find((x) => x.Id === id);
    if (target) target.GivenName = "Changed in QuickBooks";
  };
}

describe("a parent of the same name under another family (stage 3's slice 9h)", () => {
  it("is learned either way: refused as a name in use above, taken here, and then made inactive before family B", async () => {
    await checkCompany(stub);
    stub.quirks.namesUnderParent = true;
    expect(await run()).toMatchObject({ ok: true, outcome: "passed" });
    const { run: r, byKey } = await lastRun();
    expect(byKey.duplicate_name_other_parent).toMatchObject({ outcome: "learned", learned: { code: "accepted" } });
    const made = (await recordsOf(r.id)).filter((m) => m.qboId !== null);
    expect(made.filter((m) => m.kind === "parent")).toHaveLength(2);
    expect(made.every((m) => m.closedAt !== null)).toBe(true);
    // Two parents of one name, one under each check family, both inactive, and both families after them.
    const parents = checkCustomers().filter((c) => String(c.DisplayName).endsWith(" parent"));
    expect(parents).toHaveLength(2);
    expect(new Set(parents.map((c) => (c.ParentRef as { value: string }).value)).size).toBe(2);
    expect(checkCustomers().every((c) => c.Active === false)).toBe(true);
    // Every write went to a record the check made, or made one.
    const mine = new Set(made.map((m) => m.qboId));
    for (const p of posts()) {
      const body = JSON.parse(p.body) as { Id?: string; ParentRef?: { value: string } };
      if (body.Id !== undefined) expect(mine.has(body.Id), p.body).toBe(true);
      if (body.ParentRef) expect(mine.has(body.ParentRef.value)).toBe(true);
    }
  });
});

describe("each request read as not answering as the portal expects", () => {
  it.each(CASES)("$name", async ({ set, fails }) => {
    await checkCompany(stub);
    set(stub);
    const answer = await run();
    expect(answer).toMatchObject({ ok: true, outcome: "not_as_expected" });
    const { byKey } = await lastRun();
    const notAsExpected = Object.values(byKey).filter((x) => x.outcome === "not_as_expected").map((x) => x.key);
    for (const k of fails) expect(notAsExpected, k).toContain(k);
    // Nothing the check made is left active, but where closing it was what failed.
    if (!fails.includes("all_inactive")) expect(checkCustomers().filter((c) => c.Active !== false)).toEqual([]);
  });

  it.each([["refuses the line", "6000", "It answered the invoice with"], ["leaves the line out", "drops", "without the discount line, and the total before tax was the full price"]])(
    "notes, and doesn't fail, that a company that allows no discounts %s", async (_n, does, words) => {
      await checkCompany(stub);
      stub.preferences = { SalesFormsPrefs: { AllowDiscount: false } };
      stub.quirks.discountLine = does;
      expect(await run()).toMatchObject({ ok: true, outcome: "passed" });
      const { run: r, byKey } = await lastRun();
      expect(byKey.store_invoice_discount).toMatchObject({ outcome: "learned", learned: { allowed: "no" } });
      const said = EXPECTATIONS.find((x) => x.key === "store_invoice_discount")!.learned(byKey.store_invoice_discount!.learned);
      expect(said).toContain("QuickBooks isn't set to allow discounts.");
      expect(said).toContain(words);
      expect((await recordsOf(r.id)).every((m) => m.closedAt !== null)).toBe(true);
    });

  it("says what a refused list form means: the portal asks one customer at a time, which works", async () => {
    await checkCompany(stub);
    stub.refuseInQuery = true;
    expect(await run()).toMatchObject({ ok: true, outcome: "passed" });
    const { byKey } = await lastRun();
    expect(byKey.invoices_list_form).toMatchObject({ outcome: "as_expected", learned: { form: "one_at_a_time", refusal: "http_400" } });
  });

  it("notes, and doesn't fail, its own invoice without a Pay link, and no longer says the company may not take payments when others carry one", async () => {
    await checkCompany(stub);
    expect(await run()).toMatchObject({ ok: true, outcome: "passed" });
    const { byKey } = await lastRun();
    expect(byKey.pay_links).toMatchObject({ outcome: "learned", code: "no_link", learned: { ownLinked: false, withLink: 2 } });
    const words = EXPECTATIONS.find((x) => x.key === "pay_links")!.learned(byKey.pay_links!.learned);
    expect(words).not.toContain("may not");
    expect(words).toContain("so the company does take payments online");
    expect(EXPECTATIONS.find((x) => x.key === "pay_link_probe")!.learned(byKey.pay_link_probe!.learned)).toContain("only to an invoice with an email address");
  });

  it("says a company whose invoices carry no Pay link at all may not take payments online", async () => {
    await checkCompany(stub);
    stub.quirks.invoiceLinkHost = null;
    stub.invoices = stub.invoices.map((i) => Object.fromEntries(Object.entries(i).filter(([k]) => k !== "InvoiceLink")));
    expect(await run()).toMatchObject({ ok: true, outcome: "passed" });
    const { byKey } = await lastRun();
    expect(byKey.pay_link_probe).toMatchObject({ outcome: "learned", learned: { plainLinked: false, emailLinked: false } });
    expect(EXPECTATIONS.find((x) => x.key === "pay_links")!.learned(byKey.pay_links!.learned)).toContain("only when the company takes payments online");
  });

  it("finds it not as expected when QuickBooks takes a family with customers under it active, or a customer with a balance", async () => {
    await checkCompany(stub);
    stub.quirks.inactiveWithBalance = null;
    stub.inactiveTakesChildren = true;
    expect(await run()).toMatchObject({ ok: true, outcome: "not_as_expected" });
    const { byKey } = await lastRun();
    expect(byKey.inactive_with_balance).toMatchObject({ outcome: "not_as_expected", learned: { code: "accepted" } });
    expect(byKey.family_inactive_while_under).toMatchObject({ outcome: "not_as_expected", learned: { code: "accepted", childrenInactive: true } });
    expect(byKey.family_inactive_after).toMatchObject({ outcome: "not_run", code: "needs_earlier" });
    expect(checkCustomers().every((c) => c.Active === false)).toBe(true);
  });
});

describe("the writes are only for an Intuit sandbox company", () => {
  it("reads a production company and changes nothing, from the action too", async () => {
    await checkCompany(stub, { environment: "production" });
    asStaff(admin);
    const r = await runCheckAction();
    // Every read answered as expected, but none of the changes was tried: said as a pass, not as needing attention.
    expect(r).toMatchObject({ ok: true });
    expect(r).not.toHaveProperty("attention");
    expect(posts()).toEqual([]);
    const { run: last, byKey } = await lastRun();
    expect(last).toMatchObject({ environment: "production", writes: false });
    for (const k of WRITE_KEYS) expect(byKey[k], k).toMatchObject({ outcome: "not_run", code: "production" });
    expect(await recordsOf(last.id)).toEqual([]);
    const html = await renderPage(CheckRequestsPage);
    for (const title of THREE) {
      expect(byKey[EXPECTATIONS.find((x) => x.title === title)!.key], title).toMatchObject({ outcome: "not_run", code: "production" });
      expect(html).toContain(title.replaceAll("'", "&#x27;"));
    }
    expect(html).toContain("This is the club&#x27;s real books, so the check only reads.");
    expect(html).toContain("The club&#x27;s real books (reads only)");
  });

  it("sends no write even when the check is asked for them on a production company", async () => {
    await checkCompany(stub, { environment: "production" });
    await run(true);
    expect(posts()).toEqual([]);
  });

  it("refuses every write in the module that sends it, for a production company, with nothing sent", async () => {
    await checkCompany(stub);
    const [row] = await db.insert(qboCheckRun).values({ realmId: REALM, environment: "sandbox", writes: true, tag: "t", startedBy: admin.id }).returning();
    const r: CheckRun = { id: row!.id, realmId: REALM, actor: { door: "staff", id: admin.id, label: admin.email }, ip: null };
    const famRow = await made(r.id, "family", stub, "Boosters Rocket check t family A");
    const stuRow = await made(r.id, "student", stub, "Boosters Rocket check t student", famRow);
    await db.insert(qboCheckRecord).values({ runId: r.id, realmId: REALM, kind: "invoice", qboId: "5001", name: "m" });
    await db.update(qboConnection).set({ environment: "production" });
    const before = stub.customers.map((c) => JSON.stringify(c));
    for (const send of everyWrite(r, famRow, stuRow, "5001")) await expect(send()).rejects.toMatchObject({ code: "not_sandbox" });
    await expect(checkMove(r, stuRow, "0", famRow)).rejects.toMatchObject({ code: "not_sandbox" });
    await expect(checkCreateCustomer(r, { kind: "family", name: "Boosters Rocket check t family B", typeQboId: "1", familyQboId: null, email: null })).rejects.toMatchObject({ code: "not_sandbox" });
    // Nothing was listed as made, either.
    expect(await db.select().from(qboCheckRecord)).toHaveLength(3);
    expect(posts()).toEqual([]);
    expect(stub.customers.map((c) => JSON.stringify(c))).toEqual(before);
  });

  it("refuses every write naming a record the check did not make, or another run made, or of another kind", async () => {
    await checkCompany(stub);
    const [row] = await db.insert(qboCheckRun).values({ realmId: REALM, environment: "sandbox", writes: true, tag: "t", startedBy: admin.id }).returning();
    const [other] = await db.insert(qboCheckRun).values({ realmId: REALM, environment: "sandbox", writes: true, tag: "u", startedBy: admin.id }).returning();
    const r: CheckRun = { id: row!.id, realmId: REALM, actor: { door: "staff", id: admin.id, label: admin.email }, ip: null };
    const othersFamily = await made(other!.id, "family", stub, "Boosters Rocket check u family A");
    const mine = await made(r.id, "family", stub, "Boosters Rocket check t family A");
    // A real family and student of the company, another run's family, an id of another kind, and ids that aren't QuickBooks ids.
    for (const id of ["10", "12", othersFamily, "5001", "abc", "", "10 or 1=1"]) {
      for (const send of everyWrite(r, id, id, id)) await expect(send(), id).rejects.toMatchObject({ code: "not_mine" });
      await expect(checkMove(r, id, "0", mine)).rejects.toMatchObject({ code: "not_mine" });
      await expect(checkCreateCustomer(r, { kind: "student", name: "Boosters Rocket check t s", typeQboId: "3", familyQboId: id, email: null })).rejects.toMatchObject({ code: "not_mine" });
    }
    expect(posts()).toEqual([]);
    expect(await db.select().from(qboCheckRecord).where(eq(qboCheckRecord.kind, "student"))).toEqual([]);
  });

  it("stops when a different company is connected part way, and sends that company nothing", async () => {
    await checkCompany(stub);
    let changed = false;
    stub.onApiRequest = async (c) => {
      if (!changed && c.method === "POST") { changed = true; await db.update(qboConnection).set({ realmId: "9130000000000999" }); }
    };
    const answer = await run();
    expect(answer).toMatchObject({ ok: true, outcome: "stopped" });
    const { run: last } = await lastRun();
    expect(last.stopCode).toBe("other_company");
    // The first create was already on its way; nothing after it was sent.
    expect(posts()).toHaveLength(1);
    expect((await recordsOf(last.id)).filter((m) => m.closedAt === null)).toHaveLength(1);
  });
});

describe("a run cut off part way", () => {
  it("leaves its records listed, and the next run makes them inactive before it makes anything", async () => {
    await checkCompany(stub);
    // QuickBooks can't be reached once the student exists: the run stops, and can't close what it made.
    stub.onApiRequest = (c) => { if (checkCustomers().some((x) => String(x.DisplayName).endsWith("student")) && c.method === "POST") stub.dropApi = true; };
    expect(await run()).toMatchObject({ ok: true, outcome: "stopped" });
    const { run: first } = await lastRun();
    expect(first.stopCode).toBe("unreachable");
    const open = (await recordsOf(first.id)).filter((m) => m.closedAt === null);
    expect(open.map((m) => m.kind).sort()).toEqual(["family", "family", "student"]);
    asStaff(admin);
    const html = await renderPage(CheckRequestsPage);
    expect(html).toContain("Left from a check that didn&#x27;t finish");
    for (const m of open) expect(html).toContain(m.name);

    stub.onApiRequest = null; stub.dropApi = false;
    stub.calls.length = 0;
    expect(await run()).toMatchObject({ ok: true, outcome: "passed" });
    // The first writes of the second run make the first run's records inactive: student first, then the families.
    const firstPosts = posts().slice(0, 3).map((p) => JSON.parse(p.body) as { Id?: string; Active?: boolean });
    expect(firstPosts.map((b) => b.Active)).toEqual([false, false, false]);
    expect(firstPosts.map((b) => b.Id).sort()).toEqual(open.map((m) => m.qboId).sort());
    expect((await recordsOf(first.id)).every((m) => m.closedAt !== null)).toBe(true);
    expect(checkCustomers().every((c) => c.Active === false)).toBe(true);
  });

  it("marks a run the server stopped as cut off, and finds a create whose answer was lost by its name", async () => {
    await checkCompany(stub);
    const [cut] = await db.insert(qboCheckRun).values({ realmId: REALM, environment: "sandbox", writes: true, tag: "2026-11-01 dead", startedBy: admin.id }).returning();
    // The create reached QuickBooks, and the server stopped before its answer was recorded.
    stub.customers.push({ Id: "70", DisplayName: "Boosters Rocket check 2026-11-01 dead family A", Active: true, SyncToken: "0", CustomerTypeRef: { value: "1" } });
    await db.insert(qboCheckRecord).values({ runId: cut!.id, realmId: REALM, kind: "family", name: "Boosters Rocket check 2026-11-01 dead family A" });
    expect(await run()).toMatchObject({ ok: true, outcome: "passed" });
    const [after] = await db.select().from(qboCheckRun).where(eq(qboCheckRun.id, cut!.id));
    expect(after).toMatchObject({ outcome: "cut_off", stopCode: "cut_off" });
    expect(await audits("quickbooks.check.cut_off")).toHaveLength(1);
    expect(stub.customers.find((c) => c.Id === "70")!.Active).toBe(false);
    const [rec] = await recordsOf(cut!.id);
    expect(rec).toMatchObject({ qboId: "70" });
    expect(rec!.closedAt).not.toBeNull();
  });

  it("forgets the records it made when a different company is connected, and keeps the runs", { timeout: 30_000 }, async () => {
    await checkCompany(stub);
    await run();
    const { run: r } = await lastRun();
    expect((await recordsOf(r.id)).length).toBeGreaterThan(0);
    // A switch, through the switch page's ask and the connect (stage 4's slice M8), which runs the clear.
    const op = { actor: { door: "staff" as const, id: admin.id, label: admin.email }, ip: "203.0.113.9", permission: "Settings.QuickBooks.ReadWrite" };
    await disconnect(op);
    const asked = await beginSwitchConnect(admin.id, op);
    if (!asked.ok) throw new Error("not configured");
    stub.codes.add("code-switch");
    expect(await completeConnect({ code: "code-switch", state: new URL(asked.url).searchParams.get("state"), realmId: "9130000000000777", error: null }, { staffUserId: admin.id, ...op })).toEqual({ ok: true });
    expect(await audits("roster.cleared")).toHaveLength(1);
    expect(await db.select().from(qboCheckRecord)).toEqual([]);
    expect(await db.select().from(qboCheckRun)).toHaveLength(1);
    expect(await audits("quickbooks.check.records.cleared")).toHaveLength(1);
  });

  it("closes the name-in-use create whose answer was lost as making nothing, makes the rest inactive, and the next run passes", async () => {
    await checkCompany(stub);
    // The connection drops on the create that names family A a second time: the name the check already owns.
    let familyA = 0;
    stub.onApiRequest = (c) => {
      stub.dropApi = false;
      if (c.method === "POST" && /family A"/.test(c.body) && !/"Id"/.test(c.body) && ++familyA === 2) stub.dropApi = true;
    };
    expect(await run()).toMatchObject({ ok: true, outcome: "stopped" });
    const { run: first } = await lastRun();
    expect(first.stopCode).toBe("unreachable");
    const rows = await recordsOf(first.id);
    expect(rows.filter((m) => m.closedAt === null)).toEqual([]);
    expect(rows.filter((m) => m.qboId === null).map((m) => m.lastCode)).toEqual(["name_of_listed"]);
    expect(checkCustomers().filter((c) => c.Active !== false)).toEqual([]);
    stub.onApiRequest = null; stub.dropApi = false;
    expect(await run()).toMatchObject({ ok: true, outcome: "passed" });
  });

  it("closes an earlier run's lost create that no customer carries the name of: QuickBooks made nothing", async () => {
    await checkCompany(stub);
    const [cut] = await db.insert(qboCheckRun).values({ realmId: REALM, environment: "sandbox", writes: true, tag: "2026-11-01 lost", startedBy: admin.id }).returning();
    await db.insert(qboCheckRecord).values({ runId: cut!.id, realmId: REALM, kind: "family", name: "Boosters Rocket check 2026-11-01 lost family A" });
    expect(await run()).toMatchObject({ ok: true, outcome: "passed" });
    const [rec] = await recordsOf(cut!.id);
    expect(rec).toMatchObject({ qboId: null, lastCode: "not_made" });
    expect(rec!.closedAt).not.toBeNull();
  });

  it("runs one at a time", async () => {
    await checkCompany(stub);
    const [a, b] = await Promise.all([run(false), run(false)]);
    expect([a, b].filter((x) => !x.ok)).toEqual([{ ok: false, reason: "running" }]);
  });
});

describe("a run asked to try the changes that tried none is not a pass", () => {
  it("says some changes weren't tried while a roster refresh holds the lock, on the page, the settings view and Health", async () => {
    await checkCompany(stub);
    const lock = await holdTheRosterLock();
    try {
      expect(await run()).toMatchObject({ ok: true, outcome: "incomplete" });
    } finally { await lock.release(); }
    expect(posts()).toEqual([]);
    const { run: r, byKey } = await lastRun();
    expect(r.outcome).toBe("incomplete");
    for (const k of WRITE_KEYS) expect(byKey[k], k).toMatchObject({ outcome: "not_run", code: "roster_busy" });
    const words = lastCheckWords(await lastCheck());
    expect(words).not.toContain("every request answered as the portal expects");
    expect(words).toContain(`${WRITE_KEYS.length} of the changes weren't tried`);
    asStaff(admin);
    expect(await renderPage(CheckRequestsPage)).toContain("Finished, but some changes weren&#x27;t tried");
    expect((await healthReport()).find((l) => l.key === "quickbooks")!.notes).toContain(words);
  });

  it("says the company has no customer type to make the check's records with", async () => {
    await checkCompany(stub);
    stub.types = [];
    expect(await run()).toMatchObject({ ok: true, outcome: "incomplete" });
    const { byKey } = await lastRun();
    expect(byKey.create_family).toMatchObject({ outcome: "not_run", code: "no_types" });
    expect(notRunWords("no_types")).toContain("no active customer type");
    expect(posts()).toEqual([]);
  });

  it("still passes a read-only run of a sandbox company: it wasn't asked to try the changes", async () => {
    await checkCompany(stub);
    expect(await run(false)).toMatchObject({ ok: true, outcome: "passed" });
    expect(lastCheckWords(await lastCheck())).toContain("reads only: every request answered as the portal expects");
  });
});

describe("who may run it, and where it is said", () => {
  it("is Admin only: staff with every other permission, and a parent, are refused", async () => {
    await checkCompany(stub);
    stub.calls.length = 0;
    const everything = await staffWith("treasurer@club.org", ["*"]);
    asStaff(everything);
    await expect(runCheckAction()).rejects.toBeInstanceOf(AccessDenied);
    expect(await pageOutcome(CheckRequestsPage)).not.toHaveProperty("html");
    const p = await seedSignedInParent();
    asParent(p.identity);
    await expect(runCheckAction()).rejects.toBeInstanceOf(AccessDenied);
    expect(await pageOutcome(CheckRequestsPage)).not.toHaveProperty("html");
    expect(stub.apiCalls()).toEqual([]);
    expect(await db.select().from(qboCheckRun)).toEqual([]);
  });

  it("can't be run against a connection whose roster holds ids QuickBooks never gives, as in the browser run", async () => {
    await checkCompany(stub);
    await db.update(qboCustomer).set({ qboId: "E2E-10" }).where(eq(qboCustomer.qboId, "10"));
    stub.calls.length = 0;
    asStaff(admin);
    expect(await runCheckAction()).toMatchObject({ ok: false });
    expect(stub.apiCalls()).toEqual([]);
    const html = await renderPage(CheckRequestsPage);
    expect(html).toContain("This connection can&#x27;t be checked");
    expect(html).not.toContain("Run the check</button>");
  });

  it("is said on the QuickBooks settings view and the Health page, with a link to the page when a request didn't answer as expected", async () => {
    await checkCompany(stub);
    asStaff(admin);
    expect(await renderPage(QuickBooksSettingsPage)).toContain("haven&#x27;t been checked against a company yet");
    stub.quirks.duplicateCode = "6000";
    await run();
    expect(await renderPage(QuickBooksSettingsPage)).toContain("Last checked against an Intuit sandbox company, reads and changes: 1 request didn&#x27;t answer as the portal expects.");
    const line = (await healthReport()).find((l) => l.key === "quickbooks")!;
    expect(line.state).toBe("attention");
    expect(line.notes).toContain("Last checked against an Intuit sandbox company, reads and changes: 1 request didn't answer as the portal expects.");
    expect(line.fix).toEqual({ href: "/staff/settings/quickbooks/check", label: "Check the portal's requests" });
    expect(line.times.find((t) => t.label === "Requests last checked")!.at).not.toBeNull();
    const html = await renderPage(CheckRequestsPage);
    expect(html).toContain("Not as expected");
    expect(html).toContain("This is a change to the portal for whoever maintains it");
    // The results are a table of its own, whose result words are kept whole (booster.css, .check-results).
    expect(html).toContain('class="table check-results"');
  });
});

/** Lists a customer the check made, in the stub and in its table, as a run would have. Returns its id. */
async function made(runId: string, kind: "family" | "student", s: QboStub, name: string, under?: string): Promise<string> {
  const id = String(80 + s.customers.length);
  s.customers.push({ Id: id, DisplayName: name, Active: true, SyncToken: "0", ...(under ? { ParentRef: { value: under }, Job: true } : {}) });
  await db.insert(qboCheckRecord).values({ runId, realmId: REALM, kind, qboId: id, name });
  return id;
}

/** Every write of the check, each naming these ids. */
function everyWrite(r: CheckRun, family: string, student: string, invoice: string): (() => Promise<unknown>)[] {
  const t = (kind: "family" | "student", qboId: string) => ({ kind, qboId });
  return [
    () => checkUpdateContact(r, t("family", family), "0", { phone: "555-0100" }),
    () => checkUpdateEmail(r, t("family", family), "0", "x@example.com"),
    () => checkRename(r, t("family", family), "0", "Boosters Rocket check t other"),
    () => checkSetActive(r, t("student", student), "0", false),
    () => checkSetActive(r, t("family", family), "0", false),
    () => checkCreateInvoice(r, { studentQboId: student, itemQboId: "7", units: 1, unitCents: 100, marker: "00000000-0000-4000-8000-000000000000" }),
    () => checkVoidInvoice(r, { qboId: invoice }, "0"),
    ...[{}, { discountCents: 100 }, { shipped: true }].map((more) => () => checkCreateStoreInvoice(r, { familyQboId: family, itemQboId: "7", unitCents: 100,
      marker: "00000000-0000-4000-8000-000000000001", billEmail: "check-parent-t@example.com", ...more })),
    () => checkCreateBillInvoice(r, { familyQboId: family, itemQboId: "7", amountCents: 100, billedOn: "2026-01-01", dueOn: "2026-02-15",
      marker: "00000000-0000-4000-8000-000000000002", billEmail: "check-parent-t@example.com" }),
  ];
}

describe("the action's answer is a Done only when every request answered as expected", () => {
  it("needs attention, not Done, when a request didn't answer as the portal expects", async () => {
    await checkCompany(stub);
    stub.quirks.duplicateCode = "6000";
    asStaff(admin);
    expect(await runCheckAction()).toMatchObject({ ok: true, attention: true, message: expect.stringContaining("didn't answer as the portal expects") });
    stub.quirks.duplicateCode = "6240";
    expect(await runCheckAction()).toEqual({ ok: true, message: expect.stringContaining("every request answered as the portal expects") });
  });
});
