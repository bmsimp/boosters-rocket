// How a page names the one family a message is for. Pure: parent and staff pages and the staff form's browser code use it.

/**
 * "the Rivera family", from the name the family has now: many are already called "Rivera Family" or "The Riveras", so
 * neither word is said twice. Null with no name known, for the page to say in its own words.
 */
export function theFamily(name: string | null): string | null {
  const known = name?.trim().replace(/^the\s+/i, "") ?? "";
  if (!known) return null;
  return /(^|\s)family$/i.test(known) ? `the ${known}` : `the ${known} family`;
}

/** The same for staff, "one family" with no name known. */
export const oneFamily = (name: string | null): string => theFamily(name) ?? "one family";

/** The same at the start of a cell: "The Rivera family", "One family". */
export const oneFamilyFirst = (name: string | null): string => oneFamily(name).replace(/^./, (c) => c.toUpperCase());
