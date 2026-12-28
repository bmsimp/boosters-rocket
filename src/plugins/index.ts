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
import { DUES_SERVICE_KEY } from "@/lib/dues/rules";
import { STORE_WHERE_KEY } from "@/lib/store/rules";
import { LAST_ACCOUNTING_KEY, PLUGINS_ON_KEY, type AccountingOffer, type BooksNouns, type ConnectHolds, type IntegrationOffer, type Plugin, type PluginCalendarItem, type PluginMenuEntry, type RecordLinks, type RecordSends, type SigningOffer, type Slots } from "./types";
import { documenso } from "./documenso/plugin";
import { outsideCalendars } from "./outside-calendars/plugin";
import { quickbooks } from "./quickbooks/plugin";
import { square } from "./square/plugin";
import { stripe } from "./stripe/plugin";

/** Every plugin in this release, one line each. */
export const INSTALLED: readonly Plugin[] = [quickbooks, square, stripe, documenso, outsideCalendars];

export { PLUGINS_ON_KEY };

const stored = z.array(z.string().max(64)).max(32);

/**
 * `hold`, in a transaction: the setting's row is read `FOR SHARE`, so a turn-off (src/lib/settings/turn-off.ts, which
 * locks it `FOR UPDATE`) waits for this transaction, and this one, begun after, reads what the turn-off left. A save that
 * queues a send to the books holds it (src/lib/families/events.ts and guardian-events.ts), so nothing is queued for
 * books turned off under it.
 */
type Hold = { hold?: boolean };

/**
 * The kinds of which only one plugin is on at a time: one accounting system and one signing service. Two of kind "store"
 * may be on, one for the club's store and one for its dues: storeProvider() and duesProvider() say which is which.
 */
const ONE_AT_A_TIME = new Set<Plugin["kind"]>(["accounting", "signing"]);

/**
 * The plugins that are on, as stored in `plugins.on`, in the list's order: keys of plugins not installed are passed
 * over, and of kind "accounting" or "signing" only the first counts (one of each is on at a time). Nothing stored, or a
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

/** The plugin of kind "store" that is on and that the setting `key` names in its field `field`, or null. */
async function chosenStorePlugin(key: string, field: "where" | "service", tx?: Tx): Promise<Plugin | null> {
  const [row] = await (tx ?? db).select({ value: setting.value }).from(setting).where(eq(setting.key, key));
  const chosen = (row?.value as Partial<Record<typeof field, unknown>> | null | undefined)?.[field];
  return typeof chosen === "string" ? (await pluginsOn(tx)).find((p) => p.kind === "store" && p.key === chosen) ?? null : null;
}

/**
 * The store plugin the club's store is in (the store spec, section 4: Square, Stripe), or null: no store, or the
 * portal's own, which no plugin holds. By `store.where` alone: another plugin of kind "store" may be on for dues.
 */
export const storeProvider = (tx?: Tx): Promise<Plugin | null> => chosenStorePlugin(STORE_WHERE_KEY, "where", tx);

/**
 * The payment service families pay their dues on (docs/superpowers/specs/2026-12-21-online-dues-payment-design.md,
 * section 4), or null: by `dues.service` alone, while that plugin is on and fills both dues slots. Whether dues can be
 * paid now is src/lib/dues/service.ts's to say.
 */
export async function duesProvider(tx?: Tx): Promise<Plugin | null> {
  const p = await chosenStorePlugin(DUES_SERVICE_KEY, "service", tx);
  return p?.slots["dues.checkout"] && p.slots["dues.payments"] ? p : null;
}

/** The installed payment services families could pay their dues on, on or not: each fills both dues slots. */
export const duesPlugins = (): Plugin[] => INSTALLED.filter((p) => p.kind === "store" && p.slots["dues.checkout"] && p.slots["dues.payments"]);

/**
 * The signing service that is on (the signing spec, section 5: Documenso), connected or not, or null: every form is
 * then signed in the portal. `hold` keeps it on until the transaction ends (a document being recorded and a turn-off
 * at the same moment are taken in turn). src/lib/forms/service.ts is how the forms code asks for one that is ready.
 */
export async function signingProvider(tx?: Tx, o: Hold = {}): Promise<Plugin | null> {
  return (await pluginsOn(tx, o)).find((p) => p.kind === "signing") ?? null;
}

/** The installed signing services, on or not, with how Integrations draws each. */
export const signingPlugins = (): (Plugin & { signing: SigningOffer })[] =>
  INSTALLED.filter((p): p is Plugin & { signing: SigningOffer } => p.kind === "signing" && p.signing !== undefined);

