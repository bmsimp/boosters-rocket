// The outside accounts a parent may connect to their sign-in (the spec of 2026-12-21): their names, and how long a round
// trip to one may take. Pure, no secret: the page's client components read it too.

export const ACCOUNT_PROVIDERS = ["google", "microsoft"] as const;
export type AccountProvider = (typeof ACCOUNT_PROVIDERS)[number];
export const isAccountProvider = (v: unknown): v is AccountProvider => (ACCOUNT_PROVIDERS as readonly unknown[]).includes(v);
export const ACCOUNT_NAMES: Record<AccountProvider, string> = { google: "Google", microsoft: "Microsoft" };

/** Whether an address is Gmail's own, which Google keeps for its holder. */
export const isGmail = (address: string) => ["gmail.com", "googlemail.com"].includes(address.slice(address.lastIndexOf("@") + 1));

/** From the press to the return: ten minutes. */
export const ACCOUNT_TRIP_MS = 10 * 60 * 1000;

/** How a round trip that was connecting an account ended, as the return's address says it (`?google=connected`). Each has fixed words; none says why. */
export const ACCOUNT_OUTCOMES = ["connected", "cancelled", "refused", "again"] as const;
export type AccountOutcome = (typeof ACCOUNT_OUTCOMES)[number];
/**
 * What a return that was signing someone in leaves in /sign-in's address (`?account=refused`): how it ended, or which
 * second step to draw. Fixed words, and never why. The address opens nothing: only the pending step the server signed does.
 */
export const SIGNIN_RETURN_PARAM = "account";
export const SIGNIN_RETURNS = ["refused", "cancelled", "busy", "app", "passkey", "passkey-app", "passkey-backup"] as const;
export type SigninReturn = (typeof SIGNIN_RETURNS)[number];
export const isSigninReturn = (v: unknown): v is SigninReturn => (SIGNIN_RETURNS as readonly unknown[]).includes(v);
/** What a return that was setting a parent up leaves in the set-up page's address, under the same name: how it ended, and never why. */
export const SETUP_RETURNS = ["refused", "cancelled", "busy"] as const;
export type SetupReturn = (typeof SETUP_RETURNS)[number];
export const isSetupReturn = (v: unknown): v is SetupReturn => (SETUP_RETURNS as readonly unknown[]).includes(v);
export const isAccountOutcome = (v: unknown): v is AccountOutcome => (ACCOUNT_OUTCOMES as readonly unknown[]).includes(v);
