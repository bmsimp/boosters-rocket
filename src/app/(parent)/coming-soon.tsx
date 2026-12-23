import type { ComingSoonPart } from "@/lib/settings/parts";
import { EmptyState } from "../components/ui";

/** The words a family reads while a part is coming soon, as the owner approved them (issue 213). Don't change them. */
const WORDS: Record<ComingSoonPart, { title: string; body: string }> = {
  forms: {
    title: "Forms are coming soon",
    body: "Soon you'll be able to read and sign your club's forms right here. Until then, the club will share them the way it always has.",
  },
  volunteering: {
    title: "Volunteer sign-ups are coming soon",
    body: "Soon you'll be able to find shifts and sign up right here. Until then, the club will share volunteer sign-ups the way it always has.",
  },
};

/** All a part's page shows while the club has it set to coming soon (src/lib/settings/parts.ts): nothing of the family. */
export function ComingSoon({ part }: { part: ComingSoonPart }) {
  const w = WORDS[part];
  return <EmptyState title={w.title}>{w.body}</EmptyState>;
}
