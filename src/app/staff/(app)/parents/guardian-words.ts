// The words staff read when a guardian can't be added to a family, or was: shared by the family's and the person's
// pages (./actions.ts) and the page of a parent's request for another guardian (../roster/requests/actions.ts), so
// each refusal of addGuardian() reads the same wherever it is met. Plain words, no server action.

/** A value no page sends gets one plain refusal. */
export const NOT_FROM_PAGE_WORDS = "That didn't go through. Reload the page and try again.";
/** Names in a sentence: "A", "A and B", "A, B and C". */
export const listed = (names: string[]) => (names.length <= 1 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`);
// A roster read holds the roster lock for its whole QuickBooks read: a write that can't have it within a few seconds
// changes nothing and says so.
export const BUSY_WORDS = "The roster is being read from QuickBooks just now, so nothing was changed. Try again in a minute.";
export const WAITING_WORDS = "Making this family in QuickBooks is still waiting on the queue, so nobody can be added to it for now. Once it has gone through, or been given up on the Reconciliation page, try again.";
export const MAKING_WORDS = "This family is being made in QuickBooks at this moment, so nobody can be added to it. Try again in a minute.";
// The family being changed in QuickBooks at this moment (made inactive with everyone under it, or renamed): stage 3's slice 9h.
export const CHANGING_WORDS = "This family is being changed in QuickBooks at this moment, so nobody can be added to it. Try again in a minute.";
// A change to the guardian's own Parent customer in QuickBooks waiting or stuck on the queue (stage 3's slice 9h).
export const QBO_PENDING_WORDS = "A change to this guardian's Parent customer in QuickBooks is waiting or stuck on the Reconciliation page, so nothing was changed. Once it has gone through, or been given up there, try again.";
// Someone holds the guardian row's "being sent" lock at this moment: another staff member's change to them being saved,
// or a change to their Parent customer on its way to QuickBooks. Each refusal says its own cause.
export const BEING_CHANGED_WORDS = "This guardian is being changed at this moment (by someone else here, or a change to their Parent customer on its way to QuickBooks), so nothing was changed. Try again in a minute.";
// Another add of the same address to the same family got there first.
export const RACED_WORDS = "Someone else changed this guardian at the same moment, so nothing was changed. Reload the page to see where they stand, then try again if you need to.";
/** What became of the Parent customer in QuickBooks, after the portal's own sentence (stage 3's slice 9h). */
export const withQuickBooks = (said: string, quickbooks: string[]) => [said, ...quickbooks].join(" ");
export const OTHER_COMPANY_WORDS = "QuickBooks is connected to a different company from the one this roster was read from, so the portal can't tell which customer this family is linked to, and nobody was added. An Admin can sort that out under QuickBooks.";
export const ADD_REFUSED = {
  invalid_name: "Give the guardian's name, up to 100 characters.",
  invalid_email: "That isn't an email address the portal can send sign-in emails to. Check it and try again.",
  no_family: NOT_FROM_PAGE_WORDS,
  inactive: "This family is inactive in the portal, so nobody can be added to it.",
  waiting: WAITING_WORDS,
  making: MAKING_WORDS,
  changing: CHANGING_WORDS,
  other_company: OTHER_COMPANY_WORDS,
  blocked: "The person with this address is blocked. Unblock them on their page first.",
  already: "The person with this address is already one of this family's guardians.",
  busy: BUSY_WORDS,
  qbo_pending: QBO_PENDING_WORDS,
  being_changed: BEING_CHANGED_WORDS,
  raced: RACED_WORDS,
} as const;

// Said after an add or a reinstate in a family whose sign-ins a take from the books held (stage 4's slice M4b): the
// guardian's row is open, and the gate still keeps them out until the hold is ended on the family's page.
export const HELD_STILL = "This family's sign-ins are held all the same, so they can't sign in to it until someone who may change families lets its guardians in, under Sign-ins held on this page.";
/** The same, said on the page of a parent's request, where the hold isn't. */
export const HELD_STILL_ON_FAMILY = "This family's sign-ins are held, so they can't sign in until they're let in on the family's page.";
