import { eq } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { setting } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { accountingOn } from "@/plugins";
import type { Slots } from "@/plugins/types";

/**
 * How the club keeps track of what families pay while no accounting system is on (stage 5's slice P5b,
 * docs/superpowers/specs/2026-11-28-accounting-plugin-design.md, section 2a): "Track payments by hand" (staff mark a
 * family or student paid) or "Don't track payments" (payment requirements are hidden from parents and count neither for
 * nor against a step). Kept in the `setting` table under this key as `{ byHand: boolean }`. Nothing stored reads as by
 * hand, so a payment requirement is never hidden from parents without an Admin's choice. While an accounting system is
 * on, its books meet payment requirements and this is kept for when it is off.
 */
export const PAYMENTS_SETTING = "payments.byHand";
/** Who changes it: the Integrations page's own permission, held by Admins alone (section 3, "Who may turn a plugin on or off"). */
export const PAYMENTS_PERMISSION = "Settings.Integrations.ReadWrite" as const;

/** Whether payments are tracked by hand while no accounting system is on. Anything stored but `false` reads as by hand. */
export async function paymentsByHand(tx: Tx | typeof db = db): Promise<boolean> {
  const [row] = await tx.select({ value: setting.value }).from(setting).where(eq(setting.key, PAYMENTS_SETTING));
  return (row?.value as { byHand?: unknown } | undefined)?.byHand !== false;
}

/**
 * How payment requirements are met now: by the books of the accounting system that is on (`books`, its key), by staff
 * marking them paid (`byHand`), or not at all (`none`: "Don't track payments"). Marks made by hand count in `books` too:
 * a payment the club recorded stays recorded.
 */
export type PaymentTracking = { kind: "books"; plugin: string; source: Slots["seasons.paymentSource"] } | { kind: "byHand" } | { kind: "none" };

export async function paymentTracking(tx?: Tx): Promise<PaymentTracking> {
  const on = await accountingOn(tx);
  const source = on?.slots["seasons.paymentSource"];
  if (on && source) return { kind: "books", plugin: on.key, source };
  return (await paymentsByHand(tx ?? db)) ? { kind: "byHand" } : { kind: "none" };
}

/** What staff read of a payment requirement that isn't tracked, in place of how it stands. */
export const NOT_TRACKED_WORDS = "Not tracked: no accounting system is on";

/**
 * Saves the payments choice, audited with before and after in the same transaction. Saving what is already set changes
 * nothing and writes no row.
 */
export async function setPaymentsByHand(byHand: boolean, o: { actor: Actor; ip: string | null }): Promise<{ ok: true; changed: boolean }> {
  return db.transaction((tx) => savePaymentsIn(tx, byHand, o));
}

/** The same save in the caller's transaction (the turn-off dialog's choice, src/lib/settings/turn-off.ts). */
export async function savePaymentsIn(tx: Tx, byHand: boolean, o: { actor: Actor; ip: string | null }): Promise<{ ok: true; changed: boolean }> {
  // Once the row exists it is locked while it is read, so two Admins pressing at once are taken in turn.
  const [row] = await tx.select({ value: setting.value }).from(setting).where(eq(setting.key, PAYMENTS_SETTING)).for("update");
  const before = (row?.value as { byHand?: unknown } | undefined)?.byHand !== false;
  if (row && before === byHand) return { ok: true as const, changed: false };
  const value = { byHand };
  await tx.insert(setting).values({ key: PAYMENTS_SETTING, value })
    .onConflictDoUpdate({ target: setting.key, set: { value, updatedAt: new Date() } });
  await writeAudit({ actor: o.actor, action: "settings.payments.save", permission: PAYMENTS_PERMISSION,
    targetType: "setting", targetId: PAYMENTS_SETTING, before: row ? { byHand: before } : null, after: value, ip: o.ip }, tx);
  return { ok: true as const, changed: true };
}
