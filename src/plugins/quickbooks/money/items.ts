// Staff only: QuickBooks' products and services, read for staff to choose what a payment requirement is met by
// (v1 spec §10.2), and the choice itself. Every write is one transaction with its audit row.
import "server-only";
import { and, asc, eq, inArray, isNotNull, ne, notInArray, or, sql, type AnyColumn } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { qboBill, qboItem, requirement, setting, storeItem, writeQueue, type QboCallReason } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { isQboId, qboItems } from "@/plugins/quickbooks/connection/client";
import { getConnection } from "@/plugins/quickbooks/connection/connection";
import { QboError } from "@/plugins/quickbooks/connection/endpoints";
import { getRosterSource } from "@/plugins/quickbooks/books/source";
import { toCents } from "@/lib/cents";
import { isCalendarDate } from "@/lib/seasons/progress";
import { ROSTER_LOCK } from "@/plugins/quickbooks/books/shape";
import { ROSTER_MOVED } from "@/lib/seasons/roster-lock";
import { LIVE_BILLS } from "@/plugins/quickbooks/bills/rules";
import { LIST_KEY } from "./run-keys";
import { lockBooksAs } from "@/plugins/quickbooks/books/lock";

export type ItemOp = { actor: Actor; ip: string | null; permission?: string };
export type Item = { qboId: string; name: string; type: string | null; active: boolean };
type Done = { ok: true; count?: number } | { ok: false; errors: string[] };
/** A read of the list: how many, and the rows it answered with, as kept (a newer answer's may be kept in their place). */
type Read = { ok: true; count: number; rows: ReadItem[] } | { ok: false; errors: string[] };
export type ReadItem = { qboId: string; name: string; type: string | null; active: boolean; description: string; unitPriceCents: number | null; qtyOnHand: number | null };
const refuse = (...errors: string[]): { ok: false; errors: string[] } => ({ ok: false, errors });
const GONE = "That isn't there any more. Reload the page.";
/** Why a payment's product can't be changed once someone has been billed for it. */
export const PRODUCT_BILLED = "People have been billed for this payment as this product, so it can't be changed. Void their invoices in QuickBooks and check who to bill again, or add a new payment.";
/** A category groups products in QuickBooks and is never on an invoice line: it is not offered. */
const NOT_SOLD = new Set(["Category"]);
const text = (v: unknown, max: number): string | null => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);

/**
 * What the club's store reads of an item (the store spec's section 9, slice Q1): its description, price, whether it is
 * taxable, an Inventory item's count while it tracks one, and its category (what its full name has before the last
 * colon). Each null when QuickBooks gave nothing usable; its words are QuickBooks text, kept as text.
 */
export function storeFieldsOf(r: Record<string, unknown>): { description: string; unitPriceCents: number | null; taxable: boolean | null; qtyOnHand: number | null; category: string | null } {
  const price = toCents(r.UnitPrice);
  const full = typeof r.FullyQualifiedName === "string" ? r.FullyQualifiedName : "";
  const qty = typeof r.QtyOnHand === "number" && Number.isFinite(r.QtyOnHand) ? Math.max(0, Math.min(1_000_000, Math.floor(r.QtyOnHand))) : null;
  return {
    description: typeof r.Description === "string" ? r.Description.slice(0, 4000) : "",
    unitPriceCents: price !== null && price >= 0 && price <= 10_000_000 ? price : null,
    taxable: typeof r.Taxable === "boolean" ? r.Taxable : null,
    qtyOnHand: r.Type === "Inventory" && r.TrackQtyOnHand === true ? qty : null,
    category: full.includes(":") ? text(full.slice(0, full.lastIndexOf(":")).replace(/:/g, " › "), 200) : null,
  };
}

/** The products and services as last read from the company the roster cache came from, by name. Another company's are never listed. */
export async function listItems(tx?: Tx): Promise<Item[]> {
  const source = await getRosterSource(tx);
  if (source === null) return [];
  return (tx ?? db).select({ qboId: qboItem.qboId, name: qboItem.name, type: qboItem.type, active: qboItem.active }).from(qboItem)
    .where(eq(qboItem.realmId, source)).orderBy(asc(qboItem.name), asc(qboItem.qboId));
}

/**
 * The items whose words the store took from QuickBooks since `at` for a change staff asked for (Change in QuickBooks,
 * ../store/item-change.ts), whether it was made or refused as someone had changed the item there, by the database's clock: an answer asked for before then may still hold their old words and price, so it never takes the
 * place of what QuickBooks answered then. A time ahead of the clock counts for nothing. `retired`: those made inactive
 * from the portal since, and not brought back after (../store/item-retire.ts); `kept`: every other.
 */
