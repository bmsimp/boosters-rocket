import { eq, sql } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { role, roleAssignment, staffUser } from "@/lib/db/schema";
import { getSetupState } from "@/lib/setup/state";
import { writeAudit } from "@/lib/audit/log";

/** Number of active staff who hold the built-in Admin role. Invited (not yet signed in) and disabled people do not count. */
export async function adminCount(tx?: Tx): Promise<number> {
  const rows = await (tx ?? db).execute<{ n: number }>(sql`
    SELECT count(*)::int AS n FROM role_assignment ra
    JOIN role r ON r.id = ra.role_id JOIN staff_user s ON s.id = ra.staff_user_id
    WHERE r.key = 'admin' AND s.status = 'active'`);
  const first = Array.from(rows as ArrayLike<{ n: number }>)[0];
  return Number(first?.n ?? 0);
}

/** The lock every change of who is an Admin takes, first of all its locks but `booster.auth_provider`. */
export const lockAdmins = (tx: Tx) => tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('booster.admins'))`);

/** The lock whatever makes the first Admin takes (docs/agents/sign-in.md has the order), so two ways at once make one. */
export const lockFirstAdmin = (tx: Tx) => tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('booster.bootstrap_admin'))`);

/** Whether anyone holds the Admin role, whatever their status: with nobody, the club is new. */
export async function anyoneIsAdmin(q: Pick<typeof db, "select"> = db): Promise<boolean> {
  const [one] = await q.select({ id: roleAssignment.staffUserId }).from(roleAssignment).innerJoin(role, eq(role.id, roleAssignment.roleId)).where(eq(role.key, "admin")).limit(1);
  return one !== undefined;
}

/**
 * The first Admin's staff record and role, with their audit row, in the caller's transaction, which holds the lock above
 * and found that they may be made. A record already there keeps its own name unless it was only ever the email.
 */
export async function makeFirstAdmin(tx: Tx, who: { email: string; name: string }, ip: string | null = null): Promise<typeof staffUser.$inferSelect> {
  const [adminRole] = await tx.select().from(role).where(eq(role.key, "admin"));
  if (!adminRole) throw new Error("Admin role missing");
  const [s] = await tx.insert(staffUser).values({ email: who.email, name: who.name, status: "active" })
    .onConflictDoUpdate({ target: staffUser.email, set: { status: "active", updatedAt: new Date(),
      name: sql`CASE WHEN ${staffUser.name} = ${staffUser.email} THEN ${who.name} ELSE ${staffUser.name} END` } }).returning();
  await tx.insert(roleAssignment).values({ roleId: adminRole.id, staffUserId: s!.id }).onConflictDoNothing();
  await writeAudit({ actor: { door: "system", id: null, label: "bootstrap" }, action: "admin.bootstrap",
    targetType: "staff_user", targetId: s!.id, after: { email: who.email, name: s!.name, role: "Admin" }, ip }, tx);
  return s!;
}

/** Creates the first Admin while setup is open at the Admin step, if `email` is the Admin email setup recorded and no Admin exists. */
export async function claimBootstrapAdmin(email: string): Promise<string | null> {
  const got = email.trim().toLowerCase();
  return db.transaction(async (tx) => {
    await lockFirstAdmin(tx);
    const setup = await getSetupState(tx);
    if (setup.status !== "open" || setup.step !== "admin" || !setup.adminEmail || setup.adminEmail !== got) return null;
    if ((await adminCount(tx)) > 0) return null;
    // The name setup asked for.
    return (await makeFirstAdmin(tx, { email: got, name: setup.adminName ?? got })).id;
  });
}
