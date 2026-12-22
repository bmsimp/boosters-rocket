// Whether the club keeps students' health details, and until when. Holds nothing of any family: parent code reads it too.
import "server-only";
import { eq } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { setting } from "@/lib/db/schema";
import { clubToday } from "@/lib/settings/club";

export const HEALTH_SETTING = "student_health";

/** What is stored. `lawyer`: who ticked that a lawyer has answered, and on which day. `tell`: the day everything was deleted on, while the Admins are still to be told. */
export type StoredHealth = { on: boolean; deletesOn: string | null; lawyer: { by: string; name: string; on: string } | null; tell?: string };
export const HEALTH_OFF: StoredHealth = { on: false, deletesOn: null, lawyer: null };

const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** A stored value that can't be read is off. */
export function readHealth(value: unknown): StoredHealth {
  const v = value as Partial<StoredHealth> | null | undefined;
  if (typeof v !== "object" || v === null) return HEALTH_OFF;
  const deletesOn = typeof v.deletesOn === "string" && DAY.test(v.deletesOn) ? v.deletesOn : null;
  return { on: v.on === true && deletesOn !== null, deletesOn, lawyer: v.lawyer ?? null, ...(typeof v.tell === "string" ? { tell: v.tell } : {}) };
}

export async function storedHealth(tx?: Tx, lock?: "share" | "update"): Promise<StoredHealth> {
  const q = (tx ?? db).select({ value: setting.value }).from(setting).where(eq(setting.key, HEALTH_SETTING));
  const [row] = lock ? await q.for(lock) : await q;
  return readHealth(row?.value);
}

/**
 * The club's delete date while health details are on, else null. From that day they are off, whether or not the worker
 * has deleted them yet. With `held` the setting is held for that transaction, so nothing is saved while it is turned
 * off; it brings the club's day, read before the transaction, which must ask the pool for no second connection.
 */
export async function healthUntil(held?: { tx: Tx; today: string }): Promise<string | null> {
  const s = await storedHealth(held?.tx, held && "share");
  return s.on && s.deletesOn! > (held?.today ?? (await clubToday())) ? s.deletesOn : null;
}
export const healthOn = async (): Promise<boolean> => (await healthUntil()) !== null;
