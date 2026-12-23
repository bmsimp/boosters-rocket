// Staff only: Create an item in QuickBooks (docs/superpowers/specs/2026-11-29-store-plugin-design.md, section 9.4,
// slice Q1), for staff who manage store items. A new QuickBooks product or service with its name, price, description,
// income account and sales tax (Taxable or Tax exempt, which QuickBooks then applies on every invoice line), and for a
// company that counts stock, a product QuickBooks counts. It goes through the write queue (`store_item_create`, filed
// under no family): queued with its audit row in one transaction, tried once at once, then by the worker's queue job
// (../writes/queue.ts) through sendItemCreate(). A try that may have reached QuickBooks is marked `sent` before it goes,
// and before any second try the item is looked for by its name (unique among QuickBooks' items), so it is never made
// twice. What QuickBooks refuses is told in words and not queued; a refusal the portal made (not connected, waiting for
// an Admin, another company) waits to be tried again. Once made, the item is the store's at once, hidden, from
// QuickBooks' answer; one from before the store moved into QuickBooks (`fromItemId`, section 9.5) becomes it, keeping
// its sizes, photo and orders. A photo and sizes given with a new one (issue #343) are checked before anything is
// queued, wait with it, and are saved in the transaction that makes the store's row; QuickBooks is never sent them. It is the only module that may name the client's item write
// (tests/unit/quickbooks-writes.test.ts). No parent code may import it (STAFF_ONLY_IMPORTS).
import "server-only";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { qboItem, setting, storeItem, storeOption, writeQueue, type StoreItemWrite } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { clubToday } from "@/lib/settings/club";
import { typedCents } from "@/lib/seasons/setup";
import { isUuid } from "@/lib/seasons/ids";
import { formatMoney, toCents } from "@/lib/cents";
import { addToNewItem, checkSizes, keepPhotoForCreate, PHOTO_NOT_HELD } from "@/lib/store/catalog";
import { sourcePriceOf, sourceText } from "@/lib/store/rules";
import { storeWhere } from "@/lib/store/where";
import { isItemName, isQboId, qboAccountsById, qboCreateItem, qboItemsById, qboItemsNamed, WORKER_ACTOR } from "@/plugins/quickbooks/connection/client";
import { requestIdOf } from "@/plugins/quickbooks/connection/request-id";
import { errorNeedsAdmin, QboError } from "@/plugins/quickbooks/connection/endpoints";
import { getConnection } from "@/plugins/quickbooks/connection/connection";
import { afterFailedTry, classify } from "@/plugins/quickbooks/writes/write-rules";
import { ROSTER_LOCK } from "@/plugins/quickbooks/books/shape";
import { getRosterSource } from "@/plugins/quickbooks/books/source";
import { type BooksAccount, INCOME_KEY, storeBooks } from "./catalog";

type Item = typeof writeQueue.$inferSelect;
export type ItemStep = "done" | "waiting" | "stuck" | "refused";
/** A size as typed in the Drawer: a blank price follows QuickBooks', a blank stock isn't counted. */
export type NewSize = { name: string; price: string; stock: string };
/** What the Drawer sends: every field as typed, checked again here. `photo` (a held one's id) and `sizes`: the store's own, for a new item alone. */
export type ItemAsk = { photo?: string | null; sizes?: NewSize[];  name: string; price: string; description: string; incomeAccount: string; tax: string; kind: string; onHand: string; fromItemId: string | null };
export type ItemOp = { actor: Actor; ip: string | null; permission: string; staffUserId: string };
type Done = { ok: true; message: string; status?: "waiting" } | { ok: false; errors: string[] };

const SEND_TIMEOUT_MS = 10_000;
const READ_TIMEOUT_MS = 10_000;
/** How long the try made at once holds a new item before the worker may take it: longer than one try takes. */
const LEASE_MS = 5 * 60_000;
const short = (code: string) => code.slice(0, 40);
const refuse = (...errors: string[]): Done => ({ ok: false, errors });
export const isItemWrite = (w: { op: string }): w is StoreItemWrite => w.op === "store_item_create";

