import { can, type Effective } from "@/lib/permissions/effective";
import type { Permission } from "@/lib/permissions/registry";
import type { PluginMenuEntry, StaffMenuGroup } from "@/plugins/types";
import { SETTINGS_ROOT, settingsHome } from "./settings/sections";

/** `section`: the address whose pages all mark this entry current, where it differs from `href` (Settings).
 * `also`: another address whose pages belong to it (Bill families, opened from a payment of a season). */
export type MenuLink = { href: string; label: string; section?: string; also?: string };
/** What the menu offers from the plugins that are on (the `staff.menu` slot, stage 5's slice P3): pluginMenu() in src/plugins. */
export type PluginEntries = readonly PluginMenuEntry[];
export type MenuGroup = { label: string; links: MenuLink[] };
/** An entry of the staff menu: a link of its own, or a group of links behind a button. */
export type MenuEntry = ({ kind: "link" } & MenuLink) | ({ kind: "group" } & MenuGroup);

type Rule = MenuLink & { when: (e: Effective) => boolean };
const holds = (p: Permission) => (e: Effective) => can(e, p);
/** The core's groups and their pages. The Money group holds only pages that come and go: a plugin's (QuickBooks': Balances, Reconciliation), Dues payments (src/lib/dues/menu.ts) and Fundraising (src/lib/fundraising/menu.ts). */
const groups: { label: StaffMenuGroup; links: Rule[] }[] = [
  { label: "Families", links: [
    { href: "/staff/roster", label: "Roster", when: holds("Roster.Read") },
    { href: "/staff/parents", label: "Parents", when: holds("Parents.ReadWrite") },
    { href: "/staff/groups", label: "Groups", when: holds("Roster.Read") },
    { href: "/staff/roster/requests", label: "Requests", when: holds("Roster.Family.ReadWrite") },
    { href: "/staff/messages", label: "Messages", when: holds("Messages.Post.ReadWrite") },
    { href: "/staff/files", label: "Files", when: holds("Files.Club.ReadWrite") },
  ] },
  { label: "Season", links: [
    // Two entries: someone who only ticks names off (Season.Progress.*) can't open the set-up pages.
    { href: "/staff/seasons", label: "Seasons", also: "/staff/bills", when: holds("Season.Steps.Read") },
    { href: "/staff/seasons/progress", label: "Progress", when: holds("Season.Progress.Read") },
    { href: "/staff/forms", label: "Signed forms", when: holds("Forms.Signature.Read") },
    { href: "/staff/calendar", label: "Calendar", when: holds("Calendar.Event.Read") },
    { href: "/staff/volunteer", label: "Volunteering", when: holds("Volunteer.Event.Read") },
    { href: "/staff/volunteer/credit", label: "Volunteer credit", when: holds("Volunteer.Credit.ReadWrite") },
  ] },
  { label: "Money", links: [] },
];

/**
 * A group's pages with the plugins' joined in: each after the entry it names, or at the group's end. An entry that
 * names one joined later in the list (a store plugin's page after the store's own) waits for it, then goes after it.
 */
function withPlugins(label: StaffMenuGroup, core: readonly Rule[], plugin: PluginEntries): Rule[] {
  const out = [...core];
  const put = (p: PluginEntries[number], at: number) => {
    const rule: Rule = { href: p.href, label: p.label, when: (e) => p.needs.every((n) => can(e, n)) };
    if (at < 0) out.push(rule); else out.splice(at + 1, 0, rule);
  };
  const waiting: PluginEntries[number][] = [];
  for (const p of plugin.filter((x) => x.group === label)) {
    const at = p.after === undefined ? -1 : out.findIndex((r) => r.href === p.after);
    if (at < 0 && p.after !== undefined && plugin.some((x) => x.href === p.after)) waiting.push(p); else put(p, at);
  }
  for (const p of waiting) put(p, out.findIndex((r) => r.href === p.after));
  return out;
}

/**
 * The staff menu for one person: Home, the groups that hold an entry for them, and Settings as one entry when they may
 * see any part of it (Staff, Roles, the audit log, Health and the design system are under Settings too). Each entry is
 * there only for someone who may open the page it leads to; a group with none is left out. Settings leads to the
 * Overview, or straight to someone's one item when they may not open the Overview (settingsHome()), and is current on
 * every page under /staff/settings. `plugin`: the entries of the plugins that are on (pluginMenu()); with none, no
 * plugin's page is offered, and the Money group is left out unless the club has Dues payments or Fundraising. Pure, so the layout and the tests read
 * the same menu.
 */
export function staffMenu(e: Effective, plugin: PluginEntries): MenuEntry[] {
  const group = (label: StaffMenuGroup): MenuEntry[] => {
    const g = groups.find((x) => x.label === label)!;
    const links = withPlugins(label, g.links, plugin).filter((l) => l.when(e)).map(({ href, label: l, also }) => ({ href, label: l, ...(also ? { also } : {}) }));
    return links.length ? [{ kind: "group", label, links }] : [];
  };
  const settings = settingsHome(e);
  return [
    { kind: "link", href: "/staff", label: "Home" },
    ...group("Families"), ...group("Season"), ...group("Money"),
    ...(settings ? [{ kind: "link" as const, href: settings, label: "Settings", ...(settings === SETTINGS_ROOT ? {} : { section: SETTINGS_ROOT }) }] : []),
  ];
}

/** Every address in the menu, in its order. */
export const menuHrefs = (menu: MenuEntry[]): string[] => menu.flatMap((m) => (m.kind === "link" ? [m.href] : m.links.map((l) => l.href)));

/** The hub of each group: a list of its pages, for the phone's tab bar (src/app/staff/(app)/<hub>/page.tsx). */
export const GROUP_HUBS: Record<string, string> = { Families: "/staff/families", Season: "/staff/season", Money: "/staff/money" };

/**
 * One tab of the staff tab bar on a phone: Home, each group the person has an entry in, and Settings. A group's tab
 * opens its hub, or its one page straight away when the person may open only one. `owns`: the addresses that mark the
 * tab current (the hub and every page of the group; Home only itself).
 */
export type StaffTab = { key: "home" | "families" | "season" | "money" | "settings"; href: string; label: string; owns: string[]; exact?: boolean };

/** The staff tab bar for one person, read from the same menu as the bar at 760px and wider: one permission logic. */
export function staffTabs(e: Effective, plugin: PluginEntries): StaffTab[] {
  return staffMenu(e, plugin).map((m): StaffTab => {
    if (m.kind === "link") {
      return m.label === "Home" ? { key: "home", href: m.href, label: "Home", owns: ["/staff"], exact: true }
        : { key: "settings", href: m.href, label: m.label, owns: [m.section ?? m.href] };
    }
    const hub = GROUP_HUBS[m.label]!;
    return { key: m.label.toLowerCase() as StaffTab["key"], href: m.links.length === 1 ? m.links[0]!.href : hub, label: m.label, owns: [hub, ...m.links.flatMap((l) => (l.also ? [l.href, l.also] : [l.href]))] };
  });
}

/** A group's pages for one person, for its hub: empty when they may open none of them. */
export function groupLinks(e: Effective, label: string, plugin: PluginEntries): MenuLink[] {
  const g = staffMenu(e, plugin).find((m) => m.kind === "group" && m.label === label);
  return g && g.kind === "group" ? g.links : [];
}

/** The one line under each plugin page's name on its group's hub, by address. */
export const pluginAbout = (plugin: PluginEntries): Record<string, string> => Object.fromEntries(plugin.map((p) => [p.href, p.about]));
