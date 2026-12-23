// Staff only: Retire and Bring back (docs/superpowers/specs/2026-12-22-quickbooks-item-changes-design.md, slice I2), for
// staff who manage store items: a QuickBooks item made inactive there and gone from the store, or active again and back
// in the store, hidden. Each goes through the write queue (`store_item_active`, filed under no family) as a change does
// (./item-change.ts): queued with its audit row in one transaction, tried once at once, then by the worker's queue job
// (../writes/queue.ts) through sendItemActive(). Every try reads that one item first, active or not: already as asked, it
// is done and nothing is sent; otherwise what refuses a retire (the spec's section 5) is looked at again, and only
// `Active` is sent, with the version just read. The store's row is the same one throughout, so its photo, its sizes and
// the orders that name it stay. It is the only module that may name the client's write of it
// (tests/unit/quickbooks-writes.test.ts). No parent code may import it (STAFF_ONLY_IMPORTS).
import "server-only";
import { and, asc, desc, eq, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { qboItem, storeItem, storeOption, storeOrder, storeOrderLine, writeQueue, type StoreItemActive } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { sourcePriceOf } from "@/lib/store/rules";
import { GROUP_PREFIX } from "@/lib/store/sync";
import { storeWhere } from "@/lib/store/where";
import { isQboId, qboItemActiveOrNot, qboSetItemActive, WORKER_ACTOR } from "@/plugins/quickbooks/connection/client";
import { requestIdOf } from "@/plugins/quickbooks/connection/request-id";
import { QboError } from "@/plugins/quickbooks/connection/endpoints";
import { classify } from "@/plugins/quickbooks/writes/write-rules";
import { ROSTER_LOCK } from "@/plugins/quickbooks/books/shape";
import { getRosterSource } from "@/plugins/quickbooks/books/source";
import { storeFieldsOf } from "@/plugins/quickbooks/money/items";
import { CHANGE_COPY, fieldsOf, itemUses, keep, keptNow, openChangeWords } from "./item-change";
import { lockForFinish, tryFailed, writableCompany, type ItemOp, type ItemStep } from "./item-create";

type Item = typeof writeQueue.$inferSelect;
type Raw = Record<string, unknown>;
/** `waiting`: asked for, and on its way to QuickBooks. */
export type RetireDone = { ok: true; message: string; waiting: boolean } | { ok: false; errors: string[] };

const TRY_TIMEOUT_MS = 10_000;
/** How long the try made at once holds one before the worker may take it: longer than one try takes. */
const LEASE_MS = 5 * 60_000;
const short = (code: string) => code.slice(0, 40);
const refuse = (...errors: string[]): RetireDone => ({ ok: false, errors });
export const isItemActive = (w: { op: string }): w is StoreItemActive => w.op === "store_item_active";

/** The words Retire and Bring back answer with, beside a change's own (CHANGE_COPY). */
export const RETIRE_COPY = {
  unpaid: (n: number) => (n === 1 ? "1 order for this isn't paid yet. Retire it once it is." : `${n} orders for this aren't paid yet. Retire it once they are.`),
  sizeOf: (group: string) => `This is a size of ${group}. Ungroup the sizes first.`,
  group: "This is a group of sizes. Ungroup the sizes first.",
  counted: (n: number) => `QuickBooks still counts ${n} of these. Set the count to 0 there first.`,
  noPrice: "It has no price in QuickBooks. Make it active and give it a price there, then read the items again.",
  notRetired: "It isn't a retired item any more. Reload the page.",
  waiting: (active: boolean) => (active ? "On its way to QuickBooks. It comes back hidden once QuickBooks has it." : "On its way to QuickBooks. It stays in the store until QuickBooks has it."),
  notFound: "QuickBooks doesn't have this item any more.",
  elsewhere: "Items are retired here only while the club's store is in QuickBooks.",
} as const;

/** A queued retire or bring back in words, for Reconciliation. The name is QuickBooks text, shown as text only. */
export const describeItemActive = (w: StoreItemActive): string => (w.active ? `Bring back the store item “${w.name}”: make it active in QuickBooks` : `Retire the store item “${w.name}”: make it inactive in QuickBooks`);

/** Why it isn't sent: its short code, and the words for the staff member who pressed. */
type Why = { code: "item_unpaid" | "item_in_group" | "item_counted" | "item_no_price" | "item_moved_on" | "item_not_found"; words: string };

/**
 * What in the store would refuse a retire: how many orders not yet paid name any size of it, and the group it is a size
 * of. The catalog's lock first, as a grouping takes it, then its sizes, in id order, as a checkout holds them, so an
 * order or a group being made is seen or comes after.
 */
async function inStore(tx: Tx, itemQboId: string): Promise<{ unpaid: number; group: string | null }> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('store_sync'), hashtext('quickbooks'))`);
  const sizes = await tx.select({ id: storeOption.id, itemSource: storeItem.sourceId, itemName: storeItem.name, itemGone: storeItem.goneAt, gone: storeOption.goneAt }).from(storeOption)
    .innerJoin(storeItem, eq(storeItem.id, storeOption.itemId)).where(and(eq(storeItem.source, "quickbooks"), or(eq(storeOption.sourceId, itemQboId), eq(storeItem.sourceId, itemQboId))))
    .orderBy(asc(storeOption.id)).for("update", { of: storeOption });
  const group = sizes.find((s) => s.itemSource?.startsWith(GROUP_PREFIX) && s.itemGone === null && s.gone === null);
  const [open] = sizes.length === 0 ? [] : await tx.select({ n: sql<number>`count(distinct ${storeOrder.id})::int` }).from(storeOrder).innerJoin(storeOrderLine, eq(storeOrderLine.orderId, storeOrder.id))
    .where(and(inArray(storeOrder.state, ["waiting", "table"]), inArray(storeOrderLine.optionId, sizes.map((s) => s.id))));
  return { unpaid: open?.n ?? 0, group: group?.itemName ?? null };
}
async function storeRefuses(tx: Tx, itemQboId: string): Promise<Why | null> {
  const { unpaid, group } = await inStore(tx, itemQboId);
  if (group !== null) return { code: "item_in_group", words: RETIRE_COPY.sizeOf(group) };
  return unpaid > 0 ? { code: "item_unpaid", words: RETIRE_COPY.unpaid(unpaid) } : null;
}

/**
 * Retires one store item, or brings one back: queues it with its audit row, and tries it once at once. Only while the
 * store is in QuickBooks and a write can go to the roster's company; one open change for each item. `tryNow` false: it is
 * left for the worker, as QuickBooks hasn't just answered for the row before it in the same press.
 */
export async function askItemActive(storeItemId: string, active: boolean, o: ItemOp & { tryNow?: boolean }): Promise<RetireDone> {
  const queued = await db.transaction(async (tx): Promise<Item | RetireDone> => {
    await tx.execute(sql`set local lock_timeout = '10s'`);
    await tx.execute(sql`select pg_advisory_xact_lock_shared(${ROSTER_LOCK})`);
    await tx.execute(sql`set local lock_timeout to default`);
    const realmId = await writableCompany(tx);
    if (realmId === null) return refuse(CHANGE_COPY.notConnected);
    const at = await storeWhere(tx);
    if (at.kind !== "provider" || at.plugin.key !== "quickbooks") return refuse(RETIRE_COPY.elsewhere);
    const row = async () => (await tx.select().from(storeItem).where(and(eq(storeItem.id, storeItemId), eq(storeItem.source, "quickbooks"))))[0];
    const gone = active ? RETIRE_COPY.notRetired : CHANGE_COPY.gone;
    const named = await row();
    if (named?.sourceId?.startsWith(GROUP_PREFIX) && named.goneAt === null) return refuse(RETIRE_COPY.group);
    if (!named?.sourceId || !isQboId(named.sourceId)) return refuse(gone);
    const itemQboId = named.sourceId;
    const open = await openChangeWords(tx, realmId, itemQboId, named.name);
    if (open !== null) return refuse(open);
    const item = await row(); // again: one that was being made as this waited may have changed it
    if (!item || (active ? item.retiredAt === null || item.goneAt === null : item.goneAt !== null)) return refuse(gone);
    const why = active ? null : await storeRefuses(tx, itemQboId);
    if (why) return refuse(why.words);
    const write: StoreItemActive = { op: "store_item_active", itemQboId, active, name: item.name };
    const [made] = await tx.insert(writeQueue).values({ realmId, request: write, targetQboId: null, familyId: null, studentId: null, sent: false, tries: 0, lastCode: null,
      nextTryAt: new Date(Date.now() + (o.tryNow === false ? 0 : LEASE_MS)), askedBy: o.staffUserId, askedByLabel: o.actor.label }).returning();
    await writeAudit({ actor: o.actor, action: "quickbooks.item.change.asked", permission: o.permission, targetType: "store_item", targetId: item.id, ip: o.ip,
      before: { inQuickBooks: standing(!active) }, after: { inQuickBooks: standing(active), ...(await auditExtra(tx, made!, write)) } }, tx);
    return made!;
  });
  if ("ok" in queued) return queued;
  const waiting: RetireDone = { ok: true, waiting: true, message: RETIRE_COPY.waiting(active) };
  if (o.tryNow === false) return waiting;
  let r: Tried;
  try { r = await sendItemActive(queued, new Date(), { mayWait: false, actor: o.actor }); } catch { r = { step: "waiting" }; }
  if (r.step === "done") return { ok: true, waiting: false, message: active ? "Brought back, hidden." : "Retired." };
  if (r.step === "refused") return refuse(r.words ?? CHANGE_COPY.refused(r.code ?? "refused"));
  return waiting;
}

const standing = (active: boolean) => (active ? "active" : "inactive");
/** What each of its audit rows also keeps: the item, its queue row, and what else uses the item. */
async function auditExtra(tx: Tx, item: Item, w: StoreItemActive): Promise<Record<string, unknown>> {
  const usedFor = (await itemUses([w.itemQboId], tx)).get(w.itemQboId) ?? [];
  return { item: w.name, itemQboId: w.itemQboId, queueId: item.id, ...(usedFor.length ? { usedFor: usedFor.slice(0, 20) } : {}) };
}

/** What a try came to; `words`, when refused before sending, for whoever pressed. */
type Tried = { step: ItemStep; code?: string; words?: string };

/** The store's own rows of QuickBooks items, sold now or not. */
const ownRow = eq(storeItem.source, "quickbooks");

/**
 * It isn't made. At the press (`told`) the staff member reads why, so the queue's item is closed; on the worker's try it
 * is stuck, on Reconciliation. Nothing in the store changes. This try sent nothing that was taken, so whether the item
 * may have been sent is as it was before it.
 */
async function refused(item: Item, w: StoreItemActive, code: string, actor: Actor, told: boolean, words?: string): Promise<Tried> {
  const went = await db.transaction(async (tx) => {
    if (!(await lockForFinish(tx, item)) || (await getRosterSource(tx)) !== item.realmId) return false;
    const now = new Date(), state = told ? "given_up" as const : "stuck" as const;
    await tx.update(writeQueue).set({ state, sent: item.sent, lastCode: short(code), tries: item.tries + 1, lastTriedAt: now, nextTryAt: null, finishedAt: told ? now : null, updatedAt: now }).where(eq(writeQueue.id, item.id));
    const [own] = await tx.select({ id: storeItem.id }).from(storeItem).where(and(ownRow, eq(storeItem.sourceId, w.itemQboId)));
    await writeAudit({ actor, action: "roster.write.refused", targetType: "write_queue", targetId: item.id,
      before: { state: item.state, tries: item.tries }, after: { state, code: short(code), op: w.op } }, tx);
    await writeAudit({ actor, action: "quickbooks.item.change.refused", targetType: "store_item", targetId: own?.id, before: { inQuickBooks: standing(!w.active) },
      after: { inQuickBooks: standing(w.active), code: short(code), ...(await auditExtra(tx, item, w)) } }, tx);
    return true;
  });
  return went ? { step: "refused", code, words } : { step: "stuck", code };
}

/**
 * The item leaves the store, as a read that no longer gave it would take it out: its row kept, hidden and gone, with
 * its photo, sizes and place, and marked as retired from the portal; a group's size of it (one grouped meanwhile) gone
 * too. The words QuickBooks answers with aren't taken: it may add to an inactive item's name.
 */
async function takeOut(tx: Tx, realmId: string, itemQboId: string): Promise<string | null> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('store_sync'), hashtext('quickbooks'))`);
  const sizes = await tx.select({ id: storeOption.id, itemSource: storeItem.sourceId }).from(storeOption).innerJoin(storeItem, eq(storeItem.id, storeOption.itemId))
    .where(and(eq(storeItem.source, "quickbooks"), eq(storeOption.sourceId, itemQboId))).orderBy(asc(storeOption.id)).for("update", { of: storeOption });
  await tx.update(qboItem).set({ active: false }).where(and(eq(qboItem.qboId, itemQboId), eq(qboItem.realmId, realmId)));
  const now = new Date();
  const grouped = sizes.filter((s) => s.itemSource?.startsWith(GROUP_PREFIX)).map((s) => s.id);
  if (grouped.length) await tx.update(storeOption).set({ goneAt: now, updatedAt: now }).where(and(inArray(storeOption.id, grouped), isNull(storeOption.goneAt)));
  const [own] = await tx.update(storeItem).set({ shown: false, goneAt: sql`coalesce(${storeItem.goneAt}, ${now.toISOString()}::timestamptz)`, retiredAt: now, updatedAt: now })
    .where(and(ownRow, eq(storeItem.sourceId, itemQboId))).returning({ id: storeItem.id });
  return own?.id ?? null;
}

