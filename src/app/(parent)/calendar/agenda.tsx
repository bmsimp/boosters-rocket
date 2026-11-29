"use client";
import "temporal-polyfill/global";
import FullCalendar from "@fullcalendar/react";
import listPlugin from "@fullcalendar/react/list";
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
  start: string; end: string; allDay: boolean;
  href: string; cancelled: boolean; badge: { tone: Tone; words: string } | null;
};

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
        noEventsText="Nothing on your calendar for the next eight weeks."
        // Each day's heading in our words and type sizes: its number, then "Sunday, November" (US order, not the theme's "Nov, Sun").
        listDayHeaderContent={(arg) => (/^\d+$/.test(arg.text)
          ? <span className="calendar-day-number">{arg.text}</span>
          : <span className="calendar-day">{new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "long", month: "long" }).format(arg.date)}</span>)}
        events={items.map((i) => ({ id: i.key, title: i.title, start: i.start, end: i.end, allDay: i.allDay, url: i.href, extendedProps: { item: i } }))}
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
