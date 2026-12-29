// Privacy: a discount code for one family's bag (docs/superpowers/specs/2026-12-22-store-discount-codes-design.md). No
// list of codes reaches a parent: a page learns whether any is running, and the code in the session family's own bag.
// Why a code doesn't work is never said, here or in an answer (NO_CODE, ./code-words.ts). Worked out again at every read and in the
// checkout's transaction. Its uses are counted from the orders. Parent code (PARENT_CODE_ELSEWHERE in
// tests/integration/page-guards.test.ts); staff's side is ./staff-codes.ts.
import "server-only";
import { and, eq, gte, inArray, isNull, or, sql } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { storeBagCode, storeCode, storeCodeItem, storeOption, storeOrder } from "@/lib/db/schema";
import type { AppFamilyId } from "@/lib/families/ids";
import { clubToday } from "@/lib/settings/club";
import { discountOf, type OrderState } from "./rules";
import { payWayOf, type StoreWhere } from "./where";

/** The orders that count as a use of their code: one closed unpaid stops counting by itself, and a refund gives none back. */
export const USED_IN: OrderState[] = ["waiting", "table", "paid", "refunded"];

/**
 * Whether a size can't be part of a free order: its source keeps its count, which moves only with an order the source
 * hears of, and it is told nothing of a free one. The next read would offer the pieces again.
 */
export function cantBeFree(w: StoreWhere, size: { stock: number | null; stockAtSource: boolean }): boolean {
  return size.stockAtSource || (size.stock !== null && w.kind === "provider" && w.plugin.slots["store.catalog"]?.keepsCount === true);
}

/**
 * How the club's store stands with codes: the portal's own takes them at the booster table, and any store does while
 * the plugin it is paid through can charge the lower total (`takesCodes`) and says it can now (`codesNow`: QuickBooks,
 * whose company may not allow discounts, or may not have been asked). `none`: it has no codes at all.
 */
export type CodesStanding = "none" | "yes" | "off" | "unknown";
export async function codesStanding(w: StoreWhere, tx?: Tx): Promise<CodesStanding> {
  const way = await payWayOf(w, tx);
  if (!way) return "none";
  if (way.kind === "table") return w.kind === "portal" ? "yes" : "none";
  const checkout = way.plugin.slots["store.checkout"];
  if (!checkout?.takesCodes) return "none";
  return checkout.codesNow ? checkout.codesNow(tx) : "yes";
}
/** Whether the club's store has codes, for staff: they make them even while the books don't allow one to be used. */
export const codesOffered = async (w: StoreWhere, tx?: Tx): Promise<boolean> => (await codesStanding(w, tx)) !== "none";
/** Whether a family can use a code now, however it pays: at the booster table too, for a family with no link to the books. */
export const codesTaken = async (w: StoreWhere, tx?: Tx): Promise<boolean> => (await codesStanding(w, tx)) === "yes";

/** Whether any code is running: all a parent's page is told of the club's codes. */
export async function anyCodeRunning(tx?: Tx): Promise<boolean> {
  const [row] = await (tx ?? db).select({ id: storeCode.id }).from(storeCode)
    .where(and(isNull(storeCode.endedAt), or(isNull(storeCode.endsOn), gte(storeCode.endsOn, await clubToday(undefined, tx))))).limit(1);
  return row !== undefined;
}

/** A line of the bag that can be checked out, as a code is worked out on it. */
export type CodeLine = { itemId: string; itemName: string; cents: number };
/** What a code takes off a bag: its word, the items of the bag it is for (none named for the whole bag), the ids of all it is for (null for the whole bag), and the cents. */
export type Discount = { codeId: string; words: string; on: string[]; itemIds: string[] | null; cents: number };

const names = (lines: readonly CodeLine[]) => [...new Set(lines.map((l) => l.itemName))];

/**
 * What one code takes off these lines for this family, or null when it doesn't work now: ended, past its last day, used
 * up, used already by a family that may use it once, or for nothing in the bag. `lock`, at checkout: the code's row is
 * taken FOR UPDATE before its uses are counted, so two families can't both take the last one.
 */
export async function discountFor(familyId: AppFamilyId, codeId: string, lines: readonly CodeLine[], o: { tx?: Tx; lock?: boolean } = {}): Promise<Discount | null> {
  const q = o.tx ?? db;
  const rows = q.select().from(storeCode).where(eq(storeCode.id, codeId));
  const [code] = await (o.lock ? rows.for("update") : rows);
  if (!code || code.endedAt !== null || (code.endsOn !== null && code.endsOn < (await clubToday(undefined, o.tx)))) return null;
  if (code.usesMax !== null || code.onceEach) {
    const [used] = await q.select({ all: sql<number>`count(*)::int`, mine: sql<number>`count(*) filter (where ${storeOrder.familyId} = ${familyId})::int` })
      .from(storeOrder).where(and(eq(storeOrder.codeId, code.id), inArray(storeOrder.state, USED_IN)));
    if (code.usesMax !== null && used!.all >= code.usesMax) return null;
    if (code.onceEach && used!.mine > 0) return null;
  }
  const itemIds = code.chosenItems ? (await q.select({ id: storeCodeItem.itemId }).from(storeCodeItem).where(eq(storeCodeItem.codeId, code.id))).map((r) => r.id) : null;
  const cents = discountOf({ kind: code.kind, amountCents: code.amountCents, percent: code.percent, itemIds }, lines);
  if (cents === 0) return null;
  return { codeId: code.id, words: code.words, on: itemIds === null ? [] : names(lines.filter((l) => itemIds.includes(l.itemId))), itemIds, cents };
}

/** The code kept with this family's bag, whether it works now or not: its id and word. */
export async function codeInBag(familyId: AppFamilyId, tx?: Tx): Promise<{ codeId: string; words: string } | null> {
  const [row] = await (tx ?? db).select({ codeId: storeCode.id, words: storeCode.words }).from(storeBagCode)
    .innerJoin(storeCode, eq(storeCode.id, storeBagCode.codeId)).where(eq(storeBagCode.familyId, familyId));
  return row ?? null;
}

/** The code a parent typed, by its capitals, among those not ended; null for anything else. */
export async function codeTyped(typed: string, tx: Tx): Promise<string | null> {
  const capitals = typed.trim().toUpperCase();
  if (!/^[A-Z0-9-]{3,20}$/.test(capitals)) return null;
  const [row] = await tx.select({ id: storeCode.id }).from(storeCode).where(and(eq(storeCode.capitals, capitals), isNull(storeCode.endedAt)));
  return row?.id ?? null;
}

/** For orders that used codes for chosen items: each code's items, and the item each of these sizes is of. */
export async function codeItemsOf(codeIds: readonly string[], optionIds: readonly string[], tx?: Tx): Promise<{ chosen: Map<string, Set<string>>; itemOf: Map<string, string> }> {
  const chosen = new Map<string, Set<string>>(), itemOf = new Map<string, string>();
  if (codeIds.length === 0) return { chosen, itemOf };
  const q = tx ?? db;
  for (const r of await q.select().from(storeCodeItem).where(inArray(storeCodeItem.codeId, [...codeIds]))) chosen.set(r.codeId, (chosen.get(r.codeId) ?? new Set()).add(r.itemId));
  if (chosen.size) for (const r of await q.select({ id: storeOption.id, itemId: storeOption.itemId }).from(storeOption).where(inArray(storeOption.id, [...optionIds]))) itemOf.set(r.id, r.itemId);
  return { chosen, itemOf };
}
