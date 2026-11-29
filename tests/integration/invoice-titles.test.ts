import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import { asParent, renderPage } from "../helpers/signed-in";

const stubBase = vi.hoisted(() => ({ url: "" }));
vi.mock("@/plugins/quickbooks/connection/endpoints", async (original) => {
  const m = await original<typeof import("@/plugins/quickbooks/connection/endpoints")>();
  return { ...m, qboEndpoints: () => ({ authorize: `${stubBase.url}/authorize`, token: `${stubBase.url}/token`, revoke: `${stubBase.url}/revoke`,
    api: { sandbox: stubBase.url, production: stubBase.url } }) };
});

import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { familyMoney } from "@/lib/db/schema";
import { clubToday } from "@/lib/settings/club";
import { daysAfter } from "@/lib/volunteer/clock";
import { myCalendar, type DueItem } from "@/lib/calendar/my-calendar";
import { loadFamilyMoney } from "@/plugins/quickbooks/money/family-money";
import PaymentsPage from "@/app/(parent)/payments/page";
import HomePage from "@/app/(parent)/page";
import CalendarPage from "@/app/(parent)/calendar/page";
import { resetDb } from "../helpers/db";
import { connectCompany, invoiceQueries, moneyRow, RIVERA, stubInvoice as inv } from "../helpers/money";
import { seedSignedInParent, type SeededParent } from "../helpers/parent";
import { startQboStub, type QboStub } from "../helpers/qbo-stub";

/**
 * What an invoice is for, said to the family (StoredInvoice.title, src/plugins/quickbooks/money/invoices.ts): read from
 * QuickBooks with the figures, kept in the family's row, and shown on Payments, on Home and on the calendar, where it
 * replaces "Payment due: Invoice 1042" with "Payment due: Spring trip deposit (Invoice 1042)". The invoice's PrivateNote
 * is the club's own note and never reaches a family: not the stored row, a page, or the calendar.
 */
let stub: QboStub;
beforeAll(async () => { stub = await startQboStub(); stubBase.url = stub.base; });
afterAll(() => stub.close());
beforeEach(async () => { await resetDb(); stub.reset(); });

/** The club's own notes, one on every invoice: each an unmistakable string that must never reach a family. */
const NOTES = ["PRIVATE-NOTE-ONE waive the late fee, dad lost his job", "PRIVATE-NOTE-TWO Booster Rocket buy-out 0b0e", "PRIVATE-NOTE-THREE owes for last year too", "PRIVATE-NOTE-FOUR"];
const NOTE_WORDS = ["PRIVATE-NOTE", "waive the late fee", "lost his job", "owes for last year"];
const [FAMILY, STUDENT] = [RIVERA.family.qboId, RIVERA.students[0]!.qboId];
const sale = (Description: string | undefined, name: string | undefined) =>
  ({ Id: "1", LineNum: 1, DetailType: "SalesItemLineDetail", Amount: 85, Description, SalesItemLineDetail: { ItemRef: { value: "4101", name } } });
const subtotal = { DetailType: "SubTotalLineDetail", Amount: 85, SubTotalLineDetail: {} };

let r: SeededParent, today: string;
/** The Riverquill family signed in, QuickBooks connected, and four invoices in the stub, each carrying a private note. */
async function riverquills(): Promise<void> {
  r = await seedSignedInParent(RIVERA);
  await connectCompany(stub);
  stub.customers = [{ Id: FAMILY, DisplayName: RIVERA.family.name, BalanceWithJobs: 0 }];
  today = await clubToday();
  stub.invoices = [
    // The message to the customer names it.
    inv("501", FAMILY, { DocNumber: "1042", CustomerMemo: { value: "Spring trip deposit\nPlease pay by the 1st." }, PrivateNote: NOTES[0], DueDate: daysAfter(today, 4),
      Line: [sale("Bus and hotel", "Trips:Spring trip"), subtotal] }),
    // With only QuickBooks' default message, the first line's product, its category left off.
    inv("502", STUDENT, { DocNumber: "1043", CustomerMemo: { value: "Thank you for your business and have a great day!" }, PrivateNote: NOTES[1], DueDate: daysAfter(today, 6), Line: [sale("Black, size 9", "Uniforms:Marching shoes"), subtotal] }),
    // Paid, with no product name: the line's description.
    inv("503", FAMILY, { DocNumber: "1017", Balance: 0, TxnDate: today, PrivateNote: NOTES[2], DueDate: daysAfter(today, 2), Line: [sale("Band fee for the fall", undefined)] }),
    // Nothing but a private note: said by its number alone.
    inv("504", FAMILY, { DocNumber: "1050", PrivateNote: NOTES[3], DueDate: daysAfter(today, 8), Line: [subtotal] }),
  ];
}
const decoded = (html: string) => html.replaceAll("<!-- -->", "").replaceAll("&#x27;", "'").replaceAll("&quot;", "\"").replaceAll("&amp;", "&");
const expectNoNote = (s: string) => { for (const w of NOTE_WORDS) expect(s).not.toContain(w); };
const dueItems = async () => (await myCalendar(r.identity, today, daysAfter(today, 55)))
  .filter((i): i is DueItem => i.type === "due" && i.key.startsWith("plugin-quickbooks-invoice-"));

