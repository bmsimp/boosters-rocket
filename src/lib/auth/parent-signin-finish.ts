// The one way a parent's sign-in is finished (the sign-in release, slices SI-3a, SI-3b, SI-6a, SI-7a and SI-10a). Every way in ends here
// (a password and an emailed code, a password and an authenticator app's code, a backup code or a passkey, a passkey
// alone, a password on a remembered device, a set-up link's password, a connected Google or Microsoft account in the
// password's place, and under Strict a password or an account alone that leads
// only to adding a passkey or an app), and nowhere else is a
// parent session made or its cookie set: tests/unit/one-way-in.test.ts reads every source file under src/ and fails for
// anything that does either outside this module (the cookies of the pending step and the device are set through
// parent-signin-step.ts, which this module calls), and for a call of the finish from anywhere but the parent code
// plugin (parent-code-plugin.ts), whose endpoints are the only callers. So no way in can skip the checks below. Since
// slice SI-7a the session is made inside the finish's scope (whileFinishing(), finish-scope.ts), and the parent
// instance refuses any session made outside it, so no library route (the passkey library's own sign-in among them) makes
// one either. Server only.
import "server-only";
import type { GenericEndpointContext } from "better-auth";
import { setSessionCookie } from "better-auth/cookies";
import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { parentAuthSession, parentAuthUser } from "@/lib/db/schema";
import { signinStands, type SigninProof } from "@/lib/parents/signin-codes";
import { completeParentSignin } from "@/lib/parents/family-choice";
import { recordStrongSignin, type StrongDevice } from "@/lib/parents/devices";
import { PARENT_SESSION_COOKIE_SECONDS } from "@/lib/parents/sessions";
import { ENROL_WINDOW_MS } from "@/lib/parents/enrolment-rule";
import { landingPath, withReturnPath } from "./return-path";
import { clearPendingStep, readDeviceToken, setDeviceCookie } from "./parent-signin-step";
import { whileFinishing } from "./finish-scope";

/**
 * What the sign-in proved: a password and an emailed code, a password and an authenticator app's code or a backup code
 * (since slice SI-6a), a password and a passkey, or a passkey alone (since slice SI-7a: a passkey is two steps in one,
 * open question 35), a password and a remembered device, or a set-up link (signin-codes.ts), and since slice SI-10a,
 * under Strict, a password or a set-up link alone for a person with no second factor (Strict's enrolment, `enrol`). A
 * connected account takes the password's place in each of these but the emailed code's, and at Standard stands alone for
 * a person with neither a passkey nor an app (`alone`). A code of any kind alone is no proof: there is no such kind.
 */
export type { SigninProof } from "@/lib/parents/signin-codes";

/** Where to go, or one refusal with no reason: the reasons are in the audit rows the checks write (`signin.refused`). */
export type SigninFinish = { ok: true; next: string } | { ok: false };
const REFUSED: SigninFinish = { ok: false };
/** The strong step's answer for an enrolment, which skips it: no device cookie to set. */
const NOTHING_REMEMBERED = { ok: true as const, cookie: null };

