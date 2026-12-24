// The Square store plugin's line on the Health page and its status on Settings (slots `health` and `settings.status`):
// whether Square is connected, through which way, and the code of its last failure, in fixed words. Square's own words
// (the seller's name) are drawn as text only. Staff code only.
import "server-only";
import type { HealthLine } from "@/lib/health/report";
import type { SettingsStatus } from "@/plugins/types";
import { serviceUse, type ServiceUse } from "@/lib/dues/service-use";
import { squareRow, UNREAD_DUES } from "./connection";

/** What not being connected stops, by what the club uses Square for. */
const UNCONNECTED: Record<ServiceUse, string> = {
  store: "The club's store is in Square, but Square isn't connected, so families can't pay for orders.",
  dues: "Families pay their dues on Square, but Square isn't connected, so they can't pay online.",
  both: "The club's store is in Square and families pay their dues there, but Square isn't connected, so they can't pay for orders or dues.",
};

/** What each recorded failure means, in words an Admin can act on. */
function failureWords(code: string): string {
  if (code.startsWith(UNREAD_DUES)) return "The portal couldn't read a dues payment on Square. Compare Dues payments with Square.";
  if (code.endsWith("_unauthorized") || code.endsWith("_forbidden")) return "Square no longer accepts the portal's access. Connect Square again.";
  if (code.endsWith("_unreadable")) return "The portal couldn't read Square's answer, or its saved keys can't be opened with this server's encryption key.";
  if (code.endsWith("_busy")) return "Square asked the portal to slow down. It will try again.";
  return "The portal couldn't reach Square. It will try again.";
}

export async function squareHealthLines(): Promise<HealthLine[]> {
  const [r, use] = await Promise.all([squareRow(), serviceUse("square")]);
  if (!r?.tokenMode) {
    return [{ key: "square", title: "Square", state: "attention", word: "Not connected", says: UNCONNECTED[use], times: [], notes: [],
      fix: { href: "/staff/settings/square", label: "Connect Square" } }];
  }
  const settings = use === "dues" ? { href: "/staff/settings/square", label: "Open Square settings" } : { href: "/staff/settings/store", label: "Open Settings, Store" };
  const failing = Boolean(r.lastError && r.lastErrorAt && (!r.connectedAt || r.lastErrorAt > r.connectedAt));
  const fix = failing && r.lastError!.startsWith(UNREAD_DUES) ? { href: "/staff/payments", label: "Open Dues payments" } : settings;
  const through = r.tokenMode === "relay" ? "through Boosters Rocket" : "with the club's own Square app";
  return [{
    key: "square", title: "Square", state: failing ? "attention" : "ok", word: failing ? "Needs attention" : "Connected",
    says: failing ? failureWords(r.lastError!) : `Connected ${through}${r.tokenEnvironment === "sandbox" ? ", to Square's sandbox" : ""}.`,
    times: [{ label: "Connected", at: r.connectedAt?.toISOString() ?? null }, ...(failing ? [{ label: "Last failed", at: r.lastErrorAt!.toISOString() }] : [])],
    notes: [], fix,
  }];
}

/** Its row on Settings, Integrations: connected, not connected, or its Health line's attention. */
export async function squareSettingsStatus(health: readonly HealthLine[]): Promise<SettingsStatus> {
  const line = health.find((l) => l.key === "square");
  const r = await squareRow();
  const badge = r?.tokenEnvironment === "sandbox" ? "Sandbox" : null;
  if (!r?.tokenMode) return { status: { tone: "neutral", words: "Not connected" }, badge };
  return line?.state === "attention" ? { status: { tone: "due", words: "Needs attention" }, badge } : { status: { tone: "done", words: "Connected" }, badge };
}
