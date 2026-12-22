// The installed plugins, and which of them the club has on (docs/superpowers/specs/2026-11-28-accounting-plugin-design.md,
// section 3, "How the core finds plugins"). Compiled in, one line each: nothing is loaded at run time. With ./types.ts,
// the only file under src/plugins/ the core may import (tests/unit/plugin-boundary.test.ts).
import "server-only";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db, type Tx } from "@/lib/db/client";
import { setting } from "@/lib/db/schema";
import type { AppFamilyId } from "@/lib/families/ids";
import type { Permission } from "@/lib/permissions/registry";
import { PLUGINS_ON_KEY, type ConnectHolds, type Plugin, type PluginCalendarItem, type PluginMenuEntry, type RecordLinks, type RecordSends } from "./types";
import { outsideCalendars } from "./outside-calendars/plugin";
import { quickbooks } from "./quickbooks/plugin";
import { square } from "./square/plugin";
import { stripe } from "./stripe/plugin";

/** Every plugin in this release, one line each. */
export const INSTALLED: readonly Plugin[] = [quickbooks, square, stripe, outsideCalendars];

export { PLUGINS_ON_KEY };

const stored = z.array(z.string().max(64)).max(32);

/**
 * `hold`, in a transaction: the setting's row is read `FOR SHARE`, so a turn-off (src/lib/settings/turn-off.ts, which
 * locks it `FOR UPDATE`) waits for this transaction, and this one, begun after, reads what the turn-off left. A save that
 * queues a send to the books holds it (src/lib/families/events.ts and guardian-events.ts), so nothing is queued for
 * books turned off under it.
 */
type Hold = { hold?: boolean };

/** The kinds of which only one plugin is on at a time: one accounting system, and one place the club's store is. */
const ONE_AT_A_TIME = new Set<Plugin["kind"]>(["accounting", "store"]);

/**
 * The plugins that are on, as stored in `plugins.on`, in the list's order: keys of plugins not installed are passed
 * over, and of kind "accounting" or "store" only the first counts (one accounting system is on at a time, and one store). Nothing stored, or a
 * value that isn't a list, is none on: a new installation starts with none (section 6).
 */
export async function pluginsOn(tx?: Tx, o: Hold = {}): Promise<Plugin[]> {
  const read = (tx ?? db).select({ value: setting.value }).from(setting).where(eq(setting.key, PLUGINS_ON_KEY));
  const [row] = tx && o.hold ? await read.for("share") : await read;
  const keys = stored.safeParse(row?.value);
  if (!keys.success) return [];
  const on: Plugin[] = [];
  for (const key of keys.data) {
    const p = INSTALLED.find((x) => x.key === key);
    if (!p || on.includes(p) || (ONE_AT_A_TIME.has(p.kind) && on.some((x) => x.kind === p.kind))) continue;
    on.push(p);
  }
  return on;
}

/** Whether the installed plugin `key` is on. */
export async function pluginOn(key: string, tx?: Tx): Promise<boolean> {
  return (await pluginsOn(tx)).some((p) => p.key === key);
}

/** The accounting plugin that is on, or null when the club keeps no books in the portal. */
export async function accountingOn(tx?: Tx, o: Hold = {}): Promise<Plugin | null> {
  return (await pluginsOn(tx, o)).find((p) => p.kind === "accounting") ?? null;
}

/**
 * The store plugin that is on (the store spec, section 4: Square, Stripe), or null: no store, or the portal's own,
 * which no plugin holds (src/lib/store/where.ts decides which the club chose).
 */
export async function storeProvider(tx?: Tx): Promise<Plugin | null> {
  return (await pluginsOn(tx)).find((p) => p.kind === "store") ?? null;
}

/** An installed plugin by its key, on or not (its words and actions read the same either way), or null. */
export const installedPlugin = (key: string): Plugin | null => INSTALLED.find((p) => p.key === key) ?? null;

/** The staff menu's entries of the plugins that are on (the `staff.menu` slot, slice P3), each plugin's in its order. */
export async function pluginMenu(tx?: Tx): Promise<PluginMenuEntry[]> {
  return (await pluginsOn(tx)).flatMap((p) => p.slots["staff.menu"] ?? []);
}

