import { eq, isNull, sql } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { lentLoan, setting } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";

/**
 * Whether forms and volunteering are each in use or coming soon (the owner's answer on issue 213, built by issue 214).
 * Nothing is hidden either way: while a part is coming soon its parent page says so and nothing else, Seasons doesn't
 * offer its kind of requirement for a new one (those already saved are untouched), volunteering's push choice is left
 * off the Display page, and its staff pages say in one line that families see it as coming soon.
 *
 * Lending (docs/agents/lent-items.md) is a third part, and unlike them off means not there: no menu entry, and its pages
 * answer Not found. It can't be turned off while a piece is lent.
 *
 * Kept in the `setting` table under this key as `{ forms: boolean, volunteering: boolean, lending: boolean }`. A part is
 * in use only where its value is `true`: nothing stored (a new installation) is coming soon for both and off for
 * lending, and so is a value that can't be read. Migration 0078 stores both in use where setup was already finished, so nothing changes for a club using them.
 */
export const PARTS_SETTING = "parts.in_use";
export const PARTS_PERMISSION = "Settings.Parts.ReadWrite" as const;
export const PARTS = ["forms", "volunteering", "lending"] as const;
export type Part = (typeof PARTS)[number];
/** The parts that are "coming soon" while they aren't in use, and still drawn. */
export type ComingSoonPart = Exclude<Part, "lending">;
export type PartsInUse = Record<Part, boolean>;

/** Where an Admin changes it, in the words the staff pages' line uses. */
export const PARTS_PLACE = "Settings, on the Forms, volunteering and lending page";

const readParts = (row: { value: unknown } | undefined): PartsInUse => {
  const v = (row?.value ?? null) as Partial<Record<Part, unknown>> | null;
  return { forms: v?.forms === true, volunteering: v?.volunteering === true, lending: v?.lending === true };
};

/** Whether each part is in use (true) or coming soon (false). */
export async function partsInUse(tx: Tx | typeof db = db): Promise<PartsInUse> {
  const [row] = await tx.select({ value: setting.value }).from(setting).where(eq(setting.key, PARTS_SETTING));
  return readParts(row);
}

/** Whether one part is in use. */
export const partInUse = async (part: Part, tx: Tx | typeof db = db): Promise<boolean> => (await partsInUse(tx))[part];

/** Why lending can't be turned off now, in words, or null when nothing is lent. */
export async function lendingStaysOn(tx: Tx | typeof db = db): Promise<string | null> {
  const [out] = await tx.select({ n: sql<number>`count(*)::int` }).from(lentLoan).where(isNull(lentLoan.endedOn));
  const n = out?.n ?? 0;
  if (n === 0) return null;
  return n === 1 ? "1 piece is still lent, so lending stays on until it is back." : `${n} pieces are still lent, so lending stays on until they are back.`;
}

/**
 * Puts one part in use, or sets it to coming soon (lending: off), audited with before and after in the same transaction.
 * Saving what is already set changes nothing and writes no row. Lending stays on while a piece is lent: whatever lends
 * one holds this row (src/lib/lent/items.ts), so the count can't change under the press.
 */
export async function setPartInUse(part: Part, inUse: boolean, o: { actor: Actor; ip: string | null }): Promise<{ ok: true; changed: boolean } | { ok: false; errors: string[] }> {
  return db.transaction(async (tx) => {
    // The row is made first (as nothing stored reads: none in use) and then locked while it is read, so two Admins
    // pressing at once are taken in turn, each audited with its true before, and neither loses the other's part, even
    // on a new installation that has no row yet.
    await tx.insert(setting).values({ key: PARTS_SETTING, value: { forms: false, volunteering: false, lending: false } }).onConflictDoNothing({ target: setting.key });
    const [row] = await tx.select({ value: setting.value }).from(setting).where(eq(setting.key, PARTS_SETTING)).for("update");
    const before = readParts(row);
    if (before[part] === inUse) return { ok: true as const, changed: false };
    if (part === "lending" && !inUse) {
      const kept = await lendingStaysOn(tx);
      if (kept) return { ok: false as const, errors: [kept] };
    }
    const value: PartsInUse = { ...before, [part]: inUse };
    await tx.insert(setting).values({ key: PARTS_SETTING, value })
      .onConflictDoUpdate({ target: setting.key, set: { value, updatedAt: new Date() } });
    await writeAudit({ actor: o.actor, action: "settings.parts.change", permission: PARTS_PERMISSION,
      targetType: "setting", targetId: PARTS_SETTING, before, after: value, ip: o.ip }, tx);
    return { ok: true as const, changed: true };
  });
}
