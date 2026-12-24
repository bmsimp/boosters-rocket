// The Stripe store's line on the Health page (slot `health`; the store sales tax spec, section 7): drawn only while the
// club's store is in Stripe with Stripe Tax on and Stripe says its tax setup isn't finished, since families can't check
// out then. In every other case there is no line, and unless tax is on Stripe is asked nothing. The Settings pages draw
// Health's lines too, so it gives up after 3 seconds, and an answer that doesn't come draws no line. Staff code only.
import "server-only";
import type { HealthLine } from "@/lib/health/report";
import { storedWhere } from "@/lib/store/where";
import { stripeAddsTax, stripeKey } from "./keys";
import { taxSettings } from "./tax-setup";

const GIVE_UP_MS = 3000;

export async function stripeHealthLines(): Promise<HealthLine[]> {
  if ((await storedWhere()) !== "stripe" || !(await stripeAddsTax())) return [];
  let key: string;
  try { key = (await stripeKey()).key; } catch { return []; }
  if ((await taxSettings(key, GIVE_UP_MS)) !== "pending") return [];
  return [{ key: "stripe", title: "Stripe", state: "attention", word: "Needs attention", says: "Stripe can't work out sales tax, so families can't check out.",
    times: [], notes: [], fix: { href: "/staff/settings/store", label: "Open Settings, Store" } }];
}
