// A new club's first Admin sets up their sign-in on setup's last step (the staff sign-in spec, section 6): a passkey, or a
// password and an authenticator app, with no email to wait for, since the setup code already proves they control the
// server. Nothing is saved for them but the name and email setup asks for until the sign-in is complete; then one
// transaction makes the staff record, the Admin role and the sign-in, and finishes setup. It signs nobody in. Once
// anyone holds the Admin role it is over, and an Admin who is locked out is let back in by ./back-in.ts. Server only.
import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { eq } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { staffAuthUser, staffUser } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { anyoneIsAdmin, lockFirstAdmin, makeFirstAdmin } from "@/lib/auth/bootstrap";
import { mailWorking } from "@/lib/mail/settings";
import { preparePushKeys } from "@/lib/push/keys";
import { booksStepOwed } from "@/lib/setup/books";
import { clubSaved } from "@/lib/setup/club-step";
import { readStoredCode } from "@/lib/setup/code";
import { setupUnlockIn, unlockedLongAgo, type SetupUnlock } from "@/lib/setup/session";
import { clearSetupStatusCache, closeSetup, getSetupState, holdSetup, saveFirstAdmin } from "@/lib/setup/state";
import { env } from "@/env";
import { takeSetupPress } from "./back-in";
import { STAFF_SIGNIN_COPY as COPY } from "./copy";
import { holdAdmins } from "./last-admin";
import { dropUnusedStaffLinks } from "./links";
import { MOST_STAFF_ADDRESS } from "./password-signin";
import { bindNewAccount, type SetUpWay } from "./setup";
import { holdSwitch, portalSigninOn } from "./state";
import { onDuringSetup, startNewClubWithPortalSignin } from "./switch";

const SETUP: Actor = { door: "system", id: null, label: "setup" };
type No = { ok: false; errors: string[] };
type Saved = { name: string; email: string };
/** They have no staff record until the end, so no id: this stands for them to the passkey library, which has no passkey under it. */
const NOT_YET = "first-admin";

/** The name and email setup has saved, or null while it has none. */
async function savedAdmin(q?: Tx): Promise<Saved | null> {
  const s = await getSetupState(q);
  return s.status === "open" && s.adminName && s.adminEmail ? { name: s.adminName, email: s.adminEmail } : null;
}
/**
 * What the passkey's challenge and the waiting password are made for: this saved name and email, in this setup code's
 * session. A corrected email, another code's session, a link, Your account and Get an Admin back in all make another.
 * It carries neither the name nor the email, since the browser asks for the challenge with it in an address.
 */
const contextOf = (u: SetupUnlock, who: Saved) => `first-admin.${u.unlockedAt}.${createHmac("sha256", env.BETTER_AUTH_SECRET)
  .update(JSON.stringify(["staff-first-admin", u.codeHash, u.unlockedAt, who.name, who.email])).digest("hex")}`;
/** The saved Admin, when `context` was made for them in this session of this code; null for anything else. */
async function personOf(context: unknown, u: SetupUnlock, q?: Tx): Promise<Saved | null> {
  if (typeof context !== "string" || context.length > 200) return null;
  const who = await savedAdmin(q);
  if (!who) return null;
  const given = Buffer.from(context), made = Buffer.from(contextOf(u, who));
  return given.length === made.length && timingSafeEqual(given, made) ? who : null;
}

type Block = { reason: string; said: string };
/** Why the first Admin can't be made now, or null: asked at every press, and again at the end. */
async function blocked(on: boolean, q?: Tx): Promise<Block | null> {
  if (!on) return { reason: "portal_signin_off", said: COPY.firstGone };
  if (await anyoneIsAdmin(q ?? db)) return { reason: "admin_exists", said: COPY.firstGone };
  if (!(await clubSaved(q ?? db))) return { reason: "club_first", said: "Give the club its name first (step 1)." };
  if (!(await mailWorking(q))) return { reason: "mail_first", said: "Save the mail settings and send a test email before going on." };
  if (await booksStepOwed(q ?? db)) return { reason: "books_first", said: "Choose where the club keeps its books first." };
  return null;
}

/** Whether setup's last step offers it: portal sign-in is on, or starts on, and nobody holds the Admin role. */
export const firstAdminOffered = async (): Promise<boolean> => (await onDuringSetup()) && !(await anyoneIsAdmin());

async function refuse(reason: string, said: string, ip: string | null, extra: Record<string, unknown> = {}): Promise<No> {
  await writeAudit({ actor: SETUP, action: "staff.signin.first_admin_refused", after: { reason, ...extra }, ip });
  return { ok: false, errors: [said] };
}
async function limited(u: SetupUnlock, ip: string | null, now: Date): Promise<No | null> {
  const take = await takeSetupPress(u, now);
  return take === "taken" ? null : take === "first_refusal" ? refuse("rate_limited", COPY.tooManyTries, ip) : { ok: false, errors: [COPY.tooManyTries] };
}

