import Link from "next/link";
import { notFound } from "next/navigation";
import { requireStaffPage } from "@/lib/guards";
import { can } from "@/lib/permissions/effective";
import { writeAudit } from "@/lib/audit/log";
import { formatMoney } from "@/lib/cents";
import { orderWords } from "@/lib/store/rules";
import { sentOrders } from "@/lib/store/sending";
import { familyOf } from "@/lib/store/apply";
import { orderToShip } from "@/lib/store/staff";
import { PageAnswer } from "@/app/components/page-answer";
import { Card, KeyValue, LinkButton, LocalTime, Notice, PageHeader, StatusBadge, type Tone } from "@/app/components/ui";
import { familyPage } from "../../../family-pages";
import { UndoSent } from "../../ship-presses";
import { undoSentAction } from "../../actions";

export const metadata = { title: "Store order" };
export const dynamic = "force-dynamic";

/**
 * One store order to ship (docs/superpowers/specs/2026-12-22-store-shipping-design.md, slice H2): what it holds and
 * where it stands, when it was sent, its carrier and number, whether the family's email went, and Undo sent. An id that
 * isn't one's is Not found, an order to pick up's too. It is one family's, so the read is recorded first
 * (`store.order.read`). Never its address: staff read those in To ship alone.
 */
export default async function StaffStoreOrderPage({ params }: { params: Promise<{ orderId: string }> }) {
  const ctx = await requireStaffPage("Store.Orders.Read");
  const order = await orderToShip((await params).orderId);
  if (!order) notFound();
  await writeAudit({ actor: { door: "staff", id: ctx.staffUserId, label: ctx.email }, action: "store.order.read", permission: "Store.Orders.Read", targetType: "store_order", targetId: order.id,
    after: familyOf(order), ip: ctx.ip });
  const sent = (await sentOrders([order.id])).get(order.id) ?? null;
  const w = orderWords(order.state, order.pickedUp, order.ship);
  const mayChange = can(ctx.effective, "Store.Orders.ReadWrite");
  return (
    <main className="wrap single"><PageAnswer head={<PageHeader title="Store order" back={{ href: "/staff/store/orders?show=all", label: "Back to Store orders" }}
        lede={<><LocalTime iso={order.placedAt.toISOString()} dateOnly /> · <StatusBadge tone={w.tone as Tone}>{w.words}</StatusBadge></>} />}>
      {sent?.notEmailed && (
        <Notice tone="warning" live="none" title="Email not sent" titleId="not-emailed-h">
          {sent.notEmailed === "failed" ? "The portal couldn't email the family that this order was sent. Please let them know another way." : "The portal couldn't email the family yet. It will keep trying."}
        </Notice>
      )}
      <Card title="The order" titleId="order-h" actions={!mayChange ? undefined
        : sent?.canUndo ? <UndoSent familyName={order.familyName} what={`${order.items}.`} emailed={sent.emailed} act={undoSentAction.bind(null, order.id)} />
        : order.state === "paid" && !sent ? <LinkButton href="/staff/store/orders?show=ship">See orders to ship</LinkButton> : undefined}>
        <KeyValue items={[
          { key: "family", label: "Family", value: order.familyId !== null && can(ctx.effective, "Roster.Read") ? <Link className="link-line" href={familyPage(order.familyId)}>{order.familyName}</Link> : order.familyName },
          { key: "items", label: "Items", value: order.items },
          { key: "for", label: "For", value: order.forNames },
          order.discount && { key: "discount", label: "Discount", value: `${order.discount.words}, −${formatMoney(order.discount.cents)}` },
          order.shipCents !== null && { key: "shipping", label: "Shipping", value: formatMoney(order.shipCents) },
          order.tax && order.tax.taxCents > 0 && { key: "tax", label: "Sales tax", value: formatMoney(order.tax.taxCents) },
          { key: "total", label: "Total", value: formatMoney(order.tax ? order.tax.takenCents : order.totalCents) },
          ...(sent ? [{ key: "sent", label: "Sent", value: <><LocalTime iso={sent.at.toISOString()} dateOnly />{sent.carrier && ` by ${sent.carrier}`}</> }] : []),
          ...(sent?.tracking ? [{ key: "tracking", label: "Tracking number", value: sent.link ? <a className="link-line" href={sent.link} rel="noreferrer">{sent.tracking}</a> : sent.tracking }] : []),
        ]} />
      </Card>
    </PageAnswer></main>
  );
}
