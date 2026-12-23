import { describe, it, expect } from "vitest";
import { ACCOUNT_APP_REJECTED, ACCOUNT_BACKUP_REJECTED, ACCOUNT_CANCELLED, ACCOUNT_REFUSED, ACCOUNT_STEP_ENDED, ACCOUNT_STEP_OVER, SIGNIN_LEDE_ACCOUNTS, accountButton,
  signinFailure, TOO_MANY_TRIES, SIGNIN_NETWORK_FAILED, SIGNIN_LEDE, PASSWORD_REJECTED, CODE_SENT, CODE_REJECTED, CODE_STEP_ENDED, APP_STEP_ENDED,
  PASSKEY_ASKED, PASSKEY_BUTTON, PASSKEY_CANCELLED, PASSKEY_EXPLAINED, PASSKEY_ONLY, PASSKEY_OR_APP, PASSKEY_OR_BACKUP, BACKUP_CODE_LABEL, BACKUP_REJECTED, PASSKEY_REJECTED, PASSKEY_STEP_ENDED, PASSKEY_UNSUPPORTED, passkeyElsewhere,
  PASSKEY_STEP_CANCELLED, PASSKEY_STEP_FAILED, PASSKEY_STEP_REJECTED, PASSKEY_STEP_UNSUPPORTED, passkeyStepElsewhere } from "@/lib/parents/signin-copy";

describe("what the sign-in page says when a request fails", () => {
  it("says too many tries for a 429, which is the portal's own limit and not a network fault", () => {
    expect(signinFailure(429)).toBe(TOO_MANY_TRIES);
  });
  it("says the portal couldn't be reached for anything else, or when nothing came back", () => {
    for (const status of [null, 500, 502, 503, 404, 400]) expect(signinFailure(status)).toBe(SIGNIN_NETWORK_FAILED);
  });
});

describe("the sign-in page's words (the sign-in release, slice SI-3b)", () => {
  it("asks for the email and password, and says a new device asks one more thing, never which", () => {
    expect(SIGNIN_LEDE).toMatch(/email and password/);
    expect(SIGNIN_LEDE).toMatch(/On a new device, we'll ask for one more thing to be sure it's you\./);
    // Said before anyone is known: true for a guardian with an authenticator app or a passkey too (slice SI-7a), so it
    // never says what the step is.
    expect(SIGNIN_LEDE).not.toMatch(/code|authenticator|passkey/i);
  });
  it("with Google or Microsoft on, says an account works too and only that the portal may ask one more thing", () => {
    expect(SIGNIN_LEDE_ACCOUNTS).toBe("Sign in with your email and password, or an account you've connected. On a new device, we may ask for one more thing to be sure it's you.");
    expect(accountButton("Google")).toBe("Sign in with Google");
  });
  it("refuses an account in one sentence that never says whether anyone has it connected, and says a Cancel is no harm", () => {
    expect(ACCOUNT_REFUSED).toBe("We couldn't sign you in with that account. Use your email and password, or set up a password below.");
    expect(ACCOUNT_REFUSED).not.toMatch(/connected|blocked|on file|turned off/i);
    expect(ACCOUNT_CANCELLED).toBe("You're not signed in yet. You can try again.");
  });
  it("at a second step an account began, never asks for the password again", () => {
    for (const words of [ACCOUNT_STEP_OVER, ACCOUNT_STEP_ENDED, ACCOUNT_APP_REJECTED, ACCOUNT_BACKUP_REJECTED]) expect(words).not.toMatch(/email|password/i);
    expect(ACCOUNT_STEP_OVER).toBe("Please sign in again to start over.");
  });
  it("offers a passkey to every visitor in words that ask for no address and promise no way to add one", () => {
    expect(PASSKEY_BUTTON).toBe("Sign in with a passkey");
    expect(PASSKEY_EXPLAINED).toMatch(/face, fingerprint or PIN/);
    for (const words of [PASSKEY_EXPLAINED, PASSKEY_CANCELLED, PASSKEY_REJECTED, PASSKEY_UNSUPPORTED]) expect(words).not.toMatch(/email(?:ed)? you|\badd|settings/i);
    expect(passkeyElsewhere("https://portal.example.org")).toBe("Passkeys work only at https://portal.example.org. You can still sign in here with your email and password.");
  });
  it("asks for the passkey at the second step without saying anything was emailed", () => {
    for (const words of [PASSKEY_ASKED, PASSKEY_OR_APP, PASSKEY_ONLY, PASSKEY_OR_BACKUP, PASSKEY_STEP_ENDED]) expect(words).not.toMatch(/we(?:'ve)? emailed|sent you|new one/i);
    expect(PASSKEY_ONLY).toMatch(/ask the club for help/);
  });
  it("beside a passkey alone, offers a backup code in words that name no authenticator app (slice SI-7b)", () => {
    for (const words of [PASSKEY_OR_BACKUP, BACKUP_CODE_LABEL, BACKUP_REJECTED]) expect(words).not.toMatch(/authenticator|app/i);
    expect(PASSKEY_OR_BACKUP).toMatch(/backup codes/);
    expect(BACKUP_CODE_LABEL).toBe("Backup code");
  });
  it("at the passkey step never offers the email and password, which lead back to the same step", () => {
    const atStep = [PASSKEY_STEP_UNSUPPORTED, passkeyStepElsewhere("https://portal.example.org"), PASSKEY_STEP_CANCELLED, PASSKEY_STEP_REJECTED, PASSKEY_STEP_FAILED];
    for (const words of atStep) expect(words).not.toMatch(/email|password/i);
    expect(passkeyStepElsewhere("https://portal.example.org")).toBe("Passkeys work only at https://portal.example.org. Go there to use yours.");
  });
  it("gives every refusal at the password step one answer, which names no reason and points to setting up or resetting a password", () => {
    expect(PASSWORD_REJECTED).toBe("That email and password didn't work. Check them and try again. If you haven't set up a password yet, or you've forgotten it, you can set up or reset it.");
    for (const tell of [/blocked/i, /not on file/i, /no account/i, /isn't (?:a|in)/i, /club doesn't/i]) expect(PASSWORD_REJECTED).not.toMatch(tell);
  });
  it("asks for the code on this device without saying whether the mail went, and refuses a code in words that lead back to the start", () => {
    expect(CODE_SENT).toMatch(/6-digit code/);
    expect(CODE_SENT).toMatch(/this device/);
    expect(CODE_SENT).not.toMatch(/If this email belongs/);
    expect(CODE_REJECTED).toMatch(/start again with your email and password/);
  });
  it("says a code step's time ran out without saying whether a code was sent, and leads back to the password", () => {
    expect(CODE_STEP_ENDED).toBe("Time ran out for that code. Enter your email and password again to get a new one.");
    expect(CODE_STEP_ENDED).not.toMatch(/sent|didn't|never/i);
  });
  it("says an app step's time ran out without promising a new code, since nothing is emailed at the app step", () => {
    expect(APP_STEP_ENDED).toBe("Time ran out. Enter your email and password again, then the code from your authenticator app.");
    expect(APP_STEP_ENDED).not.toMatch(/new one|email(?!\s+and)|sent/i);
  });
  it("says too many tries without promising a new code, since the password step meets it too", () => {
    expect(TOO_MANY_TRIES).toBe("Too many tries. Wait a few minutes and try again.");
    // Nor a reset: the password step shows it over a limit, and a reset ends every session and doesn't shorten the wait.
    expect(TOO_MANY_TRIES).not.toMatch(/reset|password|code/i);
  });
});
