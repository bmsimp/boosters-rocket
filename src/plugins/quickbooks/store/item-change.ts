// Staff only: Change in QuickBooks (docs/superpowers/specs/2026-12-22-quickbooks-item-changes-design.md, slice I1), for
// staff who manage store items: a QuickBooks item's name, price, description or sales tax. It goes through the write
// queue (`store_item_update`, filed under no family): queued with its audit row in one transaction, tried once at once,
// then by the worker's queue job (../writes/queue.ts) through sendItemChange(). Every try reads that one item first and
// compares the fields staff changed: as they were when the Drawer opened, the change is sent with the version just read;
// as asked for already, it is done and nothing is sent; anything else is somebody's change in QuickBooks, never written
// over. Only those fields are sent. The store follows QuickBooks' answer, never what was typed. It is the only module
// that may name the client's item update (tests/unit/quickbooks-writes.test.ts). No parent code may import it
// (STAFF_ONLY_IMPORTS).
import "server-only";
import { and, asc, desc, eq, inArray, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { qboItem, requirement, season, seasonStep, storeItem, storeOption, writeQueue, type StoreItemChange, type StoreItemFields } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { formatMoney, toCents } from "@/lib/cents";
import { typedCents } from "@/lib/seasons/setup";
import { sourcePriceOf, sourceText } from "@/lib/store/rules";
import { shippingSetting } from "@/lib/store/shipping";
import { GROUP_PREFIX } from "@/lib/store/sync";
import { storeWhere } from "@/lib/store/where";
import { isItemName, isQboId, qboItemsById, qboUpdateItem, WORKER_ACTOR } from "@/plugins/quickbooks/connection/client";
import { requestIdOf } from "@/plugins/quickbooks/connection/request-id";
import { QboError } from "@/plugins/quickbooks/connection/endpoints";
import { classify } from "@/plugins/quickbooks/writes/write-rules";
import { ROSTER_LOCK } from "@/plugins/quickbooks/books/shape";
import { getRosterSource } from "@/plugins/quickbooks/books/source";
import { storeFieldsOf } from "@/plugins/quickbooks/money/items";
import { freeName, ITEM_COPY, lockForFinish, tryFailed, writableCompany, type ItemOp, type ItemStep } from "./item-create";

type Item = typeof writeQueue.$inferSelect;
/** An item's four fields as the Drawer holds them: the price as typed, and sales tax `taxable`, `exempt` or, not known, empty. */
export type ItemForm = { name: string; price: string; description: string; tax: string };
/** `now`: the item as QuickBooks has it, for the Drawer to show instead of what was typed. */
export type ChangeDone = ({ ok: true; message: string; status?: "waiting" | "attention" } | { ok: false; errors: string[] }) & { now?: ItemForm };

const TRY_TIMEOUT_MS = 10_000;
/** How long the try made at once holds a change before the worker may take it: longer than one try takes. */
const LEASE_MS = 5 * 60_000;
const short = (code: string) => code.slice(0, 40);
const refuse = (...errors: string[]): ChangeDone => ({ ok: false, errors });
export const isItemChange = (w: { op: string }): w is StoreItemChange => w.op === "store_item_update";

/** The words Change in QuickBooks answers with. */
export const CHANGE_COPY = {
  saved: "Saved in QuickBooks.",
  shown: "Saved in QuickBooks. Families see the change now.",
  differently: "QuickBooks saved this a little differently. Here is how it stands now.",
  waiting: "Saved, and on its way to QuickBooks. The store shows it once QuickBooks has it.",
  movedOn: "Someone changed this item in QuickBooks. Here is how it stands now. Check it, then save again.",
  inactive: "This item is inactive in QuickBooks, so nothing changed.",
  refused: (code: string) => `QuickBooks didn't take the change. Nothing changed. (${code.replace(/^fault_/, "")})`,
  notConnected: "QuickBooks needs to be connected before an item can be changed there. See QuickBooks under Settings.",
  gone: "That item isn't in the store any more. Reload the page.",
  nothing: "Nothing to save: you haven't changed anything.",
} as const;

/** An item's fields as the Drawer shows them. */
export const formOf = (f: StoreItemFields): ItemForm => ({ name: f.name, price: f.priceCents === null ? "" : (f.priceCents / 100).toFixed(2), description: f.description,
  tax: f.taxable === null ? "" : f.taxable ? "taxable" : "exempt" });

/** An item's fields as QuickBooks answers them, read as the list's own read does; null when it isn't this item, or can't be read. */
export function fieldsOf(raw: Record<string, unknown> | undefined, itemQboId: string): StoreItemFields | null {
  const name = typeof raw?.Name === "string" ? raw.Name.trim().slice(0, 200) : "";
  if (!raw || raw.Id !== itemQboId || !name) return null;
  const f = storeFieldsOf(raw);
  return { name, priceCents: f.unitPriceCents, description: f.description, taxable: f.taxable };
}

const KEYS = ["name", "priceCents", "description", "taxable"] as const;
type Key = (typeof KEYS)[number];
/** Whether two readings of a field are the same: a description by its words, as QuickBooks may end its lines another way. */
const same = (k: Key, a: StoreItemFields[Key] | undefined, b: StoreItemFields[Key] | undefined) => (k === "description" ? sourceText(a, 4000) === sourceText(b, 4000) : a === b);
const changedKeys = (w: StoreItemChange) => KEYS.filter((k) => w.change[k] !== undefined);
/** Whether every field staff changed reads, in QuickBooks, as in `as`. */
const reads = (w: StoreItemChange, live: StoreItemFields, as: Partial<StoreItemFields>) => changedKeys(w).every((k) => same(k, live[k], as[k]));

const taxWords = (t: boolean | null | undefined) => (t === null || t === undefined ? "not known" : t ? "taxable" : "tax exempt");
const priceWords = (c: number | null | undefined) => (c === null || c === undefined ? "no price" : formatMoney(c));
/** The fields staff changed, in words, from one reading of them: what an audit row keeps. */
const inWords = (w: StoreItemChange, f: Partial<StoreItemFields>) => Object.fromEntries(changedKeys(w).map((k): [string, string] =>
  (k === "priceCents" ? ["price", priceWords(f.priceCents)] : k === "taxable" ? ["salesTax", taxWords(f.taxable)] : [k, f[k] ?? ""])));

/** A queued change in words, for Reconciliation. Its names are QuickBooks text, shown as text only. */
export function describeItemChange(w: StoreItemChange): string {
  const parts = changedKeys(w).map((k) => (k === "name" ? `name to “${w.change.name}”` : k === "priceCents" ? `price from ${priceWords(w.was.priceCents)} to ${priceWords(w.change.priceCents)}`
    : k === "taxable" ? `sales tax to ${taxWords(w.change.taxable)}` : "description"));
  return `Change the store item “${w.was.name}” in QuickBooks: ${parts.join(", ")}`;
}

/** How the product shipping is billed as says its use, beside the payments an item is used for. */
export const SHIPPING_USE = "shipping store orders";

/** What else each of these QuickBooks items is used for: shipping store orders, then the payments it meets and the buy-outs it bills, this season's first. */
export async function itemUses(itemQboIds: readonly string[], tx?: Tx): Promise<Map<string, string[]>> {
  const uses = new Map<string, string[]>();
  if (itemQboIds.length === 0) return uses;
  const rows = await (tx ?? db).select({ item: requirement.itemQboId, title: requirement.title, season: season.name }).from(requirement)
    .innerJoin(seasonStep, eq(seasonStep.id, requirement.stepId)).innerJoin(season, eq(season.id, seasonStep.seasonId))
    .where(and(inArray(requirement.itemQboId, [...itemQboIds]), or(eq(requirement.kind, "payment"), and(eq(requirement.kind, "volunteer"), isNotNull(requirement.buyoutUnitCents)))))
    .orderBy(desc(season.isCurrent), desc(season.createdAt), asc(seasonStep.position), asc(requirement.position));
  const { product } = await shippingSetting(tx);
  if (product && itemQboIds.includes(product.id) && product.scope === (await getRosterSource(tx))) uses.set(product.id, [SHIPPING_USE]);
  for (const r of rows) uses.set(r.item!, [...(uses.get(r.item!) ?? []), `${r.title}, ${r.season}`]);
  return uses;
}

/** The queue's rows that change an item QuickBooks has: its fields, or whether it is active (./item-retire.ts). */
const CHANGES_ITEM = sql`${writeQueue.request}->>'op' in ('store_item_update', 'store_item_active')`;

/**
 * One change at a time for an item, whichever kind: a second press, or another staff member's, waits here until the
 * caller's transaction ends, then finds the first. Why it must wait for that one, in words, or null when none is open.
 */
export async function openChangeWords(tx: Tx, realmId: string, itemQboId: string, name: string): Promise<string | null> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('store_item_update'), hashtext(${itemQboId}))`);
  const [open] = await tx.select({ state: writeQueue.state }).from(writeQueue).where(and(eq(writeQueue.realmId, realmId), inArray(writeQueue.state, ["waiting", "stuck"]),
    CHANGES_ITEM, sql`${writeQueue.request}->>'itemQboId' = ${itemQboId}`)).limit(1);
  if (!open) return null;
  return open.state === "stuck" ? `An earlier change to ${name} needs a look on Reconciliation first.` : `A change to ${name} is already on its way to QuickBooks. You can change it again once QuickBooks has it.`;
}

/** The changes asked for and not yet in QuickBooks, by item, a retire or a bring back too: on their way, or stuck on Reconciliation. */
export async function openItemChanges(): Promise<Map<string, { id: string; name: string; stuck: boolean }>> {
  const realmId = await getRosterSource();
  if (realmId === null) return new Map();
  const rows = await db.select({ id: writeQueue.id, request: writeQueue.request, state: writeQueue.state }).from(writeQueue)
    .where(and(eq(writeQueue.realmId, realmId), inArray(writeQueue.state, ["waiting", "stuck"]), CHANGES_ITEM)).orderBy(writeQueue.createdAt);
  return new Map(rows.flatMap(({ id, request: r, state }) => (r.op === "store_item_update" || r.op === "store_item_active"
    ? [[r.itemQboId, { id, name: r.op === "store_item_update" ? r.was.name : r.name, stuck: state === "stuck" }] as const] : [])));
}

/** The store's row for a QuickBooks item it sells now: the item itself, or the group it is a size of. Null when it sells it no more. */
async function soldAs(tx: Tx, itemQboId: string): Promise<{ id: string } | null> {
  const [own] = await tx.select({ id: storeItem.id }).from(storeItem).where(and(eq(storeItem.source, "quickbooks"), eq(storeItem.sourceId, itemQboId), isNull(storeItem.goneAt)));
  if (own) return own;
  const [group] = await tx.select({ id: storeItem.id }).from(storeOption).innerJoin(storeItem, eq(storeItem.id, storeOption.itemId))
    .where(and(eq(storeItem.source, "quickbooks"), eq(storeOption.sourceId, itemQboId), isNull(storeItem.goneAt), isNull(storeOption.goneAt), sql`${storeItem.sourceId} like ${`${GROUP_PREFIX}%`}`));
  return group ?? null;
}

/** What staff changed, checked: only the fields that differ from what the Drawer showed (`was`), each problem in a sentence. */
function checkChange(typed: ItemForm, was: ItemForm): { ok: true; was: StoreItemFields; change: Partial<StoreItemFields> } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  const before: StoreItemFields = { name: was.name, priceCents: was.price === "" ? null : toCents(was.price), description: was.description, taxable: was.tax === "" ? null : was.tax === "taxable" };
  const change: Partial<StoreItemFields> = {};
  // A field left as it was drawn is never looked at again, whatever QuickBooks lets it hold that the portal wouldn't send.
  if (typed.name !== was.name) {
    const name = sourceText(typed.name, 200, { oneLine: true });
    if (!name) errors.push("Give the item a name.");
    else if (!isItemName(name)) errors.push("Give the item a name of 100 characters at most, with no colon.");
    else if (name !== before.name) change.name = name;
  }
  if (typed.price !== was.price) {
    const cents = typedCents(typed.price);
    if (cents === null || cents > 1_000_000) errors.push("Enter the price in dollars and cents, such as 18 or 18.00, up to $10,000.");
    else if (cents !== before.priceCents) change.priceCents = cents;
  }
  if (typed.description !== was.description) {
    if (typed.description.trim().length > 4000) errors.push("The description is too long (4,000 characters at most).");
    else if (!same("description", typed.description, was.description)) change.description = sourceText(typed.description, 4000);
  }
  if (typed.tax !== was.tax) {
    if (typed.tax !== "taxable" && typed.tax !== "exempt") errors.push("Choose Taxable or Tax exempt.");
    else change.taxable = typed.tax === "taxable";
  }
  return errors.length ? { ok: false, errors } : { ok: true, was: before, change };
}

/**
 * Change in QuickBooks: checks what was typed against what the Drawer showed (`was`, which the portal's list must still
 * agree with; the list's own row is what QuickBooks is asked about before anything is sent), queues the change with its audit row, and tries it once at once. Only for an item the store
 * sells now, while the store is in QuickBooks and a write can go to the roster's company; one open change for each item.
 */
export async function askItemChange(itemQboId: string, typed: ItemForm, was: ItemForm, o: ItemOp): Promise<ChangeDone> {
  if (!isQboId(itemQboId)) return refuse(CHANGE_COPY.gone);
  const c = checkChange(typed, was);
  if (!c.ok) return c;
  if (Object.keys(c.change).length === 0) return refuse(CHANGE_COPY.nothing);
  const queued = await db.transaction(async (tx): Promise<Item | ChangeDone | { taken: string; realmId: string }> => {
    await tx.execute(sql`set local lock_timeout = '10s'`);
    await tx.execute(sql`select pg_advisory_xact_lock_shared(${ROSTER_LOCK})`);
    await tx.execute(sql`set local lock_timeout to default`);
    const realmId = await writableCompany(tx);
    if (realmId === null) return refuse(CHANGE_COPY.notConnected);
    const at = await storeWhere(tx);
    if (at.kind !== "provider" || at.plugin.key !== "quickbooks") return refuse("Items are changed in QuickBooks here only while the club's store is in QuickBooks.");
    const keptRow = () => tx.select({ name: qboItem.name, priceCents: qboItem.unitPriceCents, description: qboItem.description, taxable: qboItem.taxable }).from(qboItem)
      .where(and(eq(qboItem.qboId, itemQboId), eq(qboItem.realmId, realmId)));
    const [named] = await keptRow();
    if (!named) return refuse(CHANGE_COPY.gone);
    const open = await openChangeWords(tx, realmId, itemQboId, named.name);
    if (open !== null) return refuse(open);
    const [kept] = await keptRow(); // again: one that was being made as this waited may have changed it
    if (!kept) return refuse(CHANGE_COPY.gone);
    const sold = await soldAs(tx, itemQboId);
    if (!sold) return refuse(CHANGE_COPY.gone);
    // What the item was comes from the list, never from the browser. Where the Drawer showed something else in a field
    // staff changed, the list has been read since: they look again, and QuickBooks needn't be asked.
    const write: StoreItemChange = { op: "store_item_update", itemQboId, was: kept, change: c.change };
    if (!reads(write, kept, c.was)) return { ...refuse(CHANGE_COPY.movedOn), now: formOf(kept) };
    if (c.change.name !== undefined) {
      const [taken] = await tx.select({ id: qboItem.qboId }).from(qboItem)
        .where(and(eq(qboItem.realmId, realmId), sql`${qboItem.qboId} <> ${itemQboId}`, sql`lower(${qboItem.name}) = lower(${c.change.name})`)).limit(1);
      if (taken) return { taken: c.change.name, realmId };
    }
    const [item] = await tx.insert(writeQueue).values({ realmId, request: write, targetQboId: null, familyId: null, studentId: null, sent: false, tries: 0, lastCode: null,
      nextTryAt: new Date(Date.now() + LEASE_MS), askedBy: o.staffUserId, askedByLabel: o.actor.label }).returning();
    await writeAudit({ actor: o.actor, action: "quickbooks.item.change.asked", permission: o.permission, targetType: "store_item", targetId: sold.id, ip: o.ip,
      before: inWords(write, write.was), after: { ...inWords(write, write.change), ...(await auditExtra(tx, item!, write)) } }, tx);
    return item!;
  });
  if ("taken" in queued) return refuse(ITEM_COPY.taken(queued.taken, await freeName(queued.taken, queued.realmId)));
  if ("ok" in queued) return queued;
  let r: Tried;
  try { r = await sendItemChange(queued, new Date(), { mayWait: false, actor: o.actor }); } catch { r = { step: "waiting" }; }
  const now = r.now ? { now: formOf(r.now) } : {};
  if (r.step === "done") return r.asAsked === false ? { ok: true, status: "attention", message: CHANGE_COPY.differently, ...now } : { ok: true, message: r.seen ? CHANGE_COPY.shown : CHANGE_COPY.saved, ...now };
  if (r.step === "refused") {
    if (r.code === MOVED_ON) return { ...refuse(CHANGE_COPY.movedOn), ...now };
    if (r.code === INACTIVE) return refuse(CHANGE_COPY.inactive);
    if (r.code === "fault_6240" && c.change.name !== undefined) return refuse(ITEM_COPY.taken(c.change.name, await freeName(c.change.name, queued.realmId)));
    return refuse(CHANGE_COPY.refused(r.code ?? "refused"));
  }
  return { ok: true, status: "waiting", message: CHANGE_COPY.waiting };
}

/** What each of a change's audit rows also keeps: the item, its queue row, and what else uses the item. */
async function auditExtra(tx: Tx, item: Item, w: StoreItemChange): Promise<Record<string, unknown>> {
  const usedFor = (await itemUses([w.itemQboId], tx)).get(w.itemQboId) ?? [];
  return { itemQboId: w.itemQboId, queueId: item.id, ...(usedFor.length ? { usedFor: usedFor.slice(0, 20) } : {}) };
}

/** Someone changed one of the same fields in QuickBooks since the Drawer opened; and the item is inactive there, or gone. */
const MOVED_ON = "item_moved_on", INACTIVE = "item_inactive";
/** What a try came to. `seen`: families see a change. `asAsked` false: QuickBooks took it and answered another value. */
type Tried = { step: ItemStep; code?: string; now?: StoreItemFields; seen?: boolean; asAsked?: boolean };

/**
 * Keeps an item as QuickBooks has just answered it, in QuickBooks' list and in the store, in the caller's transaction,
 * which holds the roster lock and the queue's row: then the catalog's lock, the sizes in id order, and the list's row,
 * the order a read takes them in. Its count and when that was read are left alone. Its own size, or a group's, takes the
 * price. Of sizes kept here, only one whose price staff left blank (`price_follows`) does, as after a read of the catalog:
 * a price of 0 or none is no price to follow, so it keeps its last. Whether families see any of it.
 */
export async function keep(tx: Tx, realmId: string, itemQboId: string, live: StoreItemFields): Promise<{ storeItemId: string | null; seen: boolean }> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('store_sync'), hashtext('quickbooks'))`);
  const sizes = await tx.select({ id: storeOption.id, was: storeOption.priceCents, itemId: storeItem.id, shown: storeItem.shown, optionGone: storeOption.goneAt, itemGone: storeItem.goneAt }).from(storeOption)
    .innerJoin(storeItem, eq(storeItem.id, storeOption.itemId)).where(and(eq(storeItem.source, "quickbooks"), or(eq(storeOption.sourceId, itemQboId), and(eq(storeItem.sourceId, itemQboId), eq(storeItem.ownSizes, true), eq(storeOption.priceFollows, true), isNull(storeOption.goneAt)))))
    .orderBy(asc(storeOption.id)).for("update", { of: storeOption });
  await tx.update(qboItem).set({ name: live.name, description: live.description, unitPriceCents: live.priceCents, taxable: live.taxable }).where(and(eq(qboItem.qboId, itemQboId), eq(qboItem.realmId, realmId)));
  const now = new Date(), priceCents = sourcePriceOf(live.priceCents);
  let seen = false;
  // A price of 0 or none never sells anything: the next read takes such an item out of the store, but for one with sizes kept here.
  if (priceCents !== null && sizes.length) {
    seen = sizes.some((s) => s.shown && s.optionGone === null && s.itemGone === null && s.was !== priceCents);
    await tx.update(storeOption).set({ priceCents, updatedAt: now }).where(and(inArray(storeOption.id, sizes.map((s) => s.id)), ne(storeOption.priceCents, priceCents)));
  }
  const [own] = await tx.select().from(storeItem).where(and(eq(storeItem.source, "quickbooks"), eq(storeItem.sourceId, itemQboId))).for("update");
  if (own) {
    const name = sourceText(live.name, 200, { oneLine: true }) || own.name, description = sourceText(live.description, 4000);
    seen ||= own.shown && own.goneAt === null && (name !== own.name || (own.ownDescription === "" && description !== own.description));
    await tx.update(storeItem).set({ name, description, ...(own.ownSizes ? { sourcePriceCents: priceCents } : {}), updatedAt: now }).where(eq(storeItem.id, own.id));
  }
  const storeItemId = own && own.goneAt === null ? own.id : sizes.find((s) => s.optionGone === null && s.itemGone === null)?.itemId ?? own?.id ?? null;
  return { storeItemId, seen };
}

