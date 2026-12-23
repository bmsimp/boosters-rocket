// What the page of a new family's registration sends and is answered: shared by its actions and its form.
/** Why a saved family's students and guardians wait, and what to do about it. `books`: the plugin's word for the books. */
export const waitWords = (waits: "queued" | "sending" | "not_there", family: string, books: string): string =>
  waits === "sending" ? `${family} is being added to ${books} right now. Try again in a minute.`
    : waits === "queued" ? `${family} is saved in the portal, but ${books} doesn't have it yet. Once it does, come back to add the students and guardians. If it gets stuck, the staff home says so.`
    : `${family} is saved in the portal, but it isn't in ${books}. Put it there from the family's page, then come back to add the students and guardians.`;

/** `settled`: the registration was answered meanwhile, so the page is drawn again without what was pressed. */
export type Done = { ok: true; message: string; status?: "waiting" | "attention" } | { ok: false; errors: string[]; settled?: true };
/** `offer`: a free name for the family; `student`: whose name was refused, with a free one where there is one. */
export type AddAnswer = Extract<Done, { ok: true }> | (Extract<Done, { ok: false }> & { offer?: string; student?: { position: number; offer?: string } });
/** The family's name, who was ticked for each address, and the students' names staff changed, by their place in the list. */
export type AddForm = { familyName: string; same: { own: string | null; other: string | null }; names: Record<number, string> };
