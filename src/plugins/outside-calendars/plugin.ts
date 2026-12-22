// The outside calendars plugin's manifest (docs/superpowers/specs/2026-12-21-outside-calendars-design.md): a school's or
// a district's public calendar, read safely and kept as a copy. Slice 1 is the reading alone, so it has no page, no
// Settings item and no slot yet, and nothing in the portal turns it on (slice 2 does). Plain data, and functions that
// load its code only when called: it imports none of it.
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
  settings: null,
  pages: [],
  jobs: [{ name: "outside_calendars.read", due: "each calendar every 6 hours; after a failure in 1 hour, then 6, then once a day" }],
  runJobs: async (now) => (await import("@/plugins/outside-calendars/job")).runOutsideCalendarsJob(now),
  health: async (now) => (await import("@/plugins/outside-calendars/health")).outsideCalendarsHealthLines(now),
  slots: {},
} satisfies Plugin;
