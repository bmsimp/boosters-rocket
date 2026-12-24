/**
 * The words of the page a staff change's link opens (src/app/sign-in/email/[token]) and of its answers (issue #192, the
 * owner's). Plain strings, shared by the form, a client component, and the confirm. They name no person, address or
 * family, and a link that can't be used gets one sentence whatever the reason.
 */
export const EMAIL_LINK_COPY = {
  title: "Your new sign-in email",
  question: "Use this address to sign in from now on?",
  consequence: "You'll be signed out everywhere, and your old email will stop working for sign-in. Your password, passkeys and authenticator app stay the same.",
  /** In its place at a club that uses Google or Microsoft for parents: the same for everyone, whoever the link is for. */
  consequenceWithAccounts: "You'll be signed out everywhere, and your old email will stop working for sign-in. Your password, passkeys and authenticator app stay the same, but a connected Google or Microsoft account will be disconnected. If that's the only way you sign in, you'll choose a password next.",
  /** The same at Strict, where no link to choose a first password is mailed on request. */
  consequenceWithAccountsStrict: "You'll be signed out everywhere, and your old email will stop working for sign-in. Your password, passkeys and authenticator app stay the same, but a connected Google or Microsoft account will be disconnected. If that's the only way you sign in, you'll need to ask the club for a link to choose a password.",
  button: "Yes, use this address",
  done: "Done. From now on, sign in with your new email.",
  /** Under the answer at a club that uses Google or Microsoft for parents, for everyone: at Standard with the way to it beside Sign in, at Strict from the club. */
  onlyAccount: "If you only signed in with Google or Microsoft, choose a password first.",
  onlyAccountStrict: "If you only signed in with Google or Microsoft, ask the club for a link to choose a password first.",
  choosePassword: "Set up or reset my password",
  signIn: "Sign in",
  linkNoGood: "This link has expired or has already been used. If you still want to change your sign-in email, please ask the club for a new link.",
  /** The change itself failed, or the action couldn't be reached: nothing about why. */
  failed: "That didn't go through. Please try again in a moment.",
} as const;
