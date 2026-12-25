import type { ReactNode } from "react";
import Link from "next/link";
import { pluginsOn } from "@/plugins/index";
import { PageAnswer } from "@/app/components/page-answer";
import { requireStaffPage } from "@/lib/guards";
import { can } from "@/lib/permissions/effective";
import { writeAudit } from "@/lib/audit/log";
import { addressesToShip, sentOrders, showsToShip } from "@/lib/store/sending";
import { hasBuyers, ORDERS_SHOWN_MAX, storeOrdersForStaff, type OrdersShown, type SoldTo, type StaffOrder } from "@/lib/store/staff";
import { orderWords } from "@/lib/store/rules";
import type { ShipAddress } from "@/lib/store/shipping-rules";
import { formatMoney } from "@/lib/cents";
import { familyPage } from "../../family-pages";
import { clubToday } from "@/lib/settings/club";
import { BulkResults, BulkSelect, Card, ConfirmDialog, DataTable, Drawer, EmptyState, LinkButton, LocalTime, Notice, PageHeader, StatusBadge, type Tone } from "@/app/components/ui";
import { MarkPaidForm } from "../../seasons/paid-forms";
import { OrderTotal } from "../order-total";
import { AddressText } from "@/app/components/address-text";
import { ChangeAddressForm, MarkSentForm, UndoSent } from "../ship-presses";
import { PickedUpBulk, RowPress, UndoPaid } from "../store-presses";
import { cancelOrderAction, changeAddressAction, markPaidAction, markPickedUpAction, markSentAction, sendReceiptAgainAction, undoPaidAction, undoPickedUpAction, undoSentAction } from "../actions";

export const metadata = { title: "Store orders" };
export const dynamic = "force-dynamic";

const SHOWS: { key: OrdersShown; label: string; caption: string }[] = [
  { key: "ready", label: "Ready to pick up", caption: "Paid orders to hand out, oldest first" },
  { key: "ship", label: "To ship", caption: "Paid orders to send, oldest first" },
  { key: "waiting", label: "Waiting for payment", caption: "Orders not paid yet, oldest first" },
  { key: "picked", label: "Picked up", caption: "Orders picked up, newest first" },
  { key: "all", label: "All", caption: "Every order, newest first" },
];

const SOLD: { key: SoldTo; label: string }[] = [{ key: "everyone", label: "Everyone" }, { key: "families", label: "Families" }, { key: "public", label: "Public shop" }];

/** A view's address: which orders, and whom they were sold to, each left out when it is the first. */
const viewOf = (show: OrdersShown, to: SoldTo, base = "/staff/store/orders") => {
  const q = new URLSearchParams({ ...(show === "ready" ? {} : { show }), ...(to === "everyone" ? {} : { to }) }).toString();
  return q ? `${base}?${q}` : base;
};

/** Ready to pick up, To ship (for a club that ships or did), Waiting for payment, Picked up and All: links in a connected group, so Back and a shared address both work. */
function ShowChoice({ show, shows, to }: { show: OrdersShown; shows: typeof SHOWS; to: SoldTo }) {
  return (
    <nav className="connected" aria-label="Show">
      <div className="connected-options">
        {shows.map((s) => (
          <Link key={s.key} className="connected-option" href={viewOf(s.key, to)} aria-current={s.key === show ? "page" : undefined}>{s.label}</Link>
        ))}
      </div>
    </nav>
  );
}

