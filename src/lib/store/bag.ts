// Privacy: a family's bag and its checkout (docs/superpowers/specs/2026-11-29-store-plugin-design.md, section 2, the
// owner's answer 4). Every write takes the family from the session (ctx.familyId) and nothing else: an item's or a
// size's id from a form is looked for only among the items shown now, a bag line's id only in this family's bag, and
// "For" only among this family's active students (studentsStillIn()). Checkout takes no id at all: it reads the
// family's own bag again, under locks, makes one order with a line for each, holds the stock and empties the bag in
// one transaction with its audit row (an order to ship keeps the address typed for it, checked by checkAddress()), and only then asks the store's plugin for a payment page, so nothing is held open
// across the outside call. The order itself is placed by ./place.ts, the one way for a family and for the public shop. Parent code (PARENT_CODE_ELSEWHERE in tests/integration/page-guards.test.ts).
import "server-only";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { setting, storeBagCode, storeBagLine, storeItem, storeOption, storeOrder, storeOrderAddress, storeOrderLine } from "@/lib/db/schema";
import { takeRateLimit } from "@/lib/parents/rate-limit";
import { writeAudit } from "@/lib/audit/log";
import { asAppStudentId, type AppFamilyId, type AppStudentId } from "@/lib/families/ids";
import { activeFamilyOf, studentsStillIn } from "@/lib/families/session-family";
import { parentActor } from "@/lib/parents/sessions";
import { isUuid } from "@/lib/seasons/ids";
import { formatMoney } from "@/lib/cents";
import { codeInBag, codesTaken, codeTyped, discountFor } from "./codes";
import { NO_CODE } from "./code-words";
import { bagToPay, forChoices, myBag } from "./my-store";
import { closeWithoutPage, NO_COUNT, payingOn, placeOrder, type Fresh, type Placed } from "./place";
import { leftOf, MAX_BAG_LINES, MAX_QUANTITY, STORE_WHERE_KEY } from "./rules";
import { bagShipping, removeAddressOf } from "./shipping";
import { pickupOnlyWords, type ShipAddress } from "./shipping-rules";
import { payWayOf, sourceOf, storeWhere } from "./where";

/** Who is acting: the session's family and guardian, from the guard alone. */
export type Shopper = { familyId: AppFamilyId; parentId: string; email: string; ip: string | null };
export type Done = { ok: true; message: string } | { ok: false; errors: string[] };

const NOT_NOW: Done = { ok: false, errors: ["The store isn't open right now."] };
const GONE: Done = { ok: false, errors: ["That isn't in the store any more. Reload the page to see what is."] };

/** The family's bag lines are touched by one family at a time: both guardians may press at once. */
const lockBag = (tx: Tx, familyId: AppFamilyId) => tx.execute(sql`select pg_advisory_xact_lock(hashtext('store_bag'), hashtext(${String(familyId)}))`);

/** "For": a student of this family who is active, or the family. Null for anything else. */
async function forOf(tx: Tx, familyId: AppFamilyId, forKey: string): Promise<{ id: AppStudentId | null } | null> {
  if (forKey === "family") return { id: null };
  if (!isUuid(forKey)) return null;
  const id = asAppStudentId(forKey);
  return (await studentsStillIn(familyId, [id], tx)).has(forKey) ? { id } : null;
}

/**
 * Adds sizes of one shown item to the family's bag, for one person: each size with a quantity above 0, added to the
 * line it already has (up to MAX_QUANTITY). Refused, changing nothing, when a size isn't the item's or has fewer left
 * than the bag would then hold.
 */
