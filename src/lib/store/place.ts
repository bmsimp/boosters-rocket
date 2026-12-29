// Placing one store order, the one way for both doors: a family's bag (./bag.ts) and a buyer's in the public shop
// (./shop-checkout.ts, docs/superpowers/specs/2026-12-22-public-shop-design.md, section 5). The same locks, stock,
// prices and stamp, whoever is buying. It reads the items and their sizes and writes the order; whose the order is, who
// each line is for and what else is worked out on it come from its caller, and it reads no family, student, guardian or
// session (tests/integration/public-shop.test.ts). Asking the plugin for the payment page is outside any transaction.
// Parent code (PARENT_CODE_ELSEWHERE in tests/integration/page-guards.test.ts).
import "server-only";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { env } from "@/env";
import { db, type Tx } from "@/lib/db/client";
import { storeItem, storeOption, storeOrder, storeOrderLine } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import type { AppFamilyId, AppStudentId } from "@/lib/families/ids";
import { formatMoney } from "@/lib/cents";
import type { StoreAnswer, StoreCheckoutAnswer, StoreCheckoutDiscount, StoreCheckoutOrder, StoreCountsBefore } from "@/plugins/types";
import { discountOver, moveStock } from "./apply";
import { cantBeFree, type Discount } from "./codes";
import { cantBeFreeWords, CODE_CANT_BE_USED } from "./code-words";
import { bagStamp, leftOf, splitDiscount } from "./rules";
import type { ItemShips, ShipAddress } from "./shipping-rules";
import { sourceOf, type PayWay, type StoreWhere } from "./where";

export type Refused = { ok: false; errors: string[] };
/** A line of a bag to check out: its own key in the stamp, the size, how many, and whom it is for (`forKey` in the stamp). `forName` null: it can't be for them now. */
export type AskedLine = { key: string; optionId: string; quantity: number; forKey: string; forStudentId: AppStudentId | null; forName: string | null };
/** The source's own counts of the sizes asked for, had just before (QuickBooks' Inventory items). */
export type Fresh = { before: StoreCountsBefore; answer: StoreAnswer };
/** A line as it will be ordered, with its item's facts for what is worked out on the whole bag. */
export type PricedLine = AskedLine & { forName: string; itemSourceId: string | null; optionSourceId: string | null; itemId: string; itemName: string; optionName: string; ships: ItemShips; priceCents: number };

export type Placing = {
  /** The family and guardian, both from the session; null for a buyer in the public shop, who has neither. */
  family: { id: AppFamilyId; parentId: string } | null;
  actor: Actor; ip: string | null;
  w: StoreWhere;
  lines: readonly AskedLine[];
  /** The bag's stamp as the page drew it (bagStamp()). */
  seenStamp: string;
  fresh?: Fresh;
  /** How these items are paid for. */
  wayFor(itemIds: string[]): Promise<PayWay>;
  /** What is worked out on the whole bag: a discount code's, and shipping. Neither for a buyer. */
  extras?(lines: readonly PricedLine[], way: PayWay): Promise<{ discount: Discount | null; shipCents: number | null } | Refused>;
};

/** An order as it was placed, for its payment page. One with nothing left to pay has the way of the booster table: no service is asked anything. */
export type Placed = { orderId: string; way: PayWay; lines: PricedLine[]; totalCents: number; discount: StoreCheckoutDiscount | null; shipCents: number | null };

/** Said when a counted size's count couldn't be had: nothing is ordered, and the bag stays as it is. Never why. */
export const NO_COUNT = "We couldn't check how many are left, so nothing was ordered and your bag is as you left it. Try again in a few minutes.";

/**
 * Places one order for these lines, in the caller's transaction, which already holds where the store is FOR SHARE and
 * the bag. Every line must be available and in stock and the stamp the one the page drew, or nothing happens. The sizes
 * are locked in one order (by id), so two checkouts holding the same sizes never wait on each other in turn. The order,
 * its lines, the hold on its stock and its audit row (`store.order.placed`) are written together.
 */
