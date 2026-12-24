/**
 * The words for club messages' emails: the Emails card on Display, and the page an email's Stop these emails opens
 * (src/app/sign-in/stop-emails/[token]). Plain strings, shared by the forms, the actions and the email. The page's name
 * nobody, and a link that can't be used gets one sentence whatever the reason.
 */
export const MESSAGE_EMAILS_COPY = {
  card: "Emails",
  box: "Email me club messages",
  hint: "You can always read them here.",
  savedOn: "Saved. We'll email you club messages.",
  savedOff: "Saved. We won't email you club messages anymore.",
  title: "Club message emails",
  question: "You'll still find every message in the portal.",
  /** The page's button, and the last line of every club message's email. */
  stop: "Stop these emails",
  /** Drawn in a notice that starts with the word Done. */
  done: "We won't email you club messages anymore.",
  linkNoGood: "This link doesn't work. You can turn these emails off in the portal, under Display.",
  /** The button under it; someone not signed in signs in first and comes back to Display. */
  openDisplay: "Open Display",
  /** The change itself failed, or the action couldn't be reached: nothing about why. */
  failed: "That didn't go through. Please try again in a moment.",
} as const;
