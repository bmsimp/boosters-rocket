import { describe, expect, it } from "vitest";
import { PASSWORD_COPY, continueWith } from "@/lib/parents/password-copy";
import { ACCOUNT_COPY, withoutPassword } from "@/lib/parents/signin-settings-copy";

/** The words of the spec of 2026-12-21's slice 4 (issue #443): the set-up page's, and a parent's who has no password. */
describe("the set-up page with Google or Microsoft on", () => {
  it("offers the account, then the password, and says a refusal once, never why", () => {
    expect([PASSWORD_COPY.setupWaysTitle, PASSWORD_COPY.setupWaysLede, continueWith("Google"), PASSWORD_COPY.orPassword])
      .toEqual(["Set up your sign-in", "Use an account you already have, or choose a password.", "Continue with Google", "Or choose a password"]);
    expect(PASSWORD_COPY.accountRefused).toBe("We couldn't connect that account. Try again, or choose a password below.");
    expect(PASSWORD_COPY.accountCancelled).toBe("Nothing was connected. You can try again, or choose a password below.");
    expect(PASSWORD_COPY.accountRefused).not.toMatch(/someone|already|another|blocked/i);
  });
});

describe("how a parent with no password signs in", () => {
  const words = (o: Partial<Parameters<typeof withoutPassword>[0]>) => withoutPassword({ app: false, passkey: false, strict: false, accounts: [], ...o });
  it("is nothing to say with neither an account nor a passkey that works, an app alone included", () => {
    expect(words({})).toBeNull(); expect(words({ app: true, strict: true })).toBeNull();
  });
  it("names what they have, what follows it, and when", () => {
    expect(words({ accounts: ["Google", "Microsoft"] })!.how).toBe("You sign in with your Google or Microsoft account. You haven't chosen a password.");
    expect(words({ passkey: true })).toEqual({ how: "You sign in with your passkey. You haven't chosen a password.", everywhereThen: "Then you sign in again with your passkey.", everywhereNext: "Sign in again with your passkey." });
    expect(words({ accounts: ["Google"], app: true })!.how).toBe("You sign in with your Google account, and we also ask for the code from your authenticator app on a new device. You haven't chosen a password.");
    expect(words({ accounts: ["Google"], app: true, strict: true })!.how).toContain("the code from your authenticator app every time.");
    expect(words({ accounts: ["Google"], passkey: true })).toEqual({
      how: "You sign in with your Google account, and we also ask for your passkey on a new device. You can also use just your passkey. You haven't chosen a password.",
      everywhereThen: "Then you sign in again with your passkey, or with your Google account and then your passkey.",
      everywhereNext: "Sign in again with your passkey, or with your Google account and then your passkey.",
    });
  });
  it("disconnecting says it can come back, in one sentence", () => {
    expect(ACCOUNT_COPY.connectsAgain).toBe("Signing in with that account again can connect it again.");
  });
});
