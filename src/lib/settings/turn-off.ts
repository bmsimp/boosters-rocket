import "server-only";
import { and, eq, inArray, sql } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { requirement, requirementProgress, setting } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { RECORDS_LOCK } from "@/lib/families/records-lock";
import { everyCover } from "@/lib/seasons/everyone";
import { toRequirement } from "@/lib/seasons/recorded";
import { coveredBy, loadSeasonFamilies } from "@/lib/seasons/subjects";
import { calendarDayIn, getClubSettings } from "@/lib/settings/club";
import { savePaymentsIn } from "@/lib/settings/payments";
import { accountingOn } from "@/plugins";
import { LAST_ACCOUNTING_KEY, PLUGINS_ON_KEY, type Plugin, type TurnOffAsk, type TurnOffBlocker } from "@/plugins/types";
import { TURN_ON_PERMISSION } from "./turn-on";

/**
 * Turning the accounting system off (docs/superpowers/specs/2026-11-28-accounting-plugin-design.md, section 5; stage 5's
 * slice P9), Admin only, from its own Settings page. Decided before: refused, in words, while anything is half done
 * (the plugin's canTurnOff()), each with where to settle it. Then, in one transaction under the records lock and the
 * `plugins.on` row's lock: the plugin's own disconnect (QuickBooks' Disconnect, keeping every link, the money cache,
 * every buy-out and the queue's history), its key out of `plugins.on` (its jobs, pages and slots stop with it) and kept as
 * the last one that was on (`plugins.accounting.last`), the
 * payments choice the dialog asked, and with "Track payments by hand" the carry-over: every family or student the
 * books last showed as paid for a payment requirement asked of them now is marked paid (amount and date from the figures,
 * the note "Paid in" and the name of the books), so nobody who paid reads "owed" the next morning. Audited in that transaction:
 * `plugins.accounting.off`, and the carry-over's one row of counts (`season.payment.carried_over`). The core's records
 * are not touched. What the plugin must do outside (QuickBooks' revoke) runs once it has committed.
 */
export const TURN_OFF_PERMISSION = TURN_ON_PERMISSION;
/** The note on a payment the carry-over marks: "Paid in QuickBooks". */
export const carriedNote = (books: string) => `Paid in ${books}`;
/** The note every mark carried over from QuickBooks holds. */
export const CARRIED_NOTE = carriedNote("QuickBooks");

export type TurnOffChoice = { payments: "byHand" | "none" } & TurnOffAsk;
export type TurnedOff = { ok: true; name: string; marked: number } | { ok: false; errors: string[]; blockers?: TurnOffBlocker[] };

const AGAIN = "That didn't go through. Reload the page and try again.";

/** What is half done in the accounting system that is on, for its page to say before anyone presses (none while none is on). */
export async function turnOffBlockers(): Promise<TurnOffBlocker[]> {
  const on = await accountingOn();
  return on?.on ? on.on.canTurnOff() : [];
}

export async function turnOffAccounting(key: string, choice: TurnOffChoice, o: { actor: { door: "staff"; id: string; label: string }; ip: string | null }): Promise<TurnedOff> {
  const op = { actor: o.actor, ip: o.ip, permission: TURN_OFF_PERMISSION };
  let after: (() => Promise<void>) | null = null;
  const byHand = choice.payments === "byHand";
  const plan = byHand ? await carryOverPlan(key) : null;
  const r = await db.transaction(async (tx): Promise<TurnedOff> => {
    // The records lock first, then the setting's row, the order every save that queues a send takes them in.
    await tx.execute(sql`select pg_advisory_xact_lock(${RECORDS_LOCK})`);
    const [row] = await tx.select({ value: setting.value }).from(setting).where(eq(setting.key, PLUGINS_ON_KEY)).for("update");
    const plugin = await accountingOn(tx);
    if (!plugin || plugin.key !== key || !plugin.on || !row) return { ok: false, errors: [plugin ? AGAIN : "No accounting system is on."] };
    const blockers = await plugin.on.canTurnOff(tx);
    if (blockers.length > 0) return { ok: false, errors: blockers.map((b) => b.words), blockers };
    const off = await plugin.on.turnOff(tx, { acknowledged: choice.acknowledged, drawnFor: choice.drawnFor }, op);
    if (!off.ok) return off;
    after = off.after;
    // Nothing below refuses: the disconnect above has written.
    const before = Array.isArray(row.value) ? (row.value as string[]) : [];
    const now = before.filter((k) => k !== key);
    await tx.update(setting).set({ value: now, updatedAt: new Date() }).where(eq(setting.key, PLUGINS_ON_KEY));
    // The records are read through its links until another accounting system is on (recordLinks(), src/plugins/index.ts).
    await tx.insert(setting).values({ key: LAST_ACCOUNTING_KEY, value: key })
      .onConflictDoUpdate({ target: setting.key, set: { value: key, updatedAt: new Date() } });
    await savePaymentsIn(tx, byHand, o);
    const marked = plan ? await carryOver(tx, plan, plugin, o) : 0;
    await writeAudit({ actor: o.actor, action: "plugins.accounting.off", permission: TURN_OFF_PERMISSION, targetType: "setting", targetId: PLUGINS_ON_KEY, ip: o.ip,
      before: { on: before, ...(off.company ? { company: off.company } : {}) }, after: { on: now, payments: choice.payments, marked } }, tx);
    return { ok: true, name: plugin.name, marked };
  });
  if (r.ok && after) await (after as () => Promise<void>)();
  return r;
}