/** The words Create an item in QuickBooks answers with. */
export const ITEM_COPY = {
  made: (name: string) => `${name} is in QuickBooks. It's hidden in the store until you show it.`,
  waiting: "Saved, and on its way to QuickBooks. It shows here, hidden, once QuickBooks has it.",
  taken: (name: string, free: string) => `QuickBooks already has an item named ${name}. Try ${free}.`,
  refused: (code: string) => `QuickBooks didn't take the item. Check its name, price and account, then try again. (${code})`,
  accounts: "The accounts changed in QuickBooks, so nothing was made. Press Read items from QuickBooks, then check this form and try again.",
  noBooks: "Read items from QuickBooks first, so the portal knows your accounts.",
} as const;

/** Can a write go now: QuickBooks connected, not waiting for an Admin, and to the company the roster cache came from. */
export async function writableCompany(tx?: Tx): Promise<string | null> {
  const [c, source] = await Promise.all([getConnection(tx), getRosterSource(tx)]);
  return c?.realmId && c.refreshTokenCiphertext && !errorNeedsAdmin(c.lastError) && source === c.realmId ? source : null;
}

/** Whether an item could be made in QuickBooks now, for the Drawer: its form is drawn only then. */
export const canCreateItems = async (): Promise<boolean> => (await writableCompany()) !== null;

/** The items asked for and not yet in QuickBooks, oldest first, for Store items: on their way, or stuck on Reconciliation. */
export async function openItemCreates(): Promise<{ id: string; name: string; stuck: boolean; fromItemId: string | null }[]> {
  const realmId = await getRosterSource();
  if (realmId === null) return [];
  const rows = await db.select({ id: writeQueue.id, request: writeQueue.request, state: writeQueue.state }).from(writeQueue)
    .where(and(eq(writeQueue.realmId, realmId), inArray(writeQueue.state, ["waiting", "stuck"]), sql`${writeQueue.request}->>'op' = 'store_item_create'`)).orderBy(writeQueue.createdAt);
  return rows.flatMap((r) => (isItemWrite(r.request) ? [{ id: r.id, name: r.request.name, stuck: r.state === "stuck", fromItemId: r.request.fromItemId }] : []));
}

/** A name free among QuickBooks' items as last read: "Name (2)", "Name (3)"... */
export async function freeName(name: string, realmId: string): Promise<string> {
  const taken = new Set((await db.select({ name: qboItem.name }).from(qboItem).where(eq(qboItem.realmId, realmId))).map((r) => r.name.toLowerCase()));
  for (let n = 2; n < 100; n++) { const v = `${name.slice(0, 94)} (${n})`; if (!taken.has(v.toLowerCase())) return v; }
  return `${name.slice(0, 90)} (new)`;
}

