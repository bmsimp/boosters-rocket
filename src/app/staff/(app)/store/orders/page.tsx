import Link from "next/link";
import { requireStaffPage } from "@/lib/guards";
import { can } from "@/lib/permissions/effective";
import { ORDERS_SHOWN_MAX, storeOrdersForStaff, type OrdersShown } from "@/lib/store/staff";
import { orderWords } from "@/lib/store/rules";
import { formatMoney } from "@/lib/cents";
import { familyPage } from "../../family-pages";
import { BulkResults, BulkSelect, Card, ConfirmDialog, DataTable, EmptyState, LocalTime, Notice, PageHeader, StatusBadge, type Tone } from "@/app/components/ui";
import { PickedUpBulk } from "../store-presses";
import { markPickedUpAction, undoPickedUpAction } from "../actions";

export const metadata = { title: "Store orders" };
export const dynamic = "force-dynamic";

const SHOWS: { key: OrdersShown; label: string; caption: string }[] = [
  { key: "ready", label: "Ready to pick up", caption: "Paid orders to hand out, oldest first" },
  { key: "waiting", label: "Waiting for payment", caption: "Orders not paid yet, oldest first" },
  { key: "picked", label: "Picked up", caption: "Orders picked up, newest first" },
  { key: "all", label: "All", caption: "Every order, newest first" },
];

/** Ready to pick up, Waiting for payment, Picked up and All: links in a connected group, so Back and a shared address both work. */
function ShowChoice({ show }: { show: OrdersShown }) {
  return (
    <nav className="connected" aria-label="Show">
      <div className="connected-options">
        {SHOWS.map((s) => (
          <Link key={s.key} className="connected-option" href={s.key === "ready" ? "/staff/store/orders" : `/staff/store/orders?show=${s.key}`} aria-current={s.key === show ? "page" : undefined}>{s.label}</Link>
        ))}
      </div>
    </nav>
  );
}

/**
 * Store orders (docs/superpowers/specs/2026-11-29-store-plugin-design.md, section 3): every family's orders, by what
 * is shown (?show=), each with the family, for whom, the items and the total. Paid ones are marked picked up many at
 * once with the table's selection (Store.Orders.ReadWrite); Undo picked up is on the row, behind a confirm. Someone who
 * may only see orders gets the table without its presses and the line that says who can.
 */
export default async function StoreOrdersPage({ searchParams }: { searchParams: Promise<{ show?: string }> }) {
  const ctx = await requireStaffPage("Store.Orders.Read");
  const sp = await searchParams;
  const show = SHOWS.find((s) => s.key === sp.show) ?? SHOWS[0]!;
  const orders = await storeOrdersForStaff(show.key);
  const mayChange = can(ctx.effective, "Store.Orders.ReadWrite");
  const mayOpen = can(ctx.effective, "Roster.Read");
  const pickable = orders.filter((o) => o.state === "paid" && !o.pickedUp);
  const table = (
    <DataTable caption={show.caption} captionHidden rows={orders} rowKey={(o) => o.id}
      select={mayChange && pickable.length ? { label: (o) => `${o.familyName}, ${o.items}`, when: (o) => o.state === "paid" && !o.pickedUp } : undefined} columns={[
        { key: "when", header: "Placed", cell: (o) => <LocalTime iso={o.placedAt.toISOString()} dateOnly /> },
        { key: "family", header: "Family", rowHeader: true, cell: (o) => (mayOpen ? <Link href={familyPage(o.familyId)}>{o.familyName}</Link> : o.familyName) },
        { key: "for", header: "For", cell: (o) => o.forNames },
        { key: "items", header: "Items", cell: (o) => o.items },
        { key: "total", header: "Total", numeric: true, cell: (o) => formatMoney(o.totalCents) },
        { key: "state", header: "State", cell: (o) => { const w = orderWords(o.state, o.pickedUp); return <StatusBadge tone={w.tone as Tone}>{w.words}</StatusBadge>; } },
        ...(mayChange && (show.key === "picked" || show.key === "all") ? [{ key: "undo", header: "Undo", quiet: true, cell: (o: (typeof orders)[number]) => o.pickedUp
          ? <ConfirmDialog label="Undo picked up" context={o.familyName} variant="outlined" size="sm" cancelLabel="Keep it picked up" busyLabel="Undoing…"
              consequence="The family sees the order as ready to pick up again." act={undoPickedUpAction.bind(null, o.id)} />
          : null }] : []),
      ]} />
  );
  return (
    <main className="wrap single"><BulkResults>
      <PageHeader title="Store orders" lede={show.key === "ready" ? `${orders.length} ${orders.length === 1 ? "order" : "orders"} to hand out.` : undefined} />
      {!mayChange && <Notice tone="info" live="none">Only staff who may mark orders picked up can change them.</Notice>}
      {orders.length >= ORDERS_SHOWN_MAX && <Notice tone="info" live="none">Showing the first {ORDERS_SHOWN_MAX} orders here.</Notice>}
      <ShowChoice show={show.key} />
      <Card title={show.label} titleId="orders-h">
        {orders.length === 0 ? <EmptyState title="No orders here." /> : mayChange && pickable.length ? (
          <BulkSelect pageIds={pickable.map((o) => o.id)} noun={{ one: "order", many: "orders" }}
            actions={<PickedUpBulk rows={pickable.map((o) => ({ id: o.id, name: `${o.familyName}, ${o.items}` }))} act={markPickedUpAction} />}>
            {table}
          </BulkSelect>
        ) : table}
      </Card>
    </BulkResults></main>
  );
}
