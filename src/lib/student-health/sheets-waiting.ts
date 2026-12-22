// Whether any printed trip sheet still waits to be marked destroyed. A module of its own, for the guard, which every
// page imports: it reads no student.
import "server-only";
import { isNull } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { healthSheet } from "@/lib/db/schema";

export async function sheetsWaiting(): Promise<boolean> {
  return (await db.select({ id: healthSheet.id }).from(healthSheet).where(isNull(healthSheet.destroyedAt)).limit(1)).length > 0;
}
