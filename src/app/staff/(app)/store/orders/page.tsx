import type { ReactNode } from "react";
import Link from "next/link";
import { pluginsOn } from "@/plugins/index";
import { PageAnswer } from "@/app/components/page-answer";
import { requireStaffPage } from "@/lib/guards";
import { can } from "@/lib/permissions/effective";
import { ORDERS_SHOWN_MAX, storeOrdersForStaff, type OrdersShown } from "@/lib/store/staff";
import { orderWords } from "@/lib/store/rules";
import { formatMoney } from "@/lib/cents";
import { familyPage } from "../../family-pages";
import { clubToday } from "@/lib/settings/club";
import { BulkResults, BulkSelect, Card, ConfirmDialog, DataTable, Drawer, EmptyState, LinkButton, LocalTime, Notice, PageHeader, StatusBadge, type Tone } from "@/app/components/ui";
import { MarkPaidForm } from "../../seasons/paid-forms";
import { PickedUpBulk } from "../store-presses";
import { cancelOrderAction, markPaidAction, markPickedUpAction, undoPaidAction, undoPickedUpAction } from "../actions";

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
 * once with the table's selection (Store.Orders.ReadWrite); Undo picked up is on the row, behind a confirm, and so is Undo this payment on an order marked paid by hand and not picked up. An order to
 * pay at the booster table has Mark paid (a Drawer: the amount, the date and a note for staff, as payments by hand are)
 * and Cancel this order (behind a confirm: its stock goes back) on its row (slice C2). Download orders gives the view
 * as a CSV for the pickup table. Someone who may only see orders gets the table without its presses and the line that
 * says who can. A waiting order the books can never close (the slot `store.stuckOrders`: QuickBooks holds no invoice for
 * it) has its plugin's own Cancel this order.
 */
export default async function StoreOrdersPage({ searchParams }: { searchParams: Promise<{ show?: string }> }) {
  const ctx = await requireStaffPage("Store.Orders.Read");
  const sp = await searchParams;
  const show = SHOWS.find((s) => s.key === sp.show) ?? SHOWS[0]!;
  const orders = await storeOrdersForStaff(show.key);
  const mayChange = can(ctx.effective, "Store.Orders.ReadWrite");
  const mayOpen = can(ctx.effective, "Roster.Read");
  const pickable = orders.filter((o) => o.state === "paid" && !o.pickedUp);
  const atTable = mayChange && orders.some((o) => o.state === "table");
  const today = atTable ? await clubToday() : "";
  const waiting = mayChange ? orders.filter((o) => o.state === "waiting").map((o) => ({ id: o.id, familyName: o.familyName })) : [];
  const stuck = new Map<string, ReactNode>();
  if (waiting.length) for (const p of await pluginsOn()) for (const [id, press] of (await p.slots["store.stuckOrders"]?.(waiting)) ?? []) stuck.set(id, press);
  const table = (
    <DataTable caption={show.caption} captionHidden rows={orders} rowKey={(o) => o.id}
      select={mayChange && pickable.length ? { label: (o) => `${o.familyName}, ${o.items}`, when: (o) => o.state === "paid" && !o.pickedUp } : undefined} columns={[
        { key: "when", header: "Placed", cell: (o) => <LocalTime iso={o.placedAt.toISOString()} dateOnly /> },
        { key: "family", header: "Family", rowHeader: true, cell: (o) => (mayOpen ? <Link href={familyPage(o.familyId)}>{o.familyName}</Link> : o.familyName) },
        { key: "for", header: "For", cell: (o) => o.forNames },
        { key: "items", header: "Items", cell: (o) => o.items },
        { key: "total", header: "Total", numeric: true, cell: (o) => formatMoney(o.totalCents) },
        { key: "state", header: "State", cell: (o) => { const w = orderWords(o.state, o.pickedUp); return <StatusBadge tone={w.tone as Tone}>{w.words}</StatusBadge>; } },
        ...(atTable || stuck.size ? [{ key: "pay", header: "Actions", quiet: true, cell: (o: (typeof orders)[number]) => (o.state === "table" ? <TablePresses order={o} today={today} /> : stuck.get(o.id) ?? null) }] : []),
        ...(mayChange && (show.key === "picked" || show.key === "all" || orders.some((o) => o.canUndoPayment)) ? [{ key: "undo", header: "Undo", quiet: true, cell: (o: (typeof orders)[number]) => o.pickedUp
          ? <ConfirmDialog label="Undo picked up" context={o.familyName} variant="outlined" size="sm" cancelLabel="Keep it picked up" busyLabel="Undoing…"
              consequence="The family sees the order as ready to pick up again." act={undoPickedUpAction.bind(null, o.id)} />
          : o.canUndoPayment ? <ConfirmDialog label="Undo this payment" context={o.familyName} variant="outlined" size="sm" cancelLabel="Keep it paid" busyLabel="Undoing…"
              consequence="The family sees the order as not paid yet. The mark stays in the audit log." act={undoPaidAction.bind(null, o.id)} />
          : null }] : []),
      ]} />
  );
  return (
    <main className="wrap single"><BulkResults><PageAnswer head={<PageHeader title="Store orders" lede={show.key === "ready" ? `${orders.length} ${orders.length === 1 ? "order" : "orders"} to hand out.` : undefined}
        actions={orders.length > 0 ? <LinkButton variant="outlined" plain href={show.key === "ready" ? "/staff/store/orders/download" : `/staff/store/orders/download?show=${show.key}`}>Download orders</LinkButton> : undefined} />}>
      {!mayChange && <Notice tone="info" live="none">Only staff who may change store orders can mark them paid or picked up.</Notice>}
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
    </PageAnswer></BulkResults></main>
  );
}

/** An order to pay at the booster table: Mark paid in its Drawer (the total to start with, today's date) and Cancel this order behind a confirm. */
function TablePresses({ order, today }: { order: { id: string; familyName: string; items: string; totalCents: number }; today: string }) {
  return (
    <span className="row-actions store-row-buttons">
      <Drawer param="mark-paid" value={order.id} label={<>Mark paid<span className="visually-hidden">: {order.familyName}</span></>} title="Mark the order paid" variant="tonal" size="sm"
        description={`${order.familyName}: ${order.items}, ${formatMoney(order.totalCents)}.`}>
        <MarkPaidForm name="this order" amount={(order.totalCents / 100).toFixed(2)} today={today} act={markPaidAction.bind(null, order.id)} />
      </Drawer>
      <ConfirmDialog label="Cancel this order" context={order.familyName} variant="danger" size="sm" cancelLabel="Keep the order" busyLabel="Cancelling…"
        consequence="Its items go back in the store, and the family sees it as cancelled." act={cancelOrderAction.bind(null, order.id)} />
    </span>
  );
}
