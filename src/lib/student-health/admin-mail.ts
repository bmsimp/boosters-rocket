// Staff only: the two mails about students' health details, to Admins alone. Neither names a student or says what is kept.
import "server-only";
import { and, eq, ne } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { role, roleAssignment, staffUser } from "@/lib/db/schema";
import { healthDeletedMessage, healthReaderMessage } from "@/lib/mail/messages";
import { currentBrand, sendMail } from "@/lib/mail/send";
import type { HealthOp } from "./setting";

const admins = (not?: string) => db.select({ email: staffUser.email }).from(staffUser)
  .innerJoin(roleAssignment, eq(roleAssignment.staffUserId, staffUser.id)).innerJoin(role, and(eq(role.id, roleAssignment.roleId), eq(role.key, "admin")))
  .where(and(eq(staffUser.status, "active"), not ? ne(staffUser.id, not) : undefined));

/** Every Admin but the one who pressed is told who can read from now on. A mail that fails is audited by the sender and stops nothing. */
export async function tellAdminsOfReaders(added: readonly { id: string; name: string }[], op: HealthOp): Promise<void> {
  if (added.length === 0) return;
  const brand = await currentBrand();
  for (const { email } of await admins(op.staffUserId)) {
    await sendMail(healthReaderMessage(brand, email, { readers: added.map((a) => a.name), by: op.name }), { purpose: "health_reader", actor: op.actor, ip: op.ip });
  }
}

export async function tellAdminsOfDeletion(on: string, onAgain = false): Promise<void> {
  const brand = await currentBrand();
  for (const { email } of await admins()) await sendMail(healthDeletedMessage(brand, email, { on, onAgain }), { purpose: "health_deleted" });
}
