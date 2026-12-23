// The words a page says a requirement's groups in, and what joining or leaving a group changes. Pure: a form in the
// browser says them too.
import { firstName } from "@/lib/parents/first-name";

/** Said where a requirement is asked of a list or of groups that hold nobody now. */
export const NOBODY_WORDS = "Asked of no one yet. Choose who it is asked of.";
/** The same, for someone who may see the season and not change it. */
export const NOBODY_SEEN_WORDS = "Asked of no one yet.";

/** Groups by name, an inactive one marked: "Brass", "Brass and Woodwinds", "Brass, Percussion and Woodwinds (inactive)". */
export function groupsWords(groups: readonly { name: string; active: boolean }[]): string {
  const names = groups.map((g) => (g.active ? g.name : `${g.name} (inactive)`));
  return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/** How many requirements ask a student, and how many their family, only because the student is in one group. */
export type OnlyThrough = { student: number; family: number };
export const ASKS_NOTHING: OnlyThrough = { student: 0, family: 0 };

/** "1 requirement", "2 requirements". */
export const requirementsWords = (n: number) => `${n} ${n === 1 ? "requirement" : "requirements"}`;

/** Who is asked, by first name where it can be told: "Maya", "Maya's family", or "Maya and their family". */
function whoWords(name: string, n: OnlyThrough): { words: string; many: boolean } {
  const first = firstName(name) ?? name;
  if (n.family === 0) return { words: first, many: false };
  return n.student === 0 ? { words: `${first}'s family`, many: false } : { words: `${first} and their family`, many: true };
}

/** What leaving the group does, said first: "Maya stops being asked for 2 requirements." Null when it changes nothing. */
export function stopsWords(name: string, n: OnlyThrough): string | null {
  const total = n.student + n.family;
  if (total === 0) return null;
  const who = whoWords(name, n);
  return `${who.words} ${who.many ? "stop" : "stops"} being asked for ${requirementsWords(total)}.`;
}

/** What joining the group did: "2 requirements are now asked of Maya." Null when nothing more is asked. */
export function nowAskedWords(name: string, n: OnlyThrough): string | null {
  const total = n.student + n.family;
  return total === 0 ? null : `${requirementsWords(total)} ${total === 1 ? "is" : "are"} now asked of ${whoWords(name, n).words}.`;
}

/** A requirement a student, or their family, is asked for through groups: whom it asks, and the active groups it is on. */
export type GroupAsk = { to: "student" | "family"; groups: string[] };

/** Of these requirements, those none of the groups still ticked asks for: each once, however many of the groups it is on. */
export function stoppedBy(asks: readonly GroupAsk[], ticked: readonly string[]): OnlyThrough {
  const n = { student: 0, family: 0 };
  for (const a of asks) if (!a.groups.some((g) => ticked.includes(g))) n[a.to]++;
  return n;
}
