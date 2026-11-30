// The worker's read of every family as it was before one query read a family's balances (main at 0b33f00e): one family
// at a time, its invoices and then each of its customers by id. Kept here, and nowhere under src/, as what the run must still
// say (tests/integration/money-same-results.test.ts). Copied from readFamilyForRun(), readAndKeep(),
// readFromQuickBooks(), checkCustomers() and balanceCoversTheSame() of src/plugins/quickbooks/money/family-money.ts and
// runMoneyJob() of sweep.ts, less what a whole run in one wake doesn't use (page loads, the wake's budget, starting a
// run only when it is due). Change it only with a decision that the run should say something else.
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { familyMoney, jobRun, qboConnection, qboCustomer, setting, type CustomerCheck, type StoredInvoice } from "@/lib/db/schema";
import { writeAudit } from "@/lib/audit/log";
import type { AppFamilyId } from "@/lib/families/ids";
import { currencyOf, toCents } from "@/lib/cents";
import { customerOfFamily, linksOfCustomers } from "@/plugins/quickbooks/links/links";
import { isQboId, qboCustomerById, qboInvoices, WORKER_ACTOR, type QboGetOptions } from "@/plugins/quickbooks/connection/client";
import { QboError } from "@/plugins/quickbooks/connection/endpoints";
import { getRosterSource } from "@/plugins/quickbooks/books/source";
import { shownInvoices, utcDay } from "@/plugins/quickbooks/money/invoices";
import { familiesCustomers, familyCustomers, type FamilyCustomers, type MoneyRow } from "@/plugins/quickbooks/money/stored";
import { MONEY_JOB, RUN_KEY } from "@/plugins/quickbooks/money/run-keys";

const MONEY_ACTOR = { door: "system", id: null, label: "portal" } as const;
const PASS_OVER = new Set(["bad_answer", "fault", "bad_id", "not_a_family", "http_400", "no_record", "relinked"]);
const STOPS_AT_ONE_FAMILY = 3;

type Read =
  | { ok: true; realmId: string; invoices: StoredInvoice[]; totalCents: number; currency: string | null; balanceWithJobsCents: number | null; checks: CustomerCheck[] | null }
  | { ok: false; code: string };

async function balanceCoversTheSame(familyQboId: string, family: FamilyCustomers, tx: Tx): Promise<boolean> {
  if (family.othersUnder) return false;
  const under = [...family.customers.keys()].filter((id) => id !== familyQboId);
  if (!under.length) return true;
  const [deeper] = await tx.select({ qboId: qboCustomer.qboId }).from(qboCustomer).where(inArray(qboCustomer.parentQboId, under)).limit(1);
  return deeper === undefined;
}

async function checkCustomers(familyQboId: string, family: FamilyCustomers, invoices: StoredInvoice[], comparable: boolean, o: QboGetOptions):
  Promise<{ checks: CustomerCheck[] | null; balanceWithJobsCents: number | null }> {
  const checks: CustomerCheck[] = [];
  let balanceWithJobsCents: number | null = null;
  for (const [customerQboId, name] of family.customers) {
    let customer: Record<string, unknown> | null;
    try { customer = await qboCustomerById(customerQboId, o); } catch (e) { if (e instanceof QboError) return { checks: null, balanceWithJobsCents }; throw e; }
    const balanceCents = toCents(customer?.Balance);
    if (!customer || balanceCents === null) return { checks: null, balanceWithJobsCents };
    if (customerQboId === familyQboId && comparable) balanceWithJobsCents = toCents(customer.BalanceWithJobs);
    const open = invoices.filter((i) => i.customerQboId === customerQboId && i.balanceCents > 0);
    const currency = currencyOf((customer.CurrencyRef as { value?: unknown } | null | undefined)?.value);
    if (open.some((i) => i.currency !== currency)) continue;
    checks.push({ customerQboId, name, balanceCents, invoicesCents: open.reduce((sum, i) => sum + i.balanceCents, 0), currency });
  }
  return { checks, balanceWithJobsCents };
}

