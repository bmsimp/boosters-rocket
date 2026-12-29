/** A parent area in the bar or in More: its page's address and its label. */
export type ParentTab = { href: string; label: string };

/**
 * The core's areas that are always shown, in order, at every width (the owner's decision of 2026-12-28, issue #511): the
 * phone's bottom tabs and the top nav list these and the tabs the plugins that are on bring (their slot `parent.tabs`:
 * Payments, QuickBooks', after Calendar), then More. Every other area is an entry of More (MORE_PAGES). An icon is in
 * parent-tabs.tsx; tests/unit/parent-nav.test.ts fails for one with no page or no icon.
 * Plain data module: keep client-only directives out so server components get the real array.
 */
export const PARENT_NAV: ParentTab[] = [
  { href: "/", label: "Home" },
  { href: "/calendar", label: "Calendar" },
  { href: "/volunteer", label: "Volunteer" },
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

/** More: its own page on a phone, a menu under the bar from 840px (more-menu.tsx), with the same entries. */
export const MORE: ParentTab = { href: "/more", label: "More" };

/** The areas in More, in order. */
export const MORE_PAGES = [
  { href: "/messages", label: "Messages" },
  { href: "/forms", label: "Forms" },
  { href: "/season", label: "Season" },
  { href: "/files", label: "Files" },
  { href: "/store", label: "Store" },
  { href: "/family", label: "Family" },
] as const satisfies readonly ParentTab[];

/** What decides More's entries and its count: read for the session's family (src/lib/parents/more.ts). */
export type MoreFacts = {
  /** Messages this parent hasn't opened, and forms the family still has to sign. */
  newMessages: number; formsToSign: number;
  /** Whether there is a current season, how many club files the family may see, and whether the club has a store. */
  season: boolean; files: number; store: boolean;
};
/** An entry of More: `says` is what in it needs the parent ("2 new", "1 to sign"). */
export type MoreEntry = ParentTab & { says?: string };
/** More as the frame draws it: its entries, how many things in it need the parent, and those in words for a screen reader. */
export type MoreMenu = { entries: MoreEntry[]; count: number; words: string | null };

/** More for these facts: an area with nothing behind it (no season, no file, no store) is left out. Pure. */
export function moreMenu(f: MoreFacts): MoreMenu {
  const shown: Partial<Record<string, boolean>> = { "/season": f.season, "/files": f.files > 0, "/store": f.store };
  const says: Partial<Record<string, string>> = {
    ...(f.newMessages > 0 && { "/messages": `${f.newMessages} new` }),
    ...(f.formsToSign > 0 && { "/forms": `${f.formsToSign} to sign` }),
  };
  const words = [
    f.newMessages > 0 && `${f.newMessages} new ${f.newMessages === 1 ? "message" : "messages"}`,
    f.formsToSign > 0 && `${f.formsToSign} ${f.formsToSign === 1 ? "form" : "forms"} to sign`,
  ].filter(Boolean).join(", ");
  return {
    entries: MORE_PAGES.filter((p) => shown[p.href] !== false).map((p) => (says[p.href] ? { ...p, says: says[p.href] } : { ...p })),
    count: f.newMessages + f.formsToSign, words: words || null,
  };
}

/** The count as it is drawn on More: at most two figures. */
export const countShown = (n: number): string => (n > 99 ? "99+" : String(n));