export async function addToBag(who: Shopper, itemId: string, picks: readonly { optionId: string; quantity: number }[], forKey: string): Promise<Done & { added?: number }> {
  return db.transaction(async (tx) => {
    if (!(await activeFamilyOf(who.familyId, tx))) return NOT_NOW;
    const w = await storeWhere(tx);
    const source = sourceOf(w);
    if (!source) return NOT_NOW;
    const [item] = await tx.select({ id: storeItem.id, name: storeItem.name }).from(storeItem)
      .where(and(eq(storeItem.id, itemId), eq(storeItem.source, source), eq(storeItem.shown, true), isNull(storeItem.goneAt)));
    if (!item) return GONE;
    const wanted = picks.filter((p) => p.quantity > 0);
    if (wanted.length === 0) return { ok: false, errors: ["Choose how many of a size you'd like."] };
    const forWhom = await forOf(tx, who.familyId, forKey);
    if (!forWhom) return { ok: false, errors: ["Choose who it's for."] };
    await lockBag(tx, who.familyId);
    const options = await tx.select().from(storeOption)
      .where(and(eq(storeOption.itemId, item.id), inArray(storeOption.id, wanted.map((p) => p.optionId)), isNull(storeOption.goneAt))).orderBy(asc(storeOption.id)).for("update");
    if (options.length !== wanted.length) return GONE;
    // A size its source counts is never sold at the booster table (checkout says the same, below).
    const counted = options.find((o) => o.stockAtSource);
    if (counted && (await payWayOf(w, tx, { familyId: who.familyId, itemIds: [item.id] }))?.kind === "table") {
      return { ok: false, errors: [`${item.name}, ${counted.name} can't be paid for at the booster table. Ask the club about it.`] };
    }
    const lines = await tx.select().from(storeBagLine).where(eq(storeBagLine.familyId, who.familyId));
    const sameFor = (l: typeof lines[number]) => (l.forStudentId === null ? forWhom.id === null : String(l.forStudentId) === String(forWhom.id));
    const newLines = wanted.filter((p) => !lines.some((l) => l.optionId === p.optionId && sameFor(l))).length;
    if (lines.length + newLines > MAX_BAG_LINES) return { ok: false, errors: [`Your bag holds ${MAX_BAG_LINES} lines at most. Check out what's in it first.`] };
    let added = 0;
    for (const p of wanted) {
      const o = options.find((x) => x.id === p.optionId)!;
      const line = lines.find((l) => l.optionId === o.id && sameFor(l));
      const total = Math.min(MAX_QUANTITY, (line?.quantity ?? 0) + p.quantity);
      // What is left counts every line of this size in the bag, whoever each is for: checkout holds them all at once.
      const others = lines.filter((l) => l.optionId === o.id && l !== line).reduce((n, l) => n + l.quantity, 0);
      const left = leftOf(o);
      if (left !== null && total + others > left) {
        return { ok: false, errors: [left === 0 ? `${o.name} is sold out.` : `Only ${left} of ${o.name} ${left === 1 ? "is" : "are"} left.`] };
      }
      if (line) await tx.update(storeBagLine).set({ quantity: total, updatedAt: new Date() }).where(eq(storeBagLine.id, line.id));
      else await tx.insert(storeBagLine).values({ familyId: who.familyId, optionId: o.id, forStudentId: forWhom.id, quantity: total, addedBy: who.parentId });
      added += total - (line?.quantity ?? 0);
    }
    const forName = (await forChoices(who.familyId, tx))?.find((c) => c.key === (forWhom.id === null ? "family" : String(forWhom.id)))?.label ?? "";
    return { ok: true, added, message: `Added ${added} ${added === 1 ? "piece" : "pieces"} of ${item.name}${forWhom.id === null ? "" : ` for ${forName}`} to your bag.` };
  });
}