/**
 * The item is back: QuickBooks' answer in its list and in the store (keep(), as after a change), and the same row in the
 * store again, hidden, with its photo and sizes; one a read brought back meanwhile stays as staff have it since. A size
 * of it in a group comes back there, its own row staying out. Where its sizes are kept here, one staff removed stays so.
 * `sent`: the answer is to a write just made, so newer than any read asked for before now, which can't take it away.
 */
async function putBack(tx: Tx, realmId: string, itemQboId: string, raw: Raw, sent: boolean): Promise<string | null> {
  const live = fieldsOf(raw, itemQboId)!, f = storeFieldsOf(raw);
  await keep(tx, realmId, itemQboId, live);
  const words = { name: live.name, type: typeof raw.Type === "string" ? raw.Type.slice(0, 40) : null, active: true, description: live.description, unitPriceCents: live.priceCents, taxable: live.taxable, category: f.category, realmId };
  const count = { qtyOnHand: f.qtyOnHand, readAt: sql`clock_timestamp()` };
  await tx.insert(qboItem).values({ qboId: itemQboId, ...words, ...count }).onConflictDoUpdate({ target: qboItem.qboId, set: sent ? { ...words, ...count } : words });
  const now = new Date();
  const [own] = await tx.select({ id: storeItem.id, goneAt: storeItem.goneAt }).from(storeItem).where(and(ownRow, eq(storeItem.sourceId, itemQboId))).for("update");
  const sizes = await tx.select({ id: storeOption.id, itemId: storeOption.itemId }).from(storeOption).innerJoin(storeItem, eq(storeItem.id, storeOption.itemId)).where(and(ownRow, eq(storeItem.ownSizes, false), eq(storeOption.sourceId, itemQboId)));
  if (sizes.length) await tx.update(storeOption).set({ goneAt: null, updatedAt: now, ...(f.qtyOnHand === null ? {} : { stock: sql`${f.qtyOnHand}::int + ${storeOption.held}`, stockAtSource: true }) })
    .where(inArray(storeOption.id, sizes.map((s) => s.id)));
  if (!own) return null;
  const grouped = sizes.some((s) => s.itemId !== own.id);
  await tx.update(storeItem).set({ retiredAt: null, ...(grouped || own.goneAt === null ? {} : { goneAt: null, shown: false }), updatedAt: now }).where(eq(storeItem.id, own.id));
  return own.id;
}

