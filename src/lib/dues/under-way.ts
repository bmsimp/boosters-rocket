// Staff and worker only: how many dues payments are under way, for the changes they hold back
// (docs/superpowers/specs/2026-12-21-online-dues-payment-design.md, section 4): another service for dues, and a payment
// service's Disconnect. It counts every family's (STAFF_ONLY_IMPORTS in tests/integration/page-guards.test.ts).
import "server-only";
import { and, eq, inArray, sql } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { duesPayment, setting } from "@/lib/db/schema";
import { PLUGINS_ON_KEY } from "@/plugins/types";

/** Payments open or clearing: on one plugin, or on any. */
export async function duesUnderWay(plugin: string | null, tx?: Tx): Promise<number> {
  const [r] = await (tx ?? db).select({ n: sql<number>`count(*)::int` }).from(duesPayment)
    .where(and(inArray(duesPayment.state, ["open", "clearing"]), plugin === null ? undefined : eq(duesPayment.plugin, plugin)));
  return r?.n ?? 0;
}

/** Holds off new payments until the transaction ends: starting one reads this row FOR SHARE (startDuesPayment()). */
export async function holdNewDues(tx: Tx): Promise<void> {
  await tx.select({ key: setting.key }).from(setting).where(eq(setting.key, PLUGINS_ON_KEY)).for("update");
}

/** Why a service can't be disconnected or changed now, in words; null when nothing is under way. */
export const underWayWords = (n: number, name: string, then: string): string | null =>
  n === 0 ? null : `${n} ${n === 1 ? "dues payment is" : "dues payments are"} not finished on ${name}. ${then} once ${n === 1 ? "it is" : "they are"} paid or closed.`;
