// Privacy: who hears that a student can't make an event (docs/superpowers/specs/2026-12-22-cant-make-it-design.md,
// section 4): the staff member the event names, only while they are active staff who may open the list. Read afresh each
// time: when the event is saved, when a parent's page names them, when a parent presses, and before each email. It
// answers with their name alone, never an address, so parent code may import it (PARENT_CODE_ELSEWHERE in
// tests/integration/page-guards.test.ts); the choice staff are offered is ./attendance.ts's.
import "server-only";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { staffUser } from "@/lib/db/schema";
import { mailWorking } from "@/lib/mail/settings";
import { can, effectivePermissions } from "@/lib/permissions/effective";

/** The person's name while they may be told: active staff who may see the event and who can't make it; null otherwise. */
export async function mayBeTold(staffUserId: string | null): Promise<{ name: string } | null> {
  if (staffUserId === null) return null;
  const [s] = await db.select({ name: staffUser.name, status: staffUser.status }).from(staffUser).where(eq(staffUser.id, staffUserId));
  if (!s || s.status !== "active") return null;
  const e = await effectivePermissions(staffUserId);
  return can(e, "Calendar.Event.Read") && can(e, "Calendar.Attendance.Read") ? { name: s.name.trim() || "a member of staff" } : null;
}

/** Whom a family is told will be emailed: the person while they may be told and outgoing mail works, so a page never names someone no email reaches. */
export async function toldName(staffUserId: string | null): Promise<string | null> {
  const person = await mayBeTold(staffUserId);
  return person && (await mailWorking()) ? person.name : null;
}