/**
 * QuickBooks has it as asked: the queue's item done and the store following, in one transaction. One given up meanwhile
 * changes nothing: the next read of QuickBooks shows how the item stands.
 */
async function finished(item: Item, w: StoreItemActive, raw: Raw, how: "sent" | "found", actor: Actor): Promise<Tried> {
  return db.transaction(async (tx): Promise<Tried> => {
    if (!(await lockForFinish(tx, item)) || (await getRosterSource(tx)) !== item.realmId) return { step: "stuck" };
    // Orders placed since it was sent, its answer lost: QuickBooks has it already, so they are counted, not a refusal.
    const unpaid = w.active ? 0 : (await inStore(tx, w.itemQboId)).unpaid;
    const storeItemId = w.active ? await putBack(tx, item.realmId, w.itemQboId, raw, how === "sent") : await takeOut(tx, item.realmId, w.itemQboId);
    const now = new Date();
    await tx.update(writeQueue).set({ state: "done", lastIntuitTid: null, resultQboId: w.itemQboId, tries: item.tries + 1, lastTriedAt: now, nextTryAt: null, finishedAt: now, updatedAt: now, request: keptNow }).where(eq(writeQueue.id, item.id));
    await writeAudit({ actor, action: "roster.write.done", targetType: "write_queue", targetId: item.id,
      before: { state: item.state, tries: item.tries }, after: { state: "done", how, tries: item.tries + 1, op: w.op, resultQboId: w.itemQboId } }, tx);
    await writeAudit({ actor, action: w.active ? "quickbooks.item.brought_back" : "quickbooks.item.retired", targetType: "store_item", targetId: storeItemId ?? undefined,
      before: { inQuickBooks: standing(!w.active) }, after: { inQuickBooks: standing(w.active), how, ...(unpaid > 0 ? { unpaidOrders: unpaid } : {}), ...(await auditExtra(tx, item, w)) } }, tx);
    return { step: "done" };
  });
}