/** The change with the time the store took the item's words for it, which a read asked for earlier is held against (itemsChangedSince()). */
export const keptNow = sql`${writeQueue.request} || jsonb_build_object('keptAt', clock_timestamp())`;

/**
 * The change isn't made. At the press (`told`) the staff member reads why, so the queue's item is closed; on the
 * worker's try nobody is there to tell, so it is stuck, on Reconciliation and on its row. `live`, when QuickBooks was
 * read and holds something else, is kept in the store, so staff look at the item as it stands. This try's send, if it
 * came to one, changed nothing, so whether the item may have been sent is as it was before it.
 */
async function refused(item: Item, w: StoreItemChange, code: string, actor: Actor, told: boolean, live?: StoreItemFields): Promise<Tried> {
  const went = await db.transaction(async (tx) => {
    if (!(await lockForFinish(tx, item)) || (await getRosterSource(tx)) !== item.realmId) return false;
    const now = new Date(), state = told ? "given_up" as const : "stuck" as const;
    await tx.update(writeQueue).set({ state, sent: item.sent, lastCode: short(code), tries: item.tries + 1, lastTriedAt: now, nextTryAt: null, finishedAt: told ? now : null, updatedAt: now,
      ...(live ? { request: keptNow } : {}) }).where(eq(writeQueue.id, item.id));
    const storeItemId = live ? (await keep(tx, item.realmId, w.itemQboId, live)).storeItemId : (await soldAs(tx, w.itemQboId))?.id ?? null;
    await writeAudit({ actor, action: "roster.write.refused", targetType: "write_queue", targetId: item.id,
      before: { state: item.state, tries: item.tries }, after: { state, code: short(code), op: w.op } }, tx);
    await writeAudit({ actor, action: "quickbooks.item.change.refused", targetType: "store_item", targetId: storeItemId ?? undefined, before: inWords(w, w.was),
      after: { ...inWords(w, w.change), code: short(code), ...(live ? { inQuickBooks: inWords(w, live) } : {}), ...(await auditExtra(tx, item, w)) } }, tx);
    return true;
  });
  return went ? { step: "refused", code, now: live } : { step: "stuck", code };
}