export async function itemsChangedSince(tx: Tx, realmId: string, at: string): Promise<{ kept: string[]; retired: string[] }> {
  const rows = await tx.select({ id: sql<string>`${writeQueue.request}->>'itemQboId'`, active: sql<string | null>`${writeQueue.request}->>'active'` }).from(writeQueue).where(and(eq(writeQueue.realmId, realmId),
    sql`${writeQueue.request}->>'op' in ('store_item_update', 'store_item_active')`, sql`(${writeQueue.request}->>'keptAt')::timestamptz > ${at}::timestamptz`, sql`(${writeQueue.request}->>'keptAt')::timestamptz <= clock_timestamp()`))
    .orderBy(sql`(${writeQueue.request}->>'keptAt')::timestamptz`);
  const last = new Map<string, boolean>();
  for (const r of rows) last.set(r.id, r.active === null ? (last.get(r.id) ?? true) : r.active === "true");
  return { kept: [...last].filter(([, active]) => active).map(([id]) => id), retired: [...last].filter(([, active]) => !active).map(([id]) => id) };
}

/** When the whole list was last read, or null: its oldest row's, as a checkout or a new item can make one of them newer. */
export async function itemsReadAt(): Promise<string | null> {
  const [row] = await db.select({ at: sql<Date | null>`min(${qboItem.readAt})` }).from(qboItem);
  return row?.at ? new Date(row.at).toISOString() : null;
}

/**
 * Reads the products and services from QuickBooks (`select * from Item`, strictly) and replaces the stored list. Only
 * from the company the roster cache came from; the list is saved under the roster lock and only if that is still the
 * company, so a change of company while QuickBooks answered keeps nothing of the old one. An answer with nothing to
 * keep never replaces a stored list that holds items, as the roster refresh never believes an empty roster over one
 * that holds customers: a company doesn't lose every product at once, and the requirements would then name them by
 * number. Staff press for it (Read the list from QuickBooks); the worker's daily read of every family also asks, at
 * its own pace (`pace`, src/plugins/quickbooks/money-job.ts), and so does the store's (src/plugins/quickbooks/store/catalog.ts;
 * `retry` false: a failed request isn't sent again).
 */