/** Whether an item reads as active, or null when its answer doesn't say. */
const activeOf = (raw: Raw): boolean | null => (typeof raw.Active === "boolean" ? raw.Active : null);

/**
 * One try: the worker's queue job (`mayWait`) and the try made at once. One read of that item, then at most one write.
 * After a lost answer the next try's read shows whether QuickBooks has it; it is sent again only from the very version it
 * was sent with, so one made and then undone there is never made over again.
 */
export async function sendItemActive(item: Item, now: Date, o: { mayWait: boolean; actor?: Actor }): Promise<Tried> {
  const w = item.request;
  if (!isItemActive(w)) throw new Error("sendItemActive: not a store item's retire or bring back");
  const actor = o.actor ?? WORKER_ACTOR, told = !o.mayWait;
  const no = (y: Why) => refused(item, w, y.code, actor, told, y.words);
  let raw: Raw | undefined;
  try {
    raw = await qboItemActiveOrNot(w.itemQboId, { reason: "store_items", realmId: item.realmId, timeoutMs: TRY_TIMEOUT_MS, ...(told ? { failFast: true } : {}) });
  } catch (e) {
    if (!(e instanceof QboError)) throw e;
    return tryFailed(item, `check_${e.code}`, item.sent, now, actor, e.tid); // nothing sent by this try
  }
  if (!raw) return no({ code: "item_not_found", words: RETIRE_COPY.notFound });
  const live = fieldsOf(raw, w.itemQboId), stands = activeOf(raw);
  const syncToken = typeof raw.SyncToken === "string" && /^\d{1,20}$/.test(raw.SyncToken) ? raw.SyncToken : null;
  if (!live || stands === null || syncToken === null) return tryFailed(item, "check_bad_answer", item.sent, now, actor);
  // An item with no price isn't sold: brought back, the next read would take it out again, unless its prices are kept here.
  if (w.active && sourcePriceOf(live.priceCents) === null) {
    const [own] = await db.select({ ownSizes: storeItem.ownSizes }).from(storeItem).where(and(ownRow, eq(storeItem.sourceId, w.itemQboId)));
    if (!own?.ownSizes) return no({ code: "item_no_price", words: RETIRE_COPY.noPrice });
  }
  if (stands === w.active) return finished(item, w, raw, "found", actor);
  if (item.sent && w.sentVersion !== undefined && w.sentVersion !== syncToken) return no({ code: "item_moved_on", words: CHANGE_COPY.refused("item_moved_on") });
  if (!w.active && raw.Type === "Inventory" && raw.TrackQtyOnHand === true) {
    if (typeof raw.QtyOnHand !== "number" || !Number.isFinite(raw.QtyOnHand)) return tryFailed(item, "check_bad_answer", item.sent, now, actor);
    if (raw.QtyOnHand !== 0) return no({ code: "item_counted", words: RETIRE_COPY.counted(raw.QtyOnHand) });
  }
  // The store is looked at again just before it goes, and the item marked as maybe sent in the same transaction, only
  // while it is still waiting: one given up meanwhile sends nothing.
  const go = await db.transaction(async (tx): Promise<"send" | "stop" | Why> => {
    if (!(await lockForFinish(tx, item))) return "stop";
    const why = w.active ? null : await storeRefuses(tx, w.itemQboId);
    if (why) return why;
    await tx.update(writeQueue).set({ sent: true, request: { ...w, sentVersion: syncToken }, updatedAt: new Date() }).where(eq(writeQueue.id, item.id));
    return "send";
  });
  if (go === "stop") return { step: "stuck" };
  if (go !== "send") return no(go);
  let answer: Raw;
  try {
    // Intuit's request ID: the item's key and exactly what is sent, the version among it.
    answer = await qboSetItemActive(w.itemQboId, syncToken, w.active, { realmId: item.realmId, reason: "store_items", mayWait: o.mayWait, timeoutMs: TRY_TIMEOUT_MS, signal: AbortSignal.timeout(TRY_TIMEOUT_MS * 1.5),
      requestId: requestIdOf(item.requestKey, "item.active", { itemQboId: w.itemQboId, syncToken, active: w.active }) });
  } catch (e) {
    if (!(e instanceof QboError)) throw e;
    const f = classify(e.code);
    // Stale: the item changed between this try's read and its write, which changed nothing. The next try reads it again.
    if (f.kind === "retry" || f.kind === "stale") return tryFailed(item, e.code, item.sent || (f.kind === "retry" && f.sent), now, actor, e.tid);
    // A refusal the portal made itself, before anything was sent, may go through once the connection is mended.
    if (f.kind === "not_connected" || f.kind === "needs_admin" || f.kind === "other_company") return tryFailed(item, e.code, item.sent, now, actor, e.tid);
    return refused(item, w, e.code, actor, told);
  }
  // An answer that isn't this item as asked proves nothing: the next try reads how it stands.
  return fieldsOf(answer, w.itemQboId) && activeOf(answer) === w.active ? finished(item, w, answer, "sent", actor) : tryFailed(item, "bad_answer", true, now, actor);
}

export type RetiredItem = { id: string; itemQboId: string; name: string; low: number; high: number; retiredAt: string };
/** The items retired from the portal and not brought back, newest first, whose names hold `q`. */
export async function retiredItems(q: string): Promise<RetiredItem[]> {
  const items = await db.select().from(storeItem).where(and(ownRow, isNotNull(storeItem.retiredAt), isNotNull(storeItem.goneAt))).orderBy(desc(storeItem.retiredAt), asc(storeItem.name), asc(storeItem.id));
  const listed = items.filter((i) => i.sourceId !== null && isQboId(i.sourceId) && i.name.toLowerCase().includes(q.toLowerCase()));
  const sizes = listed.length ? await db.select({ itemId: storeOption.itemId, price: storeOption.priceCents }).from(storeOption).where(and(inArray(storeOption.itemId, listed.map((i) => i.id)), isNull(storeOption.goneAt))) : [];
  return listed.map((i) => {
    const prices = sizes.filter((s) => s.itemId === i.id).map((s) => s.price);
    return { id: i.id, itemQboId: i.sourceId!, name: i.name, low: prices.length ? Math.min(...prices) : 0, high: prices.length ? Math.max(...prices) : 0, retiredAt: i.retiredAt!.toISOString() };
  });
}