async function readFromQuickBooks(familyQboId: string, family: FamilyCustomers | null, tx: Tx): Promise<Read> {
  const fail = (code: string): Read => ({ ok: false, code });
  const [connection] = await tx.select({ realmId: qboConnection.realmId, refresh: qboConnection.refreshTokenCiphertext }).from(qboConnection);
  if (!connection?.realmId || !connection.refresh) return fail("not_connected");
  const realmId = await getRosterSource(tx);
  if (realmId === null || realmId !== connection.realmId) return fail("other_company");
  if (!family) return fail("not_a_family");
  const ids = [...family.customers.keys()];
  if (!ids.every(isQboId)) return fail("bad_id");
  const comparable = await balanceCoversTheSame(familyQboId, family, tx);
  const o: QboGetOptions = { reason: "money_run", timeoutMs: 15_000, retry: true, realmId };
  try {
    const shown = shownInvoices(await qboInvoices(ids, o), family.customers, utcDay());
    if (!shown) return fail("bad_answer");
    return { ok: true, realmId, ...shown, ...(await checkCustomers(familyQboId, family, shown.invoices, comparable, o)) };
  } catch (e) {
    return fail(e instanceof QboError ? e.code : "unexpected");
  }
}

const differing = (checks: CustomerCheck[] | null) => (checks ?? []).filter((c) => c.balanceCents !== c.invoicesCents)
  .map((c) => ({ customerQboId: c.customerQboId, balanceCents: c.balanceCents, invoicesCents: c.invoicesCents, currency: c.currency }));

async function readAndKeep(tx: Tx, familyId: AppFamilyId, familyQboId: string, before: MoneyRow | undefined, family: FamilyCustomers | null) {
  const askedAt = new Date();
  const read = await readFromQuickBooks(familyQboId, family, tx);
  const now = new Date();
  const outcome: Read = read.ok && (await getRosterSource(tx)) !== read.realmId ? { ok: false, code: "other_company" } : read;
  if (!outcome.ok) {
    if (outcome.code === "not_a_family") return { ok: false as const, code: outcome.code };
    const failed = { failedAt: now, failedCode: outcome.code.slice(0, 40), updatedAt: now };
    await tx.insert(familyMoney).values({ familyId, ...failed }).onConflictDoUpdate({ target: familyMoney.familyId, set: failed });
    return { ok: false as const, code: outcome.code };
  }
  const customers = differing(outcome.checks);
  const differs = (outcome.currency !== null && outcome.balanceWithJobsCents !== null && outcome.balanceWithJobsCents !== outcome.totalCents) || customers.length > 0;
  const auditedToday = before?.mismatchAuditedAt != null && utcDay(before.mismatchAuditedAt) === utcDay(now);
  const figures = {
    realmId: outcome.realmId, readAt: askedAt, invoices: outcome.invoices, totalCents: outcome.totalCents, currency: outcome.currency,
    balanceWithJobsCents: outcome.balanceWithJobsCents, updatedAt: now, ...(differs && !auditedToday ? { mismatchAuditedAt: now } : {}),
    checkedAt: outcome.checks ? now : null, customerChecks: outcome.checks,
  };
  await tx.insert(familyMoney).values({ familyId, ...figures }).onConflictDoUpdate({ target: familyMoney.familyId, set: figures });
  if (differs && !auditedToday) {
    await writeAudit({ actor: MONEY_ACTOR, action: "money.balance_mismatch", targetType: "family", targetId: String(familyId),
      after: { invoicesCents: outcome.totalCents, balanceWithJobsCents: outcome.balanceWithJobsCents, currency: outcome.currency, ...(customers.length ? { customers } : {}) } }, tx);
  }
  return { ok: true as const };
}

