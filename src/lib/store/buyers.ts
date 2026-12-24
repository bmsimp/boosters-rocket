// The worker only: removing what buyers in the public shop typed, on its day (docs/superpowers/specs/
// 2026-12-22-public-shop-design.md, section 6), for the daily clean-up (src/lib/jobs/cleanup.ts). It reaches any
// buyer's order, so no parent code may import it (STAFF_ONLY_IMPORTS in tests/integration/page-guards.test.ts).
import "server-only";
import { and, asc, eq, inArray, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import type { Tx } from "@/lib/db/client";
import { storeBuyer, storeOrder } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";

/** A buyer's details are kept this long after their order was paid, or closed unpaid. One that never settled keeps them a year from when it was placed. */
export const BUYER_MONTHS = 12, BUYER_UNPAID_DAYS = 7;

/** Removes the name, email and pickup name of every buyer whose day has come, each audited (`store.buyer.removed`, naming the order alone), in the clean-up's transaction. The order and its figures stay. Answers how many. */
export async function removeBuyers(tx: Tx, now: Date, actor: Actor): Promise<number> {
  const paidBefore = sql`${now.toISOString()}::timestamptz - make_interval(months => ${BUYER_MONTHS}::int)`;
  const past = await tx.select({ id: storeBuyer.orderId }).from(storeBuyer).innerJoin(storeOrder, eq(storeOrder.id, storeBuyer.orderId))
    .where(and(isNull(storeBuyer.removedAt), or(and(isNotNull(storeOrder.paidAt), lt(storeOrder.paidAt, paidBefore)),
      and(isNull(storeOrder.paidAt), lt(storeOrder.closedAt, new Date(now.getTime() - BUYER_UNPAID_DAYS * 86_400_000))),
      and(isNull(storeOrder.paidAt), isNull(storeOrder.closedAt), lt(storeOrder.createdAt, paidBefore))))).orderBy(asc(storeBuyer.orderId)).for("update", { of: storeBuyer });
  if (past.length === 0) return 0;
  await tx.update(storeBuyer).set({ name: null, email: null, pickupName: null, removedAt: now, receiptReason: null, receiptNextTryAt: null,
    receiptStatus: sql`case when ${storeBuyer.receiptStatus} = 'queued' then 'failed' else ${storeBuyer.receiptStatus} end` }).where(inArray(storeBuyer.orderId, past.map((p) => p.id)));
  for (const { id } of past) await writeAudit({ actor, action: "store.buyer.removed", targetType: "store_order", targetId: id }, tx);
  return past.length;
}