/**
 * QuickBooks has the change: the queue's item done, and the store as QuickBooks answered, in one transaction. One given
 * up meanwhile changes nothing: the next read of QuickBooks brings the change in.
 */
async function finished(item: Item, w: StoreItemChange, live: StoreItemFields, how: "sent" | "found", actor: Actor): Promise<Tried> {
  return db.transaction(async (tx): Promise<Tried> => {
    if (!(await lockForFinish(tx, item)) || (await getRosterSource(tx)) !== item.realmId) return { step: "stuck" };
    const { storeItemId, seen } = await keep(tx, item.realmId, w.itemQboId, live);
    await tx.update(writeQueue).set({ state: "done", lastIntuitTid: null, resultQboId: w.itemQboId, tries: item.tries + 1, lastTriedAt: new Date(), nextTryAt: null,
      finishedAt: new Date(), updatedAt: new Date(), request: keptNow }).where(eq(writeQueue.id, item.id));
    await writeAudit({ actor, action: "roster.write.done", targetType: "write_queue", targetId: item.id,
      before: { state: item.state, tries: item.tries }, after: { state: "done", how, tries: item.tries + 1, op: w.op, resultQboId: w.itemQboId } }, tx);
    await writeAudit({ actor, action: "quickbooks.item.changed", targetType: "store_item", targetId: storeItemId ?? undefined,
      before: inWords(w, w.was), after: { ...inWords(w, live), how, ...(await auditExtra(tx, item, w)) } }, tx);
    return { step: "done", now: live, seen, asAsked: reads(w, live, w.change) };
  });
}

