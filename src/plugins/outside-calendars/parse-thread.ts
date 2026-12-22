// Outside calendars: the reading of a calendar file, run in a thread of its own and never imported by the app
// (docs/superpowers/specs/2026-12-21-outside-calendars-design.md, section 6). ./parse.ts starts it with a memory limit and
// ends it after 10 seconds, so a file built to do harm takes this thread down and never the pages. Everything in the
// file is a stranger's: the lines are cut down to the few properties the portal keeps before node-ical sees any of them.
// It runs as plain Node too (the tests), so it imports only packages and types, and its types
// are only the kind Node can strip.
import { createHash } from "node:crypto";
import { parentPort, workerData } from "node:worker_threads";
import type { CalendarComponent, VEvent } from "node-ical";
import type { OutsideRow, ParseAsk, ParseAnswer, ParseFailure } from "./parse";

/** The limits of section 6. */
const MAX_EVENTS = 5_000, MAX_DATES_OF_ONE = 400, MAX_DATES = 2_000;
const TITLE_MAX = 200, PLACE_MAX = 200, DETAILS_MAX = 2_000;
/** A repeat's periods walked before node-ical gives up: enough for a daily one begun a century ago. */
const MAX_PERIODS = 40_000;

class Unread extends Error {
  readonly code: ParseFailure;
  constructor(code: ParseFailure) { super(code); this.code = code; }
}

// ---- The file's lines, before node-ical ----

type Line = { name: string; params: Map<string, string>; value: string };
type Part = { name: string; lines: Line[]; parts: Part[] };

/** A content line's name, parameters and value, split at the first colon and the semicolons outside quotes. Null for one that isn't. */
function readLine(raw: string): Line | null {
  const cuts: number[] = [];
  let quoted = false, colon = -1;
  for (let i = 0; i < raw.length; i += 1) {
    const c = raw[i];
    if (c === '"') quoted = !quoted;
    else if (!quoted && c === ";") cuts.push(i);
    else if (!quoted && c === ":") { colon = i; break; }
  }
  if (colon < 1) return null;
  const params = new Map<string, string>();
  cuts.forEach((from, i) => {
    const param = raw.slice(from + 1, cuts[i + 1] ?? colon), eq = param.indexOf("=");
    if (eq > 0) params.set(param.slice(0, eq).toUpperCase(), param.slice(eq + 1).replaceAll('"', ""));
  });
  return { name: raw.slice(0, cuts[0] ?? colon).toUpperCase(), params, value: raw.slice(colon + 1) };
}

/** Lines folded over several (RFC 5545, 3.1) put back together. */
function unfold(text: string): string[] {
  const out: string[][] = [];
  for (const line of text.split(/\r\n|\n|\r/)) {
    if (out.length > 0 && (line.startsWith(" ") || line.startsWith("\t"))) out[out.length - 1]!.push(line.slice(1));
    else if (line.trim() !== "") out.push([line]);
  }
  return out.map((l) => l.join(""));
}

/** The file as nested components. A file that doesn't start as a calendar is none; one whose ends don't meet was cut short. */
function componentsOf(text: string): Part[] {
  const lines = unfold(text);
  if (!/^BEGIN:VCALENDAR\s*$/i.test(lines[0] ?? "")) throw new Unread("not_calendar");
  const top: Part = { name: "", lines: [], parts: [] }, open: Part[] = [top];
  let events = 0;
  for (const raw of lines) {
    const line = readLine(raw), here = open[open.length - 1]!;
    if (!line) continue;
    if (line.name === "BEGIN") {
      const part: Part = { name: line.value.trim().toUpperCase(), lines: [], parts: [] };
      if (part.name === "VEVENT" && (events += 1) > MAX_EVENTS) throw new Unread("too_many_events");
      here.parts.push(part);
      open.push(part);
    } else if (line.name === "END") {
      if (open.length === 1 || here.name !== line.value.trim().toUpperCase()) throw new Unread("cut_short");
      open.pop();
    } else here.lines.push(line);
  }
  if (open.length !== 1) throw new Unread("cut_short");
  return top.parts.filter((p) => p.name === "VCALENDAR").flatMap((c) => c.parts);
}

const first = (part: Part, name: string) => part.lines.find((l) => l.name === name);
const sha256 = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");

// ---- Time zones ----

type Ical = typeof import("node-ical");
const zoneExists = (zone: string) => { try { new Intl.DateTimeFormat("en-US", { timeZone: zone }); return true; } catch { return false; } };

