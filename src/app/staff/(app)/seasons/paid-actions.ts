"use server";
import { revalidatePath } from "next/cache";
import { staffAction, type StaffCtx } from "@/lib/guards";
import { bulkWords, eachRow, idsFrom, type BulkDone } from "@/lib/bulk";
import { isUuid } from "@/lib/seasons/ids";
import { markPaid, unmarkPaid, type MarkInput, type MarkShown } from "@/lib/seasons/staff-progress";
import { rosterMovedWords } from "@/lib/seasons/roster-lock";

// Payments by hand on a payment requirement's progress page (stage 5's slice P5b,
// docs/superpowers/specs/2026-11-28-accounting-plugin-design.md, section 2a): Mark paid for one family or student, for
// many at once through the table's selection, and Undo this payment. Recording progress is Season.Progress.ReadWrite,
// as ticks and waivers are. Every id comes from the browser and is looked up again by the library, under the roster
// lock, among those the requirement is asked of (or, to undo, the marks recorded against it).
const PROGRESS = "Season.Progress.ReadWrite" as const;
type Done = { ok: true; message: string } | { ok: false; errors: string[] };
const NOT_FROM_PAGE = { ok: false as const, errors: ["That didn't go through. Reload the page and try again."] };
const op = (ctx: StaffCtx) => ({ actor: { door: "staff" as const, id: ctx.staffUserId, label: ctx.email }, ip: ctx.ip, permission: PROGRESS });
const str = (v: unknown, max: number): v is string => typeof v === "string" && v.length <= max;
const tag = (v: unknown): v is string => str(v, 64) && v.length > 0;
/** The Drawer's three fields, as a page sends them: anything else is not from the page. */
const mark = (v: unknown): v is MarkInput => {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return false;
  const m = v as Record<string, unknown>;
  return Object.keys(m).every((k) => ["amount", "paidOn", "note"].includes(k)) && str(m.amount, 20) && str(m.paidOn, 10) && str(m.note, 2000);
};
const fields = (m: MarkInput): MarkInput => ({ amount: m.amount, paidOn: m.paidOn, note: m.note });
const refresh = () => revalidatePath("/", "layout");

/** What the page showed on the line: the credit and what was paid online, in cents, and the open payment the press closes. */
const isCents = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
function shownOf(v: unknown): MarkShown | null {
  if (typeof v !== "object" || v === null) return null;
  const { creditCents, paidCents, closes } = v as Record<string, unknown>;
  return isCents(creditCents) && isCents(paidCents) && (closes === null || isUuid(closes)) ? { creditCents, paidCents, closes } : null;
}

/** Marks one family or student paid, with the amount, the date and a note for staff. */
export const markPaidAction = staffAction(PROGRESS, async (ctx, requirementId: string, rosterTag: string, who: string, shown: MarkShown, input: MarkInput): Promise<Done> => {
  const seen = shownOf(shown);
  if (!isUuid(requirementId) || !tag(rosterTag) || !isUuid(who) || !seen || !mark(input)) return NOT_FROM_PAGE;
  const r = await markPaid(requirementId, rosterTag, who, fields(input), op(ctx), seen);
  if (!r.ok) return r;
  refresh();
  return { ok: true, message: "Marked paid. The family sees it as paid now." };
});

/**
 * Marks many paid at once, with one amount and date for them all: each by markPaid() in its own transaction with its
 * own audit row (src/lib/bulk.ts), so one refused never undoes another; one already marked is skipped, and one with
 * fundraising credit, or a payment made or under way online, is refused, since it is marked on its own.
 */
export const markManyPaidAction = staffAction(PROGRESS, async (ctx, requirementId: string, rosterTag: string, who: string[], input: MarkInput): Promise<BulkDone> => {
  const ids = idsFrom(who, isUuid);
  if (!isUuid(requirementId) || !tag(rosterTag) || ids === null || !mark(input)) return NOT_FROM_PAGE;
  const o = op(ctx), values = fields(input);
  const one = async (id: string): Promise<Done> => { const m = await markPaid(requirementId, rosterTag, id, values, o, "many"); return m.ok ? { ok: true, message: "" } : m; };
  const moved = await rosterMovedWords();
  const r = await eachRow(ids, (id) => id, one, { stop: (errors) => errors.includes(moved) });
  if (r.rows.some((x) => x.outcome === "done")) refresh();
  return { ok: true, message: bulkWords(r, "marked paid"), ...r };
});

/** Undoes one mark, whoever it is for. */
export const unmarkPaidAction = staffAction(PROGRESS, async (ctx, requirementId: string, rosterTag: string, who: string): Promise<Done> => {
  if (!isUuid(requirementId) || !tag(rosterTag) || !isUuid(who)) return NOT_FROM_PAGE;
  const r = await unmarkPaid(requirementId, rosterTag, who, op(ctx));
  if (!r.ok) return r;
  if (!r.changed) return { ok: true, message: "It wasn't marked paid." };
  refresh();
  return { ok: true, message: "The payment is undone. The family sees it as owed again." };
});
