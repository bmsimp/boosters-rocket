import { notFound } from "next/navigation";
import { requireParentPage } from "@/lib/guards";
import { myOrder } from "@/lib/store/my-store";
import { activeFamilyOf } from "@/lib/families/session-family";
import { checkerName, payWayOf, storeWhere } from "@/lib/store/where";
import { installedPlugin } from "@/plugins/index";
import { Card, DataTable, LinkButton, LocalTime, Notice, PageHeader } from "../../../../components/ui";
import { OrderBadge, money } from "../../store-parts";
import { CheckAgain } from "./check-again";
import { checkOrderAction } from "../../actions";

export const metadata = { title: "Your order" };
export const dynamic = "force-dynamic";

/**
 * One of the family's orders (the store spec, section 2): where it stands, what it holds, for whom and for how much.
 * The id in the address is looked for only among the session family's orders (myOrder()): any other id is Not found,
 * the same answer whether it exists or not, and so is any order of a family whose record isn't active. It stays
 * readable when the club has no store any more: the order is the family's own record of what it bought. A payment page's return lands here; while the order waits for payment it
 * offers the way back to its payment page and Check again.
 */
export default async function StoreOrderPage({ params }: { params: Promise<{ orderId: string }> }) {
  const { orderId } = await params;
  const ctx = await requireParentPage(`/store/orders/${orderId}`);
  const order = (await activeFamilyOf(ctx.familyId)) ? await myOrder(ctx.familyId, orderId) : null;
  if (!order) notFound();
  const way = await payWayOf(await storeWhere());
  const payPlugin = order.payPluginKey ? installedPlugin(order.payPluginKey) : null;
  const checker = payPlugin?.name ?? (way ? checkerName(way) : null) ?? "the club";
  return (
    <main className="wrap single">
      <PageHeader title="Your order" back={{ href: "/store", label: "Back to the store" }}
        lede={<><LocalTime iso={order.placedAt.toISOString()} dateOnly /> · <OrderBadge state={order.state} pickedUp={order.pickedUp} /></>} />
      {order.state === "paid" && !order.pickedUp && <Notice tone="done" live="none" title="Paid" titleId="paid-h">Thank you. Your order is paid. Pick it up at the booster table.</Notice>}
      {order.state === "table" && <Notice tone="info" live="none">Your order is saved. Pay at the booster table when you pick it up.</Notice>}
      {order.state === "waiting" && (
        <Notice tone="info" live="none">
          We&apos;re checking with {checker}. If you&apos;ve paid, this takes a few moments.
          <div className="box-foot">
            <CheckAgain check={checkOrderAction.bind(null, order.id)} />
            {order.payUrl && <LinkButton variant="outlined" plain href={order.payUrl}>Go back to the payment page</LinkButton>}
          </div>
        </Notice>
      )}
      {(order.state === "expired" || order.state === "cancelled") && <Notice tone="info" live="none">This order wasn&apos;t paid, so nothing was charged. Its items went back to the store.</Notice>}
      {order.state === "refunded" && <Notice tone="info" live="none">This order was refunded.</Notice>}
      <Card title="What you ordered" titleId="lines-h">
        <DataTable caption="What you ordered" captionHidden rows={order.lines.map((l, i) => ({ ...l, key: String(i) }))} rowKey={(l) => l.key} columns={[
          { key: "item", header: "Item", rowHeader: true, cell: (l) => `${l.itemName}, ${l.optionName}` },
          { key: "for", header: "For", cell: (l) => l.forName },
          { key: "qty", header: "How many", numeric: true, cell: (l) => l.quantity },
          { key: "amount", header: "Amount", numeric: true, cell: (l) => money(l.priceCents * l.quantity) },
        ]} />
        <p className="store-total"><span>{order.state === "paid" || order.state === "refunded" ? "Total paid" : "Total"}</span><span className="num">{money(order.totalCents)}</span></p>
        {order.state !== "table" && <p className="hint">Any sales tax was added on the payment page; your receipt has it.</p>}
      </Card>
    </main>
  );
}
