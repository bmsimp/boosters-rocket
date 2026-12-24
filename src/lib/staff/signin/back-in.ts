// Get an Admin back in (the staff sign-in spec, section 5): on a setup page reopened from the server, a browser that has
// entered the setup code gives an Admin a new passkey, or a new password and authenticator app, with no mail and no
// Microsoft or Google needed. It makes nobody an Admin and adds nobody. The old sign-in stays until the new one is
// complete, and goes in the transaction that saves the new one and closes setup, so a code lets one Admin back in, once.
// Server only.
import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { and, eq, ne, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { role, roleAssignment, staffAuthUser, staffUser } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { normalizeEmail } from "@/lib/email";
import { takeRateLimit } from "@/lib/parents/rate-limit";
import { readStoredCode } from "@/lib/setup/code";
import { setupUnlockIn, unlockedLongAgo, type SetupUnlock } from "@/lib/setup/session";
import { clearSetupStatusCache, closeSetup, getSetupState } from "@/lib/setup/state";
import { env } from "@/env";
import { STAFF_SIGNIN_COPY as COPY } from "./copy";
import { holdAdmins } from "./last-admin";
import { dropUnusedStaffLinks } from "./links";
import { MOST_STAFF_ADDRESS } from "./password-signin";
import { bindNewAccount, type SetUpWay } from "./setup";
import { holdSwitch, portalSigninOn } from "./state";

const SETUP: Actor = { door: "system", id: null, label: "setup" };
type No = { ok: false; errors: string[] };
type Admin = { id: string; name: string; email: string };
type Reader = Pick<typeof db, "select">;

const keyed = (what: string) => createHmac("sha256", env.BETTER_AUTH_SECRET).update(what).digest("hex");
/**
 * What the passkey's challenge and the waiting password are made for: this Admin, in this setup code's session. Signed
 * over the code's hash, so another code's, an earlier one's, another Admin's, a link's and Your account's are all refused.
 */
const contextOf = (u: SetupUnlock, staffUserId: string) => `back-in.${staffUserId}.${u.unlockedAt}.${keyed(`staff-back-in:${u.codeHash}:${u.unlockedAt}:${staffUserId}`)}`;
/** Whom a context names, made for this session of this code; null for anything else. */
function personOf(context: unknown, u: SetupUnlock): string | null {
  if (typeof context !== "string" || context.length > 200) return null;
  const id = /^back-in\.([0-9a-f-]{36})\./.exec(context)?.[1];
  if (!id) return null;
  const given = Buffer.from(context), made = Buffer.from(contextOf(u, id));
  return given.length === made.length && timingSafeEqual(given, made) ? id : null;
}

/** An Admin whose sign-in isn't turned off: one who never signed in counts too. */
const anAdmin = and(eq(role.key, "admin"), ne(staffUser.status, "disabled"));
async function adminWho(q: Reader, which: { id: string } | { email: string }): Promise<Admin | null> {
  const [p] = await q.select({ id: staffUser.id, name: staffUser.name, email: staffUser.email }).from(staffUser)
    .innerJoin(roleAssignment, eq(roleAssignment.staffUserId, staffUser.id)).innerJoin(role, eq(role.id, roleAssignment.roleId))
    .where(and(anAdmin, "id" in which ? eq(staffUser.id, which.id) : eq(staffUser.email, which.email)));
  return p ?? null;
}

/** Whether the setup page offers it: portal sign-in is on, and there is an Admin. Never on a new installation, whose first Admin is made by ./first-admin.ts. */
export async function backInOffered(): Promise<boolean> {
  if (!(await portalSigninOn())) return false;
  const [one] = await db.select({ id: staffUser.id }).from(staffUser).innerJoin(roleAssignment, eq(roleAssignment.staffUserId, staffUser.id))
    .innerJoin(role, eq(role.id, roleAssignment.roleId)).where(anAdmin).limit(1);
  return one !== undefined;
}

async function refuse(reason: string, who: { id: string } | null, said: string, ip: string | null, extra: Record<string, unknown> = {}): Promise<No> {
  await writeAudit({ actor: SETUP, action: "staff.signin.back_in_refused", ...(who ? { targetType: "staff_user", targetId: who.id } : {}), after: { reason, ...extra }, ip });
  return { ok: false, errors: [said] };
}
/** One count for the code, whoever presses, before anything is read. The first Admin's set-up (./first-admin.ts) counts in it too. */
export const takeSetupPress = (u: SetupUnlock, now: Date) => takeRateLimit("staff_back_in", keyed(`staff-back-in-try:${u.codeHash}`), now);
async function limited(u: SetupUnlock, ip: string | null, now: Date): Promise<No | null> {
  const take = await takeSetupPress(u, now);
  return take === "taken" ? null : take === "first_refusal" ? refuse("rate_limited", null, COPY.tooManyTries, ip) : { ok: false, errors: [COPY.tooManyTries] };
}

/** The first press: an Admin's email. Anyone else's, and nobody's, gets one answer, and a row with no address in it. */
export async function startBackIn(u: SetupUnlock, rawEmail: unknown, o: { ip: string | null; now?: Date }): Promise<{ ok: true; context: string } | No> {
  const stop = await limited(u, o.ip, o.now ?? new Date());
  if (stop) return stop;
  const email = typeof rawEmail === "string" && rawEmail.length <= MOST_STAFF_ADDRESS ? normalizeEmail(rawEmail) : null;
  if (!(await portalSigninOn())) return refuse("portal_signin_off", null, COPY.backInGone, o.ip);
  const p = email ? await adminWho(db, { email }) : null;
  return p ? { ok: true, context: contextOf(u, p.id) } : refuse("not_an_admin", null, COPY.backInNotAdmin, o.ip);
}

/* ---- The passkey library's options, asked by the browser itself ---- */

/** Whether the options may be made for this context: this request's own browser entered the code that is good now. */
export async function backInMayAsk(context: string | null, cookieHeader: string | null): Promise<boolean> {
  const u = await setupUnlockIn(cookieHeader);
  const id = u && personOf(context, u);
  return Boolean(id && (await portalSigninOn()) && (await adminWho(db, { id })));
}
/** The Admin a context names, for the options, or null. The library gives the context alone, so the session is read from it and checked against the code. */
export async function adminOfBackIn(context: string | null | undefined, now = Date.now()): Promise<Admin | null> {
  const unlockedAt = Number(context?.split(".")[2]);
  if (!context?.startsWith("back-in.") || !Number.isSafeInteger(unlockedAt) || unlockedLongAgo(unlockedAt, now)) return null;
  const code = (await getSetupState()).status === "open" ? await readStoredCode() : null;
  const id = code && personOf(context, { codeHash: code.hash, unlockedAt });
  return id && (await portalSigninOn()) ? adminWho(db, { id }) : null;
}

/* ---- Setting it up ---- */

/**
 * The set-up's own presses (./setup.ts, ./setup-password.ts), guarded by this setup code's session in place of a link.
 * The end is one transaction, in the order of ./state.ts and then setup's own lock: setup still open with this same code,
 * so two presses at once let one through; the person still an Admin; their new account made and bound; the old one gone,
 * and with it everything they signed in with and every session; their unused links gone; setup finished and its code
 * void; and the audit row, which is what the other Admins' staff home reads.
 */
export const backInWay = (u: SetupUnlock): SetUpWay => ({
  refuse,
  take: async (given, o) => {
    const stop = await limited(u, o.ip, o.now);
    if (stop) return stop;
    const id = personOf(given, u);
    if (!id) return refuse("other_context", null, COPY.backInGone, o.ip);
    const p = (await portalSigninOn()) ? await adminWho(db, { id }) : null;
    return p ? { ok: true, hash: given as string, who: { id: p.id, email: p.email } } : refuse("not_an_admin", { id }, COPY.backInGone, o.ip);
  },
  complete: async (link, o, write) => {
    const { who } = link;
    const out = await db.transaction(async (tx) => {
      await holdAdmins(tx);
      const on = await holdSwitch(tx, "share");
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('booster.setup'))`);
      const gone = (reason: string) => ({ refused: { reason, said: COPY.backInGone as string } });
      if (!on) return gone("portal_signin_off");
      const code = (await getSetupState(tx)).status === "open" ? await readStoredCode(tx) : null;
      if (code?.hash !== u.codeHash || unlockedLongAgo(u.unlockedAt, o.now.getTime())) return gone("setup_ended");
      const [was] = await tx.select({ authUserId: staffUser.authUserId, status: staffUser.status }).from(staffUser).where(eq(staffUser.id, who.id)).for("update");
      const p = await adminWho(tx, { id: who.id });
      if (!p || !was) return gone("not_an_admin");
      const wrote = await bindNewAccount(tx, p, o.now, write);
      if ("refused" in wrote) return wrote;
      if (was.authUserId) await tx.delete(staffAuthUser).where(eq(staffAuthUser.id, was.authUserId));
      const linksRemoved = await dropUnusedStaffLinks(tx, p.id);
      await closeSetup(tx, { actor: SETUP, email: p.email, ip: o.ip });
      await writeAudit({ actor: SETUP, action: "staff.signin.back_in", targetType: "staff_user", targetId: p.id, before: { status: was.status, hadSignIn: was.authUserId !== null },
        after: { ...wrote.after, linksRemoved }, ip: o.ip }, tx);
      return wrote;
    });
    if ("refused" in out) return refuse(out.refused.reason, who, out.refused.said, o.ip, o.extra);
    clearSetupStatusCache();
    return { ok: true, made: out.made };
  },
});
