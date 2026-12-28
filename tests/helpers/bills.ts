// Bills in tests (src/plugins/quickbooks/bills/, the billing spec's slice B2): a payment with a QuickBooks product, the
// product as the list read from QuickBooks holds it, a bill as the portal leaves it in each state, and one invoice as
// QuickBooks sends it. Families and students are given by QuickBooks id and stored as the app's own records.
import { and, asc, eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { qboBill, qboBillCheck, qboItem, requirement, requirementCover, season, seasonStep, writeQueue, type BillState } from "@/lib/db/schema";
import { clubToday } from "@/lib/settings/club";
import { recordOfCustomer, subjectColumns } from "./app-records";
import { MONEY_REALM, type ParentFamilySpec } from "./parent";
import type { StubCall } from "./qbo-stub";

/** The product the test payments are billed as, and one that isn't theirs. */
export const DUES_ITEM = "81", OTHER_ITEM = "82";
export const FAR_OFF = "2099-10-01";

/** The two products, active and untaxed, as the list read from QuickBooks holds them. */
export async function seedProducts(realmId = MONEY_REALM): Promise<void> {
  await db.insert(qboItem).values([
    { qboId: DUES_ITEM, name: "Season dues", type: "Service", active: true, taxable: false, realmId },
    { qboId: OTHER_ITEM, name: "Trip deposit", type: "Service", active: true, taxable: false, realmId },
  ]).onConflictDoNothing();
}

/** A payment in the current season (made if there is none), billed as `item` and counting invoices from `countFrom`. */
export async function seedPayment(o: { title?: string; appliesTo?: "family" | "student"; item?: string | null; countFrom?: string | null; dueOn?: string | null; chosen?: string[]; required?: boolean; stepId?: string; position?: number } = {}): Promise<string> {
  let stepId = o.stepId;
  if (!stepId) {
    const [current] = await db.select().from(season).where(eq(season.isCurrent, true));
    const s = current ?? (await db.insert(season).values({ name: "Billing season", isCurrent: true }).returning())[0]!;
    const [step] = await db.select().from(seasonStep).where(eq(seasonStep.seasonId, s.id)).orderBy(asc(seasonStep.position)).limit(1);
    stepId = step?.id ?? (await db.insert(seasonStep).values({ seasonId: s.id, name: "Join", position: 0 }).returning())[0]!.id;
  }
  const [r] = await db.insert(requirement).values({ stepId, kind: "payment", title: o.title ?? "Season dues", required: o.required ?? true, appliesTo: o.appliesTo ?? "family", covers: o.chosen ? "chosen" : "everyone",
    dueOn: o.dueOn === undefined ? FAR_OFF : o.dueOn, itemQboId: o.item === undefined ? DUES_ITEM : o.item, countInvoicesFrom: o.countFrom === undefined ? "2025-07-01" : o.countFrom, position: o.position ?? 10 }).returning();
  for (const qboId of o.chosen ?? []) await db.insert(requirementCover).values({ requirementId: r!.id, ...(await subjectColumns(qboId, o.appliesTo ?? "family")) });
  return r!.id;
}

/** A bill as the portal leaves it, straight into the table; for a student's, the student is `studentQboId` and the customer billed theirs. */
export async function seedBill(o: { requirementId: string; familyQboId: string; studentQboId?: string; state?: BillState; amountCents?: number; dueOn?: string; invoiceQboId?: string | null; number?: string | null; code?: string | null;
  askedBy?: string; realmId?: string; updatedAt?: Date }) {
  const state = o.state ?? "made", hasInvoice = state === "made" || state === "being_voided";
  const [row] = await db.insert(qboBill).values({ requirementId: o.requirementId, familyId: await recordOfCustomer(o.familyQboId, "family"), studentId: o.studentQboId ? await recordOfCustomer(o.studentQboId, "student") : null,
    customerQboId: o.studentQboId ?? o.familyQboId, itemQboId: DUES_ITEM, realmId: o.realmId ?? MONEY_REALM, amountCents: o.amountCents ?? 15_000, dueOn: o.dueOn ?? FAR_OFF, state,
    invoiceQboId: o.invoiceQboId === undefined ? (hasInvoice ? "6001" : null) : o.invoiceQboId, invoiceNumber: o.number === undefined ? (hasInvoice ? "1042" : null) : o.number, invoiceSyncToken: hasInvoice ? "0" : null,
    askedBy: o.askedBy ?? "00000000-0000-4000-8000-000000000001", lastCode: o.code ?? null, createdAt: o.updatedAt ?? new Date(), updatedAt: o.updatedAt ?? new Date() }).returning();
  return row!;
}
/** The write queue's item of a seeded bill, as billThem() queues it. */
export async function seedBillItem(b: typeof qboBill.$inferSelect, o: { state?: "waiting" | "stuck"; sent?: boolean; tries?: number; code?: string } = {}) {
  const [item] = await db.insert(writeQueue).values({ realmId: b.realmId, targetQboId: null, familyId: b.familyId, studentId: null, state: o.state ?? "waiting", sent: o.sent ?? false, tries: o.tries ?? 0, lastCode: o.code ?? null,
    nextTryAt: o.state === "stuck" ? null : new Date(), askedByLabel: "treasurer@club.org",
    request: { op: "bill_create", billId: b.id, customerQboId: b.customerQboId, itemQboId: b.itemQboId, amountCents: b.amountCents, dueOn: b.dueOn, billedOn: await clubToday(), billEmail: "billing@family.example" } }).returning();
  return item!;
}

/** One invoice as QuickBooks sends it: one line of a product, all of it still due unless `extra` says otherwise. */
export const invoiceFor = (Id: string, customer: string, o: { item?: string; dollars?: number; balance?: number; date?: string } & Record<string, unknown> = {}) => {
  const { item = DUES_ITEM, dollars = 150, balance = dollars, date = "2026-11-01", ...extra } = o;
  return { Id, DocNumber: Id, SyncToken: "0", CustomerRef: { value: customer }, TotalAmt: dollars, Balance: balance, TxnDate: date, DueDate: "2026-12-01",
    Line: [{ Amount: dollars, DetailType: "SalesItemLineDetail", SalesItemLineDetail: { ItemRef: { value: item }, Qty: 1, UnitPrice: dollars } }], ...extra };
};

export const billsOf = (requirementId: string) => db.select().from(qboBill).where(eq(qboBill.requirementId, requirementId)).orderBy(asc(qboBill.createdAt), asc(qboBill.id));
export const checkOf = async (requirementId: string, staffUserId: string) =>
  (await db.select().from(qboBillCheck).where(and(eq(qboBillCheck.requirementId, requirementId), eq(qboBillCheck.staffUserId, staffUserId))))[0];
/** The invoices the portal asked QuickBooks to make, whole, from the stub's calls. */
export const invoicesSent = (calls: readonly StubCall[]) => calls.filter((c) => c.method === "POST" && c.path.endsWith("/invoice")).map((c) => JSON.parse(c.body) as Record<string, unknown>);

export type FamilyBill = {
  requirementId: string; title: string;
  /** Strings of this family's bill alone: its payment's title and id, the bill's id, its invoice's id and number. */
  markers: string[];
};
/**
 * A payment asked of each family alone, optional and in the step given, whose invoice the portal made for them: its
 * title shows on the family's Season page; who was billed, and the bill's own ids, are for staff.
 */
export async function seedTwoFamilyBills(stepId: string, a: ParentFamilySpec, b: ParentFamilySpec): Promise<{ a: FamilyBill; b: FamilyBill }> {
  const of = async (spec: ParentFamilySpec, title: string, invoiceQboId: string, number: string, amountCents: number): Promise<FamilyBill> => {
    const requirementId = await seedPayment({ stepId, title, chosen: [spec.family.qboId], required: false, position: 95 });
    const bill = await seedBill({ requirementId, familyQboId: spec.family.qboId, invoiceQboId, number, amountCents });
    return { requirementId, title, markers: [title, requirementId, bill.id, invoiceQboId, number] };
  };
  return { a: await of(a, "Quillfeather band jacket QA79", "917466", "QF-BILL-7741", 6_731), b: await of(b, "Wrenhallow band jacket QB89", "928577", "WH-BILL-8852", 7_842) };
}
