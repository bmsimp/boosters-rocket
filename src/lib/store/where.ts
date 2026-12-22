// Where the club's store is (docs/superpowers/specs/2026-11-29-store-plugin-design.md, section 3): no store, the
// portal's own, a store plugin (Square, Stripe), or the accounting plugin whose items are the store's (QuickBooks,
// section 9), and how its families pay. One setting, `store.where`, written
// by Store settings (src/lib/store/staff.ts), which turns the plugin on beside it in the same transaction, and once by
// the portal's store's move into the books (./books-move.ts). Read by parent
// and staff pages alike; it names no family. Parent code may import it (PARENT_CODE_ELSEWHERE in
// tests/integration/page-guards.test.ts).
import "server-only";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db, type Tx } from "@/lib/db/client";
import { setting } from "@/lib/db/schema";
import { formatMoney } from "@/lib/cents";
import { accountingOn, storeProvider } from "@/plugins/index";
import type { Plugin } from "@/plugins/types";
import type { AppFamilyId } from "@/lib/families/ids";
import { STORE_WHERE_KEY } from "./rules";

/** The club's store as it stands: none, the portal's own, or a plugin that is on and holds the store's items (a store plugin, or the books'). */
export type StoreWhere = { kind: "none" } | { kind: "portal" } | { kind: "provider"; plugin: Plugin };

const stored = z.object({ where: z.string().max(40) });

/** What `store.where` holds, as stored: "none" when nothing (a new installation has no store). */
export async function storedWhere(tx?: Tx): Promise<string> {
  const [row] = await (tx ?? db).select({ value: setting.value }).from(setting).where(eq(setting.key, STORE_WHERE_KEY));
  const v = stored.safeParse(row?.value);
  return v.success ? v.data.where : "none";
}

/**
 * The club's store. A plugin's key counts only while that plugin is installed and on, so a store plugin turned off (or
 * gone from the release) is no store, never another one. The accounting plugin that is on counts when it holds a
 * catalog of its own (QuickBooks' products and services, section 9): turning it off leaves no store.
 */
export async function storeWhere(tx?: Tx): Promise<StoreWhere> {
  const where = await storedWhere(tx);
  if (where === "portal") return { kind: "portal" };
  if (where === "none") return { kind: "none" };
  const plugin = await storeProvider(tx);
  if (plugin && plugin.key === where) return { kind: "provider", plugin };
  const books = await booksCatalog(tx);
  return books && books.key === where ? { kind: "provider", plugin: books } : { kind: "none" };
}

/** Holds where the store is until the transaction ends, as checkout does, so it can't move under a change to its items. */
export async function holdStoreWhere(tx: Tx): Promise<void> {
  await tx.select({ key: setting.key }).from(setting).where(eq(setting.key, STORE_WHERE_KEY)).for("share");
}

/** The accounting plugin that is on when its own items can be the club's store (it fills `store.catalog`), or null. */
export async function booksCatalog(tx?: Tx): Promise<Plugin | null> {
  const books = await accountingOn(tx);
  return books?.slots["store.catalog"] ? books : null;
}

/** Where the items families see come from: "portal" or the plugin's key; null with no store. */
export const sourceOf = (w: StoreWhere): string | null => (w.kind === "none" ? null : w.kind === "portal" ? "portal" : w.plugin.key);

/**
 * How families pay for an order (section 2): on the store plugin's own page; for a store in the books (QuickBooks,
 * section 9), and for the portal's own store while such books are on (slice P3), on the books' invoice, when the
 * books offer it to this family (`store.checkout`'s `offers`), else at the booster table.
 */
export type PayWay = { kind: "provider" | "accounting"; plugin: Plugin } | { kind: "table" };

export async function payWayOf(w: StoreWhere, tx?: Tx, forBag?: { familyId: AppFamilyId; itemIds: readonly string[] }): Promise<PayWay | null> {
  if (w.kind === "none") return null;
  if (w.kind === "provider" && w.plugin.kind !== "accounting") return { kind: "provider", plugin: w.plugin };
  const books = w.kind === "portal" ? await accountingOn(tx) : w.plugin;
  const checkout = books?.slots["store.checkout"];
  if (!books || !checkout) return { kind: "table" };
  // For one family's bag: the books may not take this family's payment online (no link, or an item no longer sold
  // there), and then it pays at the booster table (the spec, section 4). The family is the session's, never a page's.
  if (forBag && checkout.offers && !(await checkout.offers(forBag, tx))) return { kind: "table" };
  return { kind: "accounting", plugin: books };
}

/** A name's possessive: "QuickBooks'", "Square's". */
export const possessive = (name: string): string => (name.endsWith("s") ? `${name}'` : `${name}'s`);

/** Whether the page a family pays on may add sales tax to the total, for the words of the bag and of a waiting order. */
export const mayAddTax = async (plugin: Plugin | null | undefined): Promise<boolean> => (await plugin?.slots["store.checkout"]?.mayAddTax?.()) ?? false;

/**
 * The checkout button's words, and the one line by it saying where the family will pay (the mock's table). `taxed`: the
 * store service's page may add sales tax (mayAddTax()), so the button names no amount the family may not end up paying.
 * `free`: its code left nothing to pay, whatever else is so.
 */
export function payWords(way: PayWay, totalCents: number, taxed = false, free = false): { button: string; line: string } {
  if (free) return { button: "Place your order", line: "There's nothing to pay." };
  const amount = formatMoney(totalCents);
  if (way.kind === "provider" && taxed) return { button: `Pay on ${way.plugin.name}`, line: `You'll pay on ${way.plugin.name}'s secure page, which adds any sales tax before you pay. Then you'll come back here.` };
  if (way.kind === "provider") return { button: `Pay ${amount} on ${way.plugin.name}`, line: `You'll pay on ${way.plugin.name}'s secure page, then come back here.` };
  if (way.kind === "accounting") return { button: `Pay ${amount} online`, line: `We'll make an invoice from the club. You'll pay it on ${possessive(way.plugin.nouns?.books ?? way.plugin.name)} secure page, then come back to your order.` };
  return { button: "Order now, pay at the booster table", line: "We'll save your order. Pay when you pick it up." };
}

/** Who a "we're checking" line names: the store plugin, or the books. */
export const checkerName = (way: PayWay): string | null => (way.kind === "table" ? null : way.plugin.name);
