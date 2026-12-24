// Staff only: closing a family's open dues payment so a line on it can be marked paid by hand
// (docs/superpowers/specs/2026-12-21-online-dues-payment-design.md, section 3; docs/agents/dues.md, "Mark paid and an
// open payment"). It asks the service with no lock held, and closes the payment here only on that word. It takes any
// family's payment by its id (STAFF_ONLY_IMPORTS in tests/integration/page-guards.test.ts); markPaid() alone calls it.
import "server-only";
import { eq, sql } from "drizzle-orm";
import type { Actor } from "@/lib/audit/log";
import { formatMoney } from "@/lib/cents";
import { db } from "@/lib/db/client";
import { duesPayment, duesPaymentLine } from "@/lib/db/schema";
import { installedPlugin } from "@/plugins/index";
import { applyDues } from "./apply";
import { cameInShort, serviceNameOf } from "./looks";

type Refused = { ok: false; errors: string[] };
const refuse = (words: string): Refused => ({ ok: false, errors: [words] });

export const payingNow = (service: string) => `This family is paying on ${service} right now. Try again in a few minutes.`;
export const BANK_ON_ITS_WAY = "A bank payment for this is on its way. Wait until it is in.";
export const shortWords = (service: string, takenCents: number, totalCents: number) => `Only ${formatMoney(takenCents)} of ${formatMoney(totalCents)} came in on ${service}. Refund it there first, then mark this paid.`;

const read = async (id: string) => (await db.select({ state: duesPayment.state, ref: duesPayment.providerRef, plugin: duesPayment.plugin, takenCents: duesPayment.takenCents, totalCents: duesPayment.totalCents }).from(duesPayment).where(eq(duesPayment.id, id)))[0];

/**
 * Closes one payment under way, at its service first. Goes ahead when nothing is under way on it any more, whatever
 * became of it: the mark then looks again. `told`: the payment the page said this press closes. One that covers more
 * than this line is closed only when the page said so, since all of it closes.
 */
export async function closeForMark(paymentId: string, told: string | null, o: { actor: Actor; ip: string | null; permission?: string }): Promise<{ ok: true } | Refused> {
  const by = { actor: o.actor, ip: o.ip, permission: o.permission, why: "marked_paid" as const }, now = new Date();
  let p = await read(paymentId);
  if (!p) return { ok: true };
  const service = serviceNameOf(p.plugin), payments = installedPlugin(p.plugin)?.slots["dues.payments"];
  /** What stands in the way of closing it now; null when the service may be asked, "gone" when it is no longer under way. */
  const inTheWay = (x: NonNullable<typeof p>): Refused | "gone" | null => cameInShort(x) ? refuse(shortWords(service, x.takenCents!, x.totalCents))
    : x.state === "clearing" ? refuse(BANK_ON_ITS_WAY) : x.state === "open" ? null : "gone";
  const answer = (x: Refused | "gone") => (x === "gone" ? { ok: true as const } : x);
  const first = inTheWay(p);
  if (first) return answer(first);
  const [n] = await db.select({ n: sql<number>`count(*)::int` }).from(duesPaymentLine).where(eq(duesPaymentLine.paymentId, paymentId));
  if (n!.n > 1 && told !== paymentId) return refuse("The family started paying for this and more online since you opened this page. Reload the page to see what would close.");
  if (p.ref === null) {
    // Its page is still being made, so nobody was sent to it; one made since is closed at its service, below.
    if (await applyDues(paymentId, { state: "expired" }, now, { ...by, noPage: true })) return { ok: true };
    p = await read(paymentId);
  }
  const ref = p?.ref;
  if (!ref) return refuse(payingNow(service));
  if ((await payments?.cancel(ref).catch(() => false)) === true && (await applyDues(paymentId, { state: "expired" }, now, by))) return { ok: true };
  // It may be paid already: read back, so what came in is seen by the mark.
  try {
    const said = (await payments?.states([ref]))?.get(ref);
    if (said) await applyDues(paymentId, said, now, by);
  } catch { /* said below */ }
  const last = await read(paymentId), still = last ? inTheWay(last) : "gone";
  return still === null ? refuse(payingNow(service)) : answer(still);
}
