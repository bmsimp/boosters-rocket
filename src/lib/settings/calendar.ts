import { eq } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { setting } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";

/**
 * The club's switch for calendar links (the calendar spec, section 5; slice C3): whether families' private calendar
 * links answer. On until an Admin turns it off (Settings, Calendar links); off stops every link at once, and on again
 * brings the same links back, since nothing is deleted. Kept in the `setting` table under this key as
 * `{ allowed: boolean }`. Read again at every fetch of a link (src/lib/calendar/feed.ts).
 */
export const CALENDAR_SETTING = "calendar.feeds_allowed";
export const CALENDAR_PERMISSION = "Settings.Calendar.ReadWrite" as const;

/** A stored value as the switch: nothing stored is on; anything stored but `{ allowed: true }` is off, so a value that can't be read answers no link. */
const readAllowed = (row: { value: unknown } | undefined): boolean =>
  row === undefined || (row.value as { allowed?: unknown } | null)?.allowed === true;

/** Whether families' calendar links answer. */
export async function calendarFeedsAllowed(tx: Tx | typeof db = db): Promise<boolean> {
  const [row] = await tx.select({ value: setting.value }).from(setting).where(eq(setting.key, CALENDAR_SETTING));
  return readAllowed(row);
}

/**
 * Turns calendar links on or off, audited with before and after in the same transaction. Saving what is already set
 * changes nothing and writes no row.
 */
export async function setCalendarFeedsAllowed(on: boolean, o: { actor: Actor; ip: string | null }): Promise<{ ok: true; changed: boolean }> {
  return db.transaction(async (tx) => {
    // Once the row exists it is locked while it is read, so two Admins pressing at once are taken in turn, each audited
    // with its true before.
    const [row] = await tx.select({ value: setting.value }).from(setting).where(eq(setting.key, CALENDAR_SETTING)).for("update");
    const before = readAllowed(row);
    if (before === on) return { ok: true as const, changed: false };
    const value = { allowed: on };
    await tx.insert(setting).values({ key: CALENDAR_SETTING, value })
      .onConflictDoUpdate({ target: setting.key, set: { value, updatedAt: new Date() } });
    await writeAudit({ actor: o.actor, action: "settings.calendar.change", permission: CALENDAR_PERMISSION,
      targetType: "setting", targetId: CALENDAR_SETTING, before: { allowed: before }, after: value, ip: o.ip }, tx);
    return { ok: true as const, changed: true };
  });
}
