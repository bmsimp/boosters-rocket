// Whether the club's Stripe account can work out sales tax (docs/superpowers/specs/2026-12-22-store-sales-tax-design.md,
// section 4): its tax settings, and whether it has any place where it collects tax. Asked of Stripe each time and kept
// nowhere, and answered in a word of ours alone: no address, no registration and no text of Stripe's leaves here. A
// checkout Stripe refused reads the settings again (./checkout.ts), so this is parent code (PARENT_CODE_ELSEWHERE in
// tests/integration/page-guards.test.ts): it is given the key, and reads no family's data.
import "server-only";
import { field, str, stripeCall, StripeError } from "./api";

/** Stripe can work tax out ("active"), its setup isn't finished ("pending"), the key may not read it, or it isn't known just now. */
export type TaxSettings = "active" | "pending" | "denied" | "unknown";
/** Whether the account has an active registration, a place where it collects tax. */
export type TaxPlaces = "some" | "none" | "denied" | "unknown";

/** A key Stripe doesn't take, or that isn't allowed the read, is "denied"; anything else that failed isn't known. */
const failed = (e: unknown): "denied" | "unknown" => (e instanceof StripeError && (e.code === "permission" || e.code === "unauthorized") ? "denied" : "unknown");

export async function taxSettings(key: string, timeoutMs?: number): Promise<TaxSettings> {
  try {
    const status = str(await stripeCall(key, "GET", "/v1/tax/settings", { timeoutMs }), "status");
    return status === "active" || status === "pending" ? status : "unknown";
  } catch (e) {
    return failed(e);
  }
}

export async function taxPlaces(key: string, timeoutMs?: number): Promise<TaxPlaces> {
  try {
    const data = field(await stripeCall(key, "GET", "/v1/tax/registrations", { query: { status: "active", limit: 1 }, timeoutMs }), "data");
    return !Array.isArray(data) ? "unknown" : data.length > 0 ? "some" : "none";
  } catch (e) {
    return failed(e);
  }
}
