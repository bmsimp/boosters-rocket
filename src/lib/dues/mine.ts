// Privacy: a parent starts, checks and cancels their family's dues payment
// (docs/superpowers/specs/2026-12-21-online-dues-payment-design.md, sections 2 and 5). The family and the person are the
// session's (ctx) and nothing else. What the page sends is which of the family's own lines are ticked and how much on
// each, with a stamp of what it showed; everything is worked out again here, under locks, and refused when it changed.
// The payment is made and committed before its service is asked for a page, so nothing is held open across the outside
// call. Parent code (PARENT_CODE_ELSEWHERE in tests/integration/page-guards.test.ts).
import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { env } from "@/env";
import { writeAudit } from "@/lib/audit/log";
import { db } from "@/lib/db/client";
import { duesPayment, duesPaymentLine, setting } from "@/lib/db/schema";
import { RECORDS_LOCK } from "@/lib/families/records-lock";
import type { ParentCtx } from "@/lib/guards";
import { takeRateLimit } from "@/lib/parents/rate-limit";
import { parentActor } from "@/lib/parents/sessions";
import { ROSTER_BUSY, takePlace } from "@/lib/volunteer/my-volunteer";
import { installedPlugin } from "@/plugins/index";
import { PLUGINS_ON_KEY, type DuesCheckout, type Plugin } from "@/plugins/types";
import { applyDues } from "./apply";
import { duesOwed, duesStamp } from "./my-dues";
import { amountWrong, lineWords, typedCents } from "./rules";
import { duesTakenOn } from "./service";
import { storedDuesFee } from "./stored";

type Who = Pick<ParentCtx, "familyId" | "parentId" | "email" | "ip">;
type Refused = { ok: false; errors: string[] };
export type Started = { ok: true; go: string } | Refused;
/** `waiting`: it went through, and the payment is still open. */
export type Checked = { ok: true; message: string; status?: "waiting" } | Refused;
/** One ticked line as the page sends it: its key and the amount typed. */
export type Tick = { key: string; amount: string };

const refuse = (...errors: string[]): Refused => ({ ok: false, errors });
const NOT_FROM_PAGE = refuse("That didn't go through. Reload the page and try again.");
const CHANGED = refuse("What you owe changed since you opened this page. Check the amounts, then pay again.");
const actorOf = (who: Who) => parentActor({ id: who.parentId, email: who.email });

/**
 * Starts one payment for every line ticked, and answers with the service's own page to pay on. Two guardians pressing at
 * once are taken in turn (the family's lock), so the second is told what changed; the database holds one line under way
 * at most for each requirement and family or student.
 */
