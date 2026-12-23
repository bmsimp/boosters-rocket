"use server";
import { revalidatePath } from "next/cache";
import { cancelMyDues, checkMyDues, startDuesPayment, type Checked, type Started, type Tick } from "@/lib/dues/mine";
import { MAX_DUES_LINES } from "@/lib/dues/rules";
import { parentAction } from "@/lib/guards";
import { isUuid } from "@/lib/seasons/ids";

// A parent's presses on their family's dues (docs/agents/dues.md). Whose dues and whose payment is decided from the
// session alone (ctx.familyId): no argument names a family. Each argument comes from the browser, whatever its type
// says, and is checked here before the library sees it; the library then looks each line up among the family's own, and
// the payment within the family.
type Refused = { ok: false; errors: string[] };
const NOT_FROM_PAGE: Refused = { ok: false, errors: ["That didn't go through. Reload the page and try again."] };
const refresh = (paymentId?: string) => { for (const p of ["/season/pay", "/season", "/", ...(paymentId ? [`/season/pay/${paymentId}`] : [])]) revalidatePath(p); };

/** The ticked lines as the page sends them, each once; null for anything the page doesn't send. */
function ticksOf(v: unknown): Tick[] | null {
  if (!Array.isArray(v) || v.length > MAX_DUES_LINES) return null;
  const clean: Tick[] = [];
  for (const t of v as unknown[]) {
    if (typeof t !== "object" || t === null) return null;
    const { key, amount } = t as Record<string, unknown>;
    if (typeof key !== "string" || key.length > 80 || typeof amount !== "string" || amount.length > 40 || clean.some((c) => c.key === key)) return null;
    clean.push({ key, amount });
  }
  return clean;
}

/** Pay: starts one payment for the ticked lines. `seenStamp`: what the page showed. Answers with the service's page to pay on. */
export const startDuesAction = parentAction(async (ctx, ticks: unknown, seenStamp: unknown): Promise<Started> => {
  const clean = ticksOf(ticks);
  if (!clean || typeof seenStamp !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(seenStamp)) return NOT_FROM_PAGE;
  const r = await startDuesPayment(ctx, clean, seenStamp);
  refresh();
  return r;
});

/** Check again, on one of the family's own payments. */
export const checkDuesAction = parentAction(async (ctx, paymentId: unknown): Promise<Checked> => {
  if (!isUuid(paymentId)) return NOT_FROM_PAGE;
  const r = await checkMyDues(ctx, paymentId);
  refresh(paymentId);
  return r;
});

/** Cancel this payment, on one of the family's own. */
export const cancelDuesAction = parentAction(async (ctx, paymentId: unknown): Promise<Checked> => {
  if (!isUuid(paymentId)) return NOT_FROM_PAGE;
  const r = await cancelMyDues(ctx, paymentId);
  refresh(paymentId);
  return r;
});
