// A buyer's bag and checkout in the public shop (docs/superpowers/specs/2026-12-22-public-shop-design.md, section 5):
// anyone, with no sign-in. The bag is the browser's own (sizes and quantities); what is in it, its prices and what is
// left are read here every time, and nothing is written before the checkout. The order is placed by ./place.ts, the one
// way for a family's too. What the buyer types (a name, an email, who else may collect it) is kept in the order's
// store_buyer row and nowhere else: never looked up among the portal's people, whoever's address it is, never audited
// and never told to the payment service. It reads no family, student, guardian or session
// (tests/integration/public-shop.test.ts). Parent code (PARENT_CODE_ELSEWHERE in tests/integration/page-guards.test.ts).
import "server-only";
import { and, eq, isNull, sql } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { setting, storeBuyer, storeOrder } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { normalizeEmail } from "@/lib/email";
import { networkOf } from "@/lib/request";
import { takeRateLimit } from "@/lib/parents/rate-limit";
import { closeWithoutPage, payingOn, placeOrder, type Placed } from "./place";
import { openShop } from "./public-shop";
import { bagStamp, BUYER_PAGE_MS, PUBLIC_SHOP_KEY, SHOP_MAX_QUANTITY, SHOP_WAITING_MAX, sourceText } from "./rules";
import { itemsShown } from "./shown";
import { shopOrderPath } from "./shop-link";
import { holdStoreWhere, mayAddTax, payWayOf, payWords } from "./where";

/** Who acts in the public shop's audit rows: nobody the portal knows. */
export const SHOP_ACTOR: Actor = { door: "system", id: null, label: "public shop" };
/** A size in the browser's bag, and how many. */
export type ShopPick = { optionId: string; quantity: number };

/** A line of the bag as it stands now. `left`: fewer are left than the bag holds; 0 is sold out. */
export type ShopBagLine = { optionId: string; itemName: string; optionName: string; quantity: number; priceCents: number; upTo: number; left: number | null };
export type ShopBag = { open: false } | {
  open: true; lines: ShopBagLine[];
  /** How many lines of the browser's bag aren't sold here now, and so are left out. */
  dropped: number;
  totalCents: number; stamp: string; ready: boolean; totalLabel: string; button: string; line: string;
};

/** A buyer's bag line in the stamp: its size is its key, and it is for nobody named. */
const stampLine = (l: { optionId: string; quantity: number; priceCents: number }) => ({ id: l.optionId, optionId: l.optionId, quantity: l.quantity, forKey: "", priceCents: l.priceCents });

/** Prices the browser's bag from the shop as it is now. Reads the items alone and writes nothing; a size that isn't the open shop's is dropped, whatever it is. */
export async function priceShopBag(picks: readonly ShopPick[]): Promise<ShopBag> {
  const w = await openShop();
  if (!w) return { open: false };
  const options = new Map((await itemsShown(w, "public")).flatMap((i) => i.options.map((o) => [o.id, { ...o, itemName: i.name }] as const)));
  const lines = picks.flatMap((p): ShopBagLine[] => {
    const o = options.get(p.optionId);
    if (!o) return [];
    const upTo = Math.min(SHOP_MAX_QUANTITY, o.upTo);
    return [{ optionId: o.id, itemName: o.itemName, optionName: o.name, quantity: p.quantity, priceCents: o.priceCents, upTo, left: p.quantity > upTo ? upTo : null }];
  });
  const totalCents = lines.reduce((n, l) => n + l.priceCents * l.quantity, 0);
  const way = (await payWayOf(w))!, taxed = way.kind === "provider" && (await mayAddTax(way.plugin));
  return { open: true, lines, dropped: picks.length - lines.length, totalCents, stamp: bagStamp(lines.map(stampLine)), ready: lines.length > 0 && lines.every((l) => l.left === null),
    totalLabel: taxed ? "Total before tax" : "Total", ...payWords(way, totalCents, taxed) };
}

export const BUYER_FIELDS = ["name", "email", "pickupName"] as const;
export type BuyerField = (typeof BUYER_FIELDS)[number];
export type BuyerErrors = Partial<Record<BuyerField, string>>;
export type Buyer = { name: string; email: string; pickupName: string | null };

/** The three fields as typed, made plain text on one line each and checked. */
export function checkBuyer(typed: Record<BuyerField, string>): { ok: true; buyer: Buyer } | { ok: false; fields: BuyerErrors } {
  const one = (v: string) => sourceText(v, 401, { oneLine: true });
  const name = one(typed.name), pickupName = one(typed.pickupName), email = typed.email.length <= 254 ? normalizeEmail(typed.email) : null;
  const fields: BuyerErrors = {
    ...(name === "" ? { name: "Enter your name." } : name.length > 100 ? { name: "Your name can have 100 characters at most." } : {}),
    ...(email === null ? { email: "Enter an email address, such as name@example.com." } : {}),
    ...(pickupName.length > 100 ? { pickupName: "This name can have 100 characters at most." } : {}),
  };
  return email === null || Object.keys(fields).length > 0 ? { ok: false, fields } : { ok: true, buyer: { name, email, pickupName: pickupName || null } };
}

