// The bounds of a new family's registration (docs/superpowers/specs/2026-12-21-family-registration-design.md). Pure: the
// family's page, the staff pages and the library read the same ones.
/** The most students one registration names. */
export const MAX_STUDENTS = 8;
/** How many registrations may wait for staff at once, across the club. */
export const REGISTRATIONS_WAITING_MAX = 300;
/** How long the link mailed to an address works. */
export const ASK_LIFE_MS = 24 * 60 * 60 * 1000;
/** The last day offered when registration is turned on, and the furthest one taken, in days from the club's today. */
export const LINK_DAYS = 30;
export const LINK_DAYS_MAX = 366;
/** The longest note staff may keep with a decline. */
export const REGISTRATION_NOTE_MAX = 500;
/** What the family's page sends. */
export type RegistrationForm = { name: string; familyName: string; students: string[]; otherName: string; otherEmail: string };
