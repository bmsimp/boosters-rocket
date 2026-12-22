import type { HomeLine, PluginMenuEntry } from "@/plugins/types";
import { isHealthReader } from "@/lib/student-health/readers";
import { sheetsToDestroy } from "@/lib/student-health/sheets";
import { sheetsWaiting } from "@/lib/student-health/sheets-waiting";
import { healthOn } from "@/lib/student-health/state";

const HREF = "/staff/student-health";

/** A named reader's menu entry, and nobody else's: while health details are on, or a printed sheet still waits. */
export async function healthMenu(staffUserId: string): Promise<PluginMenuEntry[]> {
  if (!(await isHealthReader(staffUserId)) || !((await healthOn()) || (await sheetsWaiting()))) return [];
  return [{ group: "Families", href: HREF, label: "Students' health details", about: "What families want a chaperone to know, and trip sheets to print.", needs: [], after: "/staff/parents" }];
}

/** The line on a reader's staff home from the day after a trip until its sheets are marked destroyed. A count only. */
export async function healthHomeLines(staffUserId: string): Promise<HomeLine[]> {
  if (!(await isHealthReader(staffUserId))) return [];
  const n = await sheetsToDestroy();
  return n === 0 ? [] : [{ key: "health-sheets", words: `${n} trip ${n === 1 ? "sheet" : "sheets"} to destroy`, detail: n === 1 ? "Its trip is over." : "Their trips are over.", href: HREF, link: n === 1 ? "See the sheet" : "See the sheets" }];
}
