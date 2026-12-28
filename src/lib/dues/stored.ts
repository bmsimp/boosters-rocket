// What `dues.service` and `dues.fee_cents` hold, as stored (./rules.ts): written by ./set-service.ts alone. They name no family.
import "server-only";
import { eq } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { setting } from "@/lib/db/schema";
import { DUES_FEE_KEY, DUES_SERVICE_KEY, MAX_FEE_CENTS } from "./rules";

/** The key of the plugin chosen for dues, on or not; "none" when nothing is stored. */
export async function storedDuesService(tx?: Tx): Promise<string> {
  const [row] = await (tx ?? db).select({ value: setting.value }).from(setting).where(eq(setting.key, DUES_SERVICE_KEY));
  const service = (row?.value as { service?: unknown } | null | undefined)?.service;
  return typeof service === "string" ? service : "none";
}

/** The club's flat fee on each online payment, in cents; 0 when there is none, or when what is stored can't be one. */
export async function storedDuesFee(tx?: Tx): Promise<number> {
  const [row] = await (tx ?? db).select({ value: setting.value }).from(setting).where(eq(setting.key, DUES_FEE_KEY));
  const cents = (row?.value as { cents?: unknown } | null | undefined)?.cents;
  return typeof cents === "number" && Number.isInteger(cents) && cents > 0 && cents <= MAX_FEE_CENTS ? cents : 0;
}
