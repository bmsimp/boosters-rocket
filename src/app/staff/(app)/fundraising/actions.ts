"use server";
import { revalidatePath } from "next/cache";
import { formatMoney } from "@/lib/cents";
import { staffAction, type StaffCtx } from "@/lib/guards";
import { addFundraiser, changeFundraiser, giveCredits, giveSameShare, giveShares, takeBack, type FundraiserFields, type TypedCredit } from "@/lib/fundraising/fundraisers";
import { CHANGED } from "@/lib/fundraising/setting";
import { isShareKind } from "@/lib/fundraising/rules";
import { applyCredit, putBack } from "@/lib/fundraising/using";
import { isUuid } from "@/lib/seasons/ids";

// Fundraising credit (docs/superpowers/specs/2026-12-22-fundraising-credit-design.md, section 2). Every press sends the
// stamp of what its page showed, and the library works the sums out again under its locks. Each argument is checked
// here, whatever the type says: it comes from the browser.
const WRITE = "Finance.Credit.ReadWrite" as const;
type Done = { ok: true; message: string } | { ok: false; errors: string[] };
const NOT_FROM_PAGE = { ok: false as const, errors: ["That didn't go through. Reload the page and try again."] };
const op = (ctx: StaffCtx) => ({ actor: { door: "staff" as const, id: ctx.staffUserId, label: ctx.email }, ip: ctx.ip });
/** Parents read their balance on Season and what is left on Home, so every page is read again. */
const refresh = () => revalidatePath("/", "layout");
const text = (v: unknown, max: number): v is string => typeof v === "string" && v.length <= max && !v.includes("\0");
const isStamp = (v: unknown): v is string => text(v, 64) && v.length > 0;
function fieldsOf(v: unknown): FundraiserFields | null {
  if (typeof v !== "object" || v === null) return null;
  const { name, heldOn, raised } = v as Record<string, unknown>;
  return text(name, 200) && text(heldOn, 10) && text(raised, 20) ? { name, heldOn, raised } : null;
}

/** Adds a fundraiser. Answers with its id, for its page. */
export const addFundraiserAction = staffAction(WRITE, async (ctx, fields: unknown): Promise<Done & { id?: string }> => {
  const f = fieldsOf(fields);
  if (!f) return NOT_FROM_PAGE;
  const r = await addFundraiser(f, op(ctx));
  if (!r.ok) return r;
  refresh();
  return { ok: true, message: "Added.", id: r.id };
});

export const changeFundraiserAction = staffAction(WRITE, async (ctx, id: unknown, stamp: unknown, fields: unknown): Promise<Done> => {
  const f = fieldsOf(fields);
  if (!isUuid(id) || !isStamp(stamp) || !f) return NOT_FROM_PAGE;
  const r = await changeFundraiser(id, f, stamp, op(ctx));
  if (!r.ok) return r;
  refresh();
  return { ok: true, message: "Saved." };
});

/** Gives every active family, or every active student, the same share. */
export const giveSharesAction = staffAction(WRITE, async (ctx, id: unknown, kind: unknown, share: unknown, stamp: unknown): Promise<Done> => {
  if (!isUuid(id) || !isShareKind(kind) || !text(share, 20) || !isStamp(stamp)) return NOT_FROM_PAGE;
  const r = await giveShares(id, kind, share, stamp, op(ctx));
  if (!r.ok) return r;
  refresh();
  return { ok: true, message: `${r.count} ${r.count === 1 ? "share" : "shares"} given, ${formatMoney(r.cents)} in all.` };
});

const isTyped = (v: unknown): v is TypedCredit => typeof v === "object" && v !== null && isUuid((v as TypedCredit).familyId) && text((v as TypedCredit).amount, 20);

/** Gives each family the credit typed for it (By family). `redraw`: refused because the page's figures are old, so the form asks for new ones. */
export const giveCreditsAction = staffAction(WRITE, async (ctx, id: unknown, typed: unknown, stamp: unknown): Promise<Done & { redraw?: boolean }> => {
  if (!isUuid(id) || !isStamp(stamp) || !Array.isArray(typed) || typed.length > 5000 || !typed.every(isTyped)) return NOT_FROM_PAGE;
  const r = await giveCredits(id, typed.map(({ familyId, amount }) => ({ familyId, amount })), stamp, op(ctx));
  if (!r.ok) return { ...r, redraw: r.errors[0] === CHANGED };
  refresh();
  return { ok: true, message: `${r.count} ${r.count === 1 ? "credit" : "credits"} given, ${formatMoney(r.cents)} in all.` };
});

/** Gives someone who has none the share everyone else had. */
export const giveSameShareAction = staffAction(WRITE, async (ctx, id: unknown, who: unknown, stamp: unknown): Promise<Done> => {
  if (!isUuid(id) || !isUuid(who) || !isStamp(stamp)) return NOT_FROM_PAGE;
  const r = await giveSameShare(id, who, stamp, op(ctx));
  if (!r.ok) return r;
  refresh();
  return { ok: true, message: `${formatMoney(r.cents)} given for ${r.name}.` };
});

/** Returns to the club what hasn't been used of one credit. */
export const takeBackAction = staffAction(WRITE, async (ctx, creditId: unknown, stamp: unknown): Promise<Done> => {
  if (!isUuid(creditId) || !isStamp(stamp)) return NOT_FROM_PAGE;
  const r = await takeBack(creditId, stamp, op(ctx));
  if (!r.ok) return r;
  refresh();
  return { ok: true, message: `${formatMoney(r.cents)} is back with the club.` };
});

/** Uses families' balances on one payment, for the lines ticked. */
export const applyCreditAction = staffAction(WRITE, async (ctx, requirementId: unknown, ticked: unknown, stamp: unknown): Promise<Done> => {
  if (!isUuid(requirementId) || !isStamp(stamp) || !Array.isArray(ticked) || ticked.length > 5000 || !ticked.every(isUuid)) return NOT_FROM_PAGE;
  const r = await applyCredit(requirementId, [...new Set(ticked as string[])], stamp, op(ctx));
  if (!r.ok) return r;
  refresh();
  return { ok: true, message: `${formatMoney(r.cents)} of credit used. You can put it back on this payment's page, under Progress.` };
});

/** Returns one use of credit to the balance it came from. */
export const putBackAction = staffAction(WRITE, async (ctx, useId: unknown, stamp: unknown): Promise<Done> => {
  if (!isUuid(useId) || !isStamp(stamp)) return NOT_FROM_PAGE;
  const r = await putBack(useId, stamp, op(ctx));
  if (!r.ok) return r;
  refresh();
  return { ok: true, message: `${formatMoney(r.cents)} is back in the family's balance.` };
});
