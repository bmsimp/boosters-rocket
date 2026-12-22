// What a guardian may write about a student, and the words around it (docs/superpowers/specs/2026-12-21-health-details-design.md,
// section 2). Pure, with no data in it: the parent's form, the readers' pages and the printed sheet share it.

export const HEALTH_TEXT_MAX = 1000;
export const CONTACT_NAME_MAX = 100;
export const CONTACT_PHONE_MAX = 40;
export const CONTACTS_MAX = 2;

export type HealthContact = { name: string; relation: string; phone: string };
/** One student's details. `nothing`: the guardian said there is nothing to tell, and the three texts are then empty. */
export type HealthDetails = { nothing: boolean; allergies: string; medicines: string; other: string; contacts: HealthContact[] };

export const NO_CONTACT: HealthContact = { name: "", relation: "", phone: "" };
export const NO_DETAILS: HealthDetails = { nothing: false, allergies: "", medicines: "", other: "", contacts: [NO_CONTACT] };

/** An empty box is never shown as "none": a chaperone could take that for "no medicines". */
export const LEFT_BLANK = "Left blank by the family";
export const NOTHING_TO_TELL = "The family says there is nothing to tell.";
export const BOTH = "You ticked nothing to tell, but wrote something below. Clear one of them.";
const NEITHER = "Write something in one of the three boxes, or tick that there is nothing to tell.";
export const NOT_FROM_PAGE = "That didn't go through. Reload the page and try again.";

/** A day the calendar has, as YYYY-MM-DD: February 30 isn't one, though Date.parse() takes it. */
export function isRealDay(day: unknown): day is string {
  if (typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const at = new Date(`${day}T00:00:00Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().startsWith(day);
}

/** Text as it is kept: one kind of line break, no control characters, no space at its ends. Null for what isn't text. */
function clean(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 5000) return null;
  return value.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim();
}

const TEXTS = [["allergies", "Allergies"], ["medicines", "Medicines"], ["other", "Anything else"]] as const;

/** What is wrong with each box, by its id on the form. */
export type HealthFieldErrors = Record<string, string>;

/** Checks what the browser sent, whatever its type says. An error names a box, never what was typed in it. */
export function checkHealth(raw: unknown): { ok: true; details: HealthDetails } | { ok: false; errors: string[]; fields?: HealthFieldErrors } {
  const no = (...errors: string[]) => ({ ok: false as const, errors });
  if (typeof raw !== "object" || raw === null) return no(NOT_FROM_PAGE);
  const r = raw as Record<string, unknown>;
  if (typeof r.nothing !== "boolean" || !Array.isArray(r.contacts) || r.contacts.length < 1 || r.contacts.length > CONTACTS_MAX) return no(NOT_FROM_PAGE);
  const errors: string[] = [], fields: HealthFieldErrors = {};
  const wrong = (error: string, box?: string) => { errors.push(error); if (box) fields[box] ??= error; };
  const texts = { allergies: "", medicines: "", other: "" };
  for (const [key, label] of TEXTS) {
    const text = clean(r[key]);
    if (text === null) return no(NOT_FROM_PAGE);
    if (text.length > HEALTH_TEXT_MAX) wrong(`${label} can be 1,000 characters at most.`, `health-${key}`);
    texts[key] = text;
  }
  const wrote = TEXTS.some(([key]) => texts[key] !== "");
  if (r.nothing && wrote) wrong(BOTH);
  if (!r.nothing && !wrote) wrong(NEITHER, "health-allergies");
  const contacts: HealthContact[] = [];
  for (const [i, c] of (r.contacts as unknown[]).entries()) {
    if (typeof c !== "object" || c === null) return no(NOT_FROM_PAGE);
    const of = c as Record<string, unknown>;
    const name = clean(of.name), relation = clean(of.relation), phone = clean(of.phone);
    if (name === null || relation === null || phone === null) return no(NOT_FROM_PAGE);
    if (i > 0 && !name && !relation && !phone) continue; // a second contact opened and left empty
    const which = i === 0 ? "the emergency contact" : "the second contact";
    if (!name) wrong(`Enter the name of ${which}.`, `contact-${i}-name`);
    if (!relation) wrong(`Enter how ${which} knows the student.`, `contact-${i}-relation`);
    if ((phone.match(/\d/g) ?? []).length < 7) wrong(`Enter a phone number for ${which}.`, `contact-${i}-phone`);
    if (name.length > CONTACT_NAME_MAX || relation.length > CONTACT_NAME_MAX) wrong(`A contact's name, and how they know the student, can be ${CONTACT_NAME_MAX} characters at most.`, `contact-${i}-${name.length > CONTACT_NAME_MAX ? "name" : "relation"}`);
    if (phone.length > CONTACT_PHONE_MAX) wrong(`A phone number can be ${CONTACT_PHONE_MAX} characters at most.`, `contact-${i}-phone`);
    contacts.push({ name, relation, phone });
  }
  return errors.length ? { ok: false, errors, fields } : { ok: true, details: { nothing: r.nothing, ...texts, contacts } };
}
