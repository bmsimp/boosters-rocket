// A buyer's order in the public shop, on the page its own link opens (docs/superpowers/specs/2026-12-22-public-shop-
// design.md, section 5). One function, shopOrderAt(), decides whether a link opens anything, for the page and for Check
// again: only an order with no family whose buyer's details are still kept. Anything else is the same nothing. It hands
// back no name, email or pickup name, and works while the shop is closed. Coming back from the payment page never marks an
// order paid: only what the service says when asked does. It reads no family, student, guardian or session
// (tests/integration/public-shop.test.ts). Parent code (PARENT_CODE_ELSEWHERE in tests/integration/page-guards.test.ts).
import "server-only";
import { and, asc, eq, isNull } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { storeBuyer, storeOrder, storeOrderLine } from "@/lib/db/schema";
import { writeAudit } from "@/lib/audit/log";
import { takeRateLimit } from "@/lib/parents/rate-limit";
import { installedPlugin } from "@/plugins/index";
import { applyOne } from "./apply";
import { shopPickUp } from "./public-shop";
import { orderNumber, taxOf, type OrderState } from "./rules";
import { SHOP_ACTOR } from "./shop-checkout";
import { orderOfLink, shopOrderSubject } from "./shop-link";
import { mayAddTax } from "./where";

/** The order a link opens, or null: the one check for the page and its press. */
async function shopOrderAt(link: unknown): Promise<typeof storeOrder.$inferSelect | null> {
  const id = orderOfLink(link);
  if (!id) return null;
  const [row] = await db.select({ o: storeOrder }).from(storeOrder).innerJoin(storeBuyer, eq(storeBuyer.orderId, storeOrder.id))
    .where(and(eq(storeOrder.id, id), isNull(storeOrder.familyId), isNull(storeBuyer.removedAt)));
  return row?.o ?? null;
}

export type ShopOrder = {
  number: string; state: OrderState; pickedUpAt: Date | null; pickUp: string;
  lines: { itemName: string; optionName: string; quantity: number; priceCents: number }[];
  totalCents: number; tax: ReturnType<typeof taxOf>; beforeTax: boolean; taxNotKnown: boolean;
  /** Who takes the payment, by name, and its page while the order waits. */
  service: string; payUrl: string | null;
};

/** What the order's page shows; null when the link opens nothing. Asks no service and writes nothing. */
export async function shopOrder(link: unknown): Promise<ShopOrder | null> {
  const o = await shopOrderAt(link);
  if (!o) return null;
  const lines = await db.select({ itemName: storeOrderLine.itemName, optionName: storeOrderLine.optionName, quantity: storeOrderLine.quantity, priceCents: storeOrderLine.priceCents })
    .from(storeOrderLine).where(eq(storeOrderLine.orderId, o.id)).orderBy(asc(storeOrderLine.createdAt), asc(storeOrderLine.id));
  const plugin = o.payPlugin ? installedPlugin(o.payPlugin) : null, waiting = o.state === "waiting";
  const beforeTax = waiting && (await mayAddTax(plugin)), tax = o.state === "paid" || o.state === "refunded" ? taxOf(o) : null;
  return { number: orderNumber(o.id), state: o.state, pickedUpAt: o.pickedUpAt, pickUp: await shopPickUp(), lines, totalCents: o.totalCents, tax, beforeTax,
    taxNotKnown: !tax && (o.state === "paid" || o.state === "refunded"), service: plugin?.name ?? "the club", payUrl: waiting ? o.payUrl : null };
}

/** `waiting`: the service was asked, and hasn't said the order is paid. */
export type ShopChecked = { ok: true; message: string; waiting?: true } | { ok: false; errors: string[] };
const REFUSED: ShopChecked = { ok: false, errors: ["We couldn't check that order. Reload the page and try again."] };

/** Check again: asks the order's service about that one order, and writes what it says. A link this portal didn't sign is refused uncounted; then the limit, under the order's keyed hash; then the order. */
export async function checkShopOrder(link: unknown, ip: string | null, now = new Date()): Promise<ShopChecked> {
  const id = orderOfLink(link);
  if (!id) return REFUSED;
  const take = await takeRateLimit("shop_check_order", shopOrderSubject(id), now);
  if (take === "first_refusal") await writeAudit({ actor: SHOP_ACTOR, action: "store.check.limited", ip });
  if (take !== "taken") return { ok: false, errors: ["You've checked a lot just now. Try again in a few minutes."] };
  const o = await shopOrderAt(link);
  if (!o) return REFUSED;
  if (o.state !== "waiting" || !o.providerRef || !o.payPlugin) return { ok: true, message: "Checked." };
  let said;
  try { said = (await installedPlugin(o.payPlugin)?.slots["store.orders"]?.states([o.providerRef]))?.get(o.providerRef); } catch {
    return { ok: false, errors: ["We couldn't check just now. Try again in a few minutes."] };
  }
  if (said && said.state !== "open" && (await applyOne(o.id, said, now))) return { ok: true, message: "Checked." };
  return { ok: true, message: `${installedPlugin(o.payPlugin)?.name ?? "The club's store"} hasn't told us it's paid yet. Try again in a minute.`, waiting: true };
}