/** The Drawer's fields, tidied and checked, every problem said in a sentence naming the field. */
async function checkAsk(a: ItemAsk, realmId: string): Promise<{ ok: true; write: StoreItemWrite } | { ok: false; errors: string[] }> {
  const errors: string[] = [];
  const name = sourceText(a.name, 200, { oneLine: true });
  if (!name) errors.push("Give the item a name.");
  else if (!isItemName(name)) errors.push("Give the item a name of 100 characters at most, with no colon.");
  const cents = typedCents(a.price);
  if (cents === null || cents > 1_000_000) errors.push("Enter the price in dollars and cents, such as 18 or 18.00, up to $10,000.");
  const description = sourceText(a.description, 4000);
  if (a.description.trim().length > 4000) errors.push("The description is too long (4,000 characters at most).");
  if (a.tax !== "taxable" && a.tax !== "exempt") errors.push("Choose Taxable or Tax exempt.");
  if (!["product", "service", "counted"].includes(a.kind)) errors.push("Choose what it is.");
  const books = await storeBooks();
  if (!books) return { ok: false, errors: [...errors, ITEM_COPY.noBooks] };
  const income = books.accounts.find((x) => x.id === a.incomeAccount && x.type === "Income");
  if (!income) errors.push("Choose the income account its sales go to.");
  let inventory: StoreItemWrite["inventory"] = null;
  // An item from before keeps its own sizes and stock, counted here: QuickBooks' count would never reach them.
  if (a.kind === "counted" && a.fromItemId !== null) errors.push("This item's stock is counted here. Choose Product or Service.");
  else if (a.kind === "counted") {
    // QuickBooks' own two, by the names it gives them: never another account of the same kind, as staff don't choose these.
    const named = (type: BooksAccount["type"], name: string) => {
      const all = books.accounts.filter((x) => x.type === type && x.name.toLowerCase() === name.toLowerCase());
      return all.length === 1 ? all[0] : undefined; // two by one name (sub-accounts): never a guess
    };
    const assetAccount = named("Other Current Asset", "Inventory Asset"), costAccount = named("Cost of Goods Sold", "Cost of Goods Sold");
    const onHand = a.onHand.trim();
    if (books.tracksQuantity === null) errors.push("QuickBooks hasn't said whether it counts stock. Press Read items from QuickBooks, then try again.");
    else if (books.tracksQuantity !== true) errors.push("Your QuickBooks doesn't count stock. Choose Product or Service.");
    else if (!assetAccount || !costAccount) errors.push("QuickBooks needs an Inventory Asset account and a Cost of Goods Sold account to count stock. Add them in QuickBooks, or choose Product.");
    if (!/^\d{1,6}$/.test(onHand) || Number(onHand) > 100_000) errors.push("Enter how many you have now as a whole number.");
    if (assetAccount && costAccount && /^\d{1,6}$/.test(onHand)) {
      inventory = { qtyOnHand: Number(onHand), startDate: await clubToday(), assetAccountQboId: assetAccount.id, assetAccountName: assetAccount.name,
        expenseAccountQboId: costAccount.id, expenseAccountName: costAccount.name };
    }
  }
  if (name && isItemName(name)) {
    const [taken] = await db.select({ name: qboItem.name }).from(qboItem).where(and(eq(qboItem.realmId, realmId), sql`lower(${qboItem.name}) = lower(${name})`));
    if (taken) errors.push(ITEM_COPY.taken(name, await freeName(name, realmId)));
  }
  // The store's own: a blank price follows the item's, always above 0. One that couldn't be read is said once, above.
  const sizes = checkSizes((a.sizes ?? []).map((s) => ({ id: null, name: s.name, price: s.price, stock: s.stock, stockWas: null })), { booksName: "QuickBooks", priceCents: cents ?? 1, last: new Map() });
  errors.push(...sizes.errors);
  if (errors.length || cents === null || !income) return { ok: false, errors };
  const photo = a.photo ?? null;
  const additions = photo === null && sizes.sizes.length === 0 ? {}
    : { additions: { photo, sizes: sizes.sizes.map((s) => ({ name: s.name, priceCents: s.follows ? null : s.priceCents, stock: s.stock })) } };
  return { ok: true, write: { op: "store_item_create", name, type: a.kind === "service" ? "Service" : a.kind === "counted" ? "Inventory" : "NonInventory", priceCents: cents,
    description, incomeAccountQboId: income.id, incomeAccountName: income.name, taxable: a.tax === "taxable", inventory, fromItemId: a.fromItemId, ...additions } };
}

/**
 * Create an item in QuickBooks: checks every field again, queues the create with its audit row, and tries it once at
 * once. Only while the club's store is in QuickBooks and a write can go to the roster's company.
 */