/** Changes how many of one line of the family's bag: 0 takes it out. The line is looked for in this family's bag alone. */
export async function setBagQuantity(who: Shopper, lineId: string, quantity: number): Promise<Done> {
  return db.transaction(async (tx) => {
    await lockBag(tx, who.familyId);
    const [line] = await tx.select().from(storeBagLine).where(and(eq(storeBagLine.id, lineId), eq(storeBagLine.familyId, who.familyId)));
    if (!line) return { ok: false, errors: ["That isn't in your bag any more."] };
    if (quantity === 0) {
      await tx.delete(storeBagLine).where(eq(storeBagLine.id, line.id));
      // The bag's code goes with its last line.
      const [left] = await tx.select({ id: storeBagLine.id }).from(storeBagLine).where(eq(storeBagLine.familyId, who.familyId)).limit(1);
      if (!left) await tx.delete(storeBagCode).where(eq(storeBagCode.familyId, who.familyId));
      return { ok: true, message: "Taken out of your bag." };
    }
    await tx.update(storeBagLine).set({ quantity, updatedAt: new Date() }).where(eq(storeBagLine.id, line.id));
    return { ok: true, message: "Your bag is up to date." };
  });
}

/**
 * Keeps the code a parent typed with the family's bag, in place of any it had, if it works for what is in it now
 * (discountFor()). Any that doesn't gets the one answer, whatever the reason, and leaves the bag as it is. Limited per
 * person before anything is read, right or wrong, so codes can't be found by trying them.
 */
export async function putCodeInBag(who: Shopper, typed: string): Promise<Done> {
  const take = await takeRateLimit("store_code_parent", who.parentId);
  if (take !== "taken") {
    if (take === "first_refusal") await writeAudit({ actor: parentActor({ id: who.parentId, email: who.email }), action: "store.code.limited", ip: who.ip });
    return { ok: false, errors: ["You've tried several codes in a short while. Try again in a few minutes."] };
  }
  return db.transaction(async (tx): Promise<Done> => {
    if (!(await activeFamilyOf(who.familyId, tx))) return NOT_NOW;
    const w = await storeWhere(tx);
    if (!(await codesTaken(w, tx))) return NOT_NOW;
    await lockBag(tx, who.familyId);
    const codeId = await codeTyped(typed, tx);
    // The lines that can go as this family pays.
    const going = ((await bagToPay(who.familyId, w, tx))?.bag.lines ?? []).filter((l) => l.problem === null);
    const discount = codeId && await discountFor(who.familyId, codeId, going.map((l) => ({ itemId: l.itemId, itemName: l.itemName, cents: l.priceCents * l.quantity })), { tx });
    if (!discount) return { ok: false, errors: [NO_CODE] };
    const code = { codeId: discount.codeId, addedBy: who.parentId };
    await tx.insert(storeBagCode).values({ familyId: who.familyId, ...code }).onConflictDoUpdate({ target: storeBagCode.familyId, set: { ...code, createdAt: new Date() } });
    return { ok: true, message: `${discount.words} takes ${formatMoney(discount.cents)} off.` };
  });
}

/** Takes the code out of the family's bag. */
export async function takeCodeOut(who: Shopper): Promise<Done> {
  return db.transaction(async (tx) => {
    await lockBag(tx, who.familyId);
    await tx.delete(storeBagCode).where(eq(storeBagCode.familyId, who.familyId));
    return { ok: true as const, message: "Code removed." };
  });
}

/** What a checkout answers: where to send the browser next (the payment page, or the order's own page), or why not. */
export type CheckoutDone = { ok: true; go: string; orderId: string } | { ok: false; errors: string[] };

/**
 * The source's own counts, now, of the sizes in this family's bag that it counts (QuickBooks' Inventory items): its
 * catalog is read too seldom for them, and QuickBooks takes an order for more than it has. Asked outside any
 * transaction, and only for a bag that could go as it is, paid through the source: any other is refused anyway, with
 * nothing asked. Null when the source couldn't be asked; undefined when there was nothing to ask.
 */
