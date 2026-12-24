import type { AccessKind } from "@/lib/parents/directory";
import type { Tone } from "@/app/components/ui";

/**
 * How a person's access to a family is drawn as a state line: the words come with it, the icon only repeats them. A
 * person who can sign in but has nothing to sign in with yet ("Hasn't chosen a password yet", accessWords()) is still to
 * do: their access is open, but they can't sign in until they set it up.
 */
export const accessState = (kind: AccessKind, wayIn: boolean): "done" | "todo" | "waived" =>
  (kind === "can" ? (wayIn ? "done" : "todo") : kind === "blocked" ? "waived" : "todo");

/** The same state as a status badge's tone, wherever a person's sign-in to a family is shown: can sign in, still to do, or blocked. */
const ACCESS_TONE: Record<ReturnType<typeof accessState>, Tone> = { done: "done", todo: "due", waived: "neutral" };
export const accessTone = (kind: AccessKind, wayIn: boolean): Tone => ACCESS_TONE[accessState(kind, wayIn)];
