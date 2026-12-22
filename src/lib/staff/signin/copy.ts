/**
 * The words of staff portal sign-in that the pages, the forms (client components) and the server's answers share. No
 * imports. One sentence for every refusal of a passkey and one for every refusal of a link: the reason is in the audit
 * row alone.
 */
export const STAFF_SIGNIN_COPY = {
  passkeyButton: "Sign in with a passkey",
  passkeyRejected: "That passkey didn't work here. Try another way to sign in.",
  passkeyCancelled: "Your passkey wasn't used. You can try again.",
  passkeyUnsupported: "This browser can't use passkeys. Try another browser, phone or computer.",
  passkeyElsewhere: (origin: string) => `Passkeys work only at ${origin}. Go there to sign in.`,
  tooManyTries: "Too many tries. Please wait 15 minutes and try again.",
  failed: "We couldn't sign you in just then. Please try again in a moment.",

  setUpTitle: "Set up your staff sign-in",
  setUpLede: "A passkey signs you in with your face, fingerprint or PIN.",
  addPasskey: "Add a passkey",
  adding: "Adding…",
  addCancelled: "Your passkey wasn't added. You can try again.",
  addFailed: "We couldn't add that passkey. Please try again.",
  addUnsure: "We couldn't tell whether that went through. Try signing in with your passkey first.",
  addUnsupported: "This browser can't add a passkey. Open the link on another phone or computer.",
  linkNoGood: "This link doesn't work any more. If you've set up already, sign in. If not, ask an Admin to email you a new one.",
  done: "Your passkey is added. Sign in with it to open the staff pages.",
  toSignIn: "Go to staff sign in",
} as const;
