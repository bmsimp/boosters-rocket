import { cache } from "react";
import { getClubSettings } from "@/lib/settings/club";
import { clubSaved } from "@/lib/setup/club-step";
import { listRoles, listStaff } from "@/lib/staff/roles";
import { accountsOn } from "@/lib/parents/accounts-on";
import { readStoredSettings } from "@/lib/parents/settings";
import { parentProviderSummaries, providerSummaries, type ParentProviderKey, type ProviderSummary } from "@/lib/auth/providers";
import { mailAttention, mailSummary } from "@/lib/mail/settings";
import { accountingPlugins, installedPlugin, integrationPlugins, pluginOn, signingPlugins, signingProvider } from "@/plugins";
import type { PluginLogo } from "@/plugins/types";
import { healthReport } from "@/lib/health/report";
import { messagesEmailAllowed } from "@/lib/settings/messages";
import { calendarFeedsAllowed } from "@/lib/settings/calendar";
import { readerChoices } from "@/lib/student-health/readers";
import { healthOn } from "@/lib/student-health/state";
import { partsInUse } from "@/lib/settings/parts";
import { creditSetting } from "@/lib/fundraising/setting";
import { serviceUse, type ServiceUse } from "@/lib/dues/service-use";
import { storeWhere } from "@/lib/store/where";
import { emailStandings } from "@/lib/mail/template-store";
import { newestAuditAt } from "@/lib/audit/query";
import { agentBeat, answering } from "@/lib/backups/status";
import { lastBackup } from "@/lib/health/backup";
import { BACKUP_OLD_MS } from "@/lib/health/report";
import { portalSigninOn } from "@/lib/staff/signin/state";
import { credentialStanding } from "@/lib/auth/secret-expiry";
import type { PageKey, SettingsItem } from "./sections";
import { registrationView } from "@/lib/connect/registration";
import { registrationShown } from "@/lib/registration/link-settings";

/**
 * Each Settings item's one-line status (the rail's, the Overview's), and the Integrations page's rows, read from what
 * each page already reads. The words carry the state; the dot beside them only repeats it: `done` (green, working or
 * set), `due` (amber, needs attention), `neutral` (gray, off or not set up, which may be by choice). Nothing here is a
 * secret, a family's data or QuickBooks text, so a client component may be given it. Each read is cached for the one
 * request: the layout's rail and the page under it ask for the same.
 */
export type StatusTone = "done" | "due" | "neutral";
export type Status = { tone: StatusTone; words: string };

