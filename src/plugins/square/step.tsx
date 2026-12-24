// The Square store plugin's Connect step (slot `store.connect`, docs/superpowers/specs/2026-11-29-store-plugin-design.md,
// section 3; mock screen 5): drawn on Store settings under the choice of where the store is, and at the head of Square
// settings. Before connecting: what it uses, and Connect Square, which goes to Square's own sign-in (through Boosters
// Rocket, or with the club's own app) and comes back. Once connected: the seller, the location, when and by whom, and
// Disconnect behind a confirm. Square's words are drawn as text only. A server component; staff code only.
import { and, eq, isNull, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { staffUser, storeItem } from "@/lib/db/schema";
import { serviceUse } from "@/lib/dues/service-use";
import { duesUnderWay, underWayWords } from "@/lib/dues/under-way";
import { KeyValue, LinkButton, LocalTime, Notice, StatusDot } from "@/app/components/ui";
import { squareView, waitingSquareOrders } from "./connection";
import { squareHealthLines } from "./health";
import { ConnectSquare, DisconnectSquare } from "./forms";
import { beginSquareConnectAction, disconnectSquareAction } from "./actions";

export async function SquareStep({ canChange, onSquarePage = false }: { canChange: boolean; onSquarePage?: boolean }) {
  const [v, use] = await Promise.all([squareView(), serviceUse("square")]);
  if (v.connected) {
    const [by, waiting, dues, [line], [items]] = await Promise.all([
      v.connected.by ? db.select({ name: staffUser.name }).from(staffUser).where(eq(staffUser.id, v.connected.by)).then((r) => r[0]?.name ?? null) : null,
      waitingSquareOrders(),
      duesUnderWay("square").then((n) => underWayWords(n, "Square", "You can disconnect")),
      squareHealthLines(),
      db.select({ all: sql<number>`count(*)::int`, shown: sql<number>`count(*) filter (where ${storeItem.shown})::int` }).from(storeItem)
        .where(and(eq(storeItem.source, "square"), isNull(storeItem.goneAt))),
    ]);
    const failing = line?.state === "attention";
    return (
      <div className="stack">
        <KeyValue items={[
          { key: "account", label: "Account", value: v.connected.merchant },
          { key: "location", label: "Location", value: v.connected.location },
          { key: "through", label: "Connected", value: <>{v.connected.at ? <LocalTime iso={v.connected.at.toISOString()} dateOnly /> : "Yes"}{by ? `, by ${by}` : ""}, {v.connected.mode === "relay" ? "through Boosters Rocket" : "with the club's own Square app"}</> },
          v.connected.environment === "sandbox" && { key: "sandbox", label: "Square", value: "Sandbox: no money moves" },
          { key: "status", label: "Status", value: <StatusDot tone={failing ? "due" : "done"} words={failing ? `Needs attention. ${line!.says}` : "Working"} /> },
          use !== "dues" && { key: "items", label: "In the store", value: items && items.all > 0 ? `${items.shown} of ${items.all} items shown` : "No items read from Square yet" },
        ]} />
        {use !== "dues" && <p className="hint">Square adds the sales tax set on each item there.</p>}
        {canChange && (waiting > 0
          ? <p className="hint">You can disconnect once the {waiting === 1 ? "order" : `${waiting} orders`} waiting for payment on Square {waiting === 1 ? "is" : "are"} paid or closed.</p>
          : dues ? <p className="hint">{dues}</p>
          : <DisconnectSquare use={use} disconnect={disconnectSquareAction} />)}
        {!onSquarePage && <p><LinkButton variant="text" size="sm" href="/staff/settings/square">Change how Square connects</LinkButton></p>}
      </div>
    );
  }
  const ready = v.mode === "relay" ? v.registered : Boolean(v.ownApp.applicationId && v.ownApp.secretSaved && v.ownApp.webhookKeySaved);
  return (
    <div className="stack">
      <p>{use === "dues" ? "Use the club's Square account. A free one works." : "Use the club's Square account, the one your booster table's reader is on. A free Square account works."}</p>
      {canChange && ready && <ConnectSquare connect={beginSquareConnectAction} />}
      {canChange && !ready && v.mode === "relay" && (
        <Notice tone="info" live="none">This portal isn&apos;t registered with Boosters Rocket yet. Register it, or connect with the club&apos;s own Square app instead.{" "}
          <LinkButton plain size="sm" href="/staff/settings/connect">Register this portal</LinkButton></Notice>
      )}
      {canChange && !ready && v.mode === "own_app" && <Notice tone="info" live="none">Save the club&apos;s Square app&apos;s keys first.</Notice>}
      {canChange && !ready && !onSquarePage && <p><LinkButton variant="tonal" href="/staff/settings/square">Set up the club&apos;s Square app</LinkButton></p>}
      {ready && !onSquarePage && (
        <p className="hint">{v.mode === "relay" ? "Connects through Boosters Rocket." : "Connects with the club's own Square app."}
          {" "}<LinkButton variant="text" size="sm" href="/staff/settings/square">Change how Square connects</LinkButton></p>
      )}
    </div>
  );
}