/** "Set up my sign-in": saves the name and email, by the step's own rules, and answers what the set-up is made for. */
export async function startFirstAdmin(u: SetupUnlock, name: unknown, email: unknown, o: { ip: string | null; now?: Date }): Promise<{ ok: true; context: string; email: string } | No> {
  const stop = await limited(u, o.ip, o.now ?? new Date());
  if (stop) return stop;
  const no = await blocked(await onDuringSetup());
  if (no) return refuse(no.reason, no.said, o.ip);
  const saved = await saveFirstAdmin(typeof name === "string" ? name : "", typeof email === "string" && email.length <= MOST_STAFF_ADDRESS ? email : "", o.ip, COPY.firstNoName);
  if (!saved.ok) return refuse((await getSetupState()).status === "open" ? "name_or_email" : "setup_ended", saved.error, o.ip);
  await startNewClubWithPortalSignin(o.ip);
  const who = await savedAdmin();
  return who ? { ok: true, context: contextOf(u, who), email: who.email } : refuse("setup_ended", COPY.firstGone, o.ip);
}

/* ---- The passkey library's options, asked by the browser itself ---- */

/** Whether the options may be made for this context: this request's own browser entered the code that is good now. */
export async function firstAdminMayAsk(context: string | null, cookieHeader: string | null): Promise<boolean> {
  if (!context?.startsWith("first-admin.")) return false;
  const u = await setupUnlockIn(cookieHeader);
  return u !== null && (await personOf(context, u)) !== null && (await blocked(await portalSigninOn())) === null;
}
/** Whom a context is for, for the options, or null. The library gives the context alone, so the session is read from it and checked against the code. */
export async function firstAdminOf(context: string | null | undefined, now = Date.now()): Promise<{ id: string; name: string } | null> {
  const unlockedAt = Number(context?.split(".")[1]);
  if (!context?.startsWith("first-admin.") || !Number.isSafeInteger(unlockedAt) || unlockedLongAgo(unlockedAt, now)) return null;
  const code = await readStoredCode();
  const who = code && (await personOf(context, { codeHash: code.hash, unlockedAt }));
  return who && (await blocked(await portalSigninOn())) === null ? { id: NOT_YET, name: who.name } : null;
}

/* ---- Setting it up ---- */

/** Thrown to undo everything the transaction wrote, the staff record among it, and answer the refusal. */
class Undo extends Error { constructor(readonly block: Block) { super("first_admin_refused"); } }

/**
 * The set-up's own presses (./setup.ts, ./setup-password.ts), guarded by this setup code's session in place of a link.
 * The end is one transaction, in the order of ./state.ts, sharing `booster.bootstrap_admin` with a Microsoft or Google
 * sign-in that would make the first Admin (claimBootstrapAdmin()): setup still open with this same code, the same name
 * and email, and still nothing in the way; the staff record, the role, the new account; setup finished and its code void.
 */
export const firstAdminWay = (u: SetupUnlock): SetUpWay => ({
  refuse: (reason, _who, said, ip, extra) => refuse(reason, said, ip, extra),
  take: async (given, o) => {
    const stop = await limited(u, o.ip, o.now);
    if (stop) return stop;
    const who = await personOf(given, u);
    if (!who) return refuse("other_context", COPY.firstGone, o.ip);
    const no = await blocked(await portalSigninOn());
    return no ? refuse(no.reason, COPY.firstGone, o.ip) : { ok: true, hash: given as string, who: { id: NOT_YET, email: who.email } };
  },
  complete: async (link, o, write) => {
    const out = await db.transaction(async (tx) => {
      await holdAdmins(tx);
      const on = await holdSwitch(tx, "share");
      await lockFirstAdmin(tx);
      await holdSetup(tx);
      const gone = (reason: string) => new Undo({ reason, said: COPY.firstGone });
      const code = (await getSetupState(tx)).status === "open" ? await readStoredCode(tx) : null;
      if (code?.hash !== u.codeHash || unlockedLongAgo(u.unlockedAt, o.now.getTime())) throw gone("setup_ended");
      const who = await personOf(link.hash, u, tx);
      if (!who) throw gone("other_context");
      const no = await blocked(on, tx);
      if (no) throw gone(no.reason);
      // A record already there with this email, such as somebody added before their role was taken away: it is used again.
      const [was] = await tx.select({ status: staffUser.status, authUserId: staffUser.authUserId }).from(staffUser).where(eq(staffUser.email, who.email)).for("update");
      const p = await makeFirstAdmin(tx, who, o.ip);
      const wrote = await bindNewAccount(tx, p, o.now, write);
      if ("refused" in wrote) throw new Undo(wrote.refused);
      // One kind of sign-in each: what a record already there signed in with goes, as when an Admin is let back in.
      if (p.authUserId) await tx.delete(staffAuthUser).where(eq(staffAuthUser.id, p.authUserId));
      const linksRemoved = await dropUnusedStaffLinks(tx, p.id);
      await writeAudit({ actor: SETUP, action: "staff.signin.first_admin", targetType: "staff_user", targetId: p.id,
        ...(was ? { before: { status: was.status, hadSignIn: was.authUserId !== null } } : {}), after: { ...wrote.after, linksRemoved }, ip: o.ip }, tx);
      await closeSetup(tx, { actor: SETUP, email: p.email, ip: o.ip });
      return { made: wrote.made };
    }).catch((e: unknown) => { if (e instanceof Undo) return e; throw e; });
    if (out instanceof Undo) return refuse(out.block.reason, out.block.said, o.ip, o.extra);
    clearSetupStatusCache();
    // As /setup/finish does: it never throws, and a pair it can't make now is made at the worker's next wake.
    await preparePushKeys();
    return { ok: true, made: out.made };
  },
});