const n = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** "4 min ago", from a time on the server: the rail is drawn on each request. */
export function ago(at: Date, now = new Date()): string {
  const min = Math.max(0, Math.round((now.getTime() - at.getTime()) / 60_000));
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  const h = Math.round(min / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  return `${n(d, "day", "days")} ago`;
}

/** The rows of the Integrations page, by the systems they are for. */
export type IntegrationRowKey = "documenso" | "mail-graph" | "mail-smtp" | "staff-microsoft" | "staff-google" | "staff-portal" | "parent-google" | "parent-microsoft" | "square" | "outside-calendars" | "connect";
type RowOf<K> = K & {
  item: string; name: string; does: string; status: Status;
  /** A second label beside the name ("Sandbox"), or null. */
  badge: string | null;
  /** Where the row leads: its page, and for staff sign-in the provider's card on it. */
  href: string;
  /** For a credential with a date ("Certificate expires"), the date itself, which the page draws as a CalendarDate. */
  expires: { what: string; iso: string } | null;
};
/** A row, by the system it is for: the core's own mark by its key, or an accounting plugin's, which brings its mark. */
export type IntegrationRow = RowOf<{ key: IntegrationRowKey; logo?: undefined }> | RowOf<{ key: string; logo: PluginLogo }>;

/** The Health page's lines, read once a request: the rail counts them, and the Health and integration pages show them. */
export const healthLines = cache(() => healthReport());

/**
 * An accounting system's row, in its plugin's own words and mark (`offer`). Its status is its plugin's (slot `settings.status`, slice P7). It takes in its Health line too (a change stuck
 * on its way there, a check that failed), so the row, the page's badge, the rail and the Overview never say "Connected"
 * while the page itself says it needs attention.
 */
export const accountingRow = cache(async (key: string): Promise<IntegrationRow> => {
  const p = accountingPlugins().find((x) => x.key === key)!;
  const status = p.slots["settings.status"];
  const { status: s, badge } = status ? await status(await healthLines()) : { status: { tone: "neutral" as const, words: "Not set up" }, badge: null };
  return { key: p.key, logo: p.offer.logo, item: p.settings ?? p.key, name: p.name, does: p.offer.does, status: s, href: p.offer.href, expires: null, badge };
});

/** The signing service's row, while it is on: its plugin's words (`signing`), its status its plugin's (slot `settings.status`). */
export const signingRow = cache(async (): Promise<IntegrationRow | null> => {
  const on = await signingProvider(), p = signingPlugins().find((x) => x.key === on?.key);
  if (!p) return null;
  const status = p.slots["settings.status"];
  const { status: s, badge } = status ? await status(await healthLines()) : { status: { tone: "neutral" as const, words: "Not set up" }, badge: null };
  return { key: p.key as "documenso", item: p.settings ?? p.key, name: p.name, does: p.signing.does, status: s, href: p.signing.href, badge, expires: null };
});

export const mailRows = cache(async (): Promise<IntegrationRow[]> => {
  const [m, attention] = await Promise.all([mailSummary(), mailAttention()]);
  const chosen = m.config?.method ?? null;
  const status = (method: "graph" | "smtp"): Status => chosen === null ? { tone: "neutral", words: "Not set up" }
    : chosen !== method ? { tone: "neutral", words: "Not in use" }
    : attention?.kind === "failing" ? { tone: "due", words: "Last email failed" }
    : attention?.kind === "not_tested" ? { tone: "due", words: "Not tested" }
    : { tone: "done", words: "Working" };
  const c = m.config;
  return [
    { key: "mail-graph", item: "mail", name: "Microsoft 365", status: status("graph"), href: "/staff/settings/mail", badge: null, expires: null,
      does: c?.method === "graph" ? `Sends as ${c.mailbox}.` : "Sends from a Microsoft 365 mailbox the club owns." },
    { key: "mail-smtp", item: "mail", name: "SMTP", status: status("smtp"), href: "/staff/settings/mail", badge: null, expires: null,
      does: c?.method === "smtp" ? `Sends through ${c.host}, from ${c.from}.` : "Sends through any mail server that takes a user name and password." },
  ];
});

/**
 * Staff sign-in's rows: Microsoft, Google and, while it is on, portal sign-in. While none of them works nobody can sign in as staff, so every row that isn't working
 * needs attention, "Not set up" included: one tone for that state wherever it is shown.
 */
export const signInRows = cache(async (): Promise<IntegrationRow[]> => {
  const [saved, portal] = await Promise.all([providerSummaries(), portalSigninOn()]);
  const now = new Date();
  const works = (s: ProviderSummary | undefined) => s !== undefined && ["working", "expiring"].includes(credentialStanding(s, now));
  const nobody = !portal && !saved.some((s) => works(s));
  const row = (key: "staff-microsoft" | "staff-google", s: ProviderSummary | undefined): IntegrationRow => {
    const cert = key === "staff-microsoft";
    const what = cert ? "Certificate" : "Secret";
    const standing = s ? credentialStanding(s, now) : null;
    const status: Status = !s ? { tone: nobody ? "due" : "neutral", words: "Not set up" }
      : standing === "unreadable" ? { tone: "due", words: "Can't be read" }
      : standing === "expired" ? { tone: "due", words: "Expired" }
      : standing === "expiring" ? { tone: "due", words: `${what} expires soon` }
      : { tone: "done", words: "Working" };
    return {
      key, item: "sign-in", name: cert ? "Microsoft" : "Google", status, badge: null, href: `/staff/settings/sign-in#${key}`,
      does: cert ? "Staff sign in with their Microsoft work or school account, by a certificate." : "Staff sign in with their Google account, by a client secret.",
      expires: s?.expiresAt && (standing === "expiring" || standing === "expired") ? { what: standing === "expired" ? `${what} expired` : `${what} expires`, iso: s.expiresAt.toISOString() } : null,
    };
  };
  return [row("staff-microsoft", saved.find((s) => s.key === "staff-microsoft")), row("staff-google", saved.find((s) => s.key === "staff-google")),
    ...(portal ? [{ key: "staff-portal" as const, item: "sign-in" as const, name: "Portal sign-in", status: { tone: "done" as const, words: "On" }, badge: null,
      href: "/staff/settings/sign-in#staff-portal", does: "Staff sign in with a passkey or a password kept by the portal.", expires: null }] : [])];
});

/**
 * The parents' own Google and Microsoft apps. Neither is needed, so one not set up is gray, and one saved is On or Off as
 * the Admin turned it (accounts-on.ts). A saved value that expires or can't be read needs attention as a staff one does,
 * in its page's words and its row's.
 */
export const parentProviderRow = cache(async (key: ParentProviderKey): Promise<IntegrationRow> => {
  const [saved, accounts] = await Promise.all([parentProviderSummaries(), accountsOn()]);
  const s = saved.find((x) => x.key === key);
  const google = key === "parent-google";
  const on = accounts[google ? "google" : "microsoft"];
  const what = google ? "Secret" : "Certificate";
  const standing = s ? credentialStanding(s) : null;
  const status: Status = standing === null ? { tone: "neutral", words: "Not set up" }
    : standing === "unreadable" ? { tone: "due", words: "Can't be read" }
    : standing === "expired" ? { tone: "due", words: "Expired" }
    : standing === "expiring" ? { tone: "due", words: `${what} expires soon` }
    : on ? { tone: "done", words: "On" } : { tone: "neutral", words: "Off" };
  return {
    key, item: key, name: google ? "Google for parents" : "Microsoft for parents", status, badge: null, href: `/staff/settings/${key}`,
    does: google ? "Parents sign in with their own Google account." : "Parents sign in with their own Microsoft account.",
    expires: s?.expiresAt && (standing === "expiring" || standing === "expired") ? { what: `${what} ${standing === "expired" ? "expired" : "expires"}`, iso: s.expiresAt.toISOString() } : null,
  };
});

/** What a payment service's row says the portal does with it, by what the club uses it for. */
const SERVICE_DOES: Record<ServiceUse, string> = {
  store: "Reads the store's items, sizes and stock; makes a payment page for each order.",
  dues: "Makes a payment page for each family's dues.",
  both: "Reads the store's items, sizes and stock; makes a payment page for each order and for dues.",
};

/**
 * A store plugin's row (the store spec's slice P1: Square), its status its plugin's (slot `settings.status`), as
 * QuickBooks' is. Its Settings item's key is the plugin's key, and its page is its integration page.
 */
export const storeRow = cache(async (key: "square"): Promise<IntegrationRow | null> => {
  const p = installedPlugin(key);
  if (!p) return null;
  const status = p.slots["settings.status"];
  const { status: s, badge } = status ? await status(await healthLines()) : { status: { tone: "neutral" as const, words: "Not set up" }, badge: null };
  return { key, item: key, name: p.name, does: SERVICE_DOES[await serviceUse(key)], status: s, href: `/staff/settings/${key}`, expires: null, badge };
});

/** Outside calendars' row while the plugin is on: its own words (`integration`), its status its plugin's (slot `settings.status`). */
export const calendarsRow = cache(async (): Promise<IntegrationRow | null> => {
  const p = integrationPlugins().find((x) => x.key === "outside-calendars"), status = p?.slots["settings.status"];
  if (!p || !status || !(await pluginOn(p.key))) return null;
  const { status: s, badge } = await status(await healthLines());
  return { key: "outside-calendars", item: "outside-calendars", name: p.name, does: p.integration.does, status: s, href: p.integration.href, expires: null, badge };
});

/**
 * Boosters Rocket Connect's row: the portal's one registration with the relay, the core's. Waiting for the id needs the
 * Admin (an email to answer); not registered may be by choice, as a club with its own apps never needs it.
 */
export const connectRow = cache(async (): Promise<IntegrationRow> => {
  const { stage } = await registrationView();
  const status: Status = stage === "ready" ? { tone: "done", words: "Registered" }
    : stage === "waiting" ? { tone: "due", words: "Waiting for the id" } : { tone: "neutral", words: "Not registered" };
  return { key: "connect", item: "connect", name: "Boosters Rocket Connect", does: "Registers this portal with Boosters Rocket.",
    status, href: "/staff/settings/connect", badge: null, expires: null };
});

/** The rows of the integrations a person may see, in the page's order. */
export async function integrationRows(items: readonly SettingsItem[]): Promise<IntegrationRow[]> {
  const keys = new Set(items.map((i) => i.key));
  const books = accountingPlugins().filter((p) => p.settings !== null && keys.has(p.settings as SettingsItem["key"]));
  const [accounting, doc, mail, signin, pg, pm, sq, cal, brc] = await Promise.all([
    Promise.all(books.map((p) => accountingRow(p.key))), keys.has("forms") ? signingRow() : null,
    keys.has("mail") ? mailRows() : [], keys.has("sign-in") ? signInRows() : [],
    keys.has("parent-google") ? parentProviderRow("parent-google") : null, keys.has("parent-microsoft") ? parentProviderRow("parent-microsoft") : null, keys.has("square") ? storeRow("square") : null,
    keys.has("outside-calendars") ? calendarsRow() : null,
    keys.has("connect") ? connectRow() : null,
  ]);
  return [...accounting, ...(doc ? [doc] : []), ...mail, ...signin, ...(pg ? [pg] : []), ...(pm ? [pm] : []), ...(sq ? [sq] : []), ...(cal ? [cal] : []), ...(brc ? [brc] : [])];
}

/**
 * One status for each system (its rows taken together): a system needs attention when any row does; mail is "set up"
 * by its one method in use; staff sign-in is working when one provider works and none needs attention.
 */
export function systemStatus(rows: IntegrationRow[]): Status {
  if (rows[0]?.item === "sign-in" && !rows.some((r) => r.status.tone === "done")) return { tone: "due", words: "Nobody can sign in" };
  if (rows.some((r) => r.status.tone === "due")) return { tone: "due", words: "Needs attention" };
  if (rows.some((r) => r.status.tone === "done")) return { tone: "done", words: "Working" };
  return { tone: "neutral", words: "Not set up" };
}

/** The systems a person may see, each with its status, for the rail's Integrations line and the Overview. */
export async function systemStatuses(items: readonly SettingsItem[]): Promise<{ item: string; status: Status }[]> {
  // Boosters Rocket Connect not registered isn't something left to set up: a club on its own apps never needs it, so it
  // counts only once it is (or waits for its id), and its row on Integrations says the rest. The same for the parents'
  // Google and Microsoft: a club may want neither. And outside calendars with none shown: there is nothing to connect.
  const optional: readonly string[] = ["connect", "parent-google", "parent-microsoft", "outside-calendars"];
  const rows = (await integrationRows(items)).filter((r) => !(optional.includes(r.item) && r.status.tone === "neutral"));
  const items4 = [...new Set(rows.map((r) => r.item))];
  return items4.map((item) => ({ item, status: systemStatus(rows.filter((r) => r.item === item)) }));
}

const healthCount = cache(async () => (await healthLines()).filter((l) => l.state === "attention").length);

/** Each rail item's status. Only an item the person may see is asked for (the layout reads `railItems()`). */
export const RAIL_STATUS: Record<PageKey, (items: readonly SettingsItem[]) => Promise<Status>> = {
  async club() {
    const [club, saved] = await Promise.all([getClubSettings(), clubSaved()]);
    return !saved ? { tone: "due", words: "Not set yet" } : !club.storedColorValid ? { tone: "due", words: "Color not valid" } : { tone: "done", words: "Set" };
  },
  async messages() {
    return (await messagesEmailAllowed()) ? { tone: "done", words: "Emailing on" } : { tone: "neutral", words: "Emailing off" };
  },
  async store() {
    const w = await storeWhere();
    if (w.kind === "none") return { tone: "neutral", words: "No store" };
    if (w.kind === "portal") return { tone: "done", words: "The portal's own" };
    // A store plugin chosen but not connected yet: families can't pay until it is.
    const connected = (await w.plugin.slots["store.connect"]?.status())?.connected ?? true;
    return connected ? { tone: "done", words: `In ${w.plugin.name}` } : { tone: "due", words: "Not connected" };
  },
  async calendar() {
    return (await calendarFeedsAllowed()) ? { tone: "done", words: "Links on" } : { tone: "neutral", words: "Links off" };
  },
  async "student-health"() {
    if (!(await healthOn())) return { tone: "neutral", words: "Off" };
    return (await readerChoices()).some((p) => p.reader) ? { tone: "done", words: "On" } : { tone: "due", words: "Nobody can read" };
  },
  async fundraising() {
    const way = await creditSetting();
    return way === "off" ? { tone: "neutral", words: "Off" } : { tone: "done", words: way === "equal" ? "Equal shares" : "By family" };
  },
  async parts() {
    // Coming soon and off may be by choice, so none is gray, never amber.
    const p = await partsInUse();
    const used = [...(p.forms ? ["Forms"] : []), ...(p.volunteering ? ["Volunteering"] : []), ...(p.lending ? ["Lending"] : [])];
    return used.length === 0 ? { tone: "neutral", words: "None in use" }
      : { tone: "done", words: used.length === 3 ? "All in use" : used.length === 2 ? "2 of 3 in use" : `${used[0]} in use` };
  },
  async emails() {
    const standings = Object.values(await emailStandings());
    const look = standings.filter((x) => x === "needs_look").length, changed = standings.filter((x) => x === "club").length;
    if (look) return { tone: "due", words: `${look} need${look === 1 ? "s" : ""} a look` };
    return changed ? { tone: "done", words: `${changed} changed` } : { tone: "neutral", words: "Default words" };
  },
  async staff() {
    const people = (await listStaff()).length;
    return { tone: people ? "done" : "neutral", words: n(people, "person", "people") };
  },
  async roles() {
    return { tone: "done", words: n((await listRoles()).length, "role", "roles") };
  },
  async parents() {
    const { settings, level } = await readStoredSettings();
    if (level === null) return { tone: "due", words: "Level unreadable" };
    if (!settings.signin) return { tone: "neutral", words: "Off" };
    return { tone: "done", words: level === "strict" ? "On, Strict" : "On, Standard" };
  },
  async "new-families"() {
    const r = await registrationShown();
    return !r.on ? { tone: "neutral", words: "Off" } : !r.works ? { tone: "due", words: "Not working" } : r.full ? { tone: "due", words: "Full" } : { tone: "done", words: "On" };
  },
  async integrations(items) {
    const systems = await systemStatuses(items);
    const due = systems.filter((s) => s.status.tone === "due").length, off = systems.filter((s) => s.status.tone === "neutral").length;
    if (due) return { tone: "due", words: `${due} need${due === 1 ? "s" : ""} attention` };
    if (off) return { tone: "neutral", words: `${off} not set up` };
    return { tone: "done", words: "All connected" };
  },
  async audit() {
    const at = await newestAuditAt();
    return { tone: "neutral", words: at ? `Last entry ${ago(at)}` : "Nothing yet" };
  },
  async health() {
    const attention = await healthCount();
    return attention ? { tone: "due", words: `${attention} need${attention === 1 ? "s" : ""} attention` } : { tone: "done", words: "All working" };
  },
  async backups() {
    const [beat, last] = await Promise.all([agentBeat(), lastBackup()]);
    if (!answering(beat)) return { tone: "due", words: "Not answering" };
    if (!last || Date.now() - Date.parse(last.at) > BACKUP_OLD_MS) return { tone: "due", words: "Needs attention" };
    return { tone: "done", words: "Backed up" };
  },
  async "design-system"() {
    return { tone: "neutral", words: "Samples only" };
  },
};
