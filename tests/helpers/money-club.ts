import { db } from "@/lib/db/client";
import { familyMoney, qboCustomer, type CustomerCheck } from "@/lib/db/schema";
import { linksOfCustomers } from "@/plugins/quickbooks/links/links";
import { syncAppRecords } from "./app-records";
import { connectCompany, stubInvoice } from "./money";
import { MONEY_REALM } from "./parent";
import type { QboStub } from "./qbo-stub";
import { addToCache, fam, seedShape, stu } from "./roster-cache";

/**
 * A club of a size, for counting requests: `families` families with `customers` customers among them, each family with
 * one invoice (paid), in the roster, the portal's records and the stub's books, as evenly as they divide. Their first
 * reads are done, unless `unread`. Returns the families' customers, in the run's order.
 */
export async function seedClub(stub: QboStub, families: number, customers: number, o: { unread?: boolean } = {}): Promise<string[]> {
  await seedShape();
  const cache = Array.from({ length: families }, (_, i) => fam(String(100_000 + i), `Family ${i}`));
  const under = Array.from({ length: customers - families }, (_, i) => stu(String(200_000 + i), `Student ${i}`, String(100_000 + (i % families))));
  const rows = [...cache, ...under];
  await addToCache([]);
  for (let i = 0; i < rows.length; i += 500) {
    await db.insert(qboCustomer).values(rows.slice(i, i + 500).map((c) => ({ qboId: c.qboId, displayName: c.displayName, active: true, parentQboId: c.parentQboId ?? null, typeQboId: c.typeQboId, syncToken: "0" })));
  }
  await connectCompany(stub);
  await syncAppRecords();
  stub.customers = rows.map((c) => ({ Id: c.qboId, DisplayName: "x", Balance: 0, BalanceWithJobs: 0, ...(c.parentQboId ? { ParentRef: { value: c.parentQboId } } : {}) }));
  stub.invoices = cache.map((c, i) => stubInvoice(String(i + 1), c.qboId, { Balance: 0 }));
  const ids = cache.map((c) => c.qboId);
  if (!o.unread) await storeFirstReads(rows.map((c) => [c.qboId, c.parentQboId ?? null]));
  return ids;
}

/** A first read of each family a day ago, with nothing owed and every customer's balance agreeing, as the run leaves it: each customer with the family it is under, if any. */
async function storeFirstReads(customers: [string, string | null][]): Promise<void> {
  const ids = customers.filter(([, parent]) => parent === null).map(([id]) => id);
  const checks = new Map(ids.map((id) => [id, [] as CustomerCheck[]]));
  for (const [customerQboId, parent] of customers) checks.get(parent ?? customerQboId)!.push({ customerQboId, name: null, balanceCents: 0, invoicesCents: 0, currency: "USD" });
  const readAt = new Date(Date.now() - 24 * 3_600_000);
  const { familyOfCustomer } = await linksOfCustomers({ families: ids, students: [] });
  const stored = ids.map((id) => ({ familyId: familyOfCustomer.get(id)!, realmId: MONEY_REALM, readAt, invoices: [], totalCents: 0, currency: "USD", balanceWithJobsCents: 0, customerChecks: checks.get(id)!, checkedAt: readAt }));
  for (let i = 0; i < stored.length; i += 500) await db.insert(familyMoney).values(stored.slice(i, i + 500));
}

/** The requests the stub has answered since the last time, by kind. */
export function requestsMade(stub: QboStub) {
  const calls = stub.apiCalls();
  const queries = calls.filter((c) => c.path.endsWith("/query")).map((c) => c.query.get("query") ?? "");
  const said = {
    balances: queries.filter((q) => q.startsWith("select Id, Balance, BalanceWithJobs, CurrencyRef from Customer")).length,
    byId: calls.filter((c) => /\/customer\/\d+$/.test(c.path)).length,
    invoices: queries.filter((q) => q.startsWith("select * from Invoice")).length,
    all: calls.length,
  };
  stub.calls.length = 0;
  return said;
}