async function freshCountsFor(who: Shopper, seenStamp: string, toShip: boolean): Promise<Fresh | null | undefined> {
  const w = await storeWhere();
  const source = w.kind === "provider" ? w.plugin.slots["store.catalog"]?.counts : undefined;
  if (!source) return undefined;
  const bag = await myBag(who.familyId, w);
  if (!bag.ready) return undefined;
  const way = await payWayOf(w, undefined, { familyId: who.familyId, itemIds: bag.lines.map((l) => l.itemId) });
  const offer = toShip ? await bagShipping(bag.lines, way) : null;
  if (offer !== null && offer.kind !== "offered") return undefined;
  if ((offer ? bag.stampToShip(offer.cents) : bag.stamp) !== seenStamp) return undefined;
  // A code leaves nothing to pay, shipping included: such an order is refused, never sent there.
  if (bag.cantBeFree !== null && !offer?.cents) return undefined;
  const counted = await db.select({ sourceId: storeOption.sourceId }).from(storeBagLine).innerJoin(storeOption, eq(storeOption.id, storeBagLine.optionId))
    .where(and(eq(storeBagLine.familyId, who.familyId), eq(storeOption.stockAtSource, true)));
  const ids = [...new Set(counted.flatMap((c) => (c.sourceId ? [c.sourceId] : [])))];
  if (ids.length === 0 || way?.kind !== "accounting") return undefined;
  const before = await source.before();
  const answer = await source.fresh(ids);
  return answer === null ? null : { before, answer };
}

/**
 * Checks out the family's whole bag as one order. `seenStamp` is the bag's stamp as the Bag page drew it (bagStamp()):
 * a line or a price that changed since refuses the press, with the total as it now stands, rather than charging what
 * the family didn't see. Every line must be available and in stock, or nothing happens. Limited per person, since a
 * checkout may make a payment page at the club's store service. The setting that says where the store is is read
 * FOR SHARE, so Store settings (which takes it FOR UPDATE) can't move the store under a checkout.
 *
 * `shipTo`: the address to ship it to, already checked (checkAddress()), or null to pick it up. Whether the bag can ship
 * and what that costs is worked out here again, in the transaction; the stamp covers both. The address is kept with the
 * order and nowhere else: never the family's details or the audit row. The plugin is handed it only to work
 * out sales tax by it (payingOn()).
 */
export async function checkoutBag(who: Shopper, seenStamp: string, shipTo: ShipAddress | null = null): Promise<CheckoutDone> {
  const actor = parentActor({ id: who.parentId, email: who.email });
  const take = await takeRateLimit("store_checkout_parent", who.parentId);
  if (take !== "taken") {
    if (take === "first_refusal") await writeAudit({ actor, action: "store.checkout.limited", ip: who.ip });
    return { ok: false, errors: ["You've tried to check out several times in a short while. Try again in a little while."] };
  }
  const fresh = await freshCountsFor(who, seenStamp, shipTo !== null);
  if (fresh === null) return { ok: false, errors: [NO_COUNT] };
  const placed = await db.transaction(async (tx): Promise<Placed | { ok: false; errors: string[] }> => {
    if (!(await activeFamilyOf(who.familyId, tx))) return NOT_NOW as { ok: false; errors: string[] };
    await tx.select({ key: setting.key }).from(setting).where(eq(setting.key, STORE_WHERE_KEY)).for("share");
    const w = await storeWhere(tx);
    const source = sourceOf(w);
    if (!source || !(await payWayOf(w, tx))) return NOT_NOW as { ok: false; errors: string[] };
    await lockBag(tx, who.familyId);
    const lines = await tx.select().from(storeBagLine).where(eq(storeBagLine.familyId, who.familyId)).orderBy(asc(storeBagLine.createdAt), asc(storeBagLine.id));
    if (lines.length === 0) return { ok: false, errors: ["Your bag is empty."] };
    const choices = new Map(((await forChoices(who.familyId, tx)) ?? []).map((c) => [c.key, c.label]));
    const placed = await placeOrder(tx, {
      family: { id: who.familyId, parentId: who.parentId }, actor, ip: who.ip, w, seenStamp, fresh,
      lines: lines.map((l) => {
        const forKey = l.forStudentId === null ? "family" : String(l.forStudentId);
        return { key: l.id, optionId: l.optionId, quantity: l.quantity, forKey, forStudentId: l.forStudentId, forName: choices.get(forKey) ?? null };
      }),
      wayFor: async (itemIds) => (await payWayOf(w, tx, { familyId: who.familyId, itemIds }))!,
      extras: async (priced, way) => {
        // The bag's code, worked out again with its row locked, so its last use is taken once. One that stopped working is no
        // discount, and the stamp then refuses the total the family was shown.
        const kept = (await codesTaken(w, tx)) ? await codeInBag(who.familyId, tx) : null;
        const discount = kept && await discountFor(who.familyId, kept.codeId, priced.map((l) => ({ itemId: l.itemId, itemName: l.itemName, cents: l.priceCents * l.quantity })), { tx, lock: true });
        if (!shipTo) return { discount, shipCents: null };
        const offer = await bagShipping(priced, way, tx);
        if (offer.kind === "pickup_only") return { ok: false, errors: [pickupOnlyWords(offer.items, offer.more)] };
        if (offer.kind === "none") return { ok: false, errors: ["This order can't be shipped now. You can still pick it up."] };
        return { discount, shipCents: offer.cents };
      },
    });
    if ("ok" in placed) return placed;
    // A failed query's error names its values, and an error reaches the server's log: an address never does.
    if (shipTo) await tx.insert(storeOrderAddress).values({ orderId: placed.orderId, ...shipTo, line2: shipTo.line2 || null }).catch(() => { throw new Error("A store order's address could not be saved"); });
    await tx.delete(storeBagLine).where(eq(storeBagLine.familyId, who.familyId));
    await tx.delete(storeBagCode).where(eq(storeBagCode.familyId, who.familyId));
    return placed;
  });
  if ("ok" in placed) return placed;
  const { orderId } = placed;
  const r = await payingOn(placed, { ownPage: `/store/orders/${orderId}`, toldWho: true, shipTo, holdMs: null, actor, ip: who.ip, giveBack: (because) => giveBack(orderId, who, actor, because) });
  return r.ok ? { ...r, orderId } : r;
}

