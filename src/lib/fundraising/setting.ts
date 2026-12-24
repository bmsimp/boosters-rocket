// Staff only: whether the club gives families fundraising credit, and what must hold still while credit is written
// (docs/superpowers/specs/2026-12-22-fundraising-credit-design.md, sections 1 and 4; docs/agents/fundraising.md, "The one
// lock order"). STAFF_ONLY_IMPORTS in tests/integration/page-guards.test.ts.
import "server-only";
import { createHash } from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { db, type Tx } from "@/lib/db/client";
import { family, fundraisingCredit, setting } from "@/lib/db/schema";
import type { AppFamilyId } from "@/lib/families/ids";
import { RECORDS_LOCK } from "@/lib/families/records-lock";
import { PAYMENTS_SETTING, paymentTracking } from "@/lib/settings/payments";
import { PLUGINS_ON_KEY } from "@/plugins/types";
import { CREDIT_SETTINGS, TAX_TICK, type CreditSetting, type FundraiserWay } from "./rules";

export type Op = { actor: Actor; ip: string | null };
export type Refused = { ok: false; errors: string[] };
export type Done<T = object> = ({ ok: true } & T) | Refused;
export const refuse = (...errors: string[]): Refused => ({ ok: false, errors });

/** Kept in the `setting` table as `{ way }`; nothing stored, or anything that can't be read, is Off. */
export const FUNDRAISING_SETTING = "fundraising.credit";
export const FUNDRAISING_PERMISSION = "Settings.Fundraising.ReadWrite" as const;
export const CREDIT_PERMISSION = "Finance.Credit.ReadWrite" as const;

/** Why nothing is given or used now, in one sentence. */
export const NOT_BY_HAND = "Fundraising credit works only while payments are tracked by hand, so nothing was changed.";
export const NOTHING_NEW = "Fundraising credit is off, so nothing new can be given.";
export const OTHER_WAY = "How the club gives credit was changed, so nothing was given. Reload the page.";
export const NOT_TICKED = "Tick that you've asked, or that your club isn't a 501(c)(3), before you save.";
export const CHANGED = "Something changed since you opened this page, so nothing was changed. Check the amounts, then try again.";
export const GONE = "That isn't there any more. Reload the page.";

const readWay = (row: { value: unknown } | undefined): CreditSetting => {
  const way = (row?.value as { way?: unknown } | null | undefined)?.way;
  return CREDIT_SETTINGS.find((s) => s === way) ?? "off";
};

export async function creditSetting(tx?: Tx): Promise<CreditSetting> {
  const [row] = await (tx ?? db).select({ value: setting.value }).from(setting).where(eq(setting.key, FUNDRAISING_SETTING));
  return readWay(row);
}

/** Whether the Fundraising pages are there: while the setting isn't Off, or once any credit was ever given. */
export async function fundraisingShown(): Promise<boolean> {
  if ((await creditSetting()) !== "off") return true;
  return (await db.select({ id: fundraisingCredit.id }).from(fundraisingCredit).limit(1)).length > 0;
}

/** What a page showed, as one short word: a press that sends another one is refused, since something changed. */
export const stampOf = (shown: readonly unknown[]): string => createHash("sha256").update(JSON.stringify(shown)).digest("base64url").slice(0, 24);

/** Holds how the club tracks payments as it is until the transaction ends, and says whether it is by hand. */
export async function heldByHand(tx: Tx): Promise<boolean> {
  await tx.select({ key: setting.key }).from(setting).where(eq(setting.key, PLUGINS_ON_KEY)).for("share");
  await tx.select({ key: setting.key }).from(setting).where(eq(setting.key, PAYMENTS_SETTING)).for("share");
  return (await paymentTracking(tx)).kind === "byHand";
}

/**
 * The first locks of every write of credit (docs/agents/fundraising.md, "The one lock order"): the records' lock alone,
 * so no family or student moves, no season's mark is made and no dues payment starts meanwhile.
 */
export async function lockRecords(tx: Tx): Promise<void> {
  await tx.execute(sql`set local lock_timeout = '10s'`);
  await tx.execute(sql`select pg_advisory_xact_lock(${RECORDS_LOCK})`);
}

/**
 * lockRecords(), then the settings credit depends on. `give`: something new, so the setting must be on too, either way;
 * `equal` and `family`: new credit given that way, so the setting must be that one. Null when it may go on.
 */
export async function lockToWrite(tx: Tx, what: "give" | "use" | FundraiserWay): Promise<Refused | null> {
  await lockRecords(tx);
  if (!(await heldByHand(tx))) return refuse(NOT_BY_HAND);
  if (what === "use") return null;
  const [row] = await tx.select({ value: setting.value }).from(setting).where(eq(setting.key, FUNDRAISING_SETTING)).for("share");
  const way = readWay(row);
  if (way === "off") return refuse(NOTHING_NEW);
  return what === "give" || what === way ? null : refuse(OTHER_WAY);
}

/** Holds these families' balances until the transaction ends, by id, so two writes never wait on each other. */
export async function lockFamilies(tx: Tx, ids: readonly AppFamilyId[]): Promise<void> {
  if (ids.length > 0) await tx.select({ id: family.id }).from(family).where(inArray(family.id, [...new Set(ids)])).orderBy(family.id).for("no key update");
}

/**
 * Saves the club's choice, audited with before and after in the same transaction. It changes nothing already given.
 * Neither way can be turned on while payments aren't tracked by hand. By family is a tax risk for the club, so a change to
 * it, from either of the others, needs `asked`: the Admin ticked its line this time. The audit row keeps the line, with
 * who and when.
 */
export async function saveCreditSetting(way: CreditSetting, asked: boolean, o: Op): Promise<Done<{ changed: boolean }>> {
  return db.transaction(async (tx) => {
    const byHand = await heldByHand(tx);
    await tx.insert(setting).values({ key: FUNDRAISING_SETTING, value: { way: "off" } }).onConflictDoNothing({ target: setting.key });
    const [row] = await tx.select({ value: setting.value }).from(setting).where(eq(setting.key, FUNDRAISING_SETTING)).for("update");
    const before = readWay(row);
    if (before === way) return { ok: true as const, changed: false };
    if (way !== "off" && !byHand) return refuse(NOT_BY_HAND);
    if (way === "family" && !asked) return refuse(NOT_TICKED);
    await tx.update(setting).set({ value: { way }, updatedAt: new Date() }).where(eq(setting.key, FUNDRAISING_SETTING));
    await writeAudit({ actor: o.actor, action: "fundraising.setting.changed", permission: FUNDRAISING_PERMISSION, targetType: "setting", targetId: FUNDRAISING_SETTING,
      before: { way: before }, after: { way, ...(way === "family" ? { ticked: TAX_TICK } : {}) }, ip: o.ip }, tx);
    return { ok: true as const, changed: true };
  });
}
