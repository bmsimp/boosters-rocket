// Privacy: a family's bag and its checkout (docs/superpowers/specs/2026-11-29-store-plugin-design.md, section 2, the
// owner's answer 4). Every write takes the family from the session (ctx.familyId) and nothing else: an item's or a
// size's id from a form is looked for only among the items shown now, a bag line's id only in this family's bag, and
// "For" only among this family's active students (studentsStillIn()). Checkout takes no id at all: it reads the
// family's own bag again, under locks, makes one order with a line for each, holds the stock and empties the bag in
// one transaction with its audit row (an order to ship keeps the address typed for it, checked by checkAddress()), and only then asks the store's plugin for a payment page, so nothing is held open
// across the outside call. Parent code (PARENT_CODE_ELSEWHERE in tests/integration/page-guards.test.ts).
import "server-only";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { env } from "@/env";
import { db, type Tx } from "@/lib/db/client";
import { setting, storeBagCode, storeBagLine, storeItem, storeOption, storeOrder, storeOrderAddress, storeOrderLine } from "@/lib/db/schema";
import { takeRateLimit } from "@/lib/parents/rate-limit";
import { writeAudit } from "@/lib/audit/log";
import { asAppStudentId, type AppFamilyId, type AppStudentId } from "@/lib/families/ids";
import { activeFamilyOf, studentsStillIn } from "@/lib/families/session-family";
import { parentActor } from "@/lib/parents/sessions";
import { isUuid } from "@/lib/seasons/ids";
import { formatMoney } from "@/lib/cents";
import type { StoreAnswer, StoreCheckoutAnswer, StoreCheckoutDiscount, StoreCountsBefore } from "@/plugins/types";
import { discountOver, moveStock } from "./apply";
import { codeInBag, codesOffered, codeTyped, discountFor, type Discount } from "./codes";
import { NO_CODE } from "./code-words";
import { forChoices, myBag } from "./my-store";
import { bagStamp, leftOf, MAX_BAG_LINES, MAX_QUANTITY, splitDiscount, STORE_WHERE_KEY } from "./rules";
import { bagShipping, removeAddressOf } from "./shipping";
import { pickupOnlyWords, type ShipAddress } from "./shipping-rules";
import { payWayOf, sourceOf, storeWhere, type PayWay } from "./where";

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
    if (!(await codesOffered(w, tx))) return NOT_NOW;
    await lockBag(tx, who.familyId);
    const codeId = await codeTyped(typed, tx);
    const going = (await myBag(who.familyId, w, tx)).lines.filter((l) => l.problem === null);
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

type Placed = { orderId: string; way: PayWay; lines: { optionSourceId: string | null; itemName: string; optionName: string; quantity: number; priceCents: number; forName: string }[]; totalCents: number; discount: StoreCheckoutDiscount | null; shipCents: number | null };

