import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { asParent, renderPage } from "../helpers/signed-in";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { family, familyMoney, type StoredInvoice } from "@/lib/db/schema";
import { formatMoney } from "@/lib/cents";
import { clubToday } from "@/lib/settings/club";
import { daysAfter } from "@/lib/volunteer/clock";
import { myCalendar, type DueItem } from "@/lib/calendar/my-calendar";
import { pluginCalendarItems } from "@/plugins/index";
import { quickbooks } from "@/plugins/quickbooks/plugin";
import CalendarPage from "@/app/(parent)/calendar/page";
import { accountingOff, resetDb } from "../helpers/db";
import { FAMILY_A, FAMILY_B, seedFamilyMoney, seedSignedInParent, type ParentFamilySpec, type SeededParent } from "../helpers/parent";
import { recordOfCustomer } from "../helpers/app-records";

/**
 * The calendar's slice C6 (docs/superpowers/specs/2026-11-29-calendar-design.md, section 10): the slot `calendar.items`,
 * through which QuickBooks puts each of the family's own invoices on the day it is due, in words only, while it is on.
 */
const numbers = (spec: ParentFamilySpec) => (spec.invoices ?? []).map((i) => i.number);
const amounts = (spec: ParentFamilySpec) => (spec.invoices ?? []).map((i) => formatMoney(i.cents));

/** Moves the family's stored invoices' due dates: the open ones `openIn` days from today, the paid one `paidIn`. */
async function dueIn(spec: ParentFamilySpec, openIn: number, paidIn: number): Promise<void> {
  const today = await clubToday();
  const familyId = await recordOfCustomer(spec.family.qboId, "family");
  const [row] = await db.select().from(familyMoney).where(eq(familyMoney.familyId, familyId));
  const invoices = row!.invoices!.map((i, n): StoredInvoice => ({ ...i, dueDate: daysAfter(today, (i.balanceCents > 0 ? openIn : paidIn) + n) }));
  await db.update(familyMoney).set({ invoices }).where(eq(familyMoney.familyId, familyId));
}

