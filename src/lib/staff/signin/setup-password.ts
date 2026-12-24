// Setting up a staff sign-in from its link with a password and an authenticator app (the staff sign-in spec, section 2),
// in two presses. The first checks the password and makes the app's secret; it writes nothing, and what it made waits
// sealed in the browser (./setup-cookie.ts). The second takes the app's first code, and only then is everything saved,
// at once. An Admin let back in from setup (./back-in.ts) takes the same two presses. It signs nobody in. Server only.
import "server-only";
import { randomBytes, randomUUID } from "node:crypto";
import { staffAuthAccount, staffAuthenticator } from "@/lib/db/schema";
import { getClubSettings } from "@/lib/settings/club";
import { authenticatorKeyUri, qrSquares, type QrSquares } from "@/lib/parents/authenticator-qr";
import { readSecondStepCode } from "@/lib/parents/backup-codes";
import type { BreachNotChecked } from "@/lib/parents/breach-check";
import { base32Encode } from "@/lib/parents/totp";
import { makeStaffBackupCodes, matchStaffAppCode, sealStaffAppSecret } from "./authenticator";
import { STAFF_SIGNIN_COPY as COPY } from "./copy";
import { breachSaid, readNewStaffPassword } from "./new-password";
import { MOST_STAFF_CODE } from "./password-signin";
import { BY_LINK, type SetUpWay } from "./setup";

type No = { ok: false; errors: string[] };
/** What waits between the two presses: the password's hash, the app's secret, and why the breach check couldn't be made, if it couldn't. */
export type WaitingSetUp = { hash: string; secret: string; notChecked: BreachNotChecked | null };
/** What the page draws of the app: the key to type, in fours, and the QR code's squares. */
export type AppShown = { key: string; qr: QrSquares };
/** The answers the page is given. The codes are shown this once. */
export type PasswordChosen = { ok: true; app: AppShown } | No;
export type PasswordSetUp = { ok: true; message: string; codes: string[] } | No;

/**
 * The first press. In this order: the limits and the link; the two passwords match, and meet the rule; the breach check
 * (found is refused, not checked is taken and said in the set-up's row); the hash and a new secret. Neither is written
 * anywhere here: they are handed back for the cookie. The app's entry is named for the club and "Staff sign-in", never
 * for the person, since the page names nobody; it also tells the entry from a parent's own.
 */
export async function chooseStaffPassword(token: unknown, password: unknown, again: unknown, o: { ip: string | null; now?: Date }, by: SetUpWay = BY_LINK):
  Promise<{ answer: No } | { answer: PasswordChosen; link: string; waiting: WaitingSetUp }> {
  const link = await by.take(token, { ip: o.ip, now: o.now ?? new Date() });
  if (!link.ok) return { answer: link };
  const refuse = async (reason: string, said: string) => ({ answer: await by.refuse(reason, link.who, said, o.ip, { with: "password" }) });
  const chosen = await readNewStaffPassword(password, again, COPY.setUpFailed);
  if (!chosen.ok) return refuse(chosen.reason, chosen.said);
  const club = await getClubSettings();
  const secret = base32Encode(randomBytes(20));
  return {
    answer: { ok: true, app: { key: secret.replace(/(.{4})(?=.)/g, "$1 "), qr: qrSquares(authenticatorKeyUri(club.name, "Staff sign-in", secret)) } },
    link: link.hash, waiting: { hash: chosen.hash, secret, notChecked: chosen.notChecked },
  };
}

/**
 * The second press. In this order: the limits and the link; what waits for this link (`open`, the cookie's reader);
 * the app's code; then, in one transaction, the account, the password (a `credential` row, as Better Auth's own sign-up
 * would write it), the app with the step its code was for already used, the ten backup codes, the person, the link and
 * the audit row. A failed write is thrown again as a short code, since a query's error carries its parameters, the
 * password's hash among them.
 */
export async function finishStaffPassword(token: unknown, code: unknown, open: (link: string) => Promise<WaitingSetUp | null>, o: { ip: string | null; now?: Date }, by: SetUpWay = BY_LINK): Promise<PasswordSetUp> {
  const now = o.now ?? new Date();
  const link = await by.take(token, { ip: o.ip, now });
  if (!link.ok) return link;
  const refuse = (reason: string, said: string) => by.refuse(reason, link.who, said, o.ip, { with: "password" });
  const waiting = await open(link.hash);
  if (!waiting) return refuse("set_up_ended", COPY.appGone);
  const typed = typeof code === "string" && code.length <= MOST_STAFF_CODE ? readSecondStepCode(code) : null;
  const step = typed?.kind === "app" ? matchStaffAppCode(waiting.secret, typed.code, now) : null;
  if (step === null) return refuse("wrong_code", COPY.appCodeRejected);
  const done = await by.complete(link, { ip: o.ip, now, extra: { with: "password" } }, async (tx, userId) => {
    const id = randomUUID(), sealed = sealStaffAppSecret(id, userId, waiting.secret);
    await tx.insert(staffAuthAccount).values({ id: randomUUID(), accountId: userId, providerId: "credential", userId, password: waiting.hash, createdAt: now, updatedAt: now });
    await tx.insert(staffAuthenticator).values({ id, userId, secretCiphertext: sealed.ciphertext, secretKeyId: sealed.keyId, lastUsedStep: step, createdAt: now });
    return { after: { with: "password", ...breachSaid(waiting.notChecked) },
      made: await makeStaffBackupCodes(tx, userId, now) };
  }).catch(() => { throw new Error("staff_set_up_store_failed"); });
  return done.ok ? { ok: true, message: COPY.donePassword, codes: done.made } : done;
}