/** Said when a counted size's count couldn't be had: nothing is ordered, and the bag stays as it is. Never why. */
const NO_COUNT = "We couldn't check how many are left, so nothing was ordered and your bag is as you left it. Try again in a few minutes.";
type Fresh = { before: StoreCountsBefore; answer: StoreAnswer };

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
 * order and nowhere else: never the family's details, the audit row or the plugin's.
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
    // The sizes, locked in one order (by id), so two checkouts holding the same sizes never wait on each other in turn.
    const optionIds = [...new Set(lines.map((l) => l.optionId))].sort();
    const options = await tx.select({ o: storeOption, item: storeItem }).from(storeOption).innerJoin(storeItem, eq(storeItem.id, storeOption.itemId))
      .where(inArray(storeOption.id, optionIds)).orderBy(asc(storeOption.id)).for("update", { of: storeOption });
    const choices = new Map(((await forChoices(who.familyId, tx)) ?? []).map((c) => [c.key, c.label]));
    const wantedOf = new Map<string, number>();
    for (const l of lines) wantedOf.set(l.optionId, (wantedOf.get(l.optionId) ?? 0) + l.quantity);
    const problems: string[] = [];
    // What is left of the counted sizes, from the newest counts there are. A number that is sure is kept, whatever
    // becomes of this checkout; one that may be too low for a moment only decides this checkout.
    const countsOf = w.kind === "provider" ? w.plugin.slots["store.catalog"]?.counts : undefined;
    const unsure = new Set<string>();
    if (countsOf && fresh) {
      const left = await countsOf.left(tx, fresh.before, fresh.answer);
      for (const r of options) {
        if (!r.o.stockAtSource || r.o.sourceId === null) continue;
        const l = left.get(r.o.sourceId);
        if (l === undefined) { problems.push(`${r.item.name}, ${r.o.name} isn't available now.`); continue; }
        r.o.stock = l.left + r.o.held;
        if (l.sure) await tx.update(storeOption).set({ stock: r.o.stock, updatedAt: new Date() }).where(eq(storeOption.id, r.o.id));
        else unsure.add(r.o.id);
      }
    }
    for (const l of lines) {
      const r = options.find((x) => x.o.id === l.optionId);
      const forKey = l.forStudentId === null ? "family" : String(l.forStudentId);
      if (!r || r.item.source !== source || !r.item.shown || r.item.goneAt || r.o.goneAt || !choices.has(forKey)) problems.push(`${r ? `${r.item.name}, ${r.o.name}` : "An item"} isn't available now.`);
    }
    let notSure = false;
    for (const [optionId, wanted] of wantedOf) {
      const r = options.find((x) => x.o.id === optionId);
      const left = r ? leftOf(r.o) : 0;
      // Short perhaps only because another order's invoice is being made: never said to be sold out on that.
      if (r && left !== null && left < wanted && unsure.has(optionId)) { notSure = true; continue; }
      if (r && left !== null && left < wanted) problems.push(left === 0 ? `${r.item.name}, ${r.o.name} is sold out.` : `Only ${left} of ${r.item.name}, ${r.o.name} ${left === 1 ? "is" : "are"} left.`);
    }
    if (problems.length) return { ok: false, errors: [...new Set(problems), "Change your bag, then check out again."] };
    if (notSure) return { ok: false, errors: [NO_COUNT] };
    // How this family pays for these items: the books may take it online, or not (no link, an item with no product there).
    const way = (await payWayOf(w, tx, { familyId: who.familyId, itemIds: options.map((r) => r.item.id) }))!;
    // A size its source counts (a QuickBooks Inventory item) is sold only through the source's own payment: a sale at the
    // booster table would never reach its count there, and the next read would offer the pieces again.
    if (way.kind === "table") {
      const counted = options.filter((r) => r.o.stockAtSource);
      if (counted.length) return { ok: false, errors: [...new Set(counted.map((r) => `${r.item.name}, ${r.o.name} can't be paid for at the booster table. Remove it to check out, or ask the club.`))] };
    }
    // The bag, or how this family pays, changed since the counts were asked for: never an order on an old count.
    if (countsOf && options.some((r) => r.o.stockAtSource && (!fresh || !fresh.answer.counts.has(r.o.sourceId ?? "")))) return { ok: false, errors: ["Your bag changed since you opened it. Check it, then check out again."] };
    const out = lines.map((l) => {
      const r = options.find((x) => x.o.id === l.optionId)!;
      return { line: l, itemId: r.item.id, itemSourceId: r.item.sourceId, optionSourceId: r.o.sourceId, itemName: r.item.name, optionName: r.o.name, quantity: l.quantity, priceCents: r.o.priceCents,
        forName: choices.get(l.forStudentId === null ? "family" : String(l.forStudentId))! };
    });
    // The bag's code, worked out again with its row locked, so its last use is taken once. One that stopped working is no
    // discount, and the stamp then refuses the total the family was shown.
    const kept = (await codesOffered(w, tx)) ? await codeInBag(who.familyId, tx) : null;
    const discount: Discount | null = kept && await discountFor(who.familyId, kept.codeId,
      out.map((l) => ({ itemId: l.itemId, itemName: l.itemName, cents: l.priceCents * l.quantity })), { tx, lock: true });
    let shipCents: number | null = null;
    if (shipTo) {
      const offer = await bagShipping(lines.map((l) => { const { item } = options.find((x) => x.o.id === l.optionId)!; return { itemName: item.name, ships: item.ships, quantity: l.quantity }; }), way, tx);
      if (offer.kind === "pickup_only") return { ok: false, errors: [pickupOnlyWords(offer.items, offer.more)] };
      if (offer.kind === "none") return { ok: false, errors: ["This order can't be shipped now. You can still pick it up."] };
      shipCents = offer.cents;
    }
    // A code takes nothing off shipping (the shipping spec, section 4), so an order whose items are free still owes it.
    const totalCents = out.reduce((n, l) => n + l.priceCents * l.quantity, 0) - (discount?.cents ?? 0) + (shipCents ?? 0);
    const stamp = bagStamp(out.map((l) => ({ id: l.line.id, optionId: l.line.optionId, quantity: l.quantity, forKey: l.line.forStudentId === null ? "family" : String(l.line.forStudentId), priceCents: l.priceCents })), discount, shipCents);
    if (stamp !== seenStamp) return { ok: false, errors: [`Your bag changed since you opened it. The total is now ${formatMoney(totalCents)}. Check it, then check out again.`] };
    // Nothing left to pay: paid as it is placed, by nobody's mark (the discount codes spec, section 6).
    const free = discount !== null && totalCents === 0;
    // A count its source keeps moves only with an order the source hears of, and it is told nothing of a free one: the
    // next read would offer the pieces again.
    const keepsCount = w.kind === "provider" && w.plugin.slots["store.catalog"]?.keepsCount === true;
    const cantBeFree = free ? options.filter((r) => r.o.stockAtSource || (keepsCount && r.o.stock !== null)) : [];
    if (cantBeFree.length) return { ok: false, errors: cantBeFree.map((r) => `${r.item.name}, ${r.o.name} can't be free. Ask the club.`) };
    const split = discount && splitDiscount(discount.cents, out.map((l) => ({ cents: l.priceCents * l.quantity, on: discount.itemIds === null || discount.itemIds.includes(l.itemId) })));
    const [order] = await tx.insert(storeOrder).values({
      familyId: who.familyId, placedBy: who.parentId, source, state: free ? "paid" : way.kind === "table" ? "table" : "waiting", totalCents, shipCents,
      payPlugin: free || way.kind === "table" ? null : way.plugin.key, ...(free ? { paidAt: new Date() } : {}),
      ...(discount ? { codeId: discount.codeId, codeWords: discount.words, discountCents: discount.cents } : {}),
    }).returning({ id: storeOrder.id });
    await tx.insert(storeOrderLine).values(out.map((l) => ({
      orderId: order!.id, optionId: l.line.optionId, itemName: l.itemName, optionName: l.optionName, forStudentId: l.line.forStudentId, forName: l.forName, quantity: l.quantity, priceCents: l.priceCents,
    })));
    // A failed query's error names its values, and an error reaches the server's log: an address never does.
    if (shipTo) await tx.insert(storeOrderAddress).values({ orderId: order!.id, ...shipTo, line2: shipTo.line2 || null }).catch(() => { throw new Error("A store order's address could not be saved"); });
    for (const [optionId, wanted] of wantedOf) await tx.update(storeOption).set({ held: sql`${storeOption.held} + ${wanted}`, updatedAt: new Date() }).where(eq(storeOption.id, optionId));
    if (free) await moveStock(tx, order!.id, true);
    await tx.delete(storeBagLine).where(eq(storeBagLine.familyId, who.familyId));
    await tx.delete(storeBagCode).where(eq(storeBagCode.familyId, who.familyId));
    await writeAudit({ actor, action: "store.order.placed", targetType: "store_order", targetId: order!.id,
      after: { family: String(who.familyId), source, pay: free ? "free" : way.kind === "table" ? "table" : way.plugin.key, totalCents, ...(discount ? { code: discount.codeId, codeWords: discount.words, discountCents: discount.cents } : {}), ...(shipCents === null ? {} : { shipCents }), lines: out.map((l) => ({ option: l.line.optionId, quantity: l.quantity, priceCents: l.priceCents })) }, ip: who.ip }, tx);
    return { orderId: order!.id, way: free ? { kind: "table" as const } : way, lines: out.map((l) => ({ optionSourceId: l.optionSourceId, itemName: l.itemName, optionName: l.optionName, quantity: l.quantity, priceCents: l.priceCents, forName: l.forName })), totalCents, shipCents,
      discount: discount && { words: discount.words, cents: discount.cents, on: out.flatMap((l, line) => (split![line] === null ? [] : [{ line, itemSourceId: l.itemSourceId, cents: split![line]! }])) } };
  });
  if ("ok" in placed) return placed;
  const ownPage = `/store/orders/${placed.orderId}`;
  // At the booster table, or with nothing left to pay: no service is asked anything.
  if (placed.way.kind === "table") return { ok: true, go: ownPage, orderId: placed.orderId };
  return payingOn(placed, who, actor, ownPage);
}

