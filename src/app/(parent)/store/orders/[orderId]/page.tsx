import { notFound } from "next/navigation";
import { requireParentPage } from "@/lib/guards";
import { myOrder } from "@/lib/store/my-store";
import { activeFamilyOf } from "@/lib/families/session-family";
import { checkerName, mayAddTax, payWayOf, possessive, storeWhere } from "@/lib/store/where";
import { installedPlugin } from "@/plugins/index";
import { Card, LinkButton, List, ListRow, ListTotal, LocalTime, Notice, PageHeader } from "../../../../components/ui";
import { OrderBadge, codeWords, forWords, money, offWords } from "../../store-parts";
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
  // Paid through the books (QuickBooks' invoice, slice P3): its Pay online page doesn't bring the family back, so this page is the step.
  const byInvoice = payPlugin?.kind === "accounting";
  const free = order.discount !== null && order.totalCents === 0;
  const books = payPlugin?.nouns?.books ?? checker;
  const settled = order.state === "paid" || order.state === "refunded";
  const tax = settled ? order.tax : null;
  const beforeTax = order.state === "waiting" && (await mayAddTax(payPlugin));
  // The service didn't say what tax it took (or, for the books' invoice, the page to pay on has it): never on an order closed unpaid.
  const taxNotKnown = order.payPluginKey !== null && !tax && !beforeTax && order.state !== "expired" && order.state !== "cancelled";
  return (
    <main className="wrap single">
      <PageHeader title="Your order" back={{ href: "/store", label: "Back to the store" }}
        lede={<><LocalTime iso={order.placedAt.toISOString()} dateOnly /> · <OrderBadge state={order.state} pickedUp={order.pickedUp} /></>} />
      {order.state === "paid" && !order.pickedUp && free && <Notice tone="done" live="none" title="Your order is placed" titleId="paid-h">There was nothing to pay. Pick it up at the booster table.</Notice>}
      {order.state === "paid" && !order.pickedUp && !free && <Notice tone="done" live="none" title="Paid" titleId="paid-h">Thank you. Your order is paid. Pick it up at the booster table.</Notice>}
      {order.state === "table" && <Notice tone="info" live="none">Your order is saved. Pay at the booster table when you pick it up.</Notice>}
      {order.state === "waiting" && byInvoice && order.payUrl && (
        <Notice tone="info" live="none" title="Pay online" titleId="pay-h">
          Your invoice is ready. Pay it on {possessive(books)} secure page; it can take a few minutes for this page to show it paid.
          <div className="box-foot">
            <LinkButton href={order.payUrl}>Pay {money(order.totalCents)} online</LinkButton>
            <CheckAgain check={checkOrderAction.bind(null, order.id)} />
          </div>
        </Notice>
      )}
      {order.state === "waiting" && byInvoice && !order.payUrl && (
        <Notice tone="info" live="none" title="Making your invoice" titleId="pay-h">
          We&apos;re making your invoice in {books}. It takes a moment; check again to get its Pay online button.
          <div className="box-foot"><CheckAgain check={checkOrderAction.bind(null, order.id)} /></div>
        </Notice>
      )}
      {order.state === "waiting" && !byInvoice && (
        <Notice tone="info" live="none">
          We&apos;re checking with {checker}. If you&apos;ve paid, this takes a few moments.
          <div className="box-foot">
            <CheckAgain check={checkOrderAction.bind(null, order.id)} />
            {order.payUrl && <LinkButton variant="outlined" plain href={order.payUrl}>Go back to the payment page</LinkButton>}
          </div>
        </Notice>
      )}
      {order.state === "cancelled" && byInvoice && <Notice tone="info" live="none">This order was cancelled, and its items went back to the store. If you paid anything on it, ask the club.</Notice>}
      {(order.state === "expired" || (order.state === "cancelled" && !byInvoice)) && <Notice tone="info" live="none">This order wasn&apos;t paid, so nothing was charged. Its items went back to the store.</Notice>}
      {order.state === "refunded" && <Notice tone="info" live="none">This order was refunded.</Notice>}
      <Card title="What you ordered" titleId="lines-h">
        <List label="What you ordered">
          {order.lines.map((l, i) => (
            <ListRow key={i} title={`${l.itemName}, ${l.optionName}`} meta={[forWords(l.forName), `${l.quantity} at ${money(l.priceCents)}`]} amount={money(l.priceCents * l.quantity)} />
          ))}
          {order.discount && <ListRow title={codeWords(order.discount)} amount={offWords(order.discount.cents)} />}
          {tax?.added && <ListRow title="Sales tax" amount={money(tax.taxCents)} />}
        </List>
        <ListTotal label={free ? "Total" : settled ? "Total paid" : beforeTax ? "Total before tax" : "Total"} amount={money(tax ? tax.takenCents : order.totalCents)} />
        {tax && !tax.added && tax.taxCents > 0 && <p className="hint">Includes {money(tax.taxCents)} sales tax.</p>}
        {taxNotKnown && <p className="hint">Any sales tax was added on the payment page; your receipt has it.</p>}
      </Card>
    </main>
  );
}