export async function placeOrder(tx: Tx, p: Placing): Promise<Placed | Refused> {
  const { w, lines } = p, source = sourceOf(w)!;
  const optionIds = [...new Set(lines.map((l) => l.optionId))].sort();
  const options = await tx.select({ o: storeOption, item: storeItem }).from(storeOption).innerJoin(storeItem, eq(storeItem.id, storeOption.itemId))
    .where(inArray(storeOption.id, optionIds)).orderBy(asc(storeOption.id)).for("update", { of: storeOption });
  const wantedOf = new Map<string, number>();
  for (const l of lines) wantedOf.set(l.optionId, (wantedOf.get(l.optionId) ?? 0) + l.quantity);
  const problems: string[] = [];
  // What is left of the counted sizes, from the newest counts there are. A number that is sure is kept, whatever
  // becomes of this checkout; one that may be too low for a moment only decides this checkout.
  const countsOf = w.kind === "provider" ? w.plugin.slots["store.catalog"]?.counts : undefined;
  const unsure = new Set<string>();
  if (countsOf && p.fresh) {
    const left = await countsOf.left(tx, p.fresh.before, p.fresh.answer);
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
    // An item a buyer isn't shown is never named to them.
    const seen = r !== undefined && (p.family !== null || r.item.publicShop);
    if (!r || !seen || r.item.source !== source || !r.item.shown || r.item.goneAt || r.o.goneAt || l.forName === null) problems.push(`${r && seen && (p.family !== null || r.item.shown) ? `${r.item.name}, ${r.o.name}` : "An item"} isn't available now.`);
  }
  // A buyer is told nothing else of a bag that holds something they aren't shown.
  if (problems.length && p.family === null) return { ok: false, errors: [...new Set(problems), "Change your bag, then check out again."] };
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
  // How this is paid for: the books may take a family's payment online, or not (no link, an item with no product there).
  const way = await p.wayFor(options.map((r) => r.item.id));
  // A size its source counts (a QuickBooks Inventory item) is sold only through the source's own payment: a sale at the
  // booster table would never reach its count there, and the next read would offer the pieces again.
  if (way.kind === "table") {
    const counted = options.filter((r) => r.o.stockAtSource);
    if (counted.length) return { ok: false, errors: [...new Set(counted.map((r) => `${r.item.name}, ${r.o.name} can't be paid for at the booster table. Remove it to check out, or ask the club.`))] };
  }
  const priced: PricedLine[] = lines.map((l) => {
    const r = options.find((x) => x.o.id === l.optionId)!;
    return { ...l, forName: l.forName!, itemSourceId: r.item.sourceId, optionSourceId: r.o.sourceId, itemId: r.item.id, itemName: r.item.name, optionName: r.o.name, ships: r.item.ships, priceCents: r.o.priceCents };
  });
  const extras = p.extras ? await p.extras(priced, way) : { discount: null, shipCents: null };
  if ("ok" in extras) return extras;
  const { discount, shipCents } = extras;
  // A code takes nothing off shipping (the shipping spec, section 4), so an order whose items are free still owes it.
  const totalCents = priced.reduce((n, l) => n + l.priceCents * l.quantity, 0) - (discount?.cents ?? 0) + (shipCents ?? 0);
  const stamp = bagStamp(priced.map((l) => ({ id: l.key, optionId: l.optionId, quantity: l.quantity, forKey: l.forKey, priceCents: l.priceCents })), discount, shipCents);
  if (stamp !== p.seenStamp) return { ok: false, errors: [`Your bag changed since you opened it. The total is now ${formatMoney(totalCents)}. Check it, then check out again.`] };
  // Nothing left to pay: paid as it is placed, by nobody's mark (the discount codes spec, section 6).
  const free = discount !== null && totalCents === 0;
  // The bag says so first (myBag()); a count can start being kept in between.
  const notFree = free ? options.filter((r) => cantBeFree(w, r.o)) : [];
  if (notFree.length) return { ok: false, errors: [cantBeFreeWords(notFree.map((r) => `${r.item.name}, ${r.o.name}`))] };
  // The bag, or how it is paid, changed since the counts were asked for: never an order on an old count.
  if (countsOf && options.some((r) => r.o.stockAtSource && (!p.fresh || !p.fresh.answer.counts.has(r.o.sourceId ?? "")))) return { ok: false, errors: ["Your bag changed since you opened it. Check it, then check out again."] };
  const split = discount && splitDiscount(discount.cents, priced.map((l) => ({ cents: l.priceCents * l.quantity, on: discount.itemIds === null || discount.itemIds.includes(l.itemId) })));
  const [order] = await tx.insert(storeOrder).values({
    familyId: p.family?.id ?? null, placedBy: p.family?.parentId ?? null, source, state: free ? "paid" : way.kind === "table" ? "table" : "waiting", totalCents, shipCents,
    payPlugin: free || way.kind === "table" ? null : way.plugin.key, ...(free ? { paidAt: new Date() } : {}),
    ...(discount ? { codeId: discount.codeId, codeWords: discount.words, discountCents: discount.cents } : {}),
  }).returning({ id: storeOrder.id });
  await tx.insert(storeOrderLine).values(priced.map((l) => ({
    orderId: order!.id, optionId: l.optionId, itemName: l.itemName, optionName: l.optionName, forStudentId: l.forStudentId, forName: l.forName, quantity: l.quantity, priceCents: l.priceCents,
  })));
  for (const optionId of optionIds) await tx.update(storeOption).set({ held: sql`${storeOption.held} + ${wantedOf.get(optionId)!}`, updatedAt: new Date() }).where(eq(storeOption.id, optionId));
  if (free) await moveStock(tx, order!.id, true);
  await writeAudit({ actor: p.actor, action: "store.order.placed", targetType: "store_order", targetId: order!.id,
    after: { ...(p.family ? { family: String(p.family.id) } : {}), source, pay: free ? "free" : way.kind === "table" ? "table" : way.plugin.key, totalCents,
      ...(discount ? { code: discount.codeId, codeWords: discount.words, discountCents: discount.cents } : {}), ...(shipCents === null ? {} : { shipCents }),
      lines: priced.map((l) => ({ option: l.optionId, quantity: l.quantity, priceCents: l.priceCents })) }, ip: p.ip }, tx);
  return { orderId: order!.id, way: free ? { kind: "table" } : way, lines: priced, totalCents, shipCents,
    discount: discount && { words: discount.words, cents: discount.cents, on: priced.flatMap((l, line) => (split![line] === null ? [] : [{ line, itemSourceId: l.itemSourceId, cents: split![line]! }])) } };
}