describe("what an invoice is for, from QuickBooks to the family", () => {
  it("is read with the figures and kept, with nothing of the private note, in the row or anywhere it is shown", async () => {
    await riverquills();
    asParent(r.identity);
    const payments = decoded(await renderPage(PaymentsPage));
    expect(invoiceQueries(stub)).toHaveLength(1); // a live read, the first page load
    const row = await moneyRow(FAMILY);
    expect(row!.invoices!.map((i) => [i.number, i.title])).toEqual([["1042", "Spring trip deposit"], ["1043", "Marching shoes"], ["1050", null], ["1017", "Band fee for the fall"]]);
    expectNoNote(JSON.stringify(row));

    // Payments: each called by what it is for, with its number beside it; the one with none by its number.
    expect(payments).toContain('<span class="list-title">Spring trip deposit</span>');
    expect(payments).toContain('<span class="list-title">Marching shoes, Rafferty Riverquill</span>');
    expect(payments).toContain('<span class="list-title">Invoice 1050</span>');
    expect(payments).toContain('<span class="list-title">Band fee for the fall</span>');
    for (const n of ["1042", "1043", "1017"]) expect(payments).toContain(`<span class="when invoice-number">Invoice ${n}</span>`);
    expect(payments).not.toContain('<span class="when invoice-number">Invoice 1050</span>'); // said once, as its title
    expect(payments).not.toContain("Please pay by the 1st"); // the message's first line only
    expectNoNote(payments);

    const home = decoded(await renderPage(HomePage));
    expect(home).toContain('<span class="list-title">Spring trip deposit</span>');
    expectNoNote(home);
  });

  it("names the family's calendar items, keyed as before, with no amount and nothing of the private note", async () => {
    await riverquills();
    await loadFamilyMoney(r.identity.familyId); // the read that keeps the figures; the calendar reads only what is kept
    const items = await dueItems();
    expect(items.map((i) => [i.startsOn, i.title, i.stateWords])).toEqual([
      [daysAfter(today, 2), "Payment due: Band fee for the fall (Invoice 1017)", "Paid"],
      [daysAfter(today, 4), "Payment due: Spring trip deposit (Invoice 1042)", "To pay"],
      [daysAfter(today, 6), "Payment due: Marching shoes (Invoice 1043)", "To pay"],
      [daysAfter(today, 8), "Payment due: Invoice 1050", "To pay"],
    ]);
    const all = JSON.stringify(await myCalendar(r.identity, today, daysAfter(today, 55)));
    expectNoNote(all);
    for (const s of ["$85.00", "85.00", "8500", "Rafferty"]) expect(all).not.toContain(s);
    asParent(r.identity);
    const agenda = decoded(await renderPage(CalendarPage));
    expect(agenda).toContain("Payment due: Spring trip deposit (Invoice 1042)");
    expectNoNote(agenda);
    expect(agenda).not.toContain("$85.00");
  });

  it("keeps each item's key when its title changes, so a calendar that holds it sees it renamed, not doubled", async () => {
    await riverquills();
    await loadFamilyMoney(r.identity.familyId);
    const before = await dueItems();
    // A row stored before titles were: the same keys, said by their numbers.
    const row = await moneyRow(FAMILY);
    await db.update(familyMoney).set({ invoices: row!.invoices!.map((i) => { const old = { ...i }; delete old.title; return old; }) }).where(eq(familyMoney.familyId, row!.familyId));
    const untitled = await dueItems();
    expect(untitled.map((i) => i.key)).toEqual(before.map((i) => i.key));
    expect(untitled.map((i) => i.title)).toEqual(["Payment due: Invoice 1017", "Payment due: Invoice 1042", "Payment due: Invoice 1043", "Payment due: Invoice 1050"]);
    expect(before.map((i) => i.key)).toEqual(["503", "501", "502", "504"].map((id) => `plugin-quickbooks-invoice-${id}`));
  });

  it("is only ever text: markup in QuickBooks' words is drawn as words", async () => {
    await riverquills();
    stub.invoices[0]!.CustomerMemo = { value: "<img src=x onerror=alert(1)> trip" };
    asParent(r.identity);
    const payments = await renderPage(PaymentsPage);
    expect(payments).not.toContain("<img src=x");
    expect(payments).toContain("&lt;img src=x onerror=alert(1)&gt; trip");
    const agenda = await renderPage(CalendarPage);
    expect(agenda).not.toContain("<img src=x");
  });
});
