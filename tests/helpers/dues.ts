import { db } from "@/lib/db/client";
import { duesPayment, duesPaymentLine, requirement, setting } from "@/lib/db/schema";
import { DUES_SERVICE_KEY, type DuesPaymentState } from "@/lib/dues/rules";
import { storedDuesService } from "@/lib/dues/stored";
import type { AppFamilyId, AppStudentId } from "@/lib/families/ids";
import { PLUGINS_ON_KEY, type DuesCheckout, type DuesCheckoutAnswer, type DuesPaymentStanding, type Plugin } from "@/plugins/types";
import { eq } from "drizzle-orm";
import { askGroups } from "./groups";
import { recordOfCustomer } from "./app-records";

/**
 * A payment service for tests, a plugin of kind "store" that fills the dues slots with what the test sets: the page it
 * answers, where its payments stand, what it can cancel and the ids a notice names. Nothing under src/ knows it: a test
 * hands it to the core by replacing duesProvider() and installedPlugin() from outside (vi.mock), as
 * tests/integration/dues.test.ts does.
 */
export type TestDues = {
  plugin: Plugin;
  answer: DuesCheckoutAnswer | "throws" | null;
  begun: DuesCheckout[];
  states: Map<string, DuesPaymentStanding>;
  asked: string[];
  cancels: Map<string, boolean>;
  cancelled: string[];
  webhook: { secret: string; refs: string[] };
};

export const TEST_DUES = "testdues";

export function makeTestDues(): TestDues {
  const t: TestDues = { answer: null, begun: [], states: new Map(), asked: [], cancels: new Map(), cancelled: [], webhook: { secret: "test-dues-secret", refs: [] }, plugin: undefined as unknown as Plugin };
  t.plugin = {
    key: TEST_DUES, kind: "store", name: "Test Pay", permissions: [], auditActions: {}, tables: [], settings: "store", pages: [], jobs: [],
    runJobs: async () => [], health: async () => [],
    slots: {
      "dues.checkout": { begin: async (ask) => {
        t.begun.push(ask);
        if (t.answer === "throws") throw new Error("the test service is down");
        return t.answer ?? { ok: true, url: `https://pay.example/${ask.reference}`, providerRef: `dues-${ask.reference}` };
      } },
      "dues.payments": {
        states: async (refs) => { t.asked.push(...refs); return new Map(refs.flatMap((r) => (t.states.has(r) ? [[r, t.states.get(r)!] as const] : []))); },
        cancel: async (ref) => { t.cancelled.push(ref); return t.cancels.get(ref) ?? false; },
      },
      "store.webhook": { verify: async (_body, headers) => (headers.get("x-test-signature") === t.webhook.secret ? t.webhook.refs : null) },
    },
  };
  return t;
}

/** What duesProvider() answers with the test's plugin installed: by `dues.service` alone, while `plugins.on` names it. */
export async function testDuesProvider(t: TestDues | null): Promise<Plugin | null> {
  if (!t || (await storedDuesService()) !== t.plugin.key) return null;
  const [row] = await db.select({ value: setting.value }).from(setting).where(eq(setting.key, PLUGINS_ON_KEY));
  return Array.isArray(row?.value) && row.value.includes(t.plugin.key) ? t.plugin : null;
}

const store = (key: string, value: unknown) => db.insert(setting).values({ key, value }).onConflictDoUpdate({ target: setting.key, set: { value } });
/** Families pay their dues on the test's service, with no books on: payments are tracked by hand. */
export async function duesOnTestService(): Promise<void> {
  await store(PLUGINS_ON_KEY, [TEST_DUES]);
  await store(DUES_SERVICE_KEY, { service: TEST_DUES });
}

/** A family's dues payment in the state given (paid unless said), with its lines. */
export async function seedDuesPayment(o: {
  familyId: AppFamilyId; startedBy: string; state?: DuesPaymentState; plugin?: string; providerRef?: string | null; payUrl?: string | null; createdAt?: Date; feeCents?: number;
  lines: { requirementId: string; studentId?: AppStudentId | null; title: string; forName?: string | null; cents: number }[];
}): Promise<string> {
  const state = o.state ?? "paid", dues = o.lines.reduce((n, l) => n + l.cents, 0), fee = o.feeCents ?? 0, total = dues + fee;
  const paid = state === "paid" || state === "refunded";
  const [p] = await db.insert(duesPayment).values({ familyId: o.familyId, startedBy: o.startedBy, duesCents: dues, feeCents: fee, totalCents: total, plugin: o.plugin ?? TEST_DUES, providerRef: o.providerRef ?? null, payUrl: o.payUrl ?? null, state,
    takenCents: paid ? total : null, refundedCents: state === "refunded" ? total : 0, paidAt: paid ? new Date() : null, closedAt: state === "closed" || state === "refunded" ? new Date() : null, ...(o.createdAt ? { createdAt: o.createdAt } : {}) })
    .returning({ id: duesPayment.id });
  await db.insert(duesPaymentLine).values(o.lines.map((l, position) => ({ paymentId: p!.id, requirementId: l.requirementId, ...(l.studentId ? { studentId: l.studentId } : { familyId: o.familyId }), title: l.title, forName: l.forName ?? null,
    cents: l.cents, refundedCents: state === "refunded" ? l.cents : 0, underway: state === "open" || state === "clearing", position })));
  return p!.id;
}

/** This family's dues for seedTwoFamilies(): its fee's requirement, its payment, and what its pages show. */
export type FamilyDues = { requirementId: string; title: string; paymentId: string; markers: string[]; paymentPage: string[]; payPage: string[] };

/**
 * Dues paid online for family A and family B: a fee asked of each family's own group (its first student), part of it
 * paid. The fee's title and ids, the payment's id and its amounts are their family's alone. Optional and in the last
 * step, so it holds no step open.
 */
export async function seedTwoFamilyDues(stepId: string, a: DuesFamily, b: DuesFamily): Promise<{ a: FamilyDues; b: FamilyDues }> {
  const one = async (f: DuesFamily, title: string, owedCents: number, cents: number, left: string, paid: string): Promise<FamilyDues> => {
    const [r] = await db.insert(requirement).values({ stepId, kind: "payment", title, required: false, appliesTo: "student", owedCents, position: 91 }).returning({ id: requirement.id });
    await askGroups(r!.id, [f.groupId]);
    const forName = f.student.name.split(" ")[0]!, studentId = await recordOfCustomer(f.student.qboId, "student");
    const providerRef = `dues-ref-${title.split(" ")[0]!.toLowerCase()}`;
    const paymentId = await seedDuesPayment({ familyId: f.familyId, startedBy: f.parentId, plugin: "square", providerRef, lines: [{ requirementId: r!.id, studentId, title, forName, cents }] });
    return { requirementId: r!.id, title, paymentId, markers: [title, r!.id, paymentId, providerRef, left, paid], paymentPage: [`${title}, for ${forName}`, paid, `${left} is left`], payPage: [`${title}, for ${forName}`, `${left} left`] };
  };
  return { a: await one(a, "Quillfeather drumline fee QA91", 15013, 3107, "$119.06", "$31.07"), b: await one(b, "Wrenhallow color guard fee QB92", 16017, 4209, "$118.08", "$42.09") };
}
type DuesFamily = { familyId: AppFamilyId; parentId: string; groupId: string; student: { qboId: string; name: string } };
