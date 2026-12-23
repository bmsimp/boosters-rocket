// Events from calendars outside the portal (docs/superpowers/specs/2026-12-21-outside-calendars-design.md, sections 2 and
// 3), through the slot `calendar.sources` of the plugins that are on. Only the parent's Calendar and an outside event's
// page read this (tests/unit/outside-calendars-shown.test.ts): it is no part of myCalendar(), which Home's Coming up and
// the family's private calendar link read too, and these events belong in neither. The family is used here alone, to
// show nothing while its record isn't active: a plugin is never told who is asking. Parent code.
import "server-only";
import type { AppFamilyId } from "@/lib/families/ids";
import { activeFamilyOf } from "@/lib/families/session-family";
import { clubToday } from "@/lib/settings/club";
import { calendarSources } from "@/plugins/index";
import type { OutsideEvent } from "@/plugins/types";

/** Said in place of the events that couldn't be read. */
export const CANT_SHOW = "Other calendars can't be shown right now.";

/** A plugin's failure in the server's log: which plugin and what kind of error, never its message, which could quote an event. */
function logFailure(plugin: string, err: unknown): void {
  const cause = err instanceof Error ? (err.cause as { code?: unknown } | undefined)?.code ?? (err as { code?: unknown }).code : undefined;
  console.error(`[calendar] Other calendars (${plugin}) couldn't be read: ${err instanceof Error ? err.name : "unknown error"}${typeof cause === "string" && /^\w{1,30}$/.test(cause) ? `, ${cause}` : ""}`);
}

/** As a club event's: a cancelled one stays, marked so, until its last day has passed. */
const stillThere = (e: OutsideEvent, today: string) => !e.cancelled || e.endsOn >= today;
/** A title with nothing to see in it (none, or invisible characters alone) reads "No title". */
const named = (e: OutsideEvent): OutsideEvent => ({ ...e, title: /[^\p{C}\p{Z}]/u.test(e.title) ? e.title : "No title" });

/**
 * The outside events that touch the days from `from` to `to`, the same for every family. `failed` when any source
 * couldn't be read: the rest are still given, and the page says some are missing.
 */
export async function outsideEvents(familyId: AppFamilyId, from: string, to: string): Promise<{ events: OutsideEvent[]; failed: boolean }> {
  if ((await activeFamilyOf(familyId)) === null) return { events: [], failed: false };
  const [today, sources] = await Promise.all([clubToday(), calendarSources()]);
  let failed = false;
  const lists = await Promise.all(sources.map(async ({ plugin, source }) => {
    try { return await source.items({ from, to }); } catch (err) { logFailure(plugin, err); failed = true; return []; }
  }));
  return { events: lists.flat().filter((e) => e.startsOn <= to && e.endsOn >= from && stillThere(e, today)).map(named), failed };
}

/** One outside event by its key: "failed" when no source knew it and one couldn't be read, so it may well be there. */
export async function outsideEvent(familyId: AppFamilyId, key: string): Promise<OutsideEvent | "failed" | null> {
  if ((await activeFamilyOf(familyId)) === null) return null;
  const [today, sources] = await Promise.all([clubToday(), calendarSources()]);
  let failed = false;
  for (const { plugin, source } of sources) {
    try {
      const e = await source.one(key);
      if (e) return stillThere(e, today) ? named(e) : null;
    } catch (err) { logFailure(plugin, err); failed = true; }
  }
  return failed ? "failed" : null;
}
