import { requirePluginPage } from "@/lib/guards";
import { can } from "@/lib/permissions/effective";
import { Card, Notice } from "@/app/components/ui";
import { CopyField } from "@/app/components/sign-in-settings/copy-field";
import { squareView, callbackUrl, webhookUrl } from "@/plugins/square/connection";
import { SquareStep } from "@/plugins/square/step";
import { ConnectWayForm, OwnAppForm } from "@/plugins/square/forms";
import { saveSquareAppAction, saveSquareWayAction } from "@/plugins/square/actions";
import { IntegrationHead, IntegrationHealth } from "../integration-head";
import { healthLines, storeRow } from "../statuses";

export const metadata = { title: "Square settings" };
export const dynamic = "force-dynamic";

/** Why a connect didn't start or finish, by the fixed code in the address: anything else shows nothing. */
const WHY: Record<string, string> = {
  not_registered: "This portal isn't registered with Boosters Rocket yet.",
  no_app: "Save the club's Square app's keys first.",
  relay: "Boosters Rocket didn't start the connection. Try again in a few minutes.",
  state: "That connection took too long, or was started by someone else. Press Connect Square again.",
  denied: "Square didn't give the portal access, so nothing changed.",
  square: "Square didn't finish the connection. Press Connect Square again.",
  no_location: "This Square account has no active location, so it can't take orders. Add one in Square, then connect again.",
  currency: "This Square account doesn't take US dollars, so the portal can't use it.",
  dues_waiting: "That Square account or location isn't the one connected now, and dues payments there aren't finished. Connect the same one, or wait until they are paid or closed.",
  orders_waiting: "That Square account or location isn't the one connected now, and orders are waiting for payment there. Connect the same one, or wait until they are paid or closed.",
};

/**
 * Square settings (the store spec's slice P1): an integration's page, a row of Settings, Integrations while the club's
 * store is in Square. Its head with the status, the connection (the same step Store settings draws), how the portal
 * connects and to which Square, and, with the club's own Square app, the addresses to give that app and its keys. An
 * Admin's page alone (Settings.Store.ReadWrite). No saved secret or token is sent to it; it shows no family's data.
 */
export default async function SquareSettingsPage({ searchParams }: { searchParams?: Promise<Record<string, string | string[] | undefined>> } = {}) {
  const ctx = await requirePluginPage("square", "Settings.Store.ReadWrite");
  const asked = (await searchParams)?.error;
  const why = typeof asked === "string" && Object.hasOwn(WHY, asked) ? WHY[asked] : null;
  const [v, row, lines] = await Promise.all([squareView(), storeRow("square"), can(ctx.effective, "Admin.Health.Read") ? healthLines() : []]);
  return (
    <main className="wrap single">
      <IntegrationHead of="square" title="Square" status={row?.status ?? { tone: "neutral", words: "Not connected" }}
        lede="The club's store is in Square: its items, sizes and stock are read from Square, and families pay on Square's own page. No card reaches the portal." />
      {/* Not connected, this page is the fix itself: its head says so, and Health's notice would only say it again. */}
      {v.connected && <IntegrationHealth here="/staff/settings/square" line={lines.find((l) => l.key === "square")} />}
      {why && <Notice tone="warning">{why}</Notice>}
      {v.connected && <Card title="The club's store is in Square" titleId="sq-conn-h"><SquareStep canChange onSquarePage /></Card>}
      <Card title="How Square connects" titleId="sq-way-h">
        <ConnectWayForm mode={v.mode} environment={v.environment} registered={v.registered} locked={Boolean(v.connected)} save={saveSquareWayAction} />
      </Card>
      {v.mode === "own_app" && (
        <Card title="The club's own Square app" titleId="sq-app-h">
          <p>In Square&apos;s Developer Console, give the app this redirect address under OAuth, and add a webhook subscription to this notification address for payment.updated and refund.updated.</p>
          <CopyField label="Redirect address" value={callbackUrl()} />
          <CopyField label="Notification address" value={webhookUrl()} />
          {v.connected ? <p className="hint">To change the app&apos;s keys, disconnect Square first.</p>
            : <OwnAppForm applicationId={v.ownApp.applicationId} secretSaved={v.ownApp.secretSaved} webhookKeySaved={v.ownApp.webhookKeySaved} save={saveSquareAppAction} />}
        </Card>
      )}
      {!v.connected && <Card title="Connect Square" titleId="sq-conn-h"><SquareStep canChange onSquarePage /></Card>}
    </main>
  );
}
