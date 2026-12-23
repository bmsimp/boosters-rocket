"use client";
import "temporal-polyfill/global";
import FullCalendar from "@fullcalendar/react";
import listPlugin from "@fullcalendar/react/list";
import dayGridPlugin from "@fullcalendar/react/daygrid";
import monarchTheme from "@fullcalendar/react/themes/monarch";
import "@fullcalendar/react/skeleton.css";
import "@fullcalendar/react/themes/monarch/theme.css";
import "./calendar.scss";
import { StatusBadge } from "../../components/ui/badge";
import type { Tone } from "../../components/ui/tone";

/**
 * One row of the Agenda, as plain data: its words, the day and time it is on in the club's own clock (no zone: drawn
 * as given), and where it opens. Titles and words only, never another family's anything or a staff note: every prop
 * of a client component reaches the browser.
 */
export type AgendaItem = {
  key: string; title: string; meta: string; timeWords: string;
  /** "YYYY-MM-DD" for an all-day item, else "YYYY-MM-DDTHH:MM:00", the club's wall-clock time. */
  start: string;
  /** Null for an outside event that gives no end. */
  end: string | null; allDay: boolean;
  href: string; cancelled: boolean; badge: { tone: Tone; words: string } | null;
};

/**
 * How long an event that gives no end is taken to be: a minute, so one late in the evening is never drawn on the next
 * day too (FullCalendar would take an hour). Only its start is ever said.
 */
const NO_END = "00:01:00";

/**
 * The parent's Agenda (docs/superpowers/specs/2026-11-29-calendar-design.md, section 4): FullCalendar 7's list view
 * with its Monarch theme, kept as its authors ship it and styled only through our tokens (./calendar.scss), drawn on
 * the server first. It is handed the family's items and loads nothing itself; nothing can be dragged or selected (no
 * interaction plugin). Each row's words are ours, drawn as React elements, never as HTML. Times are the club's: the
 * calendar reads them in UTC, so they show as given whatever the viewer's zone.
 */
export function Agenda({ items, today, until }: { items: AgendaItem[]; today: string; until: string }) {
  return (
    <div className="calendar-frame">
      <FullCalendar
        plugins={[listPlugin, monarchTheme]}
        initialView="list"
        initialDate={today}
        visibleRange={{ start: today, end: until }}
        now={`${today}T12:00:00`}
        timeZone="UTC"
        headerToolbar={false}
        height="auto"
        defaultTimedEventDuration={NO_END}
        noEventsText="Nothing on your calendar for the next eight weeks."
        // Each day's heading in our words and type sizes: its number, then "Sunday, November" (US order, not the theme's "Nov, Sun").
        listDayHeaderContent={(arg) => (/^\d+$/.test(arg.text)
          ? <span className="calendar-day-number">{arg.text}</span>
          : <span className="calendar-day">{new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "long", month: "long" }).format(arg.date)}</span>)}
        events={items.map((i) => ({ id: i.key, title: i.title, start: i.start, end: i.end ?? undefined, allDay: i.allDay, url: i.href, extendedProps: { item: i } }))}
        eventContent={(arg) => {
          const i = arg.event.extendedProps.item as AgendaItem;
          return (
            <span className={i.cancelled ? "calendar-row calendar-cancelled" : "calendar-row"}>
              <span className="calendar-time">{i.timeWords}</span>
              <span className="calendar-what">
                <b>{i.title}</b>
                {i.meta && <span className="calendar-meta">{i.meta}</span>}
                {i.badge && <StatusBadge tone={i.badge.tone}>{i.badge.words}</StatusBadge>}
              </span>
            </span>
          );
        }}
      />
    </div>
  );
}

/**
 * One item in a day of the Month, as plain data: its words (what it is first, then its title, so a kind never rests on
 * its fill alone), the day and time as the club's wall clock with no zone, where it opens, and which fill repeats its
 * kind. Nothing more reaches the browser.
 */
export type MonthItem = {
  key: string;
  /** When it is ("6:00 pm", "All day:"), or where it stands ("Cancelled:", "To do:"): a phone draws only the second. */
  lead: string; leadIsTime: boolean;
  title: string;
  start: string; end: string | null; allDay: boolean;
  href: string; look: "club" | "own" | "due" | "outside" | "settled"; cancelled: boolean;
  /** From a calendar outside the portal: drawn after the day's others, so it is the first a full day folds away. */
  outside?: true;
};

