import { notFound } from "next/navigation";
import { requireParentPage } from "@/lib/guards";
import { myOrder, myOrderAddress } from "@/lib/store/my-store";
import { AddressText } from "@/app/components/address-text";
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
 * offers the way back to its payment page and Check again. An order to ship shows what shipping cost and where it goes,
 * until its address is removed, and once it is sent, when, by which carrier and its number, a link only to that carrier's own page (docs/superpowers/specs/2026-12-22-store-shipping-design.md).
 */
export default async function StoreOrderPage({ params }: { params: Promise<{ orderId: string }> }) {
  const { orderId } = await params;
  const ctx = await requireParentPage(`/store/orders/${orderId}`);
  const order = (await activeFamilyOf(ctx.familyId)) ? await myOrder(ctx.familyId, orderId) : null;
  if (!order) notFound();
  // An order refunded before it was sent goes nowhere.
  const sent = order.sent;
  const address = order.ship && (order.ship.sent || order.state !== "refunded") ? await myOrderAddress(ctx.familyId, order.id) : null;
  const way = await payWayOf(await storeWhere());
  const payPlugin = order.payPluginKey ? installedPlugin(order.payPluginKey) : null;
  const checker = payPlugin?.name ?? (way ? checkerName(way) : null) ?? "the club";
  // Paid through the books (QuickBooks' invoice, slice P3): its Pay online page doesn't bring the family back, so this page is the step.
  const byInvoice = payPlugin?.kind === "accounting";
  // With a discount code, its invoice is never said to be on its way: QuickBooks may not take the discount.
  const mayNotCome = order.discount !== null;
  const free = order.discount !== null && order.totalCents === 0;
  const books = payPlugin?.nouns?.books ?? checker;
  const wrong = order.state === "waiting" && !order.payUrl && ((await payPlugin?.slots["store.orders"]?.wrong?.(order.id)) ?? false);
  const settled = order.state === "paid" || order.state === "refunded";
  const tax = settled ? order.tax : null;
  const beforeTax = order.state === "waiting" && (await mayAddTax(payPlugin));
  // The service didn't say what tax it took (or, for the books' invoice, the page to pay on has it): never on an order closed unpaid, nor on one with no page to pay on yet.
  const taxNotKnown = order.payPluginKey !== null && !tax && !beforeTax && order.state !== "expired" && order.state !== "cancelled" && (settled || order.payUrl !== null);
  return (
    <main className="wrap single">
      <PageHeader title="Your order" back={{ href: "/store", label: "Back to the store" }}
        lede={<><LocalTime iso={order.placedAt.toISOString()} dateOnly /> · <OrderBadge state={order.state} pickedUp={order.pickedUp} ship={order.ship} /></>} />
      {order.state === "paid" && order.ship && !order.ship.sent && <Notice tone="done" live="none" title="Paid" titleId="paid-h">Thank you. Your order is paid. We&apos;ll email you when it&apos;s sent.</Notice>}
      {order.state === "paid" && !order.pickedUp && !order.ship && free && <Notice tone="done" live="none" title="Your order is placed" titleId="paid-h">There was nothing to pay. Pick it up at the booster table.</Notice>}
      {order.state === "paid" && !order.pickedUp && !order.ship && !free && <Notice tone="done" live="none" title="Paid" titleId="paid-h">Thank you. Your order is paid. Pick it up at the booster table.</Notice>}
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
      {wrong && (
        <Notice tone="warning" live="none" title="Your invoice isn't right" titleId="pay-h">
          Please don&apos;t pay it. If you already have, ask the club.
          <div className="box-foot"><CheckAgain check={checkOrderAction.bind(null, order.id)} /></div>
        </Notice>
      )}
      {order.state === "waiting" && byInvoice && !order.payUrl && !wrong && mayNotCome && (
        <Notice tone="info" live="none" title="Your invoice isn't ready" titleId="pay-h">
          Check again in a moment. If there&apos;s still no Pay online button, ask the club.
          <div className="box-foot"><CheckAgain check={checkOrderAction.bind(null, order.id)} /></div>
        </Notice>
      )}
      {order.state === "waiting" && byInvoice && !order.payUrl && !wrong && !mayNotCome && (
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
      {sent && (
        <Card title={<>Sent <LocalTime iso={sent.at.toISOString()} dateOnly />{sent.carrier && ` by ${sent.carrier}`}</>} titleId="sent-h">
          {sent.tracking && <p>Tracking number: {sent.link ? <a href={sent.link} rel="noreferrer">{sent.tracking}</a> : sent.tracking}</p>}
          {address && <AddressText address={address} />}
        </Card>
      )}
      <Card title="What you ordered" titleId="lines-h">
        <List label="What you ordered">
          {order.lines.map((l, i) => (
            <ListRow key={i} title={`${l.itemName}, ${l.optionName}`} meta={[forWords(l.forName), `${l.quantity} at ${money(l.priceCents)}`]} amount={money(l.priceCents * l.quantity)} />
          ))}
          {order.discount && <ListRow title={codeWords(order.discount)} amount={offWords(order.discount.cents)} />}
          {order.shipCents !== null && <ListRow title="Shipping" amount={money(order.shipCents)} />}
          {tax?.added && <ListRow title="Sales tax" amount={money(tax.taxCents)} />}
        </List>
        <ListTotal label={free ? "Total" : settled ? "Total paid" : beforeTax ? "Total before tax" : "Total"} amount={money(tax ? tax.takenCents : order.totalCents)} />
        {tax && !tax.added && tax.taxCents > 0 && <p className="hint">Includes {money(tax.taxCents)} sales tax.</p>}
        {taxNotKnown && <p className="hint">Any sales tax was added on the payment page; your receipt has it.</p>}
      </Card>
      {address && !sent && <Card title="Shipping to" titleId="ship-to-h"><AddressText address={address} /></Card>}
    </main>
  );
}
