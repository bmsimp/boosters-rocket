// QuickBooks' status on Settings (the slot `settings.status`): its row on the Integrations page, the page's badge, the
// rail and the Overview. It takes in its Health line too (a change stuck on its way there, a check that failed), so none
// of them says "Connected" while the page itself says it needs attention. Nothing here is a secret, a family's data or
// QuickBooks text.
import type { HealthLine } from "@/lib/health/report";
import type { SettingsStatus } from "@/plugins/types";
import { connectionView } from "./connection/connection";
import { quickbooksProblems } from "./health";

export async function quickbooksStatus(lines: readonly HealthLine[]): Promise<SettingsStatus> {
  const [conn, problems] = await Promise.all([connectionView(), quickbooksProblems()]);
  const health = lines.find((l) => l.key === "quickbooks");
  const status: SettingsStatus["status"] = !conn.configured ? { tone: "neutral", words: "Not set up" }
    : !conn.connected ? { tone: "due", words: "Not connected" }
    : problems.length || health?.state === "attention" ? { tone: "due", words: "Needs attention" }
    : { tone: "done", words: "Connected" };
  return { status, badge: conn.configured && conn.environment === "sandbox" ? "Sandbox" : null };
}
