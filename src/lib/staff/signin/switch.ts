// Portal sign-in's switch (the staff sign-in spec, section 7), on Settings, Staff sign-in: Settings.SignIn.ReadWrite,
// which only an Admin holds. Server only.
import "server-only";
import { asc, count, eq, inArray, sql } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { setting, staffAuthUser, staffSigninToken, staffUser } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { anyoneIsAdmin, lockFirstAdmin } from "@/lib/auth/bootstrap";
import { workingStaffProviders } from "@/lib/auth/providers";
import { getSetupState } from "@/lib/setup/state";
import { dropHealthReader } from "@/lib/student-health/readers";
import { holdAdmins } from "./last-admin";
import { PORTAL_SIGNIN_READY } from "./release";
import { holdSwitch, isPortalAccount, PORTAL_SIGNIN_SETTING, portalSigninOn } from "./state";
import { anAdminCouldGetIn } from "./ways-in";

const PERMISSION = "Settings.SignIn.ReadWrite";
export type SwitchOutcome = { ok: true; message: string } | { ok: false; errors: string[] };
type Opts = { actor: Actor; ip: string | null };

/** What the settings card shows: whether it is on, whether this release lets it be turned on, and how many people use it. */
export async function portalSigninView(): Promise<{ on: boolean; ready: boolean; people: number }> {
  const [on, [n]] = await Promise.all([portalSigninOn(), db.select({ n: count() }).from(staffUser)
    .where(isPortalAccount(staffUser.authUserId))]);
  return { on, ready: PORTAL_SIGNIN_READY, people: Number(n?.n ?? 0) };
}

const store = (on: boolean) => ({ key: PORTAL_SIGNIN_SETTING, value: { on } });

/** Turns it on, in a release that is ready for it (./release.ts): refused before anything is written otherwise. */
export async function turnOnPortalSignin(o: Opts): Promise<SwitchOutcome> {
  if (!PORTAL_SIGNIN_READY) return { ok: false, errors: ["Portal sign-in can't be turned on in this version."] };
  return db.transaction(async (tx) => {
    if (await holdSwitch(tx, "alone")) return { ok: true as const, message: "Portal sign-in is on." };
    await tx.insert(setting).values(store(true)).onConflictDoUpdate({ target: setting.key, set: { value: { on: true }, updatedAt: new Date() } });
    await writeAudit({ actor: o.actor, action: "staff.portal_signin.on", permission: PERMISSION, targetType: "setting", targetId: PORTAL_SIGNIN_SETTING,
      before: { on: false }, after: { on: true }, ip: o.ip }, tx);
    return { ok: true as const, message: "Portal sign-in is on." };
  });
}

/**
 * Whether this is a new club whose portal sign-in starts on (section 7 of the spec) and isn't written yet: setup is
 * open, nobody holds the Admin role, whatever their status, and no choice is stored, not even off. Reading it changes nothing.
 */
export async function newClubStartsOn(q: Tx | typeof db = db): Promise<boolean> {
  if (!PORTAL_SIGNIN_READY) return false;
  const [stored] = await q.select({ key: setting.key }).from(setting).where(eq(setting.key, PORTAL_SIGNIN_SETTING));
  return !stored && (await getSetupState(q as Tx)).status === "open" && !(await anyoneIsAdmin(q));
}
/** What setup's pages go by: portal sign-in is on, or is about to be, in a new club. */
export const onDuringSetup = async (): Promise<boolean> => (await portalSigninOn()) || newClubStartsOn();

/**
 * Writes it on for a new club, once: when setup goes on from its staff sign-in step, or saves the first Admin, whichever
 * is first (src/app/setup/). Every other club, one whose setup was reopened included, is left as it is.
 */
export async function startNewClubWithPortalSignin(ip: string | null): Promise<void> {
  if (!(await newClubStartsOn())) return;
  await db.transaction(async (tx) => {
    await holdAdmins(tx);
    await holdSwitch(tx, "alone");
    await lockFirstAdmin(tx);
    if (!(await newClubStartsOn(tx))) return;
    await tx.insert(setting).values(store(true));
    await writeAudit({ actor: { door: "system", id: null, label: "setup" }, action: "staff.portal_signin.on", targetType: "setting", targetId: PORTAL_SIGNIN_SETTING,
      before: { on: false }, after: { on: true, newClub: true }, ip }, tx);
  });
}

/**
 * Turns it off. Refused when no active Admin could still get in with Microsoft or Google. Otherwise everyone who used it
 * loses what they set up (their sign-in account, and with it their passkeys, password, app, codes and sessions) and every unused set-up link
 * goes, so each may sign in with Microsoft or Google at once, as someone newly added does: they count as not yet signed
 * in (`invited`) until then, so an Admin among them isn't counted as one who could get in. One transaction, one row
 * naming whom it touched.
 */
export async function turnOffPortalSignin(o: Opts): Promise<SwitchOutcome> {
  return db.transaction(async (tx) => {
    await holdAdmins(tx);
    if (!(await holdSwitch(tx, "alone"))) return { ok: true as const, message: "Portal sign-in is off." };
    if (!(await anAdminCouldGetIn(tx, { providers: await workingStaffProviders(tx), portal: false }))) {
      await writeAudit({ actor: o.actor, action: "staff.portal_signin.off_refused", permission: PERMISSION, targetType: "setting", targetId: PORTAL_SIGNIN_SETTING,
        after: { reason: "no_admin_could_sign_in" }, ip: o.ip }, tx);
      return { ok: false as const, errors: ["No Admin could sign in after this. An Admin who signs in with Microsoft or Google has to be added, and sign in once, first."] };
    }
    // In id order, as every write that holds several staff members' rows takes them (setReaders(), src/lib/student-health/setting.ts).
    const people = await tx.select({ id: staffUser.id, authUserId: staffUser.authUserId }).from(staffUser)
      .where(isPortalAccount(staffUser.authUserId)).orderBy(asc(staffUser.id)).for("update");
    if (people.length) {
      await tx.update(staffUser).set({ authUserId: null, status: sql`CASE WHEN ${staffUser.status} = 'active' THEN 'invited' ELSE ${staffUser.status} END`, updatedAt: new Date() }).where(inArray(staffUser.id, people.map((p) => p.id)));
      // No longer active staff, so no longer readers of students' health details: an Admin names them again.
      for (const p of people) await dropHealthReader(tx, p.id, o);
      await tx.delete(staffAuthUser).where(inArray(staffAuthUser.id, people.map((p) => p.authUserId!)));
    }
    const links = await tx.delete(staffSigninToken).returning({ id: staffSigninToken.id });
    await tx.insert(setting).values(store(false)).onConflictDoUpdate({ target: setting.key, set: { value: { on: false }, updatedAt: new Date() } });
    await writeAudit({ actor: o.actor, action: "staff.portal_signin.off", permission: PERMISSION, targetType: "setting", targetId: PORTAL_SIGNIN_SETTING,
      before: { on: true, people: people.map((p) => p.id) }, after: { on: false, linksRemoved: links.length }, ip: o.ip }, tx);
    return { ok: true as const, message: "Portal sign-in is off." };
  });
}
