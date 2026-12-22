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
/** The dates a file may name one by one, over all its events: exceptions, extra dates and the dates moved ones stood on. */
const MAX_EXTRA_DATES = 20_000;
const DAY_MS = 86_400_000;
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

/** How far a zone is from UTC at an instant, in minutes. */
const clocks = new Map<string, Intl.DateTimeFormat>();
function offsetOf(zone: string, at: number): number {
  let clock = clocks.get(zone);
  if (!clock) clocks.set(zone, clock = new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric" }));
  const p = Object.fromEntries(clock.formatToParts(at).map((x) => [x.type, Number(x.value)]));
  return Math.round((Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!) - at) / 60_000);
}

/** The zones tried first for a file's own rules, after the club's: places share an offset that change their clocks on other days. */
const LIKELY = ["America/New_York", "America/Chicago", "America/Denver", "America/Los_Angeles", "America/Phoenix", "America/Anchorage", "Pacific/Honolulu", "America/Halifax", "America/Puerto_Rico", "Europe/London", "Europe/Berlin", "Europe/Athens", "Australia/Sydney"];

/** Reads a zone's name as a zone this server knows: its own name, Windows' names mapped, or the file's rules for it; anything else is the club's. */
function zoneReader(ical: Ical, clubZone: string, defined: Part[], year: number) {
  const known = new Map<string, string>();
  // Each zone's two offsets are worked out once and each pair looked for once: a file may define thousands of zones, and
  // the memory a clock takes is outside the thread's limit.
  const offsets = new Map<string, string>(), byOffsets = new Map<string, string>();
  const pairOf = (zone: string) => {
    let pair = offsets.get(zone);
    if (pair === undefined) offsets.set(zone, pair = [0, 6].map((m) => offsetOf(zone, Date.UTC(year, m, 15))).sort((a, b) => a - b).join(" "));
    return pair;
  };
  const own = new Map(defined.flatMap((z) => { const id = first(z, "TZID")?.value.trim().replaceAll('"', ""); return id ? [[id, z] as const] : []; }));
  /**
   * The zone with the offsets the file's newest rules give, in the year the copy begins: never in an event's first year,
   * when a zone that has since stopped changing its clocks may have matched.
   */
  const byRules = (z: Part): string => {
    const newest = (kind: string) => z.parts.filter((p) => p.name === kind).map((p) => ({ since: first(p, "DTSTART")?.value.trim() ?? "", to: /^([+-])(\d\d)(\d\d)/.exec(first(p, "TZOFFSETTO")?.value.trim() ?? "") }))
      .filter((p) => p.to).sort((a, b) => a.since.localeCompare(b.since)).map((p) => (p.to![1] === "-" ? -1 : 1) * (Number(p.to![2]) * 60 + Number(p.to![3]))).at(-1);
    const standard = newest("STANDARD");
    if (standard === undefined) return clubZone;
    const daylight = newest("DAYLIGHT") ?? standard;
    const pair = [standard, daylight].sort((a, b) => a - b).join(" ");
    let zone = byOffsets.get(pair);
    if (zone === undefined) byOffsets.set(pair, zone = [clubZone, ...LIKELY, ...Intl.supportedValuesOf("timeZone")].find((z) => pairOf(z) === pair) ?? clubZone);
    return zone;
  };
  const read = (id: string): string => {
    if (/^tzone:\/\/Microsoft\/Utc$/i.test(id)) return "Etc/UTC";
    // "EST" is a zone that never changes its clocks, but a file that gives it summer rules means them.
    const rules = own.get(id);
    if (rules && /^[a-z]{1,5}$/i.test(id) && !/^(utc|gmt|z)$/i.test(id)) return byRules(rules);
    if (!/^(customized time zone|tzone:\/\/microsoft\/|\(no tz description\))/i.test(id)) {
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
    return rules ? byRules(rules) : clubZone;
  };
  return (id: string): string => {
    if (id.length > 255) return clubZone;
    let z = known.get(id);
    if (z === undefined) { z = read(id); known.set(id, z); }
    return z;
  };
}

// ---- What is handed to node-ical ----

/** Whether a rule repeats within a day: by the hour, minute or second, or at several of them. Such an event is left off. */
function repeatsWithinADay(rule: string): boolean {
  const parts = rule.toUpperCase().replace(/[\s"]/g, "").split(";");
  return parts.some((p) => /(^|:)FREQ=(SECONDLY|MINUTELY|HOURLY)/.test(p) || /^BY(HOUR|MINUTE|SECOND)=.*,/.test(p));
}

const DAY = "(?:SU|MO|TU|WE|TH|FR|SA)", NUMBERS = "[+-]?\\d{1,3}(?:,[+-]?\\d{1,3})*";
const RULE_PART = new RegExp(`^(?:FREQ=(?:DAILY|WEEKLY|MONTHLY|YEARLY)|INTERVAL=[1-9]\\d{0,3}|COUNT=[1-9]\\d{0,5}|UNTIL=\\d{8}(?:T\\d{6}Z?)?|WKST=${DAY}|BYDAY=(?:[+-]?\\d{1,2})?${DAY}(?:,(?:[+-]?\\d{1,2})?${DAY})*|BY(?:MONTHDAY|YEARDAY|WEEKNO|MONTH|SETPOS|HOUR|MINUTE|SECOND)=${NUMBERS})$`);
/** A rule the parser is sure to understand, or null. */
function cleanRule(rule: string): string | null {
  const parts = rule.toUpperCase().replace(/[\s"]/g, "").split(";").filter(Boolean);
  if (parts.length === 0 || !parts.every((p) => RULE_PART.test(p)) || new Set(parts.map((p) => p.split("=")[0])).size !== parts.length) return null;
  const of = new Map(parts.map((p) => p.split("=") as [string, string])), freq = of.get("FREQ");
  const within = (name: string, most: number, least = 1) => (of.get(name)?.split(",") ?? []).every((n) => { const size = Math.abs(Number(n)); return size >= least && size <= most && (least === 1 || Number(n) >= 0); });
  // "The ninth Monday" of a month is no day at all.
  const nth = (of.get("BYDAY")?.split(",") ?? []).map((d) => Math.abs(Number(d.slice(0, -2) || "1")));
  const fine = freq && nth.every((n) => n >= 1 && n <= (freq === "YEARLY" && !of.has("BYMONTH") ? 53 : 5)) && within("BYMONTH", 12) && !of.get("BYMONTH")?.includes("-") && within("BYMONTHDAY", 31) && within("BYYEARDAY", 366)
    && within("BYWEEKNO", 53) && within("BYSETPOS", 366) && within("BYHOUR", 23, 0) && within("BYMINUTE", 59, 0) && within("BYSECOND", 59, 0) && (!of.has("UNTIL") || whenOf(of.get("UNTIL")!) !== null);
  return fine ? parts.join(";") : null;
}

/** A date or a time as the file gives it, checked: its digits, whether it is a day alone, and its zone (null for UTC). */
type When = { value: string; day: boolean; zone: string | null };

/** A date or a time's own digits, checked against the calendar: null for one that isn't a real one. */
function whenOf(text: string): { date: string; time: string | null; utc: boolean } | null {
  // A period ("start/end", in an RDATE) is its start; a time with no seconds is on the minute.
  const m = /^(\d{4})(\d\d)(\d\d)(?:T([01]\d|2[0-3])([0-5]\d)([0-5]\d|60)?(Z)?)?$/.exec(text.trim().toUpperCase().split("/")[0]!);
  if (!m) return null;
  const [, y, mo, d, h, mi, sec, utc] = m, real = new Date(0);
  real.setUTCFullYear(Number(y), Number(mo) - 1, Number(d));
  if (real.getUTCMonth() !== Number(mo) - 1 || real.getUTCDate() !== Number(d)) return null;
  return { date: `${y}${mo}${d}`, time: h === undefined ? null : `${h}${mi}${sec === undefined || sec === "60" ? "00" : sec}`, utc: utc !== undefined };
}

/** The dates of a property, the ones that can't be read left out (`bad` counts them). */
function whensOf(l: Line, zoneOf: (id: string) => string, clubZone: string): { whens: When[]; bad: number } {
  let id = l.params.get("TZID"), text = l.value.trim();
  // A zone named "tzone://…" with no quotes is cut at its own colon: the rest of the name leads the value.
  const split = id?.toLowerCase() === "tzone" ? /^(\/\/[^:]*):(.*)$/.exec(text) : null;
  if (split) { id = `${id}:${split[1]}`; text = split[2]!; }
  const zone = id ? zoneOf(id) : clubZone, all = text.split(",");
  const whens = all.flatMap((v): When[] => {
    const w = whenOf(v);
    if (!w) return [];
    if (w.time === null || l.params.get("VALUE")?.toUpperCase() === "DATE") return [{ value: w.date, day: true, zone: null }];
    return [{ value: `${w.date}T${w.time}`, day: false, zone: w.utc ? null : zone }];
  });
  return { whens, bad: all.length - whens.length };
}

const dateLine = (name: string, w: When) => (w.day ? `${name};VALUE=DATE:${w.value}` : w.zone === null ? `${name}:${w.value}Z` : `${name};TZID=${w.zone}:${w.value}`);
/** A date of a series said another way than its first is said: a day alone takes the series' own time, and a time its day. */
const asSaid = (w: When, start: When): When => (w.day === start.day ? w : start.day ? { value: w.value.slice(0, 8), day: true, zone: null } : { value: w.value + start.value.slice(8), day: false, zone: start.zone });

/** The digits of a date or a time as milliseconds, as if on UTC's clock. */
const digits = (w: When) => { const n = (a: number, b: number) => Number(w.value.slice(a, b) || "0"), d = new Date(0); d.setUTCFullYear(n(0, 4), n(4, 6) - 1, n(6, 8)); d.setUTCHours(n(9, 11), n(11, 13), n(13, 15)); return d.getTime(); };
/** One name for a moment however it is said, in UTC or on a zone's clock; a day is its own. */
function momentOf(w: When): string {
  if (w.day) return w.value;
  const at = digits(w);
  return String(w.zone === null ? at : at - offsetOf(w.zone, at - offsetOf(w.zone, at) * 60_000) * 60_000);
}

const LENGTH = /^\+?P(?:\d{1,4}W|(?=[\dT])(?:\d{1,4}D)?(?:T(?=\d)(?:\d{1,5}H)?(?:\d{1,6}M)?(?:\d{1,7}S)?)?)$/;

/**
 * One event as the thread will read it: under its own name in the file handed over, so node-ical never joins two.
 * `moved`: the date of its series it takes the place of. `left`: the series' dates that aren't, or are said elsewhere.
 */
type Plan = { name: string; id: string; rule: boolean; repeats: boolean; moved: string | null; left: string[]; extra: string[] };

/**
 * The file written again with only the properties the portal keeps, each checked, and how many events or instructions were
 * left off. Series, their moved dates and their exceptions are joined here and not by node-ical, which reads a moved date
 * by its series' kind and keeps one event of several that share an id.
 */
function trimmed(ical: Ical, parts: Part[], clubZone: string, year: number): { text: string; plans: Plan[]; leftOff: number } {
  const zoneOf = zoneReader(ical, clubZone, parts.filter((p) => p.name === "VTIMEZONE"), year);
  const out: string[] = [], plans: Plan[] = [];
  let leftOff = 0, dates = 0;
  const value = (e: Part, name: string) => first(e, name)?.value.trim() ?? "";
  /** A date alone, handed over as an event of its own so that node-ical reads it as it reads every other. */
  const dateAlone = (w: When) => {
    if ((dates += 1) > MAX_EXTRA_DATES) throw new Unread("too_many_dates");
    out.push("BEGIN:VEVENT", `UID:d${dates}`, dateLine("DTSTART", w), "END:VEVENT");
    return `d${dates}`;
  };
  const one = (l: Line | undefined) => (l ? whensOf(l, zoneOf, clubZone).whens[0] : undefined);
  /** An event's length as the file gives it: its end, or a duration. An end of another kind than the start, or one that can't be read, is no end. */
  const lengthOf = (e: Part, start: When): string | null => {
    const end = one(first(e, "DTEND"));
    if (first(e, "DTEND")) return end && end.day === start.day ? dateLine("DTEND", end) : null;
    return LENGTH.test(value(e, "DURATION")) ? `DURATION:${value(e, "DURATION")}` : null;
  };
  /** `of`: the series a moved date belongs to, which gives what the date itself leaves out: its words and its length. */
  const write = (e: Part, start: When, id: string, of: Part | null, o: { rule: string | null; moved: string | null; left: string[]; extra: string[] }) => {
    const name = `e${plans.length + 1}`;
    out.push("BEGIN:VEVENT", `UID:${name}`, dateLine("DTSTART", start));
    const silent = !first(e, "DTEND") && !first(e, "DURATION"), begins = of ? one(first(of, "DTSTART")) : undefined;
    let length = lengthOf(e, start);
    if (silent && of && begins && begins.day === start.day) {
      const ends = one(first(of, "DTEND"));
      const ms = ends && ends.day === begins.day && ends.zone === begins.zone ? digits(ends) - digits(begins) : 0;
      length = ms > 0 ? (start.day ? `DURATION:P${ms / DAY_MS}D` : `DURATION:PT${ms / 1000}S`) : first(of, "DTEND") ? null : lengthOf(of, begins);
    }
    if (length) out.push(length);
    if (o.rule) out.push(`RRULE:${o.rule}`);
    // Cut long before they are cleaned: the most any of them could need, with every character escaped or marked up.
    for (const [n, max] of [["SUMMARY", TITLE_MAX], ["LOCATION", PLACE_MAX], ["DESCRIPTION", DETAILS_MAX]] as const) { const l = first(e, n) ?? (of ? first(of, n) : undefined); if (l) out.push(`${n}:${l.value.slice(0, max * 10)}`); }
    if (/^cancelled$/i.test(value(e, "STATUS"))) out.push("STATUS:CANCELLED");
    out.push("END:VEVENT");
    plans.push({ name, id, rule: o.rule !== null, repeats: o.rule !== null || o.extra.length > 0, moved: o.moved, left: o.left, extra: o.extra });
  };

  // An event with no id is known by what it says.
  const said = (e: Part) => `${value(e, "DTSTART")}\n${value(e, "SUMMARY")}\n${value(e, "LOCATION")}`;
  const groups = Map.groupBy(parts.filter((p) => p.name === "VEVENT"), (e) => value(e, "UID") || `none\n${said(e)}`);
  const version = (e: Part) => Number(/^\d{1,9}$/.exec(value(e, "SEQUENCE"))?.[0] ?? 0);
  for (const [uid, events] of groups) {
    const all = events.filter((e) => !first(e, "RECURRENCE-ID")), newest = Math.max(...all.map(version));
    // A later version of an event takes the earlier one's place. Several of one version are events that share an id by
    // mistake: each is kept, known by what it says too.
    const current = all.filter((e) => version(e) === newest);
    leftOff += all.length - current.length;
    // One event given twice is one, and of two that differ the one changed later is it, where the file says which.
    const changed = (e: Part) => value(e, "LAST-MODIFIED") || value(e, "DTSTAMP");
    const single: Part[] = [];
    for (const e of current) {
      const at = single.findIndex((o) => value(o, "DTSTART") === value(e, "DTSTART") && (said(o) === said(e) || changed(o) !== changed(e)));
      if (at < 0) { single.push(e); continue; }
      if (said(single[at]!) !== said(e)) leftOff += 1;
      if (changed(e) >= changed(single[at]!)) single[at] = e;
    }
    const whole = single.filter((e) => !e.lines.some((l) => l.name === "RRULE" && repeatsWithinADay(l.value)));
    leftOff += single.length - whole.length;
    const series = whole.find((e) => first(e, "RRULE") || first(e, "RDATE")) ?? whole[0], start = one(series && first(series, "DTSTART"));
    // The id alone names one event of several, the last to start: as a file drops what is past, the one left keeps its key.
    const last = whole.reduce<Part | undefined>((a, e) => (a && value(a, "DTSTART") >= value(e, "DTSTART") ? a : e), undefined);
    const idOf = (e: Part | undefined) => sha256(!e || e === last ? uid : `${uid}\n${said(e)}`);
    // The moved dates of a series that repeats within the day go with it.
    const moved = new Map<string, { e: Part; of: When }>();
    if (whole.length > 0 || single.length === 0) {
      for (const e of events) {
        const l = first(e, "RECURRENCE-ID"), found = one(l);
        if (!l) continue;
        if (!found) { leftOff += 1; continue; }
        // "This and every one after": only this one is moved, so the rest are counted as not read.
        if (/^THISANDFUTURE$/i.test(l.params.get("RANGE") ?? "")) leftOff += 1;
        const of = start ? asSaid(found, start) : found, key = momentOf(of), was = moved.get(key);
        if (!was || version(e) >= version(was.e)) moved.set(key, { e, of });
      }
    }
    const taken = new Map([...moved].map(([key, m]) => [key, dateAlone(m.of)]));
    for (const e of whole) {
      const at = one(first(e, "DTSTART"));
      if (!at) { leftOff += 1; continue; }
      const rules = e.lines.filter((l) => l.name === "RRULE"), rule = rules[0] ? cleanRule(rules[0].value) : null;
      leftOff += rules.length - (rule ? 1 : 0);
      const datesOf = (name: string) => e.lines.filter((l) => l.name === name).flatMap((l) => { const r = whensOf(l, zoneOf, clubZone); leftOff += r.bad; return r.whens.map((w) => dateAlone(asSaid(w, at))); });
      const left = datesOf("EXDATE"), extra = datesOf("RDATE");
      write(e, at, idOf(e), null, { rule, moved: null, left: e === series ? [...left, ...taken.values()] : left, extra });
    }
    for (const [key, m] of moved) {
      const at = one(first(m.e, "DTSTART"));
      if (!at) { leftOff += 1; continue; }
      write(m.e, at, idOf(series), series ?? null, { rule: null, moved: taken.get(key)!, left: [], extra: [] });
    }
  }
  return { text: ["BEGIN:VCALENDAR", ...out, "END:VCALENDAR"].join("\r\n"), plans, leftOff };
}

// ---- Words ----

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

const TAG = /<\/?[a-z!][^<>]*>/i, TAGS = /<\/?[a-z!][^<>]*>/gi;

/** A stranger's words as plain text: tags taken out, entities read once, control characters and direction marks removed. */
function plain(value: unknown, max: number, lines: boolean): string {
  let s = typeof value === "string" ? value : typeof value === "number" || typeof value === "boolean" ? String(value) : "";
  s = s.replace(/<(script|style)\b[^<]*(?:<(?!\/\1)[^<]*)*<\/\1[^<>]*>/gi, " ").replace(/<(?:br|\/p|\/div|\/li)\b[^<>]*>/gi, "\n");
  // Again while taking one out makes another ("<scr<b>ipt>"); one still at it after ten goes loses its brackets.
  for (let i = 0; TAG.test(s); i += 1) s = i < 10 ? s.replace(TAGS, "") : s.replace(/</g, "");
  s = s
    .replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]{2,4}));/gi, (all, dec?: string, hex?: string, name?: string) => {
      if (name) return ENTITIES[name.toLowerCase()] ?? all;
      const n = dec ? Number(dec) : parseInt(hex!, 16);
      return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : "";
    })
    .toWellFormed().replace(/\r\n?/g, "\n")
    .replace(/[^\P{Cf}\u200c\u200d]|[\u2028\u2029]/gu, "").replace(/[^\P{Cc}\n\t]/gu, "").replace(/\t/g, " ");
  s = lines ? s.replace(/ +/g, " ").replace(/ ?\n ?/g, "\n").replace(/\n{3,}/g, "\n\n").trim() : s.replace(/\s+/g, " ").trim();
  const letters = [...s];
  return letters.length <= max ? s : letters.slice(0, max).join("").trimEnd();
}

// ---- The events ----

const two = (n: number) => String(n).padStart(2, "0");
const isTime = (d: unknown): d is Date => d instanceof Date && !Number.isNaN(d.getTime());
/** An all-day date's own day: node-ical keeps it as this process's midnight, whatever zone that is. */
const ownDay = (d: Date, back = 0) => { const x = new Date(d.getFullYear(), d.getMonth(), d.getDate() - back, 12); return `${String(x.getFullYear()).padStart(4, "0")}-${two(x.getMonth() + 1)}-${two(x.getDate())}`; };

type Found = { at: number; id: string; repeat: string; start: Date; end: Date; allDay: boolean; event: VEvent };

function read(ical: Ical, ask: ParseAsk): { rows: OutsideRow[]; leftOff: number } {
  const { text, plans, leftOff: skipped } = trimmed(ical, componentsOf(ask.text), ask.zone, Number(ask.from.slice(0, 4)));
  let leftOff = skipped, found: Found[] = [];
  const soonest = () => { found.sort((a, b) => a.at - b.at); leftOff += Math.max(0, found.length - MAX_DATES); found = found.slice(0, MAX_DATES); };
  const from = new Date(ask.fromAt), to = new Date(ask.toAt);
  const day = (d: string) => { const [y, m, n] = d.split("-").map(Number) as [number, number, number]; return new Date(y, m - 1, n); };
  const events = ical.sync.parseICS(text) as Record<string, CalendarComponent | undefined>;
  const eventOf = (name: string) => { const c = events[name]; return c?.type === "VEVENT" && isTime(c.start) ? c : null; };
  const isDay = (e: VEvent) => e.datetype === "date" || (e.start as { dateOnly?: boolean }).dateOnly === true;
  /** A date of a series, by when it was first to be: its day, or its instant. */
  const nameOf = (d: Date, allDay: boolean) => (allDay ? ownDay(d) : d.toISOString());
  for (const plan of plans) {
    const e = eventOf(plan.name);
    if (!e) { leftOff += 1; continue; }
    if (plan.rule && !e.rrule) leftOff += 1;
    const allDay = isDay(e), range = { from: allDay ? day(ask.from) : from, to: allDay ? day(ask.to) : to };
    const datesOf = (names: string[]) => names.flatMap((n) => eventOf(n) ?? []);
    const left = new Set(datesOf(plan.left).map((d) => nameOf(d.start, isDay(d)))), moved = plan.moved ? datesOf([plan.moved])[0] : undefined;
    const dates = new Map<string, { start: Date; end: Date }>();
    const add = (start: Date, end: Date) => {
      if (!isTime(start) || !isTime(end)) { leftOff += 1; return; }
      const repeat = moved ? nameOf(moved.start, isDay(moved)) : plan.repeats ? nameOf(start, allDay) : "";
      // node-ical counts a whole day that ended as the first day kept began as still under way: it takes no place here.
      if (!left.has(repeat || nameOf(start, allDay)) && !(allDay && start < range.from && end <= range.from)) dates.set(repeat, { start, end });
    };
    for (const i of ical.expandRecurringEvent(e, { ...range, expandOngoing: true, maxIterations: MAX_PERIODS })) add(i.start, i.end);
    const length = isTime(e.end) ? Math.max(0, e.end.getTime() - e.start.getTime()) : allDay ? DAY_MS : 0;
    for (const { start } of datesOf(plan.extra)) {
      // Whole days are counted as days, so a change of the clocks among them loses none.
      const end = allDay ? new Date(start.getFullYear(), start.getMonth(), start.getDate() + Math.round(length / DAY_MS)) : new Date(start.getTime() + length);
      if (start <= range.to && end >= range.from) add(start, end);
    }
    const kept = [...dates].sort(([, a], [, b]) => a.start.getTime() - b.start.getTime());
    leftOff += Math.max(0, kept.length - MAX_DATES_OF_ONE);
    for (const [repeat, { start, end }] of kept.slice(0, MAX_DATES_OF_ONE)) found.push({ at: start.getTime(), id: plan.id, repeat, start, end, allDay, event: e });
    if (found.length > MAX_DATES * 10) soonest();
  }
  soonest();

  const clock = new Intl.DateTimeFormat("en-US", { timeZone: ask.zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
  const onClock = (d: Date) => { const p = Object.fromEntries(clock.formatToParts(d).map((x) => [x.type, x.value])); return { on: `${p.year!.padStart(4, "0")}-${p.month}-${p.day}`, at: `${p.hour}:${p.minute}` }; };
  const rows = new Map<string, OutsideRow>();
  // An event's words are cleaned once, not once for each of its dates.
  const cleaned = new Map<VEvent, Pick<OutsideRow, "title" | "place" | "details">>();
  const wordsOf = (e: VEvent) => {
    let w = cleaned.get(e);
    if (!w) cleaned.set(e, w = { title: plain(e.summary, TITLE_MAX, false), place: plain(e.location, PLACE_MAX, false), details: plain(e.description, DETAILS_MAX, true) });
    return w;
  };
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
    rows.set(key, { key, ...wordsOf(f.event), ...when, cancelled: String(f.event.status ?? "").trim().toUpperCase() === "CANCELLED" });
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