/**
 * After the order's own transaction: asks the plugin for its payment page, and keeps the page's address and the
 * plugin's id for the order. When it can't make one, the order is cancelled, its stock given back and its lines and code
 * put back in the bag, in one transaction with its audit row, and the family reads the plugin's words.
 */
async function payingOn(placed: Placed, who: Shopper, actor: ReturnType<typeof parentActor>, ownPage: string): Promise<CheckoutDone> {
  if (placed.way.kind === "table") return { ok: true, go: ownPage, orderId: placed.orderId };
  const plugin = placed.way.plugin;
  const checkout = plugin.slots["store.checkout"];
  let answer: StoreCheckoutAnswer;
  try {
    answer = checkout ? await checkout.begin({ reference: placed.orderId, lines: placed.lines, totalCents: placed.totalCents, discount: placed.discount, shipCents: placed.shipCents, returnUrl: new URL(ownPage, env.APP_URL).toString() })
      : { ok: false, words: "Paying online isn't set up yet." };
  } catch {
    answer = { ok: false, words: `We couldn't reach ${plugin.name} just now.` };
  }
  const page = answer.ok && answer.url !== null ? safePayUrl(answer.url) : null;
  // No page yet (`url` null: QuickBooks' invoice is still being made): the family goes to the order's own page, which shows it once it is made.
  const later = answer.ok && answer.url === null;
  const refOk = answer.ok && typeof answer.providerRef === "string" && answer.providerRef.length > 0 && answer.providerRef.length <= 200;
  if (answer.ok && (page || later) && refOk) {
    const kept = await db.transaction(async (tx) => {
      const rows = await tx.update(storeOrder).set({ providerRef: answer.providerRef, ...(page ? { payUrl: page } : {}), updatedAt: new Date() })
        .where(and(eq(storeOrder.id, placed.orderId), eq(storeOrder.state, "waiting"))).returning({ id: storeOrder.id });
      if (rows.length) await writeAudit({ actor, action: "store.order.payment_page", targetType: "store_order", targetId: placed.orderId, after: { plugin: plugin.key, providerRef: answer.providerRef, page: page !== null }, ip: who.ip }, tx);
      return rows.length > 0;
    });
    if (kept) return { ok: true, go: page ?? ownPage, orderId: placed.orderId };
  }
  // A page was made but can't be used here: closed at the plugin first, so nothing can be paid on it.
  if (answer.ok && refOk) await plugin.slots["store.orders"]?.cancel(answer.providerRef).catch(() => false);
  await giveBack(placed.orderId, who, actor, answer.ok ? undefined : answer.because);
  if (placed.discount) await discountOver(plugin.key, placed.orderId);
  return { ok: false, errors: [answer.ok ? `${plugin.name} didn't give us a payment page. Nothing was charged; your bag is as it was.` : `${answer.words} Nothing was charged; your bag is as it was.`] };
}