/** Reads zone names as node-ical can: a known zone, Windows' names mapped, or the file's own rules; anything else is the club's. */
function zoneReader(ical: Ical, clubZone: string, defined: Part[]) {
  const known = new Map<string, string>(), rules: string[] = [];
  const own = new Map(defined.flatMap((z) => { const id = first(z, "TZID")?.value.trim().replaceAll('"', ""); return id ? [[id, z] as const] : []; }));
  const read = (id: string): string => {
    if (/^tzone:\/\/Microsoft\/Utc$/i.test(id)) return "Etc/UTC";
    const microsofts = /^(customized time zone|tzone:\/\/microsoft\/|\(no tz description\))/i.test(id);
    if (!microsofts) {
      if (zoneExists(id)) return id;
      // "/mozilla.org/20050126_1/America/New_York": a known zone at the end of a longer name.
      const tail = /([A-Za-z_]+\/[A-Za-z_]+(?:\/[A-Za-z_]+)?)$/.exec(id)?.[1];
      if (tail && zoneExists(tail)) return tail;
      if (!/["\r\n]/.test(id)) {
        const probe = Object.values(ical.sync.parseICS(`BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:p\r\nDTSTART;TZID="${id}":20260115T120000\r\nEND:VEVENT\r\nEND:VCALENDAR`))
          .find((c): c is VEvent => c?.type === "VEVENT");
        const zone = (probe?.start as { tz?: string } | undefined)?.tz;
        if (zone && zone !== id && zoneExists(zone)) return zone;
      }
    }
    const from = own.get(id);
    if (!from || !from.parts.some((p) => p.name === "STANDARD" && /^[+-]\d{4}/.test(first(p, "TZOFFSETTO")?.value ?? ""))) return clubZone;
    // The file's own rules, under the one kind of name node-ical looks rules up for.
    const alias = `Customized Time Zone ${rules.length + 1}`;
    rules.push(["BEGIN:VTIMEZONE", `TZID:${alias}`, ...from.parts.filter((p) => p.name === "STANDARD" || p.name === "DAYLIGHT").flatMap((p) => [
      `BEGIN:${p.name}`, ...["DTSTART", "TZOFFSETFROM", "TZOFFSETTO"].flatMap((n) => { const v = first(p, n)?.value.trim(); return v && /^[\dTZ+-]+$/.test(v) ? [`${n}:${v}`] : []; }), `END:${p.name}`,
    ]), "END:VTIMEZONE"].join("\r\n"));
    return alias;
  };
  return {
    rules,
    zone(id: string): string {
      let z = known.get(id);
      if (z === undefined) { z = read(id); known.set(id, z); }
      return z;
    },
  };
}

// ---- What is handed to node-ical ----

/** Whether a rule repeats within a day: by the hour, minute or second, or at several of them. Such an event is left off. */
function repeatsWithinADay(rule: string): boolean {
  const parts = rule.toUpperCase().split(";").map((p) => p.trim());
  return parts.some((p) => /(^|:)FREQ=(SECONDLY|MINUTELY|HOURLY)$/.test(p) || /^BY(HOUR|MINUTE|SECOND)=.*,/.test(p));
}

/** A date property written again with nothing but its kind and its zone; a time with no zone is given the club's. */
function dateLine(l: Line, zones: ReturnType<typeof zoneReader>, clubZone: string): string {
  const value = l.value.trim();
  if (l.params.get("VALUE")?.toUpperCase() === "DATE" || /^\d{8}(,\d{8})*$/.test(value)) return `${l.name};VALUE=DATE:${value}`;
  const id = l.params.get("TZID");
  // A zone named "tzone://…" with no quotes is cut at its own colon: the rest of the name leads the value.
  const split = id?.toLowerCase() === "tzone" ? /^(\/\/[^:]*):(.*)$/.exec(value) : null;
  if (split) return `${l.name};TZID=${zones.zone(`${id}:${split[1]}`)}:${split[2]}`;
  return `${l.name};TZID=${id ? zones.zone(id) : clubZone}:${value}`;
}

/** The file written again with only the properties the portal keeps, and how many events were left off for how they repeat. */
function trimmed(ical: Ical, parts: Part[], clubZone: string): { text: string; leftOff: number } {
  const zones = zoneReader(ical, clubZone, parts.filter((p) => p.name === "VTIMEZONE"));
  const events = parts.filter((p) => p.name === "VEVENT").map((e) => {
    const uid = first(e, "UID")?.value.trim() || `none ${first(e, "DTSTART")?.value ?? ""} ${first(e, "SUMMARY")?.value ?? ""}`;
    return { e, id: sha256(uid) };
  });
  const skipped = new Set(events.filter(({ e }) => e.lines.some((l) => l.name === "RRULE" && repeatsWithinADay(l.value))).map((x) => x.id));
  const out: string[] = [];
  for (const { e, id } of events) {
    if (skipped.has(id)) continue;
    out.push("BEGIN:VEVENT", `UID:${id}`);
    for (const n of ["DTSTART", "DTEND", "RECURRENCE-ID"]) { const l = first(e, n); if (l) out.push(dateLine(l, zones, clubZone)); }
    for (const l of e.lines) if (l.name === "EXDATE") out.push(dateLine(l, zones, clubZone));
    // Cut long before they are cleaned: the most any of them could need, with every character escaped or marked up.
    for (const [n, max] of [["SUMMARY", TITLE_MAX], ["LOCATION", PLACE_MAX], ["DESCRIPTION", DETAILS_MAX]] as const) { const l = first(e, n); if (l) out.push(`${n}:${l.value.slice(0, max * 10)}`); }
    for (const n of ["DURATION", "RRULE", "STATUS", "SEQUENCE"]) { const l = first(e, n); if (l) out.push(`${n}:${l.value.trim()}`); }
    out.push("END:VEVENT");
  }
  return { text: ["BEGIN:VCALENDAR", ...zones.rules, ...out, "END:VCALENDAR"].join("\r\n"), leftOff: skipped.size };
}

// ---- Words ----

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/** A stranger's words as plain text: tags taken out, entities read once, control characters and direction marks removed. */
function plain(value: unknown, max: number, lines: boolean): string {
  let s = typeof value === "string" ? value : typeof value === "number" || typeof value === "boolean" ? String(value) : "";
  s = s.replace(/<(script|style)\b[^<]*(?:<(?!\/\1)[^<]*)*<\/\1[^<>]*>/gi, " ").replace(/<(?:br|\/p|\/div|\/li)\b[^<>]*>/gi, "\n").replace(/<\/?[a-z!][^<>]*>/gi, "")
    .replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]{2,4}));/gi, (all, dec?: string, hex?: string, name?: string) => {
      if (name) return ENTITIES[name.toLowerCase()] ?? all;
      const n = dec ? Number(dec) : parseInt(hex!, 16);
      return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : "";
    })
    .toWellFormed().replace(/\r\n?/g, "\n")
    .replace(/[\u061c\u200b\u200e\u200f\u202a-\u202e\u2028\u2029\u2060-\u206f\ufeff\ufff9-\ufffb]/g, "").replace(/[^\P{Cc}\n\t]/gu, "").replace(/\t/g, " ");
  s = lines ? s.replace(/ +/g, " ").replace(/ ?\n ?/g, "\n").replace(/\n{3,}/g, "\n\n").trim() : s.replace(/\s+/g, " ").trim();
  const letters = [...s];
  return letters.length <= max ? s : letters.slice(0, max).join("").trimEnd();
}

