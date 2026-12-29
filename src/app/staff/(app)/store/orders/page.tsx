import Link from "next/link";
import { pluginsOn } from "@/plugins/index";
import { PageAnswer } from "@/app/components/page-answer";
import { requireStaffPage } from "@/lib/guards";
import { can } from "@/lib/permissions/effective";
import { writeAudit } from "@/lib/audit/log";
import { addressesToShip, sentOrders, showsToShip } from "@/lib/store/sending";
import { hasBuyers, ORDERS_SHOWN_MAX, storeOrderCounts, storeOrdersForStaff, type OrdersShown, type SoldTo, type StaffOrder } from "@/lib/store/staff";
import { orderWords } from "@/lib/store/rules";
import type { ShipAddress } from "@/lib/store/shipping-rules";
import { formatMoney } from "@/lib/cents";
import { familyPage } from "../../family-pages";
import { clubToday } from "@/lib/settings/club";
import { BulkResults, BulkSelect, Card, ConfirmDialog, DataTable, Drawer, EmptyState, LinkButton, LocalTime, Notice, PageHeader, ShowChoice, ShowMenu, StatusBadge, type Tone } from "@/app/components/ui";
import { RowMenu } from "@/app/components/row-menu";
import { MarkPaidForm } from "../../seasons/paid-forms";
import { OrderTotal } from "../order-total";
import { AddressText } from "@/app/components/address-text";
import { ChangeAddressForm, MarkSentForm } from "../ship-presses";
import { PickedUpBulk } from "../store-presses";
import { cancelOrderAction, changeAddressAction, markPaidAction, markPickedUpAction, markSentAction, sendReceiptAgainAction, undoPaidAction, undoPickedUpAction, undoSentAction } from "../actions";

export const metadata = { title: "Store orders" };
export const dynamic = "force-dynamic";