export async function askItemCreate(a: ItemAsk, o: ItemOp): Promise<Done> {
  const w = await storeWhere();
  if (w.kind !== "provider" || w.plugin.key !== "quickbooks") return refuse("Items are made in QuickBooks here only while the club's store is in QuickBooks.");
  const realmId = await writableCompany();
  if (realmId === null) return refuse("QuickBooks needs to be connected before an item can be made there. See QuickBooks under Settings.");
  if (a.fromItemId !== null && !isUuid(a.fromItemId)) return refuse("That item isn't waiting to be made in QuickBooks any more. Reload the page.");
  // The form has no such fields: an item from before keeps its own, and QuickBooks counts a counted product as one size.
  const sized = (a.sizes ?? []).length > 0;
  if ((a.fromItemId !== null && (sized || (a.photo ?? null) !== null)) || (a.kind === "counted" && sized)) return refuse("That didn't go through. Reload the page and try again.");
  const c = await checkAsk(a, realmId);
  if (!c.ok) return c;
  const queued = await db.transaction(async (tx): Promise<Item | Done> => {
    await tx.execute(sql`set local lock_timeout = '10s'`);
    await tx.execute(sql`select pg_advisory_xact_lock_shared(${ROSTER_LOCK})`);
    await tx.execute(sql`set local lock_timeout to default`);
    if ((await writableCompany(tx)) !== realmId) return refuse("QuickBooks needs to be connected before an item can be made there. See QuickBooks under Settings.");
    const w = await storeWhere(tx);
    if (w.kind !== "provider" || w.plugin.key !== "quickbooks") return refuse("Items are made in QuickBooks here only while the club's store is in QuickBooks.");
    // One create at a time for a name, and for an item from before: a second press, or another staff member's, waits for
    // the first, then finds it on its way.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('store_item_create'), 0)`);
    const [waiting] = await tx.select({ id: writeQueue.id, state: writeQueue.state }).from(writeQueue).where(and(inArray(writeQueue.state, ["waiting", "stuck"]),
      sql`${writeQueue.request}->>'op' = 'store_item_create'`,
      sql`(lower(${writeQueue.request}->>'name') = lower(${c.write.name}) or (${c.write.fromItemId}::text is not null and ${writeQueue.request}->>'fromItemId' = ${c.write.fromItemId}::text))`)).limit(1);
    if (waiting?.state === "stuck") return refuse(`${c.write.name} was asked for before and needs a look on Reconciliation first.`);
    if (waiting) return refuse(`${c.write.name} is already on its way to QuickBooks. It shows here once QuickBooks has it.`);
    if (c.write.fromItemId !== null) {
      const [from] = await tx.select({ id: storeItem.id }).from(storeItem).where(and(eq(storeItem.id, c.write.fromItemId), eq(storeItem.source, "portal"), isNull(storeItem.goneAt)));
      if (!from) return refuse("That item isn't waiting to be made in QuickBooks any more. Reload the page.");
    }
    if (c.write.additions?.photo && !(await keepPhotoForCreate(tx, c.write.additions.photo, o.staffUserId))) return refuse(PHOTO_NOT_HELD);
    const [item] = await tx.insert(writeQueue).values({ realmId, request: c.write, targetQboId: null, familyId: null, studentId: null, sent: false, tries: 0, lastCode: null,
      nextTryAt: new Date(Date.now() + LEASE_MS), askedBy: o.staffUserId, askedByLabel: o.actor.label }).returning();
    await writeAudit({ actor: o.actor, action: "quickbooks.item.create.asked", permission: o.permission, targetType: "write_queue", targetId: item!.id, ip: o.ip,
      after: described(c.write) }, tx);
    return item!;
  });
  if ("ok" in queued) return queued;
  let r: { step: ItemStep; code?: string } = { step: "waiting" };
  try { r = await sendItemCreate(queued, new Date(), { mayWait: false, actor: o.actor }); } catch { r = { step: "waiting" }; }
  if (r.step === "done") return { ok: true, message: ITEM_COPY.made(c.write.name) };
  if (r.step === "refused") {
    return refuse(r.code === ACCOUNTS_CHANGED ? ITEM_COPY.accounts : r.code === "fault_6240" ? ITEM_COPY.taken(c.write.name, await freeName(c.write.name, realmId)) : ITEM_COPY.refused(r.code ?? "refused"));
  }
  return { ok: true, status: "waiting", message: ITEM_COPY.waiting };
}

/** What an audit row keeps of a create: its words, kind, price, account and sales tax, and what the store adds. */
const described = (w: StoreItemWrite) => ({ name: w.name, type: w.type, price: formatMoney(w.priceCents), incomeAccount: w.incomeAccountName, taxable: w.taxable,
  ...(w.inventory ? { onHand: w.inventory.qtyOnHand } : {}), ...(w.fromItemId ? { fromItem: w.fromItemId } : {}), ...(w.additions ? { photo: w.additions.photo !== null, sizes: w.additions.sizes } : {}) });

/** The roster lock shared, then the queue item: whether it is still waiting. A change of company holds the lock alone. */
export async function lockForFinish(tx: Tx, item: Item): Promise<boolean> {
  await tx.execute(sql`set local lock_timeout = '10s'`);
  await tx.execute(sql`select pg_advisory_xact_lock_shared(${ROSTER_LOCK})`);
  await tx.execute(sql`set local lock_timeout to default`);
  const [now] = await tx.select({ state: writeQueue.state }).from(writeQueue).where(eq(writeQueue.id, item.id)).for("update");
  return now?.state === "waiting";
}

const ACCOUNTS_CHANGED = "accounts_changed";
/**
 * Whether the accounts this item names are still what they were when staff pressed: each active, of its kind and by the
 * same name. The copy the form was drawn from may be a day old or more, so
 * QuickBooks is asked for these alone, just before each send, a worker's too.
 */