function referenceRead(familyId: AppFamilyId, familyQboId: string) {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(7461002, hashtext(${String(familyId)}::text))`);
    if ((await customerOfFamily(familyId, tx)) !== familyQboId) return { ok: false as const, code: "relinked" };
    const [before] = await tx.select().from(familyMoney).where(eq(familyMoney.familyId, familyId));
    return readAndKeep(tx, familyId, familyQboId, before, await familyCustomers(familyQboId, tx));
  });
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
type State = { runId: number | null; after: string | null; startedAfter: string | null; read: number; failed: number; requested: null; stoppedAt: { qboId: string; times: number } | null };

/** One whole run, as runMoneyJob() once made it in one wake. */
export async function referenceRun(): Promise<{ ran: true; finished: true; ok: boolean }> {
  const [row] = await db.select().from(setting).where(eq(setting.key, RUN_KEY));
  const held = (row?.value ?? {}) as Partial<State>;
  const startedAfter = held.after ?? null;
  const [run] = await db.insert(jobRun).values({ job: MONEY_JOB, startedBy: "worker" }).returning();
  const runId = run!.id;
  let after = startedAfter, read = 0, failed = 0, noRecord = 0, passedOverAfterStops = 0, stoppedAt = held.stoppedAt ?? null;
  const customers = [...(await familiesCustomers(null)).keys()].sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
  const links = await linksOfCustomers({ families: customers, students: [] });
  const total = customers.length;
  const finish = async (outcome: "ok" | "failed", detail: string, place: string | null, code?: string, stop: State["stoppedAt"] = null) => {
    await db.transaction(async (tx) => {
      await tx.update(jobRun).set({ finishedAt: new Date(), outcome, detail }).where(and(eq(jobRun.id, runId), isNull(jobRun.outcome)));
      const value: State = { runId: null, after: place, startedAfter: null, read: 0, failed: 0, requested: null, stoppedAt: stop };
      await tx.insert(setting).values({ key: RUN_KEY, value }).onConflictDoUpdate({ target: setting.key, set: { value } });
      await writeAudit({ actor: WORKER_ACTOR, action: outcome === "ok" ? "money.read_all" : "money.read_all.failed", targetType: "job_run", targetId: String(runId),
        after: { families: total, read, couldNotRead: failed, ...(startedAfter !== null ? { carriedOnFromAnEarlierRun: true } : {}), ...(code ? { stoppedBy: code } : {}),
          ...(passedOverAfterStops ? { passedOverAfterStops } : {}), ...(noRecord ? { passedOverWithNoRecord: noRecord } : {}) } }, tx);
    });
  };
  const done = () => `Read ${plural(read, "family", "families")}${failed ? `; ${plural(failed, "family", "families")} couldn't be read` : ""}`;
  for (const familyQboId of customers.filter((id) => startedAfter === null || id.localeCompare(startedAfter, "en", { numeric: true }) > 0)) {
    const familyId = links.familyOfCustomer.get(familyQboId) ?? null;
    let outcome: { ok: true } | { ok: false; code: string };
    if (familyId === null) outcome = { ok: false, code: "no_record" };
    else try { outcome = await referenceRead(familyId, familyQboId); } catch { outcome = { ok: false, code: "unexpected" }; }
    let passedOver = false;
    if (!outcome.ok && !PASS_OVER.has(outcome.code)) {
      const times = stoppedAt?.qboId === familyQboId ? stoppedAt.times + 1 : 1;
      if (times < STOPS_AT_ONE_FAMILY) {
        await finish("failed", `${done()} of ${total}, then stopped: QuickBooks couldn't be read (${outcome.code.slice(0, 40)}). The next run carries on from there.`, after, outcome.code.slice(0, 40), { qboId: familyQboId, times });
        return { ran: true, finished: true, ok: false };
      }
      passedOver = true;
      passedOverAfterStops++;
    }
    after = familyQboId;
    if (outcome.ok) read++; else failed++;
    if (passedOver || stoppedAt?.qboId === familyQboId) stoppedAt = null;
    if (!outcome.ok && outcome.code === "no_record") noRecord++;
  }
  await finish("ok", `${done()}${startedAfter !== null ? ", carrying on from where the last run stopped" : ""}.`, null);
  return { ran: true, finished: true, ok: true };
}