/**
 * The dates the plugins that are on add to one family's calendar (the slot `calendar.items`, the calendar spec's slice
 * C6), each plugin's in its order, for the days from `from` to `to`, each key led by its plugin's ("quickbooks-…"), so
 * no two plugins' items share one. A plugin that is off adds nothing, and is not asked. One that fails fails the read,
 * as any part of the calendar does: a calendar quietly missing a due date reads as nothing due.
 */
export async function pluginCalendarItems(ask: { familyId: AppFamilyId; from: string; to: string }, tx?: Tx): Promise<PluginCalendarItem[]> {
  const fills = (await pluginsOn(tx)).flatMap((p) => { const items = p.slots["calendar.items"]; return items ? [{ key: p.key, items }] : []; });
  return (await Promise.all(fills.map(async (f) => (await f.items(ask)).map((i) => ({ ...i, key: `${f.key}-${i.key}` }))))).flat();
}

/**
 * The Settings items of the plugins installed but off (slice P3): Settings leaves them out, in the rail, Find a setting,
 * the Overview and the Integrations page, as their pages answer Not found. A store plugin whose item is Store settings
 * (Stripe's), the core's page where the club chooses its store and so turns that plugin on, never leaves it out,
 * and one with no page yet (`settings` null) has none to leave out.
 */
export async function settingsOff(tx?: Tx): Promise<string[]> {
  const on = await pluginsOn(tx);
  return INSTALLED.flatMap((p) => (on.includes(p) || p.settings === null || p.settings === "store" ? [] : [p.settings]));
}

/**
 * The permissions the roles checklist leaves out now: those an installed plugin brings of its own (`own`) while it is
 * off, unless a plugin that is on brings it too. A core permission a plugin uses is never among them. A role keeps any
 * of them it holds: the checklist's save adds them back (src/app/staff/(app)/settings/roles/actions.ts).
 */
export async function permissionsHiddenWhileOff(tx?: Tx): Promise<Set<Permission>> {
  const on = await pluginsOn(tx);
  const ownOf = (ps: readonly Plugin[]) => ps.flatMap((p) => p.permissions.filter((x) => x.own).map((x) => x.name));
  const kept = new Set(ownOf(on));
  return new Set(ownOf(INSTALLED.filter((p) => !on.includes(p))).filter((n) => !kept.has(n)));
}

/** With no books installed: no company, no link and no shape. */
const NO_LINKS: RecordLinks = {
  rosterSource: async () => null, recordsCompany: async () => null, connectedToAnotherCompany: async () => false,
  linksOf: async () => ({ customerOfFamily: new Map(), familyOfCustomer: new Map(), customerOfStudent: new Map(), studentOfCustomer: new Map() }),
  customerOfFamily: async () => null, customerOfStudent: async () => null, familyLinkState: async () => ({ state: "none" }), shape: async () => null,
};

/**
 * What the books say of the core's records (the slot `records.links`, slice P7): the installed plugin's that fills it,
 * whether it is on or not, as the core read them before the move (turning a plugin off keeps its links, section 5).
 */
export const recordLinks = (): RecordLinks => INSTALLED.find((p) => p.slots["records.links"])?.slots["records.links"] ?? NO_LINKS;

/** With no books installed: nothing could be sent, and a hold is a transaction of its own. */
const NO_SENDS: RecordSends = {
  guardianMaySend: async () => false, whileGuardiansHeld: (_ids, send) => db.transaction((hold) => send(hold)),
  guardianChangeWaiting: async () => false, familyCreateWaiting: async () => null, familySendingFree: async () => true,
  sendGuardianSaved: async (queued) => [...queued], guardianSentWords: async () => [], linkImported: async () => false,
  guardianStandings: async () => new Map(), keptContactsOf: async () => new Map(), familyPagesStand: async () => true,
  contactSaved: async () => ({ sentences: [], compare: [] }),
};

/**
 * The books' side of a saved guardian and of a person's details (the slot `records.sends`, slice P7): the installed
 * plugin's that fills it, whether it is on or not, as before the move.
 */
export const recordSends = (): RecordSends => INSTALLED.find((p) => p.slots["records.sends"])?.slots["records.sends"] ?? NO_SENDS;

/**
 * What the installed plugins hold through Boosters Rocket Connect (the slot `connect.holds`), on or not: a plugin turned
 * off may still hold tokens the relay knows by this portal's registration.
 */
export const connectHolders = (): (ConnectHolds & { key: string })[] => INSTALLED.flatMap((p) => { const h = p.slots["connect.holds"]; return h ? [{ ...h, key: p.key }] : []; });
