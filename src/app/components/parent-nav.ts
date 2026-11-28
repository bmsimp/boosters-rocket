/** A parent tab: its page's address and the label under its icon. */
export type ParentTab = { href: string; label: string };

/**
 * The core's parent pages, in tab order: the bottom tabs and the top nav list these and the tabs the plugins that are
 * on bring (their slot `parent.tabs`: Payments, QuickBooks', after Forms), and nothing else. Add a page here when it is
 * built (its icon is in parent-tabs.tsx); tests/unit/parent-nav.test.ts fails for a tab with no page.
 * Plain data module: keep client-only directives out so server components get the real array.
 */
export const PARENT_NAV: ParentTab[] = [
  { href: "/", label: "Home" },
  { href: "/forms", label: "Forms" },
  { href: "/volunteer", label: "Volunteer" },
  { href: "/family", label: "Family" },
];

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