/** `again`: the same press may be sent again, and gets the order it already made. */
export type ShopCheckout = { ok: true; go: string } | { ok: false; errors: string[]; again?: true };
const CLOSED: ShopCheckout = { ok: false, errors: ["The shop isn't open right now. Nothing was ordered."] };
const BUSY: ShopCheckout = { ok: false, errors: ["The shop is busy. Try again in a few minutes."] };
const TOO_MANY: ShopCheckout = { ok: false, errors: ["There have been several tries to check out from your connection. Try again in an hour."] };
const NOT_MADE: ShopCheckout = { ok: false, errors: ["We couldn't open a payment page for that order. Nothing was charged; your bag is as it was. Try again."] };

const OPENING: ShopCheckout = { ok: false, errors: ["We're still opening the payment page. Wait a moment, then press again."], again: true };

/** Buyers' checkouts go one at a time while an order is written: so the count of those waiting holds, and one press sent twice makes one order. */
const lockShop = (tx: Tx) => tx.execute(sql`select pg_advisory_xact_lock(hashtext('store_public_checkout'))`);

/** What a press already made: its payment page while it waits there, its own page otherwise. While the service is still making that page, the press is to be sent again. */
async function madeBy(tx: Pick<Tx, "select">, pressId: string): Promise<ShopCheckout | null> {
  const [o] = await tx.select({ id: storeOrder.id, state: storeOrder.state, payUrl: storeOrder.payUrl }).from(storeBuyer).innerJoin(storeOrder, eq(storeOrder.id, storeBuyer.orderId)).where(eq(storeBuyer.pressId, pressId));
  if (!o) return null;
  if (o.state === "cancelled") return NOT_MADE;
  if (o.state === "waiting") return o.payUrl ? { ok: true, go: o.payUrl } : OPENING;
  return { ok: true, go: shopOrderPath(o.id) };
}

/**
 * Checks out a buyer's bag as one order. `seenStamp` is the bag's as priceShopBag() gave it, so a price changed since
 * refuses the press with the new total. `pressId` is the page's own random id of this press: the same one again gets the
 * first order's answer. Limited per connection (networkOf()) before anything is read (not when the address is unknown), and to
 * SHOP_WAITING_MAX orders waiting at once. Where the store is and whether the shop is open are both read FOR SHARE, and
 * Store settings changes each FOR UPDATE, so once a close or a move commits no new order is made.
 */
export async function checkoutShop(o: { picks: readonly ShopPick[]; seenStamp: string; buyer: Buyer; pressId: string; ip: string | null }): Promise<ShopCheckout> {
  const { picks, buyer, ip } = o;
  if (ip !== null) {
    const take = await takeRateLimit("shop_checkout_ip", networkOf(ip));
    if (take === "first_refusal") await writeAudit({ actor: SHOP_ACTOR, action: "store.checkout.limited", ip });
    // Over the limit, a press whose answer was lost still finds the order it made, and nothing new is made.
    if (take !== "taken") return (await madeBy(db, o.pressId)) ?? TOO_MANY;
  }
  const placed = await db.transaction(async (tx): Promise<Placed | ShopCheckout> => {
    await holdStoreWhere(tx);
    await tx.select({ key: setting.key }).from(setting).where(eq(setting.key, PUBLIC_SHOP_KEY)).for("share");
    await lockShop(tx);
    const again = await madeBy(tx, o.pressId);
    if (again) return again;
    const w = await openShop(tx);
    const way = w && await payWayOf(w, tx);
    if (!w || !way) return CLOSED;
    if (await tx.$count(storeOrder, and(eq(storeOrder.state, "waiting"), isNull(storeOrder.familyId))) >= SHOP_WAITING_MAX) return BUSY;
    const made = await placeOrder(tx, {
      family: null, actor: SHOP_ACTOR, ip, w, seenStamp: o.seenStamp, wayFor: async () => way,
      lines: picks.map((p) => ({ key: p.optionId, optionId: p.optionId, quantity: p.quantity, forKey: "", forStudentId: null, forName: "" })),
    });
    if ("ok" in made) return made;
    // A failed query's error names its values, and an error reaches the server's log: what the buyer typed never does.
    await tx.insert(storeBuyer).values({ orderId: made.orderId, ...buyer, pressId: o.pressId }).catch(() => { throw new Error("A buyer's details could not be saved"); });
    return made;
  });
  if ("ok" in placed) return placed;
  return payingOn(placed, { ownPage: shopOrderPath(placed.orderId), toldWho: false, shipTo: null, holdMs: BUYER_PAGE_MS, actor: SHOP_ACTOR, ip,
    giveBack: () => db.transaction(async (tx) => { await closeWithoutPage(tx, placed.orderId, SHOP_ACTOR, ip); }) });
}