/** Sold to: everyone, families or the public shop, beside each view, for a store that can sell to the public or did. */
function SoldToChoice({ show, to }: { show: OrdersShown; to: SoldTo }) {
  return (
    <nav className="connected" aria-labelledby="sold-to-h">
      <p className="field-label" id="sold-to-h">Sold to</p>
      <div className="connected-options">
        {SOLD.map((s) => <Link key={s.key} className="connected-option" href={viewOf(show, s.key)} aria-current={s.key === to ? "page" : undefined}>{s.label}</Link>)}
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
 *
 * To ship (docs/superpowers/specs/2026-12-22-store-shipping-design.md, section 3; ToShip below) is the one view with
 * addresses. A sent order stays under All, with Undo sent and, when it hasn't gone, "Email not sent".
 *
 * An order bought in the public shop (docs/superpowers/specs/2026-12-22-public-shop-design.md, section 3) is a row like
 * any other, with its buyer's name and its number in place of a family, linked nowhere; Sold to (?to=) shows families'
 * or the shop's alone, and a paid one has Send the receipt again.
 */
export default async function StoreOrdersPage({ searchParams }: { searchParams: Promise<{ show?: string; to?: string }> }) {
  const ctx = await requireStaffPage("Store.Orders.Read");
  const sp = await searchParams;
  const ships = await showsToShip();
  const shows = SHOWS.filter((s) => s.key !== "ship" || ships);
  const show = shows.find((s) => s.key === sp.show) ?? SHOWS[0]!;
  const sells = await hasBuyers();
  const to = (sells ? SOLD.find((s) => s.key === sp.to) : undefined)?.key ?? "everyone";
  const orders = await storeOrdersForStaff(show.key, to);
  if (show.key === "ship") {
    // It shows many families' addresses, so opening it is recorded before one is read.
    await writeAudit({ actor: { door: "staff", id: ctx.staffUserId, label: ctx.email }, action: "store.orders.addresses_read", permission: "Store.Orders.Read", targetType: "store_order", after: { orders: orders.length }, ip: ctx.ip });
  }
  const goesTo = show.key === "ship" ? await addressesToShip(orders.map((o) => o.id)) : new Map<string, ShipAddress>();
  const sent = await sentOrders(orders.flatMap((o) => (o.ship?.sent ? [o.id] : [])));
  const mayChange = can(ctx.effective, "Store.Orders.ReadWrite");
  const mayOpen = can(ctx.effective, "Roster.Read");
  const pickable = orders.filter((o) => o.state === "paid" && !o.pickedUp && !o.ship);
  const atTable = mayChange && orders.some((o) => o.state === "table");
  const today = atTable ? await clubToday() : "";
  const waiting = mayChange ? orders.filter((o) => o.state === "waiting").map((o) => ({ id: o.id, familyName: o.familyName })) : [];
  const stuck = new Map<string, ReactNode>();
  if (waiting.length) for (const p of await pluginsOn()) for (const [id, press] of (await p.slots["store.stuckOrders"]?.(waiting)) ?? []) stuck.set(id, press);
  const familyCell = (o: StaffOrder) => (o.buyer ? <>{o.familyName}<span className="when">Order <span className="num">{o.buyer.number}</span></span></>
    : mayOpen && o.familyId !== null ? <Link href={familyPage(o.familyId)}>{o.familyName}</Link> : o.familyName);
  const receipts = mayChange && orders.some((o) => o.buyer?.canSend);
  const table = show.key === "ship" ? (
    <DataTable caption={show.caption} captionHidden rows={orders} rowKey={(o) => o.id} columns={[
      { key: "when", header: "Placed", cell: (o) => <LocalTime iso={o.placedAt.toISOString()} dateOnly /> },
      { key: "family", header: "Family", rowHeader: true, cell: familyCell },
      { key: "items", header: "Items", cell: (o) => o.items },
      { key: "to", header: "Send to", cell: (o) => { const a = goesTo.get(o.id); return a ? <AddressText address={a} /> : null; } },
      { key: "total", header: "Total", numeric: true, cell: (o) => <OrderTotal totalCents={o.totalCents} tax={o.tax} discount={o.discount} shipCents={o.shipCents} /> },
      ...(mayChange ? [{ key: "send", header: "Actions", quiet: true, cell: (o: StaffOrder) => <ShipPresses order={o} address={goesTo.get(o.id)} /> }] : []),
    ]} />
  ) : (
    <DataTable caption={show.caption} captionHidden rows={orders} rowKey={(o) => o.id}
      select={mayChange && pickable.length ? { label: (o) => `${o.familyName}, ${o.items}`, when: (o) => o.state === "paid" && !o.pickedUp && !o.ship } : undefined} columns={[
        { key: "when", header: "Placed", cell: (o) => {
          const placed = <LocalTime iso={o.placedAt.toISOString()} dateOnly />;
          return o.ship ? <Link href={`/staff/store/orders/${o.id}`}>{placed}<span className="visually-hidden">: {o.familyName}, {o.items}</span></Link> : placed;
        } },
        { key: "family", header: "Family", rowHeader: true, cell: familyCell },
        { key: "for", header: "For", cell: (o) => o.forNames },
        { key: "items", header: "Items", cell: (o) => o.items },
        { key: "total", header: "Total", numeric: true, cell: (o) => <OrderTotal totalCents={o.totalCents} tax={o.tax} discount={o.discount} /> },
        { key: "state", header: "State", cell: (o) => { const w = orderWords(o.state, o.pickedUp, o.ship); return <span className="row-actions"><StatusBadge tone={w.tone as Tone}>{w.words}</StatusBadge>{sent.get(o.id)?.notEmailed && <StatusBadge tone="due">Email not sent</StatusBadge>}{o.state === "paid" && (o.buyer?.receipt === "trying" || o.buyer?.receipt === "failed") && <StatusBadge tone="due">Receipt not sent</StatusBadge>}</span>; } },
        ...(atTable || stuck.size ? [{ key: "pay", header: "Actions", quiet: true, cell: (o: (typeof orders)[number]) => (o.state === "table" ? <TablePresses order={o} today={today} /> : stuck.get(o.id) ?? null) }] : []),
        ...(receipts ? [{ key: "receipt", header: "Receipt", quiet: true, cell: (o: (typeof orders)[number]) => (o.buyer?.canSend
          ? <span className="store-receipt"><RowPress label="Send the receipt again" busyLabel="Sending…" who={`${o.familyName}, order ${o.buyer.number}`} variant="outlined" onPage act={sendReceiptAgainAction.bind(null, o.id)} /></span> : null) }] : []),
        ...(mayChange && (show.key === "picked" || show.key === "all" || orders.some((o) => o.canUndoPayment)) ? [{ key: "undo", header: "Undo", quiet: true, cell: (o: (typeof orders)[number]) => o.pickedUp
          ? <ConfirmDialog label="Undo picked up" context={o.familyName} variant="outlined" size="sm" cancelLabel="Keep it picked up" busyLabel="Undoing…"
              consequence={o.buyer ? "The buyer sees the order as ready to pick up again." : "The family sees the order as ready to pick up again."} act={undoPickedUpAction.bind(null, o.id)} />
          : o.canUndoPayment ? <UndoPaid familyName={o.familyName} what={`${o.items}, ${formatMoney(o.totalCents)}.`} act={undoPaidAction.bind(null, o.id)} />
          : sent.get(o.id)?.canUndo ? <UndoSent familyName={o.familyName} what={`${o.items}.`} emailed={sent.get(o.id)!.emailed} act={undoSentAction.bind(null, o.id)} />
          : null }] : []),
      ]} />
  );
  return (
    <main className="wrap single"><BulkResults><PageAnswer head={<PageHeader title="Store orders" lede={show.key === "ready" ? `${orders.length} ${orders.length === 1 ? "order" : "orders"} to hand out.` : show.key === "ship" ? `${orders.length} ${orders.length === 1 ? "order" : "orders"} to send.` : undefined}
        actions={orders.length > 0 ? <LinkButton variant="outlined" plain href={viewOf(show.key, to, "/staff/store/orders/download")}>Download orders</LinkButton> : undefined} />}>
      {!mayChange && <Notice tone="info" live="none">Only staff who may change store orders can mark them {ships ? "paid, picked up or sent" : "paid or picked up"}.</Notice>}
      {orders.length >= ORDERS_SHOWN_MAX && <Notice tone="info" live="none">Showing the first {ORDERS_SHOWN_MAX} orders here.</Notice>}
      <div className="store-choices">
        <ShowChoice show={show.key} shows={shows} to={to} />
        {sells && <SoldToChoice show={show.key} to={to} />}
      </div>
      <Card title={show.label} titleId="orders-h"
        headActions={show.key === "ship" && orders.length > 0 ? <LinkButton variant="outlined" plain href="/staff/store/orders/addresses">Download addresses</LinkButton> : undefined}>
        {orders.length === 0 ? <EmptyState title="No orders here." /> : mayChange && pickable.length ? (
          <BulkSelect pageIds={pickable.map((o) => o.id)} noun={{ one: "order", many: "orders" }}
            actions={<PickedUpBulk rows={pickable.map((o) => ({ id: o.id, name: `${o.familyName}, ${o.items}` }))} buyers={pickable.some((o) => o.buyer !== null)} act={markPickedUpAction} />}>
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

/** An order to send: Mark as sent and Change the address, each in its Drawer. */
function ShipPresses({ order, address }: { order: StaffOrder; address: ShipAddress | undefined }) {
  const who = <span className="visually-hidden">: {order.familyName}, {order.items}</span>;
  const what = `${order.familyName}: ${order.items}.`;
  return (
    <span className="row-actions store-row-buttons">
      <Drawer param="mark-sent" value={order.id} label={<>Mark as sent{who}</>} title="Mark the order sent" variant="tonal" size="sm" description={what}>
        <MarkSentForm act={markSentAction.bind(null, order.id)} />
      </Drawer>
      {address && (
        <Drawer param="change-address" value={order.id} label={<>Change the address{who}</>} title="Change the address" size="sm" description={what}>
          <ChangeAddressForm initial={address} act={changeAddressAction.bind(null, order.id)} />
        </Drawer>
      )}
    </span>
  );
}