export async function readItems(o: ItemOp & { reason: QboCallReason; pace?: () => Promise<void>; retry?: boolean; signal?: AbortSignal }): Promise<Read> {
  const c = await getConnection();
  const realmId = await getRosterSource();
  if (!c?.realmId || !c.refreshTokenCiphertext || realmId === null || realmId !== c.realmId) {
    return refuse("QuickBooks needs to be connected, and its roster read, before its products and services can be listed. See QuickBooks under Settings.");
  }
  // When it is asked for, by the database's clock: answers can come back in any order, so each item is the newest
  // answer's. One kept since (an item the portal has just made there, a checkout's count, a later read) stands.
  const [clock] = await db.execute<{ at: string }>(sql`select clock_timestamp()::text as at`);
  const began = sql`${clock!.at}::timestamptz`;
  let raw: Record<string, unknown>[];
  try {
    raw = await qboItems({ reason: o.reason, realmId, retry: o.retry ?? true, ...(o.signal ? { signal: o.signal } : {}), ...(o.pace ? { pace: o.pace } : {}) });
  } catch (e) {
    const code = e instanceof QboError ? e.code : "unexpected";
    await writeAudit({ actor: o.actor, action: "money.items.read.failed", permission: o.permission, targetType: "qbo_item", ip: o.ip, after: { code } });
    return refuse(`QuickBooks couldn't be asked for its products and services just now. Try again in a little while. (${code})`);
  }
  const seen = new Set<string>();
  const answered = raw.flatMap((r) => {
    const qboId = text(r.Id, 32), type = text(r.Type, 40);
    if (qboId === null || !isQboId(qboId) || seen.has(qboId) || (type !== null && NOT_SOLD.has(type))) return [];
    seen.add(qboId);
    return [{ qboId, name: text(r.Name, 200) ?? text(r.FullyQualifiedName, 200) ?? `Item ${qboId}`, type, active: r.Active === true || r.Active === "true", realmId, ...storeFieldsOf(r) }];
  });
  return db.transaction(async (tx): Promise<Read> => {
    // A read that can be cut off (the store's) waits for the lock for a short time, and saves nothing once it has been.
    if (o.signal) await tx.execute(sql`select set_config('lock_timeout', '10s', true)`);
    await tx.execute(sql`select pg_advisory_xact_lock(${ROSTER_LOCK})`);
    if (o.signal?.aborted) return refuse("The read took too long. Try again in a little while.");
    if ((await getRosterSource(tx)) !== realmId) return refuse(ROSTER_MOVED);
    // A whole list asked for later is kept already, so this one is out of date, what it no longer names included: the
    // kept one is the answer. A time ahead of the clock is one put back, and counts for nothing.
    const [last] = await tx.select({ newer: sql<boolean>`coalesce((${setting.value}->>'at')::timestamptz > ${began} and (${setting.value}->>'at')::timestamptz <= clock_timestamp(), false)` })
      .from(setting).where(and(eq(setting.key, LIST_KEY), sql`${setting.value}->>'realmId' = ${realmId}`));
    if (last?.newer) {
      const kept = await tx.select().from(qboItem).where(eq(qboItem.realmId, realmId));
      return { ok: true, count: kept.length, rows: kept };
    }
    // What staff changed there from the portal since this was asked for stands: its words, and whether it is active.
    const changed = await itemsChangedSince(tx, realmId, clock!.at);
    const retired = new Set(changed.retired);
    const rows = answered.map((r) => (retired.has(r.qboId) ? { ...r, active: false } : r));
    if (rows.length === 0) {
      const [held] = await tx.select({ n: sql<number>`count(*)::int`, active: sql<number>`(count(*) filter (where ${qboItem.active}))::int` }).from(qboItem).where(eq(qboItem.realmId, realmId));
      if ((held?.active ?? 0) > 0) { // a list whose every item is inactive is answered with none
        await writeAudit({ actor: o.actor, action: "money.items.read.failed", permission: o.permission, targetType: "qbo_item", ip: o.ip, after: { code: "no_items", kept: held!.n } }, tx);
        return refuse("QuickBooks answered with no products or services, though the portal has a list read from it before. The list was kept as it was. Try again in a little while. (no_items)");
      }
    }
    await tx.insert(setting).values({ key: LIST_KEY, value: { realmId, at: clock!.at } }).onConflictDoUpdate({ target: setting.key, set: { value: { realmId, at: clock!.at }, updatedAt: new Date() } });
    const stale = sql`(${qboItem.readAt} < ${began} or ${qboItem.readAt} > clock_timestamp())`;
    // Held in one order, the one a checkout's counts are kept in (store/counts.ts), so neither waits on the other in turn.
    await tx.select({ id: qboItem.qboId }).from(qboItem).orderBy(sql`length(${qboItem.qboId})`, sql`${qboItem.qboId} collate "C"`).for("update");
    await tx.delete(qboItem).where(or(ne(qboItem.realmId, realmId), and(stale, notInArray(qboItem.qboId, [...rows.map((r) => r.qboId), ...changed.kept])))); // one brought back since isn't in this answer
    const newer = changed.kept.length ? sql`${qboItem.qboId} in (${sql.join(changed.kept.map((id) => sql`${id}`), sql`, `)})` : sql`false`;
    const words = (kept: AnyColumn, given: string) => sql`case when ${newer} then ${kept} else ${sql.raw(`excluded.${given}`)} end`;
    for (let i = 0; i < rows.length; i += 500) {
      await tx.insert(qboItem).values(rows.slice(i, i + 500).map((r) => ({ ...r, readAt: began }))).onConflictDoUpdate({ target: qboItem.qboId, set: { // a count asked for since (a checkout's) stays; its words are this list's
        realmId: sql`excluded.realm_id`,
        name: words(qboItem.name, "name"), type: sql`excluded.type`, active: sql`excluded.active`, description: words(qboItem.description, "description"),
        unitPriceCents: words(qboItem.unitPriceCents, "unit_price_cents"), taxable: words(qboItem.taxable, "taxable"), category: sql`excluded.category`,
        qtyOnHand: sql`case when ${stale} then excluded.qty_on_hand else ${qboItem.qtyOnHand} end`, readAt: sql`case when ${stale} then excluded.read_at else ${qboItem.readAt} end` } });
    }
    // One retired from the portal that QuickBooks has active again (made so there) is no longer a retired item.
    const marked = await tx.select({ id: storeItem.id, sourceId: storeItem.sourceId }).from(storeItem).where(and(eq(storeItem.source, "quickbooks"), isNotNull(storeItem.retiredAt)));
    const active = new Set(rows.filter((r) => r.active).map((r) => r.qboId)), again = marked.filter((m) => m.sourceId !== null && active.has(m.sourceId)).map((m) => m.id);
    if (again.length) await tx.update(storeItem).set({ retiredAt: null, updatedAt: new Date() }).where(inArray(storeItem.id, again));
    await writeAudit({ actor: o.actor, action: "money.items.read", permission: o.permission, targetType: "qbo_item", ip: o.ip, after: { items: rows.length } }, tx);
    return { ok: true, count: rows.length, rows };
  });
}