/** One mark the carry-over will make: whose, and the amount and the club's date from the figures (null: no one amount). */
type Planned = { requirementId: string; appliesTo: "family" | "student"; subjectId: string; cents: number | null; paidOn: string };

/**
 * What the carry-over will mark, read before the turn-off takes its locks, so none of these reads waits on a pool
 * connection while the locks hold up other saves: each payment requirement's families or students the books last
 * showed as paid (the plugin's paidAsLastRead(), from its stored figures, nothing asked of the books), among those it
 * is asked of now. The club's date of each read is its date paid.
 */
async function carryOverPlan(key: string): Promise<{ requirements: number; planned: Planned[] } | null> {
  const plugin = await accountingOn();
  if (!plugin?.on || plugin.key !== key) return null;
  const rows = await db.select().from(requirement).where(eq(requirement.kind, "payment"));
  if (rows.length === 0) return { requirements: 0, planned: [] };
  const covers = await everyCover(rows);
  const requirements = rows.map((r) => toRequirement(r, covers));
  const [paid, families, club] = await Promise.all([plugin.on.paidAsLastRead(requirements), loadSeasonFamilies(), getClubSettings()]);
  const asked = new Map(requirements.map((r) => [r.id, new Set(coveredBy(r, families).map((s) => String(s.id)))]));
  const seen = new Set<string>(), planned: Planned[] = [];
  for (const p of paid) {
    const r = requirements.find((x) => x.id === p.requirementId), key = `${p.requirementId}|${String(p.subjectId)}`;
    if (!r || seen.has(key) || !asked.get(r.id)?.has(String(p.subjectId))) continue;
    seen.add(key);
    planned.push({ requirementId: r.id, appliesTo: r.appliesTo, subjectId: String(p.subjectId), cents: p.cents, paidOn: calendarDayIn(club.timeZone, p.readAt) });
  }
  return { requirements: rows.length, planned };
}

/**
 * The carry-over, in the turn-off's transaction: each planned mark made as staff make one by hand, unless that family
 * or student has a mark or a waiver recorded already (read again here, under the rows' locks), which stays as it is.
 * With an amount the note is carriedNote()'s; without one (an invoice that bills other things too) a mark alone,
 * as the requirement_progress_paid check allows. One audit row of counts. Returns how many were marked.
 */
async function carryOver(tx: Tx, plan: { requirements: number; planned: Planned[] }, from: Plugin, o: { actor: Actor; ip: string | null }): Promise<number> {
  const note = carriedNote(from.nouns?.books ?? from.name);
  const ids = [...new Set(plan.planned.map((p) => p.requirementId))];
  const still = ids.length === 0 ? [] : await tx.select({ id: requirement.id }).from(requirement).where(and(inArray(requirement.id, ids), eq(requirement.kind, "payment"))).for("update");
  const standing = new Set(still.map((r) => r.id));
  const recorded = ids.length === 0 ? [] : await tx.select().from(requirementProgress).where(inArray(requirementProgress.requirementId, ids)).for("update");
  const rowOf = new Set(recorded.map((p) => `${p.requirementId}|${String(p.familyId ?? p.studentId)}`));
  const at = new Date();
  let marked = 0, already = 0;
  for (const p of plan.planned) {
    if (!standing.has(p.requirementId)) continue;
    if (rowOf.has(`${p.requirementId}|${p.subjectId}`)) { already += 1; continue; }
    const amount = p.cents === null ? {} : { paidCents: p.cents, paidOn: p.paidOn, paidNote: note };
    await tx.insert(requirementProgress).values({ requirementId: p.requirementId, ...(p.appliesTo === "family" ? { familyId: p.subjectId as never } : { studentId: p.subjectId as never }),
      metAt: at, metBy: o.actor.id, ...amount });
    marked += 1;
  }
  await writeAudit({ actor: o.actor, action: "season.payment.carried_over", permission: TURN_OFF_PERMISSION, targetType: "setting", targetId: PLUGINS_ON_KEY, ip: o.ip,
    after: { marked, alreadyRecorded: already, requirements: plan.requirements, from: from.key, note } }, tx);
  return marked;
}
