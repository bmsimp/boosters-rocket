// The words of a staff change of a parent's sign-in email (issue #192), in one place: the parent's page says them
// (src/app/staff/(app)/parents/actions.ts), and since issue #191 so does Take QuickBooks' into the app for an email on
// Accounting links, which runs the same change. Plain words, no data: safe for any staff module.
import type { EmailRefusal } from "./staff-email-change";
import { STAFF_DETAILS_COPY } from "./staff-details";

export const EMAIL_REFUSED: Record<EmailRefusal | "mail_failed", string> = {
  invalid_email: "That isn't an email address the portal can send sign-in emails to. Check it and try again.",
  invalid: "Tick the box to say you called them back, and say why, in a few words. Only staff see it.",
  rate_limited: "This person's sign-in email has been changed a few times in the last hour. Please wait a little while before trying again.",
  not_found: "That person isn't in the portal any more.",
  blocked: "This person is blocked. Unblock them first if they should sign in again.",
  no_access: "This person can't sign in to any family right now, so nothing was changed.",
  signins_off: "Parent sign-ins are switched off, so nothing was changed.",
  needs_admin: "Only an Admin can change this while the club is at Strict.",
  stale: "That didn't go through. Reload the page and try again.",
  same: STAFF_DETAILS_COPY.unchanged,
  mail_failed: "The email couldn't be sent. Check outgoing mail under Mail.",
};
export type EmailFailure = { reason: keyof typeof EMAIL_REFUSED } | { reason: "taken"; name: string };
/** A refused change in words: another person's address named by their name, every other reason in its own words. */
export const emailRefusedWords = (r: EmailFailure): string => (r.reason === "taken" ? `This address already belongs to ${r.name}, so nothing was changed.` : EMAIL_REFUSED[r.reason]);
/** A change made at once, in words. */
export const emailChangedWords = (name: string, email: string) => `Changed. ${name}'s sign-in email is now ${email}.`;
/** A change asked for by link, in words. */
export const emailAskedWords = (email: string) => `Sent to ${email}. The link works for 24 hours.`;
