"use server";
import { revalidatePath } from "next/cache";
import { staffAction, type StaffCtx } from "@/lib/guards";
import { can } from "@/lib/permissions/effective";
import { isUuid } from "@/lib/seasons/ids";
import { saveAttendance, type Mark } from "@/lib/calendar/attendance";
import { cancelClubEvent, createClubEvent, updateClubEvent, type NewDayAsks } from "@/lib/calendar/staff";
import { CANCEL_WORDS_MAX, DETAILS_MAX, GROUPS_MAX, type EventInput } from "@/lib/calendar/rules";

// Adding, changing and cancelling the club's events needs the one permission; seeing them needs Calendar.Event.Read.
const WRITE = "Calendar.Event.ReadWrite" as const;
type Done = { ok: true; message: string } | { ok: false; errors: string[] };
const op = (ctx: StaffCtx) => ({ actor: { door: "staff" as const, id: ctx.staffUserId, label: ctx.email }, ip: ctx.ip, permission: WRITE });
// Families see club events on their Calendar and its event pages.
const refresh = () => { revalidatePath("/staff/calendar", "layout"); revalidatePath("/calendar", "layout"); };

// A server action can be called with any values, not only the ones its page sends: each argument is checked here,
// before the library sees it. A value no page sends gets one plain refusal.
const NOT_FROM_PAGE: Done = { ok: false, errors: ["That didn't go through. Reload the page and try again."] };
const str = (v: unknown, max: number): v is string => typeof v === "string" && v.length <= max;
const SHORT = 400, DATE = 10, TIME = 5;
/** Only the fields named here go on: an object from the browser can carry anything else. */
function eventOf(v: unknown): EventInput | null {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return null;
  const f = v as Record<string, unknown>;
  if (!(str(f.title, SHORT) && str(f.kind, 20) && str(f.startsOn, DATE) && str(f.endsOn, DATE) && typeof f.allDay === "boolean" && str(f.startsAt, TIME) && str(f.endsAt, TIME)
    && str(f.place, SHORT) && str(f.details, DETAILS_MAX * 2) && str(f.staffNote, SHORT * 2) && str(f.repeatsUntil, DATE) && str(f.audience, 20))) return null;
  // The groups ticked: ids only, each a uuid, at most GROUPS_MAX; the write reads each again among the club's groups.
  if (!Array.isArray(f.groupIds) || f.groupIds.length > GROUPS_MAX || !f.groupIds.every(isUuid)) return null;
  // Left out, it doesn't ask; the person named is read again in the write.
  if ((f.asksAbsence !== undefined && typeof f.asksAbsence !== "boolean") || (f.absenceToldTo !== undefined && f.absenceToldTo !== "" && !isUuid(f.absenceToldTo))) return null;
  return { asksAbsence: f.asksAbsence === true, absenceToldTo: (f.absenceToldTo as string | undefined) ?? "", title: f.title, kind: f.kind, startsOn: f.startsOn, endsOn: f.endsOn, allDay: f.allDay, startsAt: f.startsAt, endsAt: f.endsAt,
    place: f.place, details: f.details, staffNote: f.staffNote, repeatsUntil: f.repeatsUntil, audience: f.audience, groupIds: [...f.groupIds] };
}

/** Adds an event for everyone or for the groups ticked, or one a week until the day given. Answers with the first one's id, for its page. */
export const createClubEventAction = staffAction(WRITE, async (ctx, fields: unknown): Promise<Done & { eventId?: string }> => {
  const input = eventOf(fields);
  if (!input) return NOT_FROM_PAGE;
  const r = await createClubEvent(input, op(ctx));
  if (!r.ok) return r;
  refresh();
  return { ok: true, message: r.message, eventId: r.eventId };
});

/**
 * Changes one event; never a past or cancelled one, and never with a repeat. `seen` is when the event was last saved,
 * as the page that drew the form read it: a change saved since then is refused, not undone. `email` true asks for the
 * families to be emailed about a new day, time or place; the write reads the club's switch again. `clearing` is how many
 * families' answers the dialog said a new day clears: the write refuses, with the count, until it is the count now.
 */
export const updateClubEventAction = staffAction(WRITE, async (ctx, eventId: unknown, seen: unknown, fields: unknown, email?: unknown, clearing?: unknown): Promise<Done | NewDayAsks> => {
  const input = eventOf(fields);
  if (!isUuid(eventId) || !str(seen, 40) || !input || (email !== undefined && typeof email !== "boolean") || (clearing !== undefined && !Number.isSafeInteger(clearing))) return NOT_FROM_PAGE;
  const r = await updateClubEvent(eventId, seen, input, { ...op(ctx), email: email === true, clearing: clearing as number | undefined, names: can(ctx.effective, "Calendar.Attendance.Read") });
  if (!r.ok) return r;
  refresh();
  return r;
});

/**
 * Cancels one event (`later` false) or it and the later ones of its series, with the words typed for families. `email`
 * true asks for the families to be emailed; the write reads the club's switch again.
 */
export const cancelClubEventAction = staffAction(WRITE, async (ctx, eventId: unknown, later: unknown, words: unknown, email?: unknown): Promise<Done> => {
  if (!isUuid(eventId) || typeof later !== "boolean" || !str(words ?? "", CANCEL_WORDS_MAX * 2) || (email !== undefined && typeof email !== "boolean")) return NOT_FROM_PAGE;
  const r = await cancelClubEvent(eventId, { words: (words as string | undefined) ?? "", later, email: email === true }, op(ctx));
  if (!r.ok) return r;
  refresh();
  return { ok: true, message: r.message };
});

const MARKS_MAX = 5000;
/** The rows of Mark who came, or null for anything its page doesn't send. */
function marksOf(v: unknown): Mark[] | null {
  if (!Array.isArray(v) || v.length > MARKS_MAX) return null;
  const out: Mark[] = [];
  for (const m of v as unknown[]) {
    if (typeof m !== "object" || m === null) return null;
    const { id, came, was } = m as Record<string, unknown>;
    // Null is not marked: a row goes back to it only from itself, so a mark is never taken away by a save.
    if (!isUuid(id) || !(typeof came === "boolean" || (came === null && was === null)) || !(typeof was === "boolean" || was === null)) return null;
    out.push({ id, came, was });
  }
  return out;
}

/** Saves who came to one event. Each row says how the page last read it, so only what this person changed is written over. */
export const saveAttendanceAction = staffAction("Calendar.Attendance.ReadWrite", async (ctx, eventId: unknown, rows: unknown): Promise<Done> => {
  const marks = marksOf(rows);
  if (!isUuid(eventId) || !marks) return NOT_FROM_PAGE;
  const r = await saveAttendance(eventId, marks, { ...op(ctx), permission: "Calendar.Attendance.ReadWrite" });
  if (r.ok) refresh();
  return r;
});