/**
 * Finishes a sign-in whose proof has been checked, in this order, which must not change:
 * 1. the person's sign-in account (`parent_auth_user`) and Better Auth's user for it, refused when there is none;
 * 2. the session, made with no family chosen (`familyId: null`), inside the finish's scope (whileFinishing(): the
 *    parent instance refuses a session made anywhere else, slice SI-7a). It is stored before the last check and before
 *    anything is audited as a sign-in, so an address change, a block or a password reset that lands at this moment
 *    cannot leave a session behind. For Strict's enrolment (slice SI-10a) its `enrol_until` is written at once, the
 *    sign-in's time plus ENROL_WINDOW_MS (src/lib/parents/enrolment-rule.ts), before the last check and any cookie, so
 *    the session is enrolling from the start: the gate lets it reach /one-more-step and nothing else (and, under
 *    Strict, would sign out a session of a person with no factor that is not enrolling anyway);
 * 3. the last check (signinStands(), signin-codes.ts), which reads under the person's lock that the address is still
 *    theirs, they are not blocked, their password is the one the sign-in proved and what else it spent still stands
 *    (for an enrolment, that the club is still at Strict and the person still has no second factor);
 *    refused, the session is deleted;
 * 4. completeParentSignin() (family-choice.ts): invited rows become active, one family that counts is entered and the
 *    sign-in audited (for an enrolment, `enrolling: true` in its row); a session ended in the meantime, or a person
 *    left with no row that counts, is refused with no cookie;
 * 5. the strong step (recordStrongSignin(), src/lib/parents/devices.ts): in one transaction, the device remembered (a
 *    new one for a code's, an app's, a backup code's, a passkey's or a link's sign-in, unless the browser's device
 *    cookie names a live device of this person, which is renewed, so Strict's app step on a remembered device makes no
 *    copy of it; the one used renewed for a remembered device's) and, only when the sign-in itself proved a second step
 *    (the emailed code, the app, a backup code or a passkey, after a password or, for a passkey, alone, or a set-up
 *    link), the session's `strong_at` set: a password on a
 *    remembered device leaves it null; refused (a block, or the session ended, or the device gone), the session is
 *    deleted and no cookie is set. Skipped for an enrolment: the password alone proved neither a second step nor a
 *    device, so no device is remembered and `strong_at` stays null (the factor's add sets it, enrolment.ts). A sign-in
 *    that began with a connected account never sets `strong_at`, and an account alone remembers no device (StrongDevice);
 * 6. the cookies: the session's, sent this once with the longest life browsers allow (PARENT_SESSION_COOKIE_SECONDS,
 *    400 days), since it has to outlive the session row, which use renews (sessions.ts); the device's, for as long
 *    (setDeviceCookie(): since slice SI-5b use renews the device's row too, through the session, which names it), and
 *    none for an enrolment; and the pending step's, cleared;
 * 7. where to go: for an enrolment, /one-more-step carrying the page asked for, never a family page or the chooser;
 *    otherwise the page asked for (`next`, from the browser, only through landingPath() and withReturnPath(), which
 *    drop anything that is not a parent page of this site) once a family is entered, else the chooser carrying it.
 * `ctx` is the Better Auth endpoint that is finishing the sign-in; `email` is the address the sign-in was proved with
 * (the one the password was checked for, as the pending step holds it; what the set read under the person's lock for a link).
 */
export async function finishParentSignin(ctx: GenericEndpointContext,
  o: { parentId: string; email: string; proof: SigninProof; ip: string | null; next?: string }): Promise<SigninFinish> {
  const [u] = await db.select({ id: parentAuthUser.id }).from(parentAuthUser).where(eq(parentAuthUser.parentId, o.parentId));
  const user = u ? await ctx.context.internalAdapter.findUserById(u.id) : null;
  if (!user) return REFUSED;
  const session = await whileFinishing(() => ctx.context.internalAdapter.createSession(user.id, false, { familyId: null }));
  const enrolling = "enrol" in o.proof;
  if (enrolling) {
    // Strict's enrolment: the session is enrolling from the moment it exists, before its last check and any cookie.
    await db.update(parentAuthSession).set({ enrolUntil: new Date(Date.now() + ENROL_WINDOW_MS) })
      .where(and(eq(parentAuthSession.id, session.id), eq(parentAuthSession.userId, user.id)));
  }
  if (!(await signinStands(o.parentId, o.email, o.ip, o.proof))) {
    await ctx.context.internalAdapter.deleteSession(session.token);
    return REFUSED;
  }
  const { familyId, sessionEnded } = await completeParentSignin(o.parentId, o.ip, session.id, { enrolling });
  if (sessionEnded) return REFUSED;   // ended while it was being made: no cookie for it
  const device: StrongDevice = "deviceId" in o.proof ? { deviceId: o.proof.deviceId, token: readDeviceToken(ctx) } : "alone" in o.proof ? { none: true }
    : { remember: true, token: readDeviceToken(ctx), account: "account" in o.proof };
  const now = new Date();
  // An enrolment proved no second step and no device: nothing is remembered and the session is not stamped strong.
  const strong = enrolling ? NOTHING_REMEMBERED : await recordStrongSignin({ parentId: o.parentId, email: o.email, sessionId: session.id, device, ip: o.ip, now });
  if (!strong.ok) {
    await ctx.context.internalAdapter.deleteSession(session.token);
    return REFUSED;
  }
  await setSessionCookie(ctx, { session, user }, false, { maxAge: PARENT_SESSION_COOKIE_SECONDS });
  if (strong.cookie) setDeviceCookie(ctx, strong.cookie, now);
  clearPendingStep(ctx);
  if (enrolling) return { ok: true, next: withReturnPath("/one-more-step", o.next) };
  return { ok: true, next: familyId ? landingPath(o.next) : withReturnPath("/choose-family", o.next) };
}
