"use server";
import { revalidatePath } from "next/cache";
import { formatMoney } from "@/lib/cents";
import { MAX_DUES_LINES } from "@/lib/dues/rules";
import { chooseRefund, keepTheExtra, type RefundPart } from "@/lib/dues/settle";
import { staffAction, type StaffCtx } from "@/lib/guards";
import { isUuid } from "@/lib/seasons/ids";

// Settling dues payments (docs/superpowers/specs/2026-12-21-online-dues-payment-design.md, section 3). Each press sends the
// stamp of what its page showed, and the library works it out again under its locks. Every argument is checked here,
// whatever the type says: it comes from the browser.
type Done = { ok: true; message: string } | { ok: false; errors: string[] };
const NOT_FROM_PAGE = { ok: false as const, errors: ["That didn't go through. Reload the page and try again."] };
const op = (ctx: StaffCtx) => ({ actor: { door: "staff" as const, id: ctx.staffUserId, label: ctx.email }, ip: ctx.ip });
/** What is owed on a line shows on Home and Season too, so every page is read again. */
const refresh = () => revalidatePath("/", "layout");
const text = (v: unknown, max: number): v is string => typeof v === "string" && v.length <= max && !v.includes("\0");
const isStamp = (v: unknown): v is string => text(v, 64) && v.length > 0;

function partsOf(v: unknown): RefundPart[] | null {
  if (!Array.isArray(v) || v.length === 0 || v.length > MAX_DUES_LINES) return null;
  const parts = v.flatMap((x: unknown) => {
    const { line, amount } = (typeof x === "object" && x !== null ? x : {}) as Record<string, unknown>;
    return isUuid(line) && text(amount, 20) ? [{ line, amount }] : [];
  });
  return parts.length === v.length && new Set(parts.map((p) => p.line)).size === parts.length ? parts : null;
}

/** Keeps what was paid over what is owed. */
export const keepTheExtraAction = staffAction("Finance.Dues.ReadWrite", async (ctx, id: unknown, stamp: unknown): Promise<Done> => {
  if (!isUuid(id) || !isStamp(stamp)) return NOT_FROM_PAGE;
  const r = await keepTheExtra(id, stamp, op(ctx));
  if (!r.ok) return r;
  refresh();
  return { ok: true, message: `Kept: ${formatMoney(r.cents)} extra.` };
});

/** Says how much of a refund was for each line of a payment. */
export const chooseRefundAction = staffAction("Finance.Dues.ReadWrite", async (ctx, id: unknown, stamp: unknown, parts: unknown): Promise<Done> => {
  const given = partsOf(parts);
  if (!isUuid(id) || !isStamp(stamp) || !given) return NOT_FROM_PAGE;
  const r = await chooseRefund(id, given, stamp, op(ctx));
  if (!r.ok) return r;
  refresh();
  return { ok: true, message: "Saved. What was refunded is owed again." };
});