describe("QuickBooks' invoice due dates on a family's calendar", () => {
  let a: SeededParent, b: SeededParent, today: string;
  beforeEach(async () => {
    await resetDb();
    a = await seedSignedInParent(FAMILY_A);
    b = await seedSignedInParent(FAMILY_B);
    await seedFamilyMoney(FAMILY_A);
    await seedFamilyMoney(FAMILY_B);
    await dueIn(FAMILY_A, 5, 1);
    await dueIn(FAMILY_B, 6, 2);
    today = await clubToday();
  });
  afterEach(() => vi.restoreAllMocks());
  const range = () => [today, daysAfter(today, 55)] as const;
  const invoiceItems = async (p: SeededParent) => (await myCalendar(p.identity, ...range())).filter((i): i is DueItem => i.type === "due" && i.key.startsWith("plugin-quickbooks-invoice-"));

  it("puts each of the family's own invoices on its due day, open ones To pay and the paid one Paid, with no amount", async () => {
    const items = await invoiceItems(a);
    expect(items.map((i) => i.title)).toEqual([
      "Payment due: Invoice INV-ALDERQUIST-7103", "Payment due: Invoice INV-ALDERQUIST-7101", "Payment due: Alderquist pennant fundraiser (Invoice INV-ALDERQUIST-7102)",
    ]);
    expect(items.map((i) => [i.startsOn, i.stateWords, i.href, i.allDay])).toEqual([
      [daysAfter(today, 3), "Paid", "/payments", true], [daysAfter(today, 5), "To pay", "/payments", true], [daysAfter(today, 6), "To pay", "/payments", true],
    ]);
    // No amount, no total and no Pay address, in any field.
    const text = JSON.stringify(await myCalendar(a.identity, ...range()));
    for (const s of [...amounts(FAMILY_A), "connect.intuit.com", "713107", "7131.07"]) expect(text).not.toContain(s);
  });

  it("never gives one family another's invoices", async () => {
    const aText = JSON.stringify(await myCalendar(a.identity, ...range()));
    const bText = JSON.stringify(await myCalendar(b.identity, ...range()));
    for (const s of [...numbers(FAMILY_B), FAMILY_B.family.qboId]) expect(aText).not.toContain(s);
    for (const s of [...numbers(FAMILY_A), FAMILY_A.family.qboId]) expect(bText).not.toContain(s);
    // B's paid invoice is due first.
    expect((await invoiceItems(b)).map((i) => i.title)).toEqual(["Payment due: Invoice INV-BRACKENMOOR-8203", "Payment due: Invoice INV-BRACKENMOOR-8201",
      "Payment due: Brackenmoor jersey order (Invoice INV-BRACKENMOOR-8202)"]);
    // Nor another family's invoice titles: what each is for is that family's own.
    expect(aText).not.toContain("Brackenmoor jersey order");
    expect(bText).not.toContain("Alderquist pennant fundraiser");
  });

  it("shows nothing of a stored row that holds an invoice of a customer who isn't the family's", async () => {
    const familyId = await recordOfCustomer(FAMILY_A.family.qboId, "family");
    const [row] = await db.select().from(familyMoney).where(eq(familyMoney.familyId, familyId));
    // B's invoice, stored in A's row by mistake: the whole row is treated as absent, as on every money page.
    const stray: StoredInvoice = { ...row!.invoices![0]!, qboId: "9901", number: "INV-BRACKENMOOR-STRAY", customerQboId: FAMILY_B.family.qboId };
    await db.update(familyMoney).set({ invoices: [...row!.invoices!, stray] }).where(eq(familyMoney.familyId, familyId));
    expect(await invoiceItems(a)).toEqual([]);
    expect(JSON.stringify(await myCalendar(a.identity, ...range()))).not.toContain("STRAY");
  });

  it("asks only for the days given, and nothing for a family whose record isn't active", async () => {
    expect((await invoiceItems(a)).length).toBe(3);
    expect((await myCalendar(a.identity, daysAfter(today, 4), daysAfter(today, 5))).map((i) => i.title)).toEqual(["Payment due: Invoice INV-ALDERQUIST-7101"]);
    await db.update(family).set({ active: false }).where(eq(family.id, a.identity.familyId));
    expect(await pluginCalendarItems({ familyId: a.identity.familyId, from: today, to: daysAfter(today, 55) })).toEqual([]);
    expect(await myCalendar(a.identity, ...range())).toEqual([]);
  });

  it("asks QuickBooks nothing and writes nothing, even when the stored figures are old", async () => {
    const fetches = vi.spyOn(globalThis, "fetch");
    await db.update(familyMoney).set({ readAt: new Date(Date.now() - 30 * 86_400_000) });
    const before = await db.select().from(familyMoney).where(eq(familyMoney.familyId, a.identity.familyId));
    expect((await invoiceItems(a)).length).toBe(3);
    expect(fetches).not.toHaveBeenCalled();
    // A live read would have stamped its try on the row (failedAt, failedCode) or kept new figures (readAt).
    expect(await db.select().from(familyMoney).where(eq(familyMoney.familyId, a.identity.familyId))).toEqual(before);
    expect(before[0]!.failedAt).toBeNull();
  });

  it("keys each item by its plugin and its invoice, the same at every read", async () => {
    const keys = (await invoiceItems(a)).map((i) => i.key);
    expect(keys).toEqual(["plugin-quickbooks-invoice-9003", "plugin-quickbooks-invoice-9001", "plugin-quickbooks-invoice-9002"]);
    expect((await invoiceItems(a)).map((i) => i.key)).toEqual(keys);
  });

  it("adds nothing while QuickBooks is off, and the Agenda shows the dates only while it is on", async () => {
    const asked = vi.spyOn(quickbooks.slots, "calendar.items");
    asParent(a.identity);
    const on = await renderPage(CalendarPage);
    expect(on).toContain("Payment due: Invoice INV-ALDERQUIST-7101");
    expect(on).toContain("To pay");
    for (const s of [...amounts(FAMILY_A), ...numbers(FAMILY_B)]) expect(on).not.toContain(s);
    expect(asked).toHaveBeenCalledWith({ familyId: a.identity.familyId, from: today, to: expect.any(String) });
    asked.mockClear();
    await accountingOff();
    expect(await pluginCalendarItems({ familyId: a.identity.familyId, from: today, to: daysAfter(today, 55) })).toEqual([]);
    expect(await invoiceItems(a)).toEqual([]);
    const off = await renderPage(CalendarPage);
    expect(off).not.toContain("INV-ALDERQUIST");
    expect(off).not.toContain("Payment due");
    // Off, the plugin is not asked at all.
    expect(asked).not.toHaveBeenCalled();
  });

  it("names no one in a title, not even the student an invoice was raised on", async () => {
    const familyId = await recordOfCustomer(FAMILY_A.family.qboId, "family");
    const [row] = await db.select().from(familyMoney).where(eq(familyMoney.familyId, familyId));
    const s = FAMILY_A.students[0]!;
    const invoices = row!.invoices!.map((i, n) => (n === 0 ? { ...i, customerQboId: s.qboId, forName: s.name } : n === 1 ? { ...i, number: null, title: null } : i));
    await db.update(familyMoney).set({ invoices }).where(eq(familyMoney.familyId, familyId));
    const items = await invoiceItems(a);
    expect(items.map((i) => i.title)).toEqual(["Payment due: Invoice INV-ALDERQUIST-7103", "Payment due: Invoice INV-ALDERQUIST-7101", "Payment due"]);
    expect(JSON.stringify(items)).not.toContain(s.name);
  });
});