/** Each kind's fill and ink, our tokens by name (never a color value), repeating what its words already say. */
const LOOK: Record<MonthItem["look"], { color: string; contrastColor: string }> = {
  club: { color: "var(--secondary-container)", contrastColor: "var(--on-secondary-container)" },
  own: { color: "var(--primary)", contrastColor: "var(--on-primary)" },
  due: { color: "var(--due-container)", contrastColor: "var(--on-surface)" },
  outside: { color: "var(--tertiary-container)", contrastColor: "var(--on-tertiary-container)" },
  settled: { color: "var(--neutral-container)", contrastColor: "var(--on-surface-variant)" },
};

/** The fills under the grid, each with its words: the key repeats the items' own words, so it is hidden from a screen reader. "Other calendars" only when there are some. */
const KEY: { look: MonthItem["look"]; words: string }[] = [
  { look: "club", words: "Club event" }, { look: "own", words: "Your sign-up" }, { look: "due", words: "Due date" },
  { look: "outside", words: "Other calendars" }, { look: "settled", words: "Cancelled or done" },
];

/**
 * The parent's Month (the spec's section 4 and the mock's screen 2): FullCalendar 7's dayGrid month, with the same
 * Monarch theme as the Agenda and the same rules: handed the family's items for the months it may move between
 * (`from` to `until`, its toolbar's Previous and Next stop there), loading nothing itself, nothing dragged or selected.
 * A day with more than three items shows FullCalendar's own "+2 more", which opens that day's items; events from other
 * calendars come last in a day, so they fold first and never hide the family's own. Times are the
 * club's, read in UTC so they show as given.
 */
export function Month({ items, today, from, until }: { items: MonthItem[]; today: string; from: string; until: string }) {
  const others = items.some((i) => i.outside);
  return (
    <div className="calendar-frame calendar-month">
      <FullCalendar
        plugins={[dayGridPlugin, monarchTheme]}
        initialView="dayGridMonth"
        initialDate={today}
        validRange={{ start: from, end: until }}
        now={`${today}T12:00:00`}
        timeZone="UTC"
        headerToolbar={{ start: "title", end: "today prev,next" }}
        buttons={{ today: { text: "Today", hint: "Today" }, prev: { text: "Previous month", hint: "Previous month" }, next: { text: "Next month", hint: "Next month" } }}
        buttonDisplay="text"
        titleFormat={{ year: "numeric", month: "long" }}
        dayHeaderFormat={{ weekday: "short" }}
        height="auto"
        fixedWeekCount={false}
        dayMaxEvents={3}
        defaultTimedEventDuration={NO_END}
        // FullCalendar's own order, after whether it is from outside.
        eventOrder="fromOutside,start,-duration,allDay,title"
        moreLinkContent={(arg) => `+${arg.num} more`}
        moreLinkClass="calendar-more"
        dayHeaderContent={(arg) => <span className="calendar-weekday">{arg.text}</span>}
        displayEventTime={false}
        eventDisplay="block"
        headerToolbarClass="calendar-toolbar"
        events={items.map((i) => ({ id: i.key, title: `${i.lead} ${i.title}`, start: i.start, end: i.end ?? undefined, allDay: i.allDay, url: i.href, className: i.cancelled ? `calendar-look-${i.look} calendar-look-cancelled` : `calendar-look-${i.look}`, ...LOOK[i.look], extendedProps: { item: i, fromOutside: i.outside ? 1 : 0 } }))}
        eventContent={(arg) => {
          const i = arg.event.extendedProps.item as MonthItem;
          return <span className="calendar-month-item"><span className={i.leadIsTime ? "calendar-month-time" : undefined}>{i.lead}</span> {i.title}</span>;
        }}
      />
      <p className="calendar-key" aria-hidden="true">
        {KEY.filter((k) => k.look !== "outside" || others).map((k) => <span key={k.look} className={`calendar-key-${k.look}`}>{k.words}</span>)}
      </p>
    </div>
  );
}
