"use server";
import { revalidatePath } from "next/cache";
import { pluginAction, type StaffCtx } from "@/lib/guards";
import { isUuid } from "@/lib/seasons/ids";
import { addCalendar, changeCalendar, leaveOut, putBack, readAgain, removeCalendar, showCalendar, stopCalendar } from "@/plugins/outside-calendars/staff";

const P = "Settings.OutsideCalendars.ReadWrite" as const;
type Done = { ok: true; message: string } | { ok: false; errors: string[] };
const op = (ctx: StaffCtx) => ({ actor: { door: "staff" as const, id: ctx.staffUserId, label: ctx.email }, ip: ctx.ip });
const refresh = () => revalidatePath("/staff/settings", "layout"); // the rail and Integrations say how many are shown

// Each argument is checked here, whatever the type says: it comes from the browser.
const NOT_FROM_PAGE: Done = { ok: false, errors: ["That didn't go through. Reload the page and try again."] };
const text = (v: unknown): v is string => typeof v === "string" && v.length <= 4000 && !v.includes("\0");
function fields(v: unknown): { name: string; address: string; was?: string } | null {
  if (typeof v !== "object" || v === null) return null;
  const { name, address, was } = v as Record<string, unknown>;
  return text(name) && text(address) && (was === undefined || text(was)) ? { name, address, was } : null;
}

/** Find its events: reads the address at once, and answers with the new calendar's id, for its page. */
export const addCalendarAction = pluginAction("outside-calendars", P, async (ctx, typed: unknown): Promise<Done & { calendarId?: string }> => {
  const f = fields(typed);
  if (!f) return NOT_FROM_PAGE;
  const r = await addCalendar(f, op(ctx));
  if (r.ok) refresh();
  return r;
});

/** Change this calendar: its name, and its address when one is typed, which is read first. */
export const changeCalendarAction = pluginAction("outside-calendars", P, async (ctx, id: unknown, typed: unknown): Promise<Done> => {
  const f = fields(typed);
  if (!isUuid(id) || !f) return NOT_FROM_PAGE;
  const r = await changeCalendar(id, f, op(ctx));
  if (r.ok) refresh();
  return r;
});

/** Read it again. A read that failed is on the page too, so it is drawn again either way. */
export const readAgainAction = pluginAction("outside-calendars", P, async (ctx, id: unknown): Promise<Done> => {
  if (!isUuid(id)) return NOT_FROM_PAGE;
  const r = await readAgain(id, op(ctx));
  refresh();
  return r;
});

export const showCalendarAction = pluginAction("outside-calendars", P, async (ctx, id: unknown): Promise<Done> => {
  if (!isUuid(id)) return NOT_FROM_PAGE;
  const r = await showCalendar(id, op(ctx));
  if (r.ok) refresh();
  return r;
});

export const stopCalendarAction = pluginAction("outside-calendars", P, async (ctx, id: unknown): Promise<Done> => {
  if (!isUuid(id)) return NOT_FROM_PAGE;
  const r = await stopCalendar(id, op(ctx));
  if (r.ok) refresh();
  return r;
});

/** Removes a calendar no family sees. Its page is gone then, so nothing is read again here: the press goes to the list. */
export const removeCalendarAction = pluginAction("outside-calendars", P, async (ctx, id: unknown): Promise<Done> =>
  (isUuid(id) ? removeCalendar(id, op(ctx)) : NOT_FROM_PAGE));

/** Leave out, and Put back, by the title: every event of the calendar that has it. */
export const leaveOutAction = pluginAction("outside-calendars", P, async (ctx, id: unknown, title: unknown): Promise<Done> => {
  if (!isUuid(id) || !text(title)) return NOT_FROM_PAGE;
  const r = await leaveOut(id, title, op(ctx));
  if (r.ok) refresh();
  return r;
});

export const putBackAction = pluginAction("outside-calendars", P, async (ctx, id: unknown, title: unknown): Promise<Done> => {
  if (!isUuid(id) || !text(title)) return NOT_FROM_PAGE;
  const r = await putBack(id, title, op(ctx));
  if (r.ok) refresh();
  return r;
});
