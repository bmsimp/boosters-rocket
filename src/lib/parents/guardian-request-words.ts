// The words of an answered request for another guardian, shared by the parent's card on Family and the email that says
// the same (src/lib/email-templates/catalog.ts). Pure: the name is the one the parent typed, never one the portal knew.

export const requestAddedWords = (name: string) => `The club added ${name}.`;
export const requestDeclinedWords = (name: string) => `The club didn't add ${name}.`;
/** After a declined one: on the card the second half is the club's address, where it has one. */
export const QUESTIONS = "Questions?";
export const WRITE_TO_THE_CLUB = "Write to the club";