export async function startDuesPayment(who: Who, ticks: readonly Tick[], seenStamp: string): Promise<Started> {
  if (ticks.length === 0) return refuse("Tick what you'd like to pay.");
  const take = await takeRateLimit("dues_start_parent", who.parentId);
  if (take !== "taken") {
    if (take === "first_refusal") await writeAudit({ actor: actorOf(who), action: "dues.start.limited", ip: who.ip });
    return refuse("You've started several payments in a short while. Try again in a little while.");
  }
  const made = await takePlace(async (tx): Promise<{ plugin: Plugin; ask: Omit<DuesCheckout, "returnUrl"> } | Refused> => {
    await tx.execute(sql`set local lock_timeout = '10s'`);
    // Beside the writers of families and seasons, never between them; then the plugins, so no change of service or
    // Disconnect (each locks this row alone) runs until this payment is there for it to count.
    await tx.execute(sql`select pg_advisory_xact_lock_shared(${RECORDS_LOCK})`);
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('dues_payment'), hashtext(${String(who.familyId)}))`);
    await tx.select({ key: setting.key }).from(setting).where(eq(setting.key, PLUGINS_ON_KEY)).for("share");
    const plugin = await duesTakenOn(tx);
    const owed = plugin ? await duesOwed(who.familyId, tx, { lock: true }) : null;
    if (!plugin || !owed) return refuse("You can't pay online right now. Please pay the club directly.");
    const picked = ticks.map((t) => ({ line: owed.find((l) => l.key === t.key), cents: typedCents(t.amount) }));
    // The fee is read under the plugins' row too, which a change of it locks: a payment carries the fee its page showed, or none is made.
    const feeCents = await storedDuesFee(tx);
    if (duesStamp(plugin.key, owed, feeCents) !== seenStamp) return CHANGED;
    const lines: { line: (typeof owed)[number]; cents: number }[] = [], errors: string[] = [];
    for (const { line, cents } of picked) {
      if (!line || line.startedId !== null || line.held) return NOT_FROM_PAGE;
      const wrong = amountWrong(line.leftCents, cents);
      if (wrong !== null) errors.push(`${lineWords(line.title, line.forName)}: ${wrong}`); else lines.push({ line, cents: cents! });
    }
    if (errors.length > 0) return refuse(...errors);
    const duesCents = lines.reduce((n, l) => n + l.cents, 0), totalCents = duesCents + feeCents;
    if (totalCents > 2_147_483_647) return NOT_FROM_PAGE;
    const [p] = await tx.insert(duesPayment).values({ familyId: who.familyId, startedBy: who.parentId, duesCents, feeCents, totalCents, plugin: plugin.key }).returning({ id: duesPayment.id });
    await tx.insert(duesPaymentLine).values(lines.map(({ line, cents }, position) => ({ paymentId: p!.id, requirementId: line.requirementId,
      ...(line.studentId === null ? { familyId: who.familyId } : { studentId: line.studentId }), title: line.title, forName: line.forName, cents, underway: true, position })));
    await writeAudit({ actor: actorOf(who), action: "dues.payment.started", targetType: "dues_payment", targetId: p!.id, ip: who.ip,
      after: { family: String(who.familyId), plugin: plugin.key, totalCents, feeCents, lines: lines.map(({ line, cents }) => ({ requirement: line.requirementId, ...(line.studentId ? { studentId: String(line.studentId) } : {}), cents })) } }, tx);
    return { plugin, ask: { reference: p!.id, lines: lines.map(({ line, cents }) => ({ title: lineWords(line.title, line.givenName), cents })), feeCents, totalCents } };
  });
  if (made === "busy") return refuse(ROSTER_BUSY);
  return "ok" in made ? made : payingOn(made.plugin, made.ask, who);
}

/** Asks the service for the payment's page and keeps it; when there is none to use, the payment is closed and nothing was charged. */
async function payingOn(plugin: Plugin, ask: Omit<DuesCheckout, "returnUrl">, who: Who): Promise<Started> {
  const id = ask.reference;
  let words = `We couldn't reach ${plugin.name} just now.`;
  try {
    const answer = await plugin.slots["dues.checkout"]!.begin({ ...ask, returnUrl: new URL(`/season/pay/${id}`, env.APP_URL).toString() });
    const ref = answer.ok && typeof answer.providerRef === "string" && answer.providerRef.length > 0 && answer.providerRef.length <= 200 ? answer.providerRef : null;
    const page = answer.ok ? safePayUrl(answer.url) : null;
    if (ref && page) {
      const kept = await db.transaction(async (tx) => {
        const rows = await tx.update(duesPayment).set({ providerRef: ref, payUrl: page, updatedAt: new Date() }).where(and(eq(duesPayment.id, id), eq(duesPayment.state, "open"))).returning({ id: duesPayment.id });
        if (rows.length) await writeAudit({ actor: actorOf(who), action: "dues.payment.payment_page", targetType: "dues_payment", targetId: id, after: { plugin: plugin.key, providerRef: ref }, ip: who.ip }, tx);
        return rows.length > 0;
      });
      if (kept) return { ok: true, go: page };
    }
    // A page was made but can't be used here: closed at the service first, so nothing can be paid on it.
    if (ref) await plugin.slots["dues.payments"]!.cancel(ref).catch(() => false);
    words = answer.ok ? `${plugin.name} didn't give us a payment page.` : answer.words;
  } catch { /* said below */ }
  // Never one whose page was kept after all (the answer to that write was lost): it can be paid, so it stays open.
  await applyDues(id, { state: "expired" }, new Date(), { actor: actorOf(who), ip: who.ip, why: "no_payment_page", noPage: true });
  return refuse(`${words} Nothing was charged.`);
}

/** Only an https page is sent to the browser: never a script, a data address or plain http. */
function safePayUrl(url: unknown): string | null {
  if (typeof url !== "string" || url.length > 2000) return null;
  try {
    const u = new URL(url);
    return u.protocol === "https:" ? u.toString() : null;
  } catch {
    return null;
  }
}

/** One of the family's own payments still under way, with a press of the person's counted; a refusal or an answer when there is nothing to ask. */
async function underwayOf(who: Who, paymentId: string, now: Date): Promise<{ state: "open" | "clearing"; ref: string | null; payments: Plugin["slots"]["dues.payments"] } | Checked> {
  const [p] = await db.select({ state: duesPayment.state, ref: duesPayment.providerRef, plugin: duesPayment.plugin }).from(duesPayment)
    .where(and(eq(duesPayment.id, paymentId), eq(duesPayment.familyId, who.familyId)));
  if (!p || (p.state !== "open" && p.state !== "clearing")) return { ok: true, message: "Checked." };
  const take = await takeRateLimit("dues_check_parent", who.parentId, now);
  if (take !== "taken") {
    if (take === "first_refusal") await writeAudit({ actor: actorOf(who), action: "dues.check.limited", ip: who.ip });
    return refuse("You've checked a lot just now. Try again in a few minutes.");
  }
  return { state: p.state, ref: p.ref, payments: installedPlugin(p.plugin)?.slots["dues.payments"] };
}

/** Check again: reads one of the family's own payments back from its service. */
export async function checkMyDues(who: Who, paymentId: string, now = new Date()): Promise<Checked> {
  const p = await underwayOf(who, paymentId, now);
  if ("ok" in p) return p;
  const still: Checked = { ok: true, message: "We checked, and this payment isn't in yet.", status: "waiting" };
  if (!p.ref) return still;
  try {
    const said = (await p.payments?.states([p.ref]))?.get(p.ref);
    return said && (await applyDues(paymentId, said, now)) ? { ok: true, message: "Checked." } : still;
  } catch {
    return refuse("We couldn't check just now. Try again in a few minutes.");
  }
}

/**
 * Cancel this payment: closed here only once its service says nothing can be paid on it. When it can't say so, it is read
 * back, since it may be paid already.
 */
export async function cancelMyDues(who: Who, paymentId: string, now = new Date()): Promise<Checked> {
  let p = await underwayOf(who, paymentId, now);
  if ("ok" in p) return p;
  const by = { actor: actorOf(who), ip: who.ip, why: "cancelled" as const }, canceled: Checked = { ok: true, message: "This payment is canceled." };
  if (p.state === "open" && p.ref === null) {
    // No page was kept for it yet, so none was sent to anyone; one kept since this read (the start was still asking) is closed at its service, below.
    if (await applyDues(paymentId, { state: "expired" }, now, { ...by, noPage: true })) return canceled;
    p = await underwayOf(who, paymentId, now);
    if ("ok" in p) return p;
  }
  if (p.state === "open" && p.ref !== null && (await p.payments?.cancel(p.ref).catch(() => false)) === true
    && (await applyDues(paymentId, { state: "expired" }, now, by))) return canceled;
  try {
    const said = p.ref ? (await p.payments?.states([p.ref]))?.get(p.ref) : undefined;
    if (said && (await applyDues(paymentId, said, now))) return { ok: true, message: "Checked." };
  } catch { /* said below */ }
  return refuse("We couldn't cancel this payment just now. It may already be paid. Check again in a few minutes.");
}