type Done = { ok: true; message: string } | { ok: false; errors: string[] };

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
  const [orders, counts] = await Promise.all([storeOrdersForStaff(show.key, to), storeOrderCounts(to)]);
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
  const stuck = new Map<string, { consequence: string; act: () => Promise<Done> }>();
  if (waiting.length) for (const p of await pluginsOn()) for (const [id, press] of (await p.slots["store.stuckOrders"]?.(waiting)) ?? []) stuck.set(id, press);
  const receipts = orders.some((o) => o.buyer?.canSend);
  const changeable = (o: StaffOrder) => o.state === "table" || stuck.has(o.id) || o.pickedUp || o.canUndoPayment || sent.get(o.id)?.canUndo === true || o.buyer?.canSend === true;
  const familyCell = (o: StaffOrder) => (o.buyer ? <>{o.familyName}<span className="when">Order <span className="num">{o.buyer.number}</span></span></>
    : mayOpen && o.familyId !== null ? <Link href={familyPage(o.familyId)}>{o.familyName}</Link> : o.familyName);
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
        // Picked up orders all have the one press, unless a buyer among them can be sent their receipt again. Elsewhere what can be done differs from order to order: one menu, the same on every row.
        ...(!mayChange ? [] : show.key === "picked" && !receipts ? [{ key: "undo", header: "Actions", quiet: true, cell: (o: StaffOrder) => (
          <ConfirmDialog label="Undo picked up" context={o.familyName} variant="outlined" size="sm" cancelLabel="Keep it picked up" busyLabel="Undoing…"
            consequence={readyAgain(o)} act={undoPickedUpAction.bind(null, o.id)} />
        ) }] : orders.some((o) => changeable(o)) ? [{ key: "change", header: "Actions", quiet: true, cell: (o: StaffOrder) => (
          <OrderMenu order={o} today={today} sells={sells} stuck={stuck.get(o.id)} sent={sent.get(o.id)} />
        ) }] : []),
      ]} />
  );
  return (
    <main className="wrap single"><BulkResults><PageAnswer head={<PageHeader title="Store orders" lede={show.key === "ready" ? `${orders.length} ${orders.length === 1 ? "order" : "orders"} to hand out.` : show.key === "ship" ? `${orders.length} ${orders.length === 1 ? "order" : "orders"} to send.` : undefined}
        actions={orders.length > 0 ? <LinkButton variant="outlined" plain href={viewOf(show.key, to, "/staff/store/orders/download")}>Download orders</LinkButton> : undefined} />}>
      {!mayChange && <Notice tone="info" live="none">Only staff who may change store orders can mark them {ships ? "paid, picked up or sent" : "paid or picked up"}.</Notice>}
      {orders.length >= ORDERS_SHOWN_MAX && <Notice tone="info" live="none">Showing the first {ORDERS_SHOWN_MAX} orders here.</Notice>}
      <div className="store-choices">
        <ShowMenu current={show.key} options={shows.map((s) => ({ key: s.key, label: s.label, href: viewOf(s.key, to), count: counts[s.key] }))} />
        {sells && <ShowChoice label="Sold to" current={to} options={SOLD.map((s) => ({ key: s.key, label: s.label, href: viewOf(show.key, s.key) }))} />}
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

/** What undoing picked up tells whoever the order is for. */
const readyAgain = (o: StaffOrder) => `The ${o.buyer ? "buyer" : "family"} sees the order as ready to pick up again.`;

/**
 * What staff can do with an order, in one menu: Mark paid (its Drawer: the total to start with, today's date) and Cancel
 * this order for one to pay at the booster table (or the last alone, for one the books can never close), and Undo
 * picked up, Undo this payment and Undo sent for one that was, and, where the store sells to the public, Send the receipt again. What doesn't go with where the order is stays gray.
 */
function OrderMenu({ order: o, today, sells, stuck, sent }: {
  order: StaffOrder; today: string; sells: boolean; stuck?: { consequence: string; act: () => Promise<Done> }; sent?: { canUndo: boolean; emailed: boolean };
}) {
  const id = `order-${o.id}`, atTable = o.state === "table", what = `${o.items}, ${formatMoney(o.totalCents)}.`;
  const cancel = { key: "cancel", label: "Cancel this order", danger: true };
  return (
    <RowMenu id={id} label="Change this order" context={`${o.familyName}${o.buyer ? `, order ${o.buyer.number}` : ""}, ${o.items}`} entries={[
      { key: "paid", label: "Mark paid", off: !atTable, drawer: { param: "mark-paid", value: o.id } },
      { key: "undo-picked", label: "Undo picked up", off: !o.pickedUp, onPage: true, act: undoPickedUpAction.bind(null, o.id),
        ask: { title: `Undo picked up for ${o.familyName}?`, cancelLabel: "Keep it picked up", busyLabel: "Undoing…", consequence: readyAgain(o), note: <p>{what}</p> } },
      { key: "undo-paid", label: "Undo this payment", off: !o.canUndoPayment, onPage: true, act: undoPaidAction.bind(null, o.id),
        ask: { title: `Undo the payment for ${o.familyName}?`, cancelLabel: "Keep it paid", busyLabel: "Undoing…", consequence: "The family sees the order as not paid yet. The mark stays in the audit log.", note: <p>{what}</p> } },
      { key: "undo-sent", label: "Undo sent", off: !sent?.canUndo, onPage: true, act: undoSentAction.bind(null, o.id),
        ask: { title: `Undo sent for ${o.familyName}?`, cancelLabel: "Keep it sent", busyLabel: "Undoing…", note: <p>{o.items}.</p>,
          consequence: sent?.emailed ? "The email has already gone. The order goes back to To ship." : "The order goes back to To ship." } },
      ...(sells ? [{ key: "receipt", label: "Send the receipt again", off: !o.buyer?.canSend, busy: "Sending…", onPage: true, act: sendReceiptAgainAction.bind(null, o.id) }] : []),
      stuck ? { ...cancel, onPage: "either", act: stuck.act, ask: { title: "Cancel this order?", cancelLabel: "Keep the order", busyLabel: "Cancelling…", consequence: stuck.consequence } }
        : { ...cancel, off: !atTable, onPage: true, act: cancelOrderAction.bind(null, o.id),
          ask: { title: "Cancel this order?", cancelLabel: "Keep the order", busyLabel: "Cancelling…", consequence: "Its items go back in the store, and the family sees it as cancelled." } },
    ]}>
      {atTable && (
        <Drawer param="mark-paid" value={o.id} trigger={false} returnFocusId={id} label="Mark paid" title="Mark the order paid" description={`${o.familyName}: ${what}`}>
          <MarkPaidForm name="this order" amount={(o.totalCents / 100).toFixed(2)} today={today} act={markPaidAction.bind(null, o.id)} />
        </Drawer>
      )}
    </RowMenu>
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