/**
 * An order whose payment page couldn't be made: cancelled, its stock no longer held, its address gone, its lines back in
 * the family's bag, and its code too, unless the family has put another in since. `because`: the plugin's word for the log.
 */
async function giveBack(orderId: string, who: Shopper, actor: ReturnType<typeof parentActor>, because?: string): Promise<void> {
  await db.transaction(async (tx) => {
    await lockBag(tx, who.familyId);
    const [mine] = await tx.select({ codeId: storeOrder.codeId }).from(storeOrder).where(and(eq(storeOrder.id, orderId), eq(storeOrder.familyId, who.familyId)));
    if (!mine || !(await closeWithoutPage(tx, orderId, actor, who.ip, because))) return;
    const lines = await tx.select().from(storeOrderLine).where(eq(storeOrderLine.orderId, orderId)).orderBy(asc(storeOrderLine.optionId));
    for (const l of lines) {
      const same = l.forStudentId === null ? isNull(storeBagLine.forStudentId) : eq(storeBagLine.forStudentId, l.forStudentId);
      const [had] = await tx.select().from(storeBagLine).where(and(eq(storeBagLine.familyId, who.familyId), eq(storeBagLine.optionId, l.optionId), same));
      if (had) await tx.update(storeBagLine).set({ quantity: Math.min(MAX_QUANTITY, had.quantity + l.quantity), updatedAt: new Date() }).where(eq(storeBagLine.id, had.id));
      else await tx.insert(storeBagLine).values({ familyId: who.familyId, optionId: l.optionId, forStudentId: l.forStudentId, quantity: l.quantity, addedBy: who.parentId });
    }
    // Its code goes back too, unless the family put another in meanwhile. The cancelled order is no use of it any more.
    if (mine.codeId !== null) await tx.insert(storeBagCode).values({ familyId: who.familyId, codeId: mine.codeId, addedBy: who.parentId }).onConflictDoNothing();
    await removeAddressOf(tx, orderId, actor);
  });
}
