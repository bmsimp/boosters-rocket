// Staff only: what the club uses a payment service for (docs/superpowers/specs/2026-12-21-online-dues-payment-design.md,
// section 4, "One service, two uses"): its store, its dues or both, for the words staff read about it on Settings and
// Health. By the two settings alone (`store.where`, `dues.service`), asked only of a service that is on. It names no family.
import "server-only";
import { storedWhere } from "@/lib/store/where";
import { storedDuesService } from "./stored";

export type ServiceUse = "store" | "dues" | "both";

/** The store when neither names it: a service is on for one of them, and the store is what it was first for. */
export async function serviceUse(key: string): Promise<ServiceUse> {
  const [store, dues] = await Promise.all([storedWhere(), storedDuesService()]);
  return dues !== key ? "store" : store === key ? "both" : "dues";
}