/** Only an https page is sent to the browser: never a script, a data address or plain http. */
function safePayUrl(url: unknown): string | null {
  if (typeof url !== "string" || url.length > 2000) return null;
  try {
    const u = new URL(url);
    return u.protocol === "https:" ? u.toString() : null;
  } catch {
    return null;
  }
}

/**
 * An order whose payment page couldn't be made: cancelled, its stock no longer held, its address gone, its lines back in
 * the family's bag, and its code too, unless the family has put another in since. `because`: the plugin's word for the log.
 */
async function giveBack(orderId: string, who: Shopper, actor: ReturnType<typeof parentActor>, because?: string): Promise<void> {
  await db.transaction(async (tx) => {
    await lockBag(tx, who.familyId);
    const [order] = await tx.select().from(storeOrder).where(and(eq(storeOrder.id, orderId), eq(storeOrder.familyId, who.familyId), eq(storeOrder.state, "waiting"))).for("update");
    if (!order) return;
    const lines = await tx.select().from(storeOrderLine).where(eq(storeOrderLine.orderId, orderId)).orderBy(asc(storeOrderLine.optionId));
    await tx.update(storeOrder).set({ state: "cancelled", closedAt: new Date(), updatedAt: new Date() }).where(eq(storeOrder.id, orderId));
    for (const l of lines) {
      await tx.update(storeOption).set({ held: sql`greatest(0, ${storeOption.held} - ${l.quantity})`, updatedAt: new Date() }).where(eq(storeOption.id, l.optionId));
      const same = l.forStudentId === null ? isNull(storeBagLine.forStudentId) : eq(storeBagLine.forStudentId, l.forStudentId);
      const [had] = await tx.select().from(storeBagLine).where(and(eq(storeBagLine.familyId, who.familyId), eq(storeBagLine.optionId, l.optionId), same));
      if (had) await tx.update(storeBagLine).set({ quantity: Math.min(MAX_QUANTITY, had.quantity + l.quantity), updatedAt: new Date() }).where(eq(storeBagLine.id, had.id));
      else await tx.insert(storeBagLine).values({ familyId: who.familyId, optionId: l.optionId, forStudentId: l.forStudentId, quantity: l.quantity, addedBy: who.parentId });
    }
    if (order.codeId !== null) await tx.insert(storeBagCode).values({ familyId: who.familyId, codeId: order.codeId, addedBy: who.parentId }).onConflictDoNothing();
    await writeAudit({ actor, action: "store.order.cancelled", targetType: "store_order", targetId: orderId, after: { why: "no_payment_page", ...(because ? { because } : {}) }, ip: who.ip }, tx);
    await removeAddressOf(tx, orderId, actor);
  });
}
