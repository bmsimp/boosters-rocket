/**
 * The words of Home's notifications offer, as the owner approved them on 2026-12-21 (issue #244): change none without
 * asking. `stillEmailed` ends the body, but for a parent who turned club messages' emails off (issue #281).
 */
export const NOTIFICATION_OFFER_COPY = {
  title: "Want notifications on this device?",
  body: "Get a notice when the club posts a message, something is due, or you're volunteering tomorrow.",
  /** While volunteering is coming soon. */
  bodyNoShifts: "Get a notice when the club posts a message or something is due.",
  stillEmailed: "Your email still gets everything.",
  turnOn: "Turn on notifications",
  notNow: "Not now",
  stepsFirst: "First, add the portal to your Home Screen.",
  stepsThen: "Then open the portal from your Home Screen and sign in. You can turn on notifications there.",
  turnedOn: "Notifications are on for this device. You can choose which ones on the Display page.",
  putAway: "No problem. You can turn them on any time on the Display page.",
  blocked: "Notifications are blocked for this site. Allow them in your browser or phone settings, then turn them on from the Display page.",
  display: "Display",
} as const;
