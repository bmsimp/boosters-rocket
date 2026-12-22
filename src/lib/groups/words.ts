// The words a page says a requirement's groups in. Pure.

/** Said where a requirement is asked of a list or of groups that hold nobody now. */
export const NOBODY_WORDS = "Asked of no one yet. Choose who it is asked of.";
/** The same, for someone who may see the season and not change it. */
export const NOBODY_SEEN_WORDS = "Asked of no one yet.";

/** Groups by name, an inactive one marked: "Brass", "Brass and Woodwinds", "Brass, Percussion and Woodwinds (inactive)". */
export function groupsWords(groups: readonly { name: string; active: boolean }[]): string {
  const names = groups.map((g) => (g.active ? g.name : `${g.name} (inactive)`));
  return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}