/**
 * One try of a queued change: the worker's queue job (`mayWait`) and the try made at once. One read of that item, then
 * at most one write. After a lost answer the next try's read shows whether QuickBooks has the change; it is sent again
 * only from the very version it was sent with, so a late one can't land twice, nor over a change made there since.
 */
export async function sendItemChange(item: Item, now: Date, o: { mayWait: boolean; actor?: Actor }): Promise<Tried> {
  const w = item.request;
  if (!isItemChange(w)) throw new Error("sendItemChange: not a store item change");
  const actor = o.actor ?? WORKER_ACTOR, told = !o.mayWait;
  let raw: Record<string, unknown> | undefined;
  try {
    // Only those QuickBooks still has active answer (qboItemsById()).
    [raw] = await qboItemsById([w.itemQboId], { reason: "store_items", realmId: item.realmId, timeoutMs: TRY_TIMEOUT_MS, ...(told ? { failFast: true } : {}) });
  } catch (e) {
    if (!(e instanceof QboError)) throw e;
    return tryFailed(item, `check_${e.code}`, item.sent, now, actor, e.tid); // nothing sent by this try
  }
  if (!raw || raw.Active === false) return refused(item, w, INACTIVE, actor, told);
  const live = fieldsOf(raw, w.itemQboId);
  const syncToken = typeof raw.SyncToken === "string" && /^\d{1,20}$/.test(raw.SyncToken) ? raw.SyncToken : null;
  if (!live || syncToken === null) return tryFailed(item, "check_bad_answer", item.sent, now, actor);
  if (reads(w, live, w.change)) return finished(item, w, live, "found", actor);
  if (!reads(w, live, w.was)) return refused(item, w, MOVED_ON, actor, told, live);
  // It may have been sent before, and the item has changed there since: that send may have been made and then undone, by
  // someone who meant to. It isn't sent over that.
  if (item.sent && w.sentVersion !== undefined && w.sentVersion !== syncToken) return refused(item, w, MOVED_ON, actor, told, live);
  // Marked as maybe sent before it goes, only while it is still waiting: one given up meanwhile sends nothing.
  const [still] = await db.update(writeQueue).set({ sent: true, request: { ...w, sentVersion: syncToken }, updatedAt: new Date() }).where(and(eq(writeQueue.id, item.id), eq(writeQueue.state, "waiting"))).returning({ id: writeQueue.id });
  if (!still) return { step: "stuck" };
  let answer: Record<string, unknown>;
  try {
    const { priceCents, taxable, ...words } = w.change;
    const change = { ...words, ...(typeof priceCents === "number" ? { priceCents } : {}), ...(typeof taxable === "boolean" ? { taxable } : {}) };
    // Intuit's request ID: the item's key and exactly what is sent, the version among it.
    answer = await qboUpdateItem(w.itemQboId, syncToken, change, { realmId: item.realmId, reason: "store_items", mayWait: o.mayWait, timeoutMs: TRY_TIMEOUT_MS, signal: AbortSignal.timeout(TRY_TIMEOUT_MS * 1.5),
      requestId: requestIdOf(item.requestKey, "item.update", { itemQboId: w.itemQboId, syncToken, change }) });
  } catch (e) {
    if (!(e instanceof QboError)) throw e;
    const f = classify(e.code);
    // Stale: the item changed between this try's read and its write, which changed nothing. The next try reads it again.
    if (f.kind === "retry" || f.kind === "stale") return tryFailed(item, e.code, item.sent || (f.kind === "retry" && f.sent), now, actor, e.tid);
    // A refusal the portal made itself, before anything was sent, may go through once the connection is mended.
    if (f.kind === "not_connected" || f.kind === "needs_admin" || f.kind === "other_company") return tryFailed(item, e.code, item.sent, now, actor, e.tid);
    return refused(item, w, e.code, actor, told);
  }
  const got = fieldsOf(answer, w.itemQboId);
  return got ? finished(item, w, got, "sent", actor) : tryFailed(item, "bad_answer", true, now, actor);
}
