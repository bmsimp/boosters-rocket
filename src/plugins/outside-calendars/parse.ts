// Outside calendars: a calendar file read in a thread of its own (./parse-thread.ts), never on the one that serves the
// pages: the worker's jobs run inside the app's own process, so a slow file would hold up every parent
// (docs/superpowers/specs/2026-12-21-outside-calendars-design.md, section 6). Staff and worker only.
import "server-only";
import { Worker } from "node:worker_threads";
import { daysAfter, wallTimeToInstant } from "@/lib/volunteer/clock";

export type ParseFailure = "not_calendar" | "cut_short" | "too_many_events" | "too_many_dates" | "unreadable" | "parse_too_slow" | "parse_too_big";
/** An event of the copy, as the thread gives it: plain text, on the club's clock. */
export type OutsideRow = {
  key: string; title: string; place: string; details: string;
  startsOn: string; endsOn: string; allDay: boolean; startsAt: string | null; endsAt: string | null; cancelled: boolean;
};
/** What the thread is given: the file, the calendar's id (for the events' keys), the club's zone and the days kept, both included, also as instants. */
export type ParseAsk = { text: string; calendarId: string; zone: string; from: string; to: string; fromAt: number; toAt: number };
export type ParseAnswer = { ok: true; rows: OutsideRow[]; leftOff: number } | { ok: false; code: ParseFailure };

export const PARSE_MS = 10_000;
/** The thread's own memory, in MB. Past it Node ends the thread, and the app goes on. */
const MEMORY = { maxOldGenerationSizeMb: 192, maxYoungGenerationSizeMb: 32, stackSizeMb: 4 };

/** The days a copy covers: the first of last month to the end of the month 12 months ahead, so the Calendar page's Month always has all of its own. */
export function daysKept(today: string): { from: string; to: string } {
  const [y, m] = today.split("-").map(Number) as [number, number];
  const first = (months: number) => new Date(Date.UTC(y, m - 1 + months, 1)).toISOString().slice(0, 10);
  return { from: first(-1), to: daysAfter(first(13), -1) };
}

/** Reads a file into the events of the days kept, or says in a code why not. It never throws. */
export function parseCalendar(text: string, o: { calendarId: string; zone: string; today: string }): Promise<ParseAnswer> {
  const days = daysKept(o.today);
  const ask: ParseAsk = { text, calendarId: o.calendarId, zone: o.zone, ...days,
    fromAt: wallTimeToInstant(days.from, "00:00", o.zone).getTime(), toAt: wallTimeToInstant(daysAfter(days.to, 1), "00:00", o.zone).getTime() - 1 };
  return new Promise((resolve) => {
    // Next.js finds the thread's file by this exact form, and builds it with what it imports (scripts/smoke-image.sh
    // proves it in the image). It is given none of the app's environment, so none of its secrets.
    const thread = new Worker(new URL("./parse-thread.ts", import.meta.url), { workerData: ask, env: {}, execArgv: [], stdout: true, stderr: true, resourceLimits: MEMORY });
    let done = false;
    const end = (a: ParseAnswer) => { if (done) return; done = true; clearTimeout(clock); void thread.terminate(); resolve(a); };
    const clock = setTimeout(() => end({ ok: false, code: "parse_too_slow" }), PARSE_MS);
    thread.once("message", (a: ParseAnswer) => end(a));
    thread.on("error", (e: NodeJS.ErrnoException) => end({ ok: false, code: e.code === "ERR_WORKER_OUT_OF_MEMORY" ? "parse_too_big" : "unreadable" }));
    thread.once("exit", () => end({ ok: false, code: "unreadable" }));
  });
}
