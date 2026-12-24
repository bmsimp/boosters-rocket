import type { CalendarItem } from "@/lib/calendar/my-calendar";
import { timeWords } from "@/lib/calendar/rules";
import { clockWords, nextDay } from "@/lib/volunteer/clock";
import type { OutsideEvent } from "@/plugins/types";
import type { AgendaItem, MonthItem } from "./views";

/**
 * The family's calendar items (myCalendar(), for the session's family alone) as the views draw them: titles, words and
 * where each opens, nothing more, since every prop of a client component reaches the browser. Server code: the views
 * are handed what these return.
 */

const DUE_KIND_WORDS: Record<string, string> = { form: "Form", payment: "Payment", volunteer: "Volunteering", checklist: "Checklist", question: "Question", lent: "Lent items", return: "Lent items" };
const STATE_TONE = { done: "done", waived: "neutral", todo: "due" } as const;

/** Where an item opens: a club event its own page, a sign-up Volunteer, a due date what it is due for. */
export const hrefOf = (i: CalendarItem): string => (i.type === "club" ? `/calendar/${i.id}` : i.type === "signup" ? "/volunteer" : i.href);
const keyOf = (i: CalendarItem): string => (i.type === "club" ? `club-${i.id}` : i.key);

/**
 * When an item is, as the calendar reads it: the club's wall clock with no zone, an all-day item's end the day after its
 * last. The end is null for an outside event that gives none.
 */
function whenOf(i: Pick<CalendarItem, "startsOn" | "endsOn" | "allDay" | "startsAt" | "endsAt">) {
  const at = (day: string, clock: string | null) => (clock ? `${day}T${clock}:00` : day);
  return { start: at(i.startsOn, i.startsAt), end: i.allDay ? nextDay(i.endsOn) : i.endsAt === null ? null : at(i.endsOn, i.endsAt), allDay: i.allDay };
}

/** What an item is, in a line of facts: a club event's kind, place and who it's for; a sign-up's event and place; a due date's kind. */
export function metaOf(i: CalendarItem): string {
  if (i.type === "club") return [i.kindWords, i.place, i.forWords].filter(Boolean).join(" · ");
  if (i.type === "signup") return [i.eventName, i.place].filter(Boolean).join(" · ");
  return DUE_KIND_WORDS[i.requirementKind] ?? "";
}

/** An item's status label, if it has one: a cancelled event's "Cancelled", a due date's Done, Waived or To do. */
export function badgeOf(i: CalendarItem): AgendaItem["badge"] {
  if (i.type === "club") return i.cancelled ? { tone: "neutral", words: "Cancelled" } : null;
  if (i.type === "due") return { tone: STATE_TONE[i.state], words: i.stateWords };
  return null;
}

/** One row of the Agenda. */
export function agendaItem(i: CalendarItem): AgendaItem {
  return { key: keyOf(i), title: i.title, meta: metaOf(i), href: hrefOf(i), cancelled: i.type === "club" && i.cancelled, badge: badgeOf(i), timeWords: timeWords(i), ...whenOf(i) };
}

/**
 * One item in a day of the Month, in words first, so a kind never rests on its fill alone: "6:00 pm Drumline practice",
 * "Cancelled: Drumline practice", "All day: Last day before break", "To do: Band camp permission form due for Maya".
 */
export function monthItem(i: CalendarItem): MonthItem {
  const cancelled = i.type === "club" && i.cancelled;
  const lead = cancelled ? "Cancelled:" : i.type === "due" ? `${i.stateWords}:` : i.allDay ? "All day:" : clockWords(i.startsAt!);
  // A due date already done or waived takes the neutral fill, as a cancelled event does: nothing is due.
  const look: MonthItem["look"] = cancelled || (i.type === "due" && i.state !== "todo") ? "settled" : i.type === "club" ? "club" : i.type === "signup" ? "own" : "due";
  return { key: keyOf(i), lead, leadIsTime: !cancelled && i.type !== "due", title: i.title, href: hrefOf(i), look, cancelled, ...whenOf(i) };
}

/** Where an outside event opens: its own page, the same for every family. */
const outsideHref = (e: OutsideEvent) => `/calendar/outside/${encodeURIComponent(e.key)}`;

/** An outside event's row of the Agenda (outsideEvents()): where it is from first on its second line, then its place. */
export function outsideAgendaItem(e: OutsideEvent): AgendaItem {
  return { key: `outside-${e.key}`, title: e.title, meta: [`From ${e.calendar}`, e.place].filter(Boolean).join(" · "), href: outsideHref(e),
    cancelled: e.cancelled, badge: e.cancelled ? { tone: "neutral", words: "Cancelled" } : null, timeWords: timeWords(e), ...whenOf(e) };
}

/** An outside event in a day of the Month, its calendar's name last: "3:30 pm Sectionals: brass · Mr. Ortiz's band calendar". */
export function outsideMonthItem(e: OutsideEvent): MonthItem {
  return { key: `outside-${e.key}`, lead: e.cancelled ? "Cancelled:" : e.allDay ? "All day:" : clockWords(e.startsAt!), leadIsTime: !e.cancelled,
    title: `${e.title} · ${e.calendar}`, href: outsideHref(e), look: e.cancelled ? "settled" : "outside", cancelled: e.cancelled, outside: true, ...whenOf(e) };
}

/**
 * Home's Coming up: the next three items from now, leaving out a due date already done or waived (nothing is coming
 * for it) and an item that ended earlier today (`today` and `now`, "HH:MM", are the club's date and wall clock). A
 * cancelled event stays, marked so: the family should know it is off.
 */
export function comingUp(items: CalendarItem[], today: string, now: string, count = 3): CalendarItem[] {
  const over = (i: CalendarItem) => !i.allDay && i.endsOn === today && i.endsAt !== null && i.endsAt <= now;
  return items.filter((i) => (i.type !== "due" || i.state === "todo") && !over(i)).slice(0, count);
}

/** The club's wall clock now, "HH:MM", in its time zone. */
export const clockIn = (timeZone: string, at: Date = new Date()): string =>
  new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(at);

/** The first day of the month `months` after the one `day` is in ("2026-11-28", 2 is "2027-01-01"). */
export function monthStart(day: string, months = 0): string {
  const [y, m] = day.split("-").map(Number) as [number, number];
  const d = new Date(Date.UTC(y, m - 1 + months, 1));
  return d.toISOString().slice(0, 10);
}
