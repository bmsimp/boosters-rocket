// The outside calendars plugin's manifest (docs/superpowers/specs/2026-12-21-outside-calendars-design.md): a school's or
// a district's public calendar, read safely and kept as a copy, whose events every family sees on Calendar beside the
// club's own once staff show it. Plain data, and functions that load its code only when called: it imports none of it.
import { ACTION_NAMES } from "@/lib/audit/actions";
import type { Plugin } from "../types";

const ACTIONS = Object.keys(ACTION_NAMES).filter((a) => a.startsWith("outside_calendar."));

export const outsideCalendars = {
  key: "outside-calendars",
  kind: "integration",
  name: "Outside calendars",
  permissions: [{ name: "Settings.OutsideCalendars.ReadWrite", adminOnly: true, own: true }],
  auditActions: Object.fromEntries(ACTIONS.map((a) => [a, ACTION_NAMES[a]!])),
  tables: ["outside_calendar", "outside_calendar_event", "outside_calendar_left_out"],
  settings: "outside-calendars",
  integration: {
    inWords: "outside calendars",
    turnOnHint: "Shows a public Google or school calendar. You add one next.",
    does: "Shows a public Google or school calendar.",
    href: "/staff/settings/outside-calendars",
    offWords: "Outside calendars are off. The calendars you added are kept.",
  },
  pages: [
    { path: "/staff/settings/outside-calendars", door: "staff", permission: "Settings.OutsideCalendars.ReadWrite" },
    { path: "/staff/settings/outside-calendars/[id]", door: "staff", permission: "Settings.OutsideCalendars.ReadWrite" },
  ],
  jobs: [{ name: "outside_calendars.read", due: "each calendar every 6 hours; after a failure in 1 hour, then 6, then once a day" }],
  runJobs: async (now) => (await import("@/plugins/outside-calendars/job")).runOutsideCalendarsJob(now),
  health: async (now) => (await import("@/plugins/outside-calendars/health")).outsideCalendarsHealthLines(now),
  slots: {
    "calendar.sources": {
      items: async (ask) => (await import("@/plugins/outside-calendars/shown")).shownEvents(ask),
      one: async (key) => (await import("@/plugins/outside-calendars/shown")).shownEvent(key),
    },
    "settings.status": async () => (await import("@/plugins/outside-calendars/staff")).outsideCalendarsStatus(),
  },
} satisfies Plugin;
