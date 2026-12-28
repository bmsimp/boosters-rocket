/** What Roster and Parents show (issue #513): active records first, the inactive ones a press away. */
export type Standing = "active" | "inactive" | "all";

/** The view an address asks for (`?show=`): Active unless it names another. */
export const readStanding = (asked: unknown): Standing => (asked === "inactive" || asked === "all" ? asked : "active");

/** A view's address, keeping the search. */
export function standingHref(here: string, show: Standing, typed: string): string {
  const q = new URLSearchParams();
  if (show !== "active") q.set("show", show);
  if (typed) q.set("q", typed);
  return q.size ? `${here}?${q}` : here;
}

/** The rows a view holds, of those a search matches, and how many more it matches outside the view. */
export function inView<R extends { active: boolean }>(matched: R[], show: Standing): { rows: R[]; others: number } {
  const rows = show === "all" ? matched : matched.filter((r) => r.active === (show === "active"));
  return { rows, others: matched.length - rows.length };
}

/** A list's caption: how many are shown, and of what ("12 active families, by name"; "2 inactive families matching …" before the search's own words). */
export const countShown = (n: number, show: Standing, noun: { one: string; many: string }): string =>
  `${n} ${show === "all" ? "" : `${show} `}${n === 1 ? noun.one : noun.many}`;