async function accountsStand(w: StoreItemWrite, realmId: string, mayWait: boolean): Promise<boolean> {
  const need = [[w.incomeAccountQboId, "Income", w.incomeAccountName], ...(w.inventory ? [[w.inventory.assetAccountQboId, "Other Current Asset", w.inventory.assetAccountName],
    [w.inventory.expenseAccountQboId, "Cost of Goods Sold", w.inventory.expenseAccountName]] : [])] as const;
  const rows = await qboAccountsById([...new Set(need.map(([id]) => id!))], { reason: "store_items", realmId, timeoutMs: READ_TIMEOUT_MS, ...(mayWait ? {} : { failFast: true }) });
  return need.every(([id, type, name]) => {
    const a = rows.find((r) => r.Id === id);
    return a !== undefined && a.Active !== false && a.AccountType === type && typeof a.Name === "string" && a.Name.trim().slice(0, 200) === name;
  });
}

/** Why an item of this name isn't taken for the one asked for, each with its own next step for staff (Reconciliation). */
type NotIt = "other_item" | "item_in_category" | "item_tax" | "items_alike";
/**
 * Whether an item found by this name is the one this create asked for: active, and of its kind, price, sales tax and
 * accounts, and in no category, as the portal sends none. Any other, one the treasurer made or
 * this one changed since, is never taken for it: nothing more is sent, and staff say which it is. `but` leaves out one
 * check, to say that it alone is what differs.
 */
function isWhatWasAsked(raw: Record<string, unknown>, w: StoreItemWrite, but?: "category" | "tax"): boolean {
  const ref = (key: string) => (raw[key] as { value?: unknown } | null | undefined)?.value;
  return raw.Active !== false && (but === "category" || (!raw.ParentRef && raw.SubItem !== true)) && raw.Type === w.type && toCents(raw.UnitPrice) === w.priceCents && (but === "tax" || typeof raw.Taxable !== "boolean" || raw.Taxable === w.taxable)
    && ref("IncomeAccountRef") === w.incomeAccountQboId
    && (w.inventory === null || (raw.TrackQtyOnHand === true && ref("AssetAccountRef") === w.inventory.assetAccountQboId && ref("ExpenseAccountRef") === w.inventory.expenseAccountQboId));
}

/** A try that may go through later: the item waits for its next try, or is stuck once it is old or tried often. */
export async function tryFailed(item: Item, code: string, sent: boolean, now: Date, actor: Actor, tid: string | null = null): Promise<{ step: ItemStep; code: string }> {
  const next = afterFailedTry(item.tries + 1, item.createdAt, now);
  const went = await db.transaction(async (tx) => {
    if (!(await lockForFinish(tx, item))) return false;
    await tx.update(writeQueue).set({ state: next.state, lastCode: short(code), lastIntuitTid: tid, sent, tries: item.tries + 1, lastTriedAt: now,
      nextTryAt: next.state === "waiting" ? next.nextTryAt : null, updatedAt: new Date() }).where(eq(writeQueue.id, item.id));
    await writeAudit({ actor, action: next.state === "stuck" ? "roster.write.stuck" : "roster.write.retry", targetType: "write_queue", targetId: item.id,
      before: { state: item.state, tries: item.tries, code: item.lastCode }, after: { state: next.state, tries: item.tries + 1, code: short(code), sent, op: item.request.op } }, tx);
    return true;
  });
  return { step: went ? next.state : "stuck", code };
}

/**
 * QuickBooks refused the item; nothing is made in the store. At the press (`told`) the staff member reads why, so the
 * queue's item is closed. On the worker's try nobody is there to tell: it is stuck, and stays on Reconciliation and
 * Store items until someone settles it, still marked as maybe sent, so trying it again looks for the item first.
 */
