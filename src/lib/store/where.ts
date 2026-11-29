// Where the club's store is (docs/superpowers/specs/2026-11-29-store-plugin-design.md, section 3): no store, the
// portal's own, or a store plugin (Square, Stripe), and how its families pay. One setting, `store.where`, written only
// by Store settings (src/lib/store/staff.ts), which turns the plugin on beside it in the same transaction. Read by parent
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

/** The club's store as it stands: none, the portal's own, or a store plugin that is on. */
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
 * gone from the release) is no store, never another one.
 */
export async function storeWhere(tx?: Tx): Promise<StoreWhere> {
  const where = await storedWhere(tx);
  if (where === "portal") return { kind: "portal" };
  if (where === "none") return { kind: "none" };
  const plugin = await storeProvider(tx);
  return plugin && plugin.key === where ? { kind: "provider", plugin } : { kind: "none" };
}

/** Where the items families see come from: "portal" or the plugin's key; null with no store. */
export const sourceOf = (w: StoreWhere): string | null => (w.kind === "none" ? null : w.kind === "portal" ? "portal" : w.plugin.key);

/**
 * How families pay for an order (section 2): on the store plugin's own page; for the portal's store, through the
 * accounting plugin that is on and offers it (`store.checkout`: QuickBooks' invoice, slice P3); otherwise at the booster
 * table.
 */
export type PayWay = { kind: "provider" | "accounting"; plugin: Plugin } | { kind: "table" };

export async function payWayOf(w: StoreWhere, tx?: Tx, forBag?: { familyId: AppFamilyId; itemIds: readonly string[] }): Promise<PayWay | null> {
  if (w.kind === "none") return null;
  if (w.kind === "provider") return { kind: "provider", plugin: w.plugin };
  const books = await accountingOn(tx);
  const checkout = books?.slots["store.checkout"];
  if (!books || !checkout) return { kind: "table" };
  // For one family's bag: the books may not take this family's payment online (no link, or an item with no product
  // there), and then it pays at the booster table (the spec, section 4). The family is the session's, never a page's.
  if (forBag && checkout.offers && !(await checkout.offers(forBag, tx))) return { kind: "table" };
  return { kind: "accounting", plugin: books };
}

/** A name's possessive: "QuickBooks'", "Square's". */
export const possessive = (name: string): string => (name.endsWith("s") ? `${name}'` : `${name}'s`);

/** The checkout button's words, and the one line by it saying where the family will pay (the mock's table). */
export function payWords(way: PayWay, totalCents: number): { button: string; line: string } {
  const amount = formatMoney(totalCents);
  if (way.kind === "provider") return { button: `Pay ${amount} on ${way.plugin.name}`, line: `You'll pay on ${way.plugin.name}'s secure page, then come back here.` };
  if (way.kind === "accounting") return { button: `Pay ${amount} online`, line: `We'll make an invoice from the club. You'll pay it on ${possessive(way.plugin.nouns?.books ?? way.plugin.name)} secure page, then come back to your order.` };
  return { button: "Order now, pay at the booster table", line: "We'll save your order. Pay when you pick it up." };
}

/** Who a "we're checking" line names: the store plugin, or the books. */
export const checkerName = (way: PayWay): string | null => (way.kind === "table" ? null : way.plugin.name);
