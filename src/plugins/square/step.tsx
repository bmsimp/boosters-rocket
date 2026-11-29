// The Square store plugin's Connect step (slot `store.connect`, docs/superpowers/specs/2026-11-29-store-plugin-design.md,
// section 3; mock screen 5): drawn on Store settings under the choice of where the store is, and at the head of Square
// settings. Before connecting: what it uses, and Connect Square, which goes to Square's own sign-in (through Boosters
// Rocket, or with the club's own app) and comes back. Once connected: the seller, the location, when and by whom, and
// Disconnect behind a confirm. Square's words are drawn as text only. A server component; staff code only.
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { staffUser } from "@/lib/db/schema";
import { KeyValue, LinkButton, LocalTime, Notice } from "@/app/components/ui";
import { squareView, waitingSquareOrders } from "./connection";
import { ConnectSquare, DisconnectSquare } from "./forms";
import { beginSquareConnectAction, disconnectSquareAction } from "./actions";

export async function SquareStep({ canChange, onSquarePage = false }: { canChange: boolean; onSquarePage?: boolean }) {
  const v = await squareView();
  if (v.connected) {
    const [by, waiting] = await Promise.all([
      v.connected.by ? db.select({ name: staffUser.name }).from(staffUser).where(eq(staffUser.id, v.connected.by)).then((r) => r[0]?.name ?? null) : null,
      waitingSquareOrders(),
    ]);
    return (
      <div className="stack">
        <KeyValue items={[
          { key: "account", label: "Account", value: v.connected.merchant },
          { key: "location", label: "Location", value: v.connected.location },
          { key: "through", label: "Connected", value: <>{v.connected.at ? <LocalTime iso={v.connected.at.toISOString()} dateOnly /> : "Yes"}{by ? `, by ${by}` : ""}, {v.connected.mode === "relay" ? "through Boosters Rocket" : "with the club's own Square app"}</> },
          v.connected.environment === "sandbox" && { key: "sandbox", label: "Square", value: "Sandbox: no money moves" },
        ]} />
        {canChange && (waiting > 0
          ? <p className="hint">You can disconnect once the {waiting === 1 ? "order" : `${waiting} orders`} waiting for payment on Square {waiting === 1 ? "is" : "are"} paid or closed.</p>
          : <DisconnectSquare disconnect={disconnectSquareAction} />)}
        {!onSquarePage && <p className="link-line"><a href="/staff/settings/square">Square settings</a></p>}
      </div>
    );
  }
  const ready = v.mode === "relay" ? v.registered : Boolean(v.ownApp.applicationId && v.ownApp.secretSaved && v.ownApp.webhookKeySaved);
  return (
    <div className="stack">
      <p>Use the club&apos;s Square account, the one your booster table&apos;s reader is on. A free Square account works.</p>
      {canChange && ready && <ConnectSquare connect={beginSquareConnectAction} />}
      {canChange && !ready && v.mode === "relay" && (
        <Notice tone="info" live="none">Connecting through Boosters Rocket needs this portal registered with Boosters Rocket first. The steps are on QuickBooks settings, under How to connect. You can use the club&apos;s own Square app instead.</Notice>
      )}
      {canChange && !ready && v.mode === "own_app" && <Notice tone="info" live="none">Save the club&apos;s Square app&apos;s keys first.</Notice>}
      {!onSquarePage && (
        <p className="hint">{v.mode === "relay" ? "Connects through Boosters Rocket." : "Connects with the club's own Square app."}
          {" "}<LinkButton variant="text" size="sm" href="/staff/settings/square">Change how Square connects</LinkButton></p>
      )}
    </div>
  );
}