async function refused(item: Item, w: StoreItemWrite, code: string, actor: Actor, told: boolean): Promise<{ step: ItemStep; code: string }> {
  await db.transaction(async (tx) => {
    if (!(await lockForFinish(tx, item))) return;
    await tx.update(writeQueue).set({ state: told ? "given_up" : "stuck", lastCode: short(code), tries: item.tries + 1, lastTriedAt: new Date(), nextTryAt: null, finishedAt: told ? new Date() : null, updatedAt: new Date() })
      .where(eq(writeQueue.id, item.id));
    await writeAudit({ actor, action: "roster.write.refused", targetType: "write_queue", targetId: item.id,
      before: { state: item.state, tries: item.tries }, after: { state: told ? "given_up" : "stuck", code: short(code), op: w.op } }, tx);
    await writeAudit({ actor, action: "quickbooks.item.create.refused", targetType: "write_queue", targetId: item.id, after: { ...described(w), code: short(code) } }, tx);
  });
  return { step: "refused", code };
}

/** An item as QuickBooks answers one: its id, name, kind, price, sales tax and count. Null when it can't be read. */
function itemOf(raw: Record<string, unknown>) {
  const qboId = typeof raw.Id === "string" && isQboId(raw.Id) ? raw.Id : null;
  const name = typeof raw.Name === "string" ? raw.Name.trim().slice(0, 200) : "";
  if (qboId === null || !name) return null;
  const price = toCents(raw.UnitPrice);
  return { qboId, name, type: typeof raw.Type === "string" ? raw.Type.slice(0, 40) : null, unitPriceCents: price !== null && price >= 0 && price <= 10_000_000 ? price : null,
    taxable: typeof raw.Taxable === "boolean" ? raw.Taxable : null,
    qtyOnHand: typeof raw.QtyOnHand === "number" && Number.isFinite(raw.QtyOnHand) ? Math.max(0, Math.floor(raw.QtyOnHand)) : null,
    description: typeof raw.Description === "string" ? raw.Description.slice(0, 4000) : "" };
}

/**
 * The item is made: the queue item done, QuickBooks' answer kept in its list, and the store's item made from it,
 * hidden (or the item from before made into it), with the income account kept as the next one's start, in one
 * transaction. The photo and sizes staff gave with it are saved there too, unless a catalog read made the row first and
 * someone has changed it since. An item given up meanwhile changes nothing: the next read of QuickBooks brings it in, hidden.
 */
