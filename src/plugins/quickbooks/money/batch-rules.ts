// The worker's read of many families in one query (./sweep.ts): which invoices of the answer are whose, and which
// families go in one query. Pure: no database, no request.
import { toCents } from "@/lib/cents";
import type { CustomerBalances } from "@/plugins/quickbooks/connection/client";

type Raw = Record<string, unknown>;
const isRow = (v: unknown): v is Raw => typeof v === "object" && v !== null && !Array.isArray(v);
const isId = (v: unknown): v is string => typeof v === "string" && /^\d{1,19}$/.test(v);

/**
 * The rows of a query that asked about several families' customers, as each family's own rows, in the order they came.
 * An invoice is a family's only when its `CustomerRef` is exactly one of that family's customers. Every family asked
 * about is in the answer, with no rows when it has none. Null when any row can't be told for certain: not a record, no
 * invoice id or no customer id (or one that isn't written as QuickBooks writes them), an invoice that came twice, an
 * invoice of a customer nobody asked about, or a customer two families claim. The answer is then nobody's: nothing of
 * it may be kept for any family in the query.
 */
export function splitByFamily(rows: readonly unknown[], families: ReadonlyMap<string, Iterable<string>>): Map<string, Raw[]> | null {
  const familyOf = new Map<string, string>();
  for (const [family, customers] of families) {
    for (const customer of customers) {
      if (familyOf.has(customer)) return null;
      familyOf.set(customer, family);
    }
  }
  const out = new Map<string, Raw[]>([...families.keys()].map((family) => [family, []]));
  const seen = new Set<string>();
  for (const row of rows) {
    if (!isRow(row) || !isId(row.Id) || seen.has(row.Id)) return null;
    seen.add(row.Id);
    const customer = isRow(row.CustomerRef) ? row.CustomerRef.value : null;
    const family = isId(customer) ? familyOf.get(customer) : undefined;
    if (family === undefined) return null;
    out.get(family)!.push(row);
  }
  return out;
}

/**
 * What QuickBooks has said of whose each invoice is, in its answers about many families and its lists of every invoice
 * alike: kept as each page arrives, before anything can refuse it and whatever becomes of it. Only ids, only in memory,
 * and gone with the wake. `contradicted` once one can't be told (no id, or no customer), or two rows give one invoice to
 * two customers: the answers can't all be right, so none of them proves anything.
 */
export class InvoiceClaims {
  readonly customerOf = new Map<string, string>();
  contradicted = false;
  add = (rows: readonly unknown[]): void => {
    for (const row of rows) {
      const customer = isRow(row) && isRow(row.CustomerRef) ? row.CustomerRef.value : null;
      if (!isRow(row) || !isId(row.Id) || !isId(customer) || (this.customerOf.get(row.Id) ?? customer) !== customer) { this.contradicted = true; continue; }
      this.customerOf.set(row.Id, customer);
    }
  };
}

/** The currency a customer's balances come with, exactly as QuickBooks wrote it; undefined when it gave none. */
export const currencyIn = (c: CustomerBalances | null | undefined): unknown => (c?.CurrencyRef as { value?: unknown } | null | undefined)?.value;

/** Whether two answers about one customer give the same balances in the same currency, a field missing from one being missing from both. */
export const sameBalances = (a: CustomerBalances | null | undefined, b: CustomerBalances | null | undefined): boolean => Boolean(a && b)
  && toCents(a!.Balance) === toCents(b!.Balance) && toCents(a!.BalanceWithJobs) === toCents(b!.BalanceWithJobs) && currencyIn(a) === currencyIn(b);

/** The families at the front of the list that fit in one query of `most` customers, whole and in order: always at least one. */
export function nextBatch<T extends { customers: number }>(families: readonly T[], most: number): T[] {
  const out: T[] = [];
  let customers = 0;
  for (const f of families) {
    if (out.length > 0 && customers + f.customers > most) break;
    out.push(f);
    customers += f.customers;
  }
  return out;
}