// ---- The events ----

const two = (n: number) => String(n).padStart(2, "0");
const isTime = (d: unknown): d is Date => d instanceof Date && !Number.isNaN(d.getTime());
/** An all-day date's own day: node-ical keeps it as this process's midnight, whatever zone that is. */
const ownDay = (d: Date, back = 0) => { const x = new Date(d.getFullYear(), d.getMonth(), d.getDate() - back, 12); return `${String(x.getFullYear()).padStart(4, "0")}-${two(x.getMonth() + 1)}-${two(x.getDate())}`; };

type Found = { at: number; id: string; repeat: string; start: Date; end: Date; allDay: boolean; event: VEvent; title: unknown };

function read(ical: Ical, ask: ParseAsk): { rows: OutsideRow[]; leftOff: number } {
  const { text, leftOff: skipped } = trimmed(ical, componentsOf(ask.text), ask.zone);
  let leftOff = skipped, found: Found[] = [];
  const soonest = () => { found.sort((a, b) => a.at - b.at); leftOff += Math.max(0, found.length - MAX_DATES); found = found.slice(0, MAX_DATES); };
  const from = new Date(ask.fromAt), to = new Date(ask.toAt);
  const day = (d: string) => { const [y, m, n] = d.split("-").map(Number) as [number, number, number]; return new Date(y, m - 1, n); };
  const events = Object.values(ical.sync.parseICS(text) as Record<string, CalendarComponent | undefined>).filter((c): c is VEvent => c?.type === "VEVENT");
  for (const e of events) {
    // An event whose start can't be read is nowhere on a calendar.
    if (!isTime(e.start)) { leftOff += 1; continue; }
    const allDay = e.datetype === "date" || (e.start as { dateOnly?: boolean }).dateOnly === true;
    const range = { from: allDay ? day(ask.from) : from, to: allDay ? day(ask.to) : to, expandOngoing: true, maxIterations: MAX_PERIODS };
    const idOf = (d: Date | undefined) => (!isTime(d) ? "" : (d as { dateOnly?: boolean }).dateOnly ? ownDay(d) : d.toISOString());
    let dates = ical.expandRecurringEvent(e, range).map((i) => ({ i, repeat: e.rrule || e.recurrenceid ? idOf(i.isOverride || !e.rrule ? (i.event.recurrenceid as Date | undefined) : allDay ? Object.assign(new Date(i.start), { dateOnly: true }) : i.start) : "" }));
    if (!e.rrule && e.recurrences) {
      // Moved dates whose series isn't in the file: node-ical keeps the first as the event, and the others beside it.
      const seen = new Set(dates.map((d) => d.repeat));
      for (const other of new Set(Object.values(e.recurrences) as VEvent[])) {
        const repeat = idOf(other.recurrenceid as Date | undefined);
        if (!repeat || seen.has(repeat) || !isTime(other.start)) continue;
        seen.add(repeat);
        dates.push(...ical.expandRecurringEvent({ ...other, type: "VEVENT", rrule: undefined, recurrences: undefined } as VEvent, range).map((i) => ({ i, repeat })));
      }
    }
    // node-ical counts a whole day that ended as the first day kept began as still under way: it takes no place here.
    dates = dates.filter(({ i }) => isTime(i.start) && isTime(i.end) && !(allDay && i.start < range.from && i.end <= range.from));
    if (dates.length > MAX_DATES_OF_ONE) { leftOff += dates.length - MAX_DATES_OF_ONE; dates = dates.slice(0, MAX_DATES_OF_ONE); }
    for (const { i, repeat } of dates) found.push({ at: i.start.getTime(), id: String(e.uid), repeat, start: i.start, end: i.end, allDay: i.isFullDay, event: i.event as VEvent, title: i.summary });
    if (found.length > MAX_DATES * 10) soonest();
  }
  soonest();

  const clock = new Intl.DateTimeFormat("en-US", { timeZone: ask.zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
  const onClock = (d: Date) => { const p = Object.fromEntries(clock.formatToParts(d).map((x) => [x.type, x.value])); return { on: `${p.year!.padStart(4, "0")}-${p.month}-${p.day}`, at: `${p.hour}:${p.minute}` }; };
  const rows = new Map<string, OutsideRow>();
  for (const f of found) {
    let when: Pick<OutsideRow, "startsOn" | "endsOn" | "allDay" | "startsAt" | "endsAt">;
    if (f.allDay) {
      // A file's end is the day after the last one.
      const startsOn = ownDay(f.start), last = ownDay(f.end, 1);
      when = { startsOn, endsOn: last > startsOn ? last : startsOn, allDay: true, startsAt: null, endsAt: null };
    } else {
      const s = onClock(f.start), ends = f.end.getTime() > f.start.getTime() ? onClock(f.end) : null;
      when = { startsOn: s.on, endsOn: ends?.on ?? s.on, allDay: false, startsAt: s.at, endsAt: ends?.at ?? null };
    }
    if (when.endsOn < ask.from || when.startsOn > ask.to) continue;
    if (!/^\d{4}-\d\d-\d\d$/.test(when.startsOn) || !/^\d{4}-\d\d-\d\d$/.test(when.endsOn) || when.startsOn < "0001" || when.endsOn < when.startsOn) { leftOff += 1; continue; }
    const key = sha256(`${ask.calendarId}\n${f.id}\n${f.repeat}`).slice(0, 40);
    rows.set(key, { key, title: plain(f.title, TITLE_MAX, false), place: plain(f.event.location, PLACE_MAX, false), details: plain(f.event.description, DETAILS_MAX, true),
      ...when, cancelled: String(f.event.status ?? "").trim().toUpperCase() === "CANCELLED" });
  }
  return { rows: [...rows.values()], leftOff };
}

async function answer(ask: ParseAsk): Promise<ParseAnswer> {
  // node-ical writes what it couldn't read to the console, in the file's own words: none of it reaches the server's log.
  for (const how of ["log", "info", "warn", "error", "debug"] as const) console[how] = () => {};
  try {
    return { ok: true, ...read((await import("node-ical")).default as unknown as Ical, ask) };
  } catch (e) {
    return { ok: false, code: e instanceof Unread ? e.code : "unreadable" };
  }
}

parentPort!.postMessage(await answer(workerData as ParseAsk));