async function made(item: Item, w: StoreItemWrite, raw: Record<string, unknown>, how: "sent" | "found", actor: Actor, askedAt: string | null = null): Promise<{ step: ItemStep }> {
  const got = itemOf(raw);
  if (!got) return tryFailed(item, "bad_answer", true, new Date(), actor);
  await db.update(writeQueue).set({ resultQboId: got.qboId, updatedAt: new Date() }).where(and(eq(writeQueue.id, item.id), isNull(writeQueue.resultQboId)));
  return db.transaction(async (tx) => {
    if (!(await lockForFinish(tx, item))) return { step: "stuck" as const };
    if ((await getRosterSource(tx)) !== item.realmId) return { step: "stuck" as const };
    const now = new Date();
    await tx.update(writeQueue).set({ state: "done", lastIntuitTid: null, resultQboId: got.qboId, tries: item.tries + 1, lastTriedAt: now, nextTryAt: null, finishedAt: now, updatedAt: now })
      .where(eq(writeQueue.id, item.id));
    await writeAudit({ actor, action: "roster.write.done", targetType: "write_queue", targetId: item.id,
      before: { state: item.state, tries: item.tries }, after: { state: "done", how, tries: item.tries + 1, op: w.op, resultQboId: got.qboId } }, tx);
    const counted = w.inventory !== null;
    const stock = counted ? (got.qtyOnHand ?? w.inventory!.qtyOnHand) : null;
    // The catalog read's own lock (src/lib/store/sync.ts), after the roster's, as a read takes them.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('store_sync'), hashtext('quickbooks'))`);
    // Any size it already has, before its row in the list, as a checkout takes them.
    await tx.select({ id: storeOption.id }).from(storeOption).innerJoin(storeItem, eq(storeItem.id, storeOption.itemId))
      .where(and(eq(storeItem.source, "quickbooks"), eq(storeOption.sourceId, got.qboId))).orderBy(asc(storeOption.id)).for("update", { of: storeOption });
    // One just made is dated now, so no read that began before it existed takes its place; one found, by when it was
    // looked for, so it takes the place of no newer answer (a checkout's count).
    const readAt = askedAt === null ? sql`clock_timestamp()` : sql`${askedAt}::timestamptz`;
    await tx.insert(qboItem).values({ qboId: got.qboId, name: got.name, type: got.type ?? w.type, active: true, description: got.description, unitPriceCents: got.unitPriceCents ?? w.priceCents,
      taxable: got.taxable ?? w.taxable, qtyOnHand: counted ? stock : null, category: null, realmId: item.realmId, readAt })
      .onConflictDoUpdate({ target: qboItem.qboId, ...(askedAt === null ? {} : { setWhere: sql`(${qboItem.readAt} < ${askedAt}::timestamptz or ${qboItem.readAt} > clock_timestamp())` }), set: { name: got.name, type: got.type ?? w.type, active: true, description: got.description, unitPriceCents: got.unitPriceCents ?? w.priceCents,
        taxable: got.taxable ?? w.taxable, qtyOnHand: counted ? stock : null, realmId: item.realmId, readAt } });
    let [already] = await tx.select({ id: storeItem.id }).from(storeItem).where(and(eq(storeItem.source, "quickbooks"), eq(storeItem.sourceId, got.qboId)));
    const [from] = w.fromItemId === null ? [] : await tx.select({ id: storeItem.id }).from(storeItem)
      .where(and(eq(storeItem.id, w.fromItemId), eq(storeItem.source, "portal"), isNull(storeItem.goneAt))).for("update");
    if (already && from) {
      // A read of QuickBooks got there first and made it a row of its own, hidden and new: that row is ended, so the item
      // from before, with its sizes, photo and orders, is the one that becomes it.
      await tx.update(storeOption).set({ sourceId: null, goneAt: now, updatedAt: now }).where(eq(storeOption.itemId, already.id));
      await tx.update(storeItem).set({ sourceId: sql`'ended-' || ${storeItem.id}::text`, shown: false, goneAt: now, updatedAt: now }).where(eq(storeItem.id, already.id));
      already = undefined;
    }
    let storeItemId = already?.id ?? null;
    if (!already && from) {
      // The item from before becomes it: the same row, so its sizes, prices, stock, photo and orders stay; its sizes are
      // kept here, each at the price it had, and staff may leave one blank to follow the new item's.
      const [moved] = await tx.update(storeItem).set({ source: "quickbooks", sourceId: got.qboId, ownSizes: true, sourcePriceCents: sourcePriceOf(got.unitPriceCents ?? w.priceCents), ownDescription: w.description, description: got.description, shown: false, name: got.name, updatedAt: now })
        .where(and(eq(storeItem.id, from.id), eq(storeItem.source, "portal"), isNull(storeItem.goneAt))).returning({ id: storeItem.id });
      storeItemId = moved?.id ?? null;
    }
    if (storeItemId === null) {
      const [{ top } = { top: 0 }] = await tx.select({ top: sql<number>`coalesce(max(${storeItem.place}), 0)::int` }).from(storeItem).where(eq(storeItem.source, "quickbooks"));
      const [row] = await tx.insert(storeItem).values({ source: "quickbooks", sourceId: got.qboId, name: got.name, description: got.description, shown: false, place: top + 1 }).returning({ id: storeItem.id });
      storeItemId = row!.id;
      await tx.insert(storeOption).values({ itemId: storeItemId, sourceId: got.qboId, name: "One size", priceCents: got.unitPriceCents ?? w.priceCents, stock, stockAtSource: counted, place: 1 });
    }
    const added = w.additions && w.fromItemId === null ? await addToNewItem(tx, storeItemId, w.additions, sourcePriceOf(got.unitPriceCents) ?? w.priceCents, actor) : null;
    const income = { realmId: item.realmId, accountId: w.incomeAccountQboId };
    await tx.insert(setting).values({ key: INCOME_KEY, value: income }).onConflictDoUpdate({ target: setting.key, set: { value: income, updatedAt: now } });
    await writeAudit({ actor, action: "quickbooks.item.created", targetType: "store_item", targetId: storeItemId, after: { ...described(w), itemQboId: got.qboId, how, queueId: item.id, ...(added === false ? { photoAndSizes: "not saved: the item was changed first" } : {}) } }, tx);
    return { step: "done" as const };
  });
}

/**
 * One try of a queued item create: the worker's queue job (`mayWait`) and the try made at once. One that may already
 * have reached QuickBooks (`sent`) is looked for first, by its id or its name, and taken as made when it is there and is what
 * was asked for; another item of its name waits for staff; only when there is none is it sent again.
 */