/** The installed plugins of kind "integration", on or not, with how Integrations draws each. Any number are on at a time. */
export const integrationPlugins = (): (Plugin & { integration: IntegrationOffer })[] =>
  INSTALLED.filter((p): p is Plugin & { integration: IntegrationOffer } => p.kind === "integration" && p.integration !== undefined);

/** An installed plugin by its key, on or not (its words and actions read the same either way), or null. */
export const installedPlugin = (key: string): Plugin | null => INSTALLED.find((p) => p.key === key) ?? null;

/**
 * The staff menu's entries of the plugins that are on (the `staff.menu` slot, slice P3), each plugin's in its order. A
 * store plugin's are the store's (Stripe's stock), so one that is on for dues alone adds none.
 */
export async function pluginMenu(tx?: Tx): Promise<PluginMenuEntry[]> {
  const on = (await pluginsOn(tx)).filter((p) => p.slots["staff.menu"]);
  const store = on.some((p) => p.kind === "store") ? await storeProvider(tx) : null;
  return on.flatMap((p) => (p.kind === "store" && p.key !== store?.key ? [] : p.slots["staff.menu"] ?? []));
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
 * Where events from calendars outside the portal come from (the slot `calendar.sources`): each plugin that is on and
 * fills it, by its key. A plugin that is off isn't asked. src/lib/calendar/outside.ts alone reads them.
 */
export async function calendarSources(tx?: Tx): Promise<{ plugin: string; source: Slots["calendar.sources"] }[]> {
  return (await pluginsOn(tx)).flatMap((p) => { const source = p.slots["calendar.sources"]; return source ? [{ plugin: p.key, source }] : []; });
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

/**
 * The accounting plugin the core's records are read through: the one that is on, or, while none is, the last one that
 * was (`plugins.accounting.last`, written as it is turned off, src/lib/settings/turn-off.ts), whose links are kept.
 * With nothing stored it is the first one installed: QuickBooks was the only accounting system before the setting was
 * kept, so a club that turned its books off earlier had them there. One stored that this release doesn't have is none.
 */
async function booksOfRecords(tx?: Tx, o: Hold = {}): Promise<Plugin | null> {
  const on = await accountingOn(tx, o);
  if (on) return on;
  const accounting = INSTALLED.filter((p) => p.kind === "accounting");
  const [row] = await (tx ?? db).select({ value: setting.value }).from(setting).where(eq(setting.key, LAST_ACCOUNTING_KEY));
  return (row ? accounting.find((p) => p.key === row.value) : accounting[0]) ?? null;
}

/** With no books, or books that keep no links: no company, no link and no shape. */
const NO_LINKS: RecordLinks = {
  rosterSource: async () => null, recordsCompany: async () => null, connectedToAnotherCompany: async () => false,
  linksOf: async () => ({ customerOfFamily: new Map(), familyOfCustomer: new Map(), customerOfStudent: new Map(), studentOfCustomer: new Map() }),
  customerOfFamily: async () => null, customerOfStudent: async () => null, familyLinkState: async () => ({ state: "none" }), shape: async () => null,
};

/** The slot `records.links` of the books the records are read through (booksOfRecords()), or null when they fill none. */
export const linksInUse = async (tx?: Tx): Promise<RecordLinks | null> => (await booksOfRecords(tx))?.slots["records.links"] ?? null;

const links = async (tx?: Tx) => (await linksInUse(tx)) ?? NO_LINKS;
const LINKS: RecordLinks = {
  rosterSource: async (tx) => (await links(tx)).rosterSource(tx),
  recordsCompany: async (tx) => (await links(tx)).recordsCompany(tx),
  connectedToAnotherCompany: async (tx) => (await links(tx)).connectedToAnotherCompany(tx),
  linksOf: async (records, tx) => (await links(tx)).linksOf(records, tx),
  customerOfFamily: async (id, tx) => (await links(tx)).customerOfFamily(id, tx),
  customerOfStudent: async (id, tx) => (await links(tx)).customerOfStudent(id, tx),
  familyLinkState: async (id, tx) => (await links(tx)).familyLinkState(id, tx),
  shape: async (tx) => (await links(tx)).shape(tx),
};

/**
 * What the books say of the core's records (the slot `records.links`, slice P7): the accounting plugin's that is on, or
 * while none is, the last one's that was (turning a plugin off keeps its links, section 5). Which one is asked at each
 * call. Books that fill no such slot answer nothing, never another plugin's links.
 */
export const recordLinks = (): RecordLinks => LINKS;

/** With no books, or books that take no changes: nothing could be sent, and a hold is a transaction of its own. */
const NO_SENDS: RecordSends = {
  guardianMaySend: async () => false, whileGuardiansHeld: (_ids, send) => db.transaction((hold) => send(hold)),
  guardianChangeWaiting: async () => false, familyCreateWaiting: async () => null, familySendingFree: async () => true,
  sendGuardianSaved: async (queued) => [...queued], guardianSentWords: async () => [], linkImported: async () => false,
  guardianStandings: async () => new Map(), keptContactsOf: async () => new Map(), familyPagesStand: async () => true,
  contactSaved: async () => ({ sentences: [], compare: [] }),
};

const sends = async (tx?: Tx) => (await booksOfRecords(tx))?.slots["records.sends"] ?? NO_SENDS;
const SENDS: RecordSends = {
  guardianMaySend: async (rows, tx) => (await sends(tx)).guardianMaySend(rows, tx),
  whileGuardiansHeld: async (ids, send) => (await sends()).whileGuardiansHeld(ids, send),
  guardianChangeWaiting: async (tx, ids) => (await sends(tx)).guardianChangeWaiting(tx, ids),
  familyCreateWaiting: async (tx, id) => (await sends(tx)).familyCreateWaiting(tx, id),
  familySendingFree: async (tx, id) => (await sends(tx)).familySendingFree(tx, id),
  sendGuardianSaved: async (queued, op, o) => (await sends(o.hold)).sendGuardianSaved(queued, op, o),
  guardianSentWords: async (sent, op, who) => (await sends()).guardianSentWords(sent, op, who),
  linkImported: async (tx, l, o) => (await sends(tx)).linkImported(tx, l, o),
  guardianStandings: async (rows) => (await sends()).guardianStandings(rows),
  keptContactsOf: async (ids) => (await sends()).keptContactsOf(ids),
  familyPagesStand: async () => (await sends()).familyPagesStand(),
  contactSaved: async (of, ids, op, whose, o) => (await sends()).contactSaved(of, ids, op, whose, o),
};

/**
 * The books' side of a saved guardian and of a person's details (the slot `records.sends`, slice P7), from the same
 * plugin as recordLinks(): the one that is on, or the last one that was. Books that only read answer that nothing is sent.
 */
export const recordSends = (): RecordSends => SENDS;

/**
 * How the screens name the books the core's records are read through: the accounting plugin's that is on, or the last
 * one's that was.
 */
export async function booksNouns(tx?: Tx): Promise<BooksNouns> {
  return (await booksOfRecords(tx))?.nouns ?? { books: "your books", customer: "customer", customers: "customers" };
}

/**
 * The nouns of the books that are on when the portal sends a saved person on to them (they fill `records.sends`), or
 * null: with none on, or books it only reads, no screen speaks of sending.
 */
export async function booksWrittenTo(tx?: Tx): Promise<BooksNouns | null> {
  const on = await accountingOn(tx);
  return on?.slots["records.sends"] ? on.nouns ?? null : null;
}

/**
 * Whether staff keep families and students by hand (src/lib/families/by-hand.ts): with no accounting plugin on, and with
 * one that doesn't say how a family is added, which only reads its books. A plugin says how one is added and how one is
 * changed, or neither (tests/unit/plugin-manifest.test.ts), so the first slot answers for both.
 */
export async function familiesByHand(tx?: Tx): Promise<boolean> {
  const on = await accountingOn(tx);
  return !on || !on.slots["families.howToAdd"];
}

/**
 * The plugin that is on and names the page at `path` in its manifest, or null: a page accounting plugins share
 * (Payments, Balances, Accounting links) is there only while one that is on names it.
 */
export async function pluginOfPage(path: string, tx?: Tx): Promise<Plugin | null> {
  return (await pluginsOn(tx)).find((p) => p.pages.some((x) => x.path === path)) ?? null;
}

/** The installed accounting plugins, on or not, with how the screens that offer them draw each (setup, Integrations). */
export const accountingPlugins = (): (Plugin & { offer: AccountingOffer })[] =>
  INSTALLED.filter((p): p is Plugin & { offer: AccountingOffer } => p.kind === "accounting" && p.offer !== undefined);

/**
 * What the installed plugins hold through Boosters Rocket Connect (the slot `connect.holds`), on or not: a plugin turned
 * off may still hold tokens the relay knows by this portal's registration.
 */
export const connectHolders = (): (ConnectHolds & { key: string })[] => INSTALLED.flatMap((p) => { const h = p.slots["connect.holds"]; return h ? [{ ...h, key: p.key }] : []; });
