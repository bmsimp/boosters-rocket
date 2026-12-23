// What `dues.service` holds, as stored (./rules.ts, DUES_SERVICE_KEY): written by ./set-service.ts alone. It names no family.
import "server-only";
import { eq } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { setting } from "@/lib/db/schema";
import { DUES_SERVICE_KEY } from "./rules";

/** The key of the plugin chosen for dues, on or not; "none" when nothing is stored. */
export async function storedDuesService(tx?: Tx): Promise<string> {
  const [row] = await (tx ?? db).select({ value: setting.value }).from(setting).where(eq(setting.key, DUES_SERVICE_KEY));
  const service = (row?.value as { service?: unknown } | null | undefined)?.service;
  return typeof service === "string" ? service : "none";
}