export async function sendItemCreate(item: Item, now: Date, o: { mayWait: boolean; actor?: Actor }): Promise<{ step: ItemStep; code?: string }> {
  const w = item.request;
  if (!isItemWrite(w)) throw new Error("sendItemCreate: not a store item write");
  const actor = o.actor ?? WORKER_ACTOR;
  if (item.sent) {
    // One read: the item's own, once QuickBooks has said its id, or the items of this exact name, inactive ones too.
    let all: Record<string, unknown>[];
    const [clock] = await db.execute<{ at: string }>(sql`select clock_timestamp()::text as at`);
    const read = { reason: "store_items" as const, realmId: item.realmId, timeoutMs: READ_TIMEOUT_MS, ...(o.mayWait ? {} : { failFast: true }) };
    try { all = item.resultQboId !== null ? await qboItemsById([item.resultQboId], read) : await qboItemsNamed(w.name, read); } catch (e) {
      if (!(e instanceof QboError)) throw e;
      return tryFailed(item, `check_${e.code}`, true, now, actor, e.tid);
    }
    const matches = all.filter((r) => (item.resultQboId !== null ? r.Id === item.resultQboId : typeof r.Name === "string" && r.Name.trim().toLowerCase() === w.name.toLowerCase()));
    const asked = item.resultQboId !== null ? matches : matches.filter((r) => isWhatWasAsked(r, w));
    const found = asked.length === 1 ? asked[0] : undefined; // never a choice between two
    if (found) return made(item, w, found, "found", actor, clock!.at);
    if (matches.length > 0) {
      const why: NotIt = asked.length > 1 ? "items_alike" : matches.some((r) => isWhatWasAsked(r, w, "category")) ? "item_in_category"
        : matches.some((r) => isWhatWasAsked(r, w, "tax")) ? "item_tax" : "other_item";
      return refused(item, w, why, actor, false);
    }
    if (item.resultQboId !== null) return tryFailed(item, "made_not_found", true, now, actor);
  }
  try {
    if (!(await accountsStand(w, item.realmId, o.mayWait))) return refused(item, w, ACCOUNTS_CHANGED, actor, !o.mayWait);
  } catch (e) {
    if (!(e instanceof QboError)) throw e;
    return tryFailed(item, `check_${e.code}`, item.sent, now, actor, e.tid); // nothing sent by this try
  }
  // Marked as maybe sent before it goes, only while it is still waiting, so whoever takes it next looks for it first.
  const [still] = await db.update(writeQueue).set({ sent: true, updatedAt: new Date() }).where(and(eq(writeQueue.id, item.id), eq(writeQueue.state, "waiting"))).returning({ id: writeQueue.id });
  if (!still) return { step: "stuck" };
  let answer: Record<string, unknown>;
  try {
    // Intuit's request ID: the item's key and exactly what is sent, so a try of the same create carries the same ID.
    const ask = { name: w.name, type: w.type, priceCents: w.priceCents, description: w.description, incomeAccountQboId: w.incomeAccountQboId, taxable: w.taxable, inventory: w.inventory };
    answer = await qboCreateItem(ask, { realmId: item.realmId, reason: "store_items", mayWait: o.mayWait, timeoutMs: SEND_TIMEOUT_MS, signal: AbortSignal.timeout(SEND_TIMEOUT_MS * 1.5),
      requestId: requestIdOf(item.requestKey, "item.create", ask) });
  } catch (e) {
    if (!(e instanceof QboError)) throw e;
    const f = classify(e.code);
    if (f.kind === "retry") return tryFailed(item, e.code, item.sent || f.sent, now, actor, e.tid);
    // A name taken, after a try that may have made it: it may be this very item, under a name QuickBooks tidied. It is
    // not given up as a refusal: it waits, and the next try looks for it again, or staff settle it on Reconciliation.
    if (f.kind === "duplicate" && item.sent) return tryFailed(item, e.code, true, now, actor, e.tid);
    // A refusal the portal made itself, before anything was sent, may go through once the connection is mended.
    if (f.kind === "not_connected" || f.kind === "needs_admin" || f.kind === "other_company") return tryFailed(item, e.code, item.sent, now, actor, e.tid);
    return refused(item, w, e.code, actor, !o.mayWait);
  }
  return made(item, w, answer, "sent", actor);
}
