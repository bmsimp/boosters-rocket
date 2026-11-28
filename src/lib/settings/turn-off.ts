import "server-only";
import { eq, inArray, sql } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { requirement, requirementProgress, setting } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { RECORDS_LOCK } from "@/lib/families/records-lock";
import { everyCover } from "@/lib/seasons/everyone";
import { toRequirement } from "@/lib/seasons/recorded";
import { coveredBy, loadSeasonFamilies } from "@/lib/seasons/subjects";
import { clubToday } from "@/lib/settings/club";
import { savePaymentsIn } from "@/lib/settings/payments";
import { accountingOn } from "@/plugins";
import { PLUGINS_ON_KEY, type Plugin, type TurnOffAsk, type TurnOffBlocker } from "@/plugins/types";
import { TURN_ON_PERMISSION } from "./turn-on";

/**
 * Turning the accounting system off (docs/superpowers/specs/2026-11-28-accounting-plugin-design.md, section 5; stage 5's
 * slice P9), Admin only, from its own Settings page. Decided before: refused, in words, while anything is half done
 * (the plugin's canTurnOff()), each with where to settle it. Then, in one transaction under the records lock and the
 * `plugins.on` row's lock: the plugin's own disconnect (QuickBooks' Disconnect, keeping every link, the money cache,
 * every buy-out and the queue's history), its key out of `plugins.on` (its jobs, pages and slots stop with it), the
 * payments choice the dialog asked, and with "Track payments by hand" the carry-over: every family or student the
 * books last showed as paid for a payment requirement asked of them now is marked paid (amount and date from the figures,
 * the note "Paid in QuickBooks"), so nobody who paid reads "owed" the next morning. Audited in that transaction:
 * `plugins.accounting.off`, and the carry-over's one row of counts (`season.payment.carried_over`). The core's records
 * are not touched. What the plugin must do outside (QuickBooks' revoke) runs once it has committed.
 */
export const TURN_OFF_PERMISSION = TURN_ON_PERMISSION;
export const CARRIED_NOTE = "Paid in QuickBooks";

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
    const byHand = choice.payments === "byHand";
    await savePaymentsIn(tx, byHand, o);
    const marked = byHand ? await carryOver(tx, plugin, o) : 0;
    await writeAudit({ actor: o.actor, action: "plugins.accounting.off", permission: TURN_OFF_PERMISSION, targetType: "setting", targetId: PLUGINS_ON_KEY, ip: o.ip,
      before: { on: before, ...(off.company ? { company: off.company } : {}) }, after: { on: now, payments: choice.payments, marked } }, tx);
    return { ok: true, name: plugin.name, marked };
  });
  if (r.ok && after) await (after as () => Promise<void>)();
  return r;
}

/**
 * The carry-over, in the turn-off's transaction: each payment requirement's families or students the books last showed
 * as paid (the plugin's paidAsLastRead(), from its stored figures), among those it is asked of now, and not marked
 * already, marked paid as staff mark one by hand. One audit row of counts. Returns how many were marked.
 */
async function carryOver(tx: Tx, plugin: Plugin, o: { actor: Actor; ip: string | null }): Promise<number> {
  const rows = await tx.select().from(requirement).where(eq(requirement.kind, "payment")).for("update");
  if (rows.length === 0) return 0;
  const covers = await everyCover(rows.map((r) => r.id), tx);
  const requirements = rows.map((r) => toRequirement(r, covers.get(r.id) ?? []));
  const [paid, families] = await Promise.all([plugin.on!.paidAsLastRead(requirements), loadSeasonFamilies()]);
  const asked = new Map(requirements.map((r) => [r.id, new Set(coveredBy(r, families).map((s) => String(s.id)))]));
  const recorded = await tx.select().from(requirementProgress).where(inArray(requirementProgress.requirementId, rows.map((r) => r.id))).for("update");
  const rowOf = new Map(recorded.map((p) => [`${p.requirementId}|${String(p.familyId ?? p.studentId)}`, p]));
  const at = new Date();
  let marked = 0, already = 0;
  const met = new Set<string>();
  for (const p of paid) {
    const r = requirements.find((x) => x.id === p.requirementId);
    const key = `${p.requirementId}|${String(p.subjectId)}`;
    if (!r || met.has(key) || !asked.get(r.id)?.has(String(p.subjectId))) continue;
    met.add(key);
    const existing = rowOf.get(key);
    if (existing?.metAt) { already += 1; continue; }
    const amount = p.cents === null ? { paidCents: null, paidOn: null, paidNote: null } : { paidCents: p.cents, paidOn: await clubToday(p.readAt), paidNote: CARRIED_NOTE };
    const mark = { metAt: at, metBy: o.actor.id, ...amount };
    if (existing) await tx.update(requirementProgress).set({ ...mark, updatedAt: at }).where(eq(requirementProgress.id, existing.id));
    else await tx.insert(requirementProgress).values({ requirementId: r.id, ...(r.appliesTo === "family" ? { familyId: p.subjectId as never } : { studentId: p.subjectId as never }), ...mark });
    marked += 1;
  }
  await writeAudit({ actor: o.actor, action: "season.payment.carried_over", permission: TURN_OFF_PERMISSION, targetType: "setting", targetId: PLUGINS_ON_KEY, ip: o.ip,
    after: { marked, alreadyMarked: already, requirements: rows.length, from: plugin.key, note: CARRIED_NOTE } }, tx);
  return marked;
}
