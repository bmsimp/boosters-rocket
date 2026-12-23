// What the page of a new family's registration sends and is answered: shared by its actions and its form.
/** `settled`: the registration was answered meanwhile, so the page is drawn again without what was pressed. */
export type Done = { ok: true; message: string; status?: "waiting" | "attention" } | { ok: false; errors: string[]; settled?: true };
/** `offer`: a free name for the family; `student`: whose name was refused, with a free one where there is one. */
export type AddAnswer = Extract<Done, { ok: true }> | (Extract<Done, { ok: false }> & { offer?: string; student?: { position: number; offer?: string } });
/** The family's name, who was ticked for each address, and the students' names staff changed, by their place in the list. */
export type AddForm = { familyName: string; same: { own: string | null; other: string | null }; names: Record<number, string> };