export type PaidBy = { item: { qboId: string; name: string | null; active: boolean } | null; countFrom: string | null };
/** The product or service a payment requirement is met by, with its name when the stored list holds it, and the day its invoices count from. */
export async function requirementPaidBy(requirementId: string): Promise<PaidBy> {
  const [row] = await db.select({ itemQboId: requirement.itemQboId, countFrom: requirement.countInvoicesFrom }).from(requirement).where(eq(requirement.id, requirementId));
  if (!row?.itemQboId) return { item: null, countFrom: row?.countFrom ?? null };
  const source = await getRosterSource();
  const [item] = source === null ? [] : await db.select().from(qboItem).where(and(eq(qboItem.qboId, row.itemQboId), eq(qboItem.realmId, source)));
  return { item: { qboId: row.itemQboId, name: item?.name ?? null, active: item?.active ?? false }, countFrom: row.countFrom };
}

/** What staff changed of how a payment is met: a part left out stays as it is, whatever the page was drawn with. */
export type PaidByChange = { itemQboId?: string | null; countFrom?: string | null };
/**
 * Chooses the product or service a payment requirement is met by, from the stored list (or none, with null), and the
 * day its invoices count from (null: every invoice counts). Each is audited when it changes. Under the
 * roster lock and against the company the page was shown (`rosterTag`): the id is that company's. An item that is
 * inactive in QuickBooks can't be newly chosen.
 */
export async function chooseItem(requirementId: string, rosterTag: string, change: PaidByChange, o: ItemOp): Promise<Done> {
  if (typeof change.countFrom === "string" && !isCalendarDate(change.countFrom)) return refuse("Enter the date as a day on the calendar.");
  return db.transaction(async (tx): Promise<Done> => {
    if (!(await lockBooksAs(tx, rosterTag))) return refuse(ROSTER_MOVED);
    const [r] = await tx.select().from(requirement).where(eq(requirement.id, requirementId)).for("update");
    if (!r) return refuse(GONE);
    if (r.kind !== "payment") return refuse("Only a payment requirement is met by a product or service.");
    const { itemQboId = r.itemQboId, countFrom = r.countInvoicesFrom } = change;
    const items = await listItems(tx);
    const named = (id: string | null) => (id === null ? null : { qboId: id, name: items.find((i) => i.qboId === id)?.name ?? null });
    if (itemQboId !== null && itemQboId !== r.itemQboId) {
      const item = items.find((i) => i.qboId === itemQboId);
      if (!item) return refuse("That product or service isn't in the list read from QuickBooks. Read the list again and choose from it.");
      if (!item.active) return refuse("That product or service is inactive in QuickBooks. Choose another.");
    }
    if (r.itemQboId === itemQboId && r.countInvoicesFrom === countFrom) return { ok: true };
    // An invoice the portal made carries the product it was billed as: changed, the payment would no longer be met by it.
    if (r.itemQboId !== itemQboId) {
      const [billed] = await tx.select({ id: qboBill.id }).from(qboBill).where(and(eq(qboBill.requirementId, r.id), inArray(qboBill.state, [...LIVE_BILLS]))).limit(1);
      if (billed) return refuse(PRODUCT_BILLED);
    }
    await tx.update(requirement).set({ itemQboId, countInvoicesFrom: countFrom, updatedAt: new Date() }).where(eq(requirement.id, r.id));
    if (r.countInvoicesFrom !== countFrom) await writeAudit({ actor: o.actor, action: "season.requirement.update", permission: o.permission, targetType: "requirement", targetId: r.id, ip: o.ip,
      before: { title: r.title, countInvoicesFrom: r.countInvoicesFrom }, after: { title: r.title, countInvoicesFrom: countFrom } }, tx);
    if (r.itemQboId !== itemQboId) await writeAudit({ actor: o.actor, action: "season.requirement.item", permission: o.permission, targetType: "requirement", targetId: r.id, ip: o.ip,
      before: { title: r.title, item: named(r.itemQboId) }, after: { item: named(itemQboId) } }, tx);
    return { ok: true };
  });
}
