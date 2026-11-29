/**
 * A parent tab: its page's address and the label under its icon. `wide`: a link of the top nav only (from 840px); on a
 * phone it is reached from the initials' page instead (Family, the owner's answer 2 of the calendar spec), so the bar
 * holds five with Payments on.
 */
export type ParentTab = { href: string; label: string; wide?: true };

/**
 * The core's parent pages, in tab order: the bottom tabs and the top nav list these and the tabs the plugins that are
 * on bring (their slot `parent.tabs`: Payments, QuickBooks', after Forms), and nothing else. Add a page here when it is
 * built (its icon is in parent-tabs.tsx); tests/unit/parent-nav.test.ts fails for a tab with no page.
 * Plain data module: keep client-only directives out so server components get the real array.
 */
export const PARENT_NAV: ParentTab[] = [
  { href: "/", label: "Home" },
  { href: "/calendar", label: "Calendar" },
  { href: "/forms", label: "Forms" },
  { href: "/volunteer", label: "Volunteer" },
  { href: "/family", label: "Family", wide: true },
];

/** The tabs of the phone's bottom bar: every tab but those of the top nav only. */
export const phoneTabs = (tabs: readonly ParentTab[]): ParentTab[] => tabs.filter((t) => !t.wide);

/** The tabs with the plugins' added: each right after the tab whose address it names, or last when that is not there. */
export function parentNav(added: readonly { href: string; label: string; after: string }[]): ParentTab[] {
  const tabs = [...PARENT_NAV];
  for (const { href, label, after } of added) {
    if (tabs.some((t) => t.href === href)) continue;
    const at = tabs.findIndex((t) => t.href === after);
    tabs.splice(at === -1 ? tabs.length : at + 1, 0, { href, label });
  }
  return tabs;
}

/**
 * The store's link, while the club has one (the store spec, the owner's answer 3): a link of the top nav only, before
 * Family, and no tab on the phone's bar, which keeps its five; on a phone the store is reached from Home's store card.
 */
export const STORE_TAB: ParentTab = { href: "/store", label: "Store", wide: true };

/** The tabs with the store's link, before Family (or last), when `open`. */
export function withStore(tabs: readonly ParentTab[], open: boolean): ParentTab[] {
  if (!open || tabs.some((t) => t.href === STORE_TAB.href)) return [...tabs];
  const at = tabs.findIndex((t) => t.href === "/family");
  const out = [...tabs];
  out.splice(at === -1 ? out.length : at, 0, STORE_TAB);
  return out;
}