/**
 * After the order's own transaction: asks the plugin for its payment page, and keeps the page's address and the
 * plugin's id for the order. When it can't make one, `giveBack` closes the order (closeWithoutPage(), told the plugin's
 * word for the log), what the plugin made for a code is tidied away, and the buyer reads the plugin's words. `ownPage`: the order's own page, where the payment page sends the browser back. The plugin
 * is told whom a line is for only when the order has a family; `shipTo`, where the parcel goes, is handed over only to a
 * plugin that says now that it works out sales tax by it (`taxesByAddress`), and is null for an order to pick up; `holdMs`, how long the page may be paid on, null for the
 * plugin's own day.
 */
export async function payingOn(placed: Placed, o: { ownPage: string; toldWho: boolean; shipTo: ShipAddress | null; holdMs: number | null; actor: Actor; ip: string | null; giveBack: (because?: string) => Promise<void> }): Promise<{ ok: true; go: string } | Refused> {
  if (placed.way.kind === "table") return { ok: true, go: o.ownPage };
  const plugin = placed.way.plugin;
  const checkout = plugin.slots["store.checkout"];
  const order: Omit<StoreCheckoutOrder, "shipTo"> = {
    reference: placed.orderId, totalCents: placed.totalCents, discount: placed.discount, shipCents: placed.shipCents, returnUrl: new URL(o.ownPage, env.APP_URL).toString(), holdMs: o.holdMs,
    lines: placed.lines.map((l) => ({ optionSourceId: l.optionSourceId, itemName: l.itemName, optionName: l.optionName, quantity: l.quantity, priceCents: l.priceCents, forName: o.toldWho ? l.forName : null })),
  };
  let answer: StoreCheckoutAnswer;
  try {
    const shipTo = o.shipTo && placed.shipCents !== null && (await checkout?.taxesByAddress?.()) ? o.shipTo : null;
    answer = checkout ? await checkout.begin({ ...order, shipTo }) : { ok: false, words: "Paying online isn't set up yet." };
  } catch {
    answer = { ok: false, words: `We couldn't reach ${plugin.name} just now.` };
  }
  const page = answer.ok && answer.url !== null ? safePayUrl(answer.url) : null;
  // No page yet (`url` null: QuickBooks' invoice is still being made): the family goes to the order's own page, which shows it once it is made.
  const later = answer.ok && answer.url === null;
  const refOk = answer.ok && typeof answer.providerRef === "string" && answer.providerRef.length > 0 && answer.providerRef.length <= 200;
  if (answer.ok && (page || later) && refOk) {
    const { providerRef } = answer;
    const kept = await db.transaction(async (tx) => {
      const rows = await tx.update(storeOrder).set({ providerRef, ...(page ? { payUrl: page } : {}), updatedAt: new Date() })
        .where(and(eq(storeOrder.id, placed.orderId), eq(storeOrder.state, "waiting"))).returning({ id: storeOrder.id });
      if (rows.length) await writeAudit({ actor: o.actor, action: "store.order.payment_page", targetType: "store_order", targetId: placed.orderId, after: { plugin: plugin.key, providerRef, page: page !== null }, ip: o.ip }, tx);
      return rows.length > 0;
    });
    if (kept) return { ok: true, go: page ?? o.ownPage };
  }
  // A page was made but can't be used here: closed at the plugin first, so nothing can be paid on it.
  if (answer.ok && refOk) await plugin.slots["store.orders"]?.cancel(answer.providerRef).catch(() => false);
  await o.giveBack(answer.ok ? undefined : answer.because);
  if (placed.discount) await discountOver(plugin.key, placed.orderId);
  if (!answer.ok && answer.because === "key_cannot_make_discounts") return { ok: false, errors: [CODE_CANT_BE_USED] };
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

/** An order whose payment page couldn't be made: cancelled and its stock no longer held, with its audit row. False when it isn't waiting any more. */
export async function closeWithoutPage(tx: Tx, orderId: string, actor: Actor, ip: string | null, because?: string): Promise<boolean> {
  const [order] = await tx.select({ id: storeOrder.id }).from(storeOrder).where(and(eq(storeOrder.id, orderId), eq(storeOrder.state, "waiting"))).for("update");
  if (!order) return false;
  await tx.update(storeOrder).set({ state: "cancelled", closedAt: new Date(), updatedAt: new Date() }).where(eq(storeOrder.id, orderId));
  await moveStock(tx, orderId, false);
  await writeAudit({ actor, action: "store.order.cancelled", targetType: "store_order", targetId: orderId, after: { why: "no_payment_page", ...(because ? { because } : {}) }, ip }, tx);
  return true;
}
