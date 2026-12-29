import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { money } from "@/app/(parent)/store/store-parts";
import { Card, LinkButton, List, ListRow, ListTotal, LocalTime, Notice, PageHeader } from "@/app/components/ui";
import { shopOrder } from "@/lib/store/shop-order";
import { checkShopOrderAction } from "../../actions";
import { CheckAgain } from "./check-again";

export const metadata: Metadata = { title: "Your order", referrer: "no-referrer" };
export const dynamic = "force-dynamic";

/**
 * One order bought in the public shop, opened by its own signed link (docs/superpowers/specs/2026-12-22-public-shop-
 * design.md, section 5), which is all the guard there is: shopOrder() answers null for any link that opens nothing,
 * and every such link is the same Not found. It shows where the order stands, its number, what was bought, the total and how to
 * pick up, never the buyer's name or email. Whatever the payment service adds to the address is not read, and coming
 * back marks nothing paid. It stays open while the shop is closed.
 */
export default async function ShopOrderPage({ params }: { params: Promise<{ link: string }> }) {
  const { link } = await params;
  const o = await shopOrder(link);
  if (!o) notFound();
  const closed = o.state === "expired" || o.state === "cancelled", paid = o.state === "paid" && !o.pickedUpAt;
  const settled = o.state === "paid" || o.state === "refunded";
  return (
    <main className="wrap single shop">
      <PageHeader title="Your order" back={{ href: "/shop", label: "Back to the shop" }} lede={<>Order <span className="num">{o.number}</span></>} />
      {paid && <Notice tone="done" live="none">Thank you. Your order is paid.</Notice>}
      {o.state === "paid" && o.pickedUpAt && <Notice tone="done" live="none">Picked up <LocalTime iso={o.pickedUpAt.toISOString()} dateOnly />. Enjoy!</Notice>}
      {o.state === "waiting" && (
        <Notice tone="info" live="none">
          We&apos;re checking with {o.service}. If you&apos;ve paid, this takes a few moments.
          <CheckAgain check={checkShopOrderAction.bind(null, link)} payUrl={o.payUrl} />
        </Notice>
      )}
      {closed && <Notice tone="info" live="none">This order wasn&apos;t paid, so nothing was charged.<div className="box-foot"><LinkButton href="/shop">Go to the shop</LinkButton></div></Notice>}
      {o.state === "refunded" && <Notice tone="info" live="none">This order was refunded.</Notice>}
      {paid && o.pickUp && <Card title="How to pick up" titleId="pick-up-h"><p className="store-description">{o.pickUp}</p></Card>}
      <Card title="What you ordered" titleId="lines-h">
        <List label="What you ordered">
          {o.lines.map((l, i) => <ListRow key={i} title={`${l.itemName}, ${l.optionName}`} meta={[`${l.quantity} at ${money(l.priceCents)}`]} amount={money(l.priceCents * l.quantity)} />)}
          {o.tax?.added && <ListRow title="Sales tax" amount={money(o.tax.taxCents)} />}
        </List>
        <ListTotal label={settled ? "Total paid" : o.beforeTax ? "Total before tax" : "Total"} amount={money(o.tax ? o.tax.takenCents : o.totalCents)} />
        {o.tax && !o.tax.added && o.tax.taxCents > 0 && <p className="hint">Includes {money(o.tax.taxCents)} sales tax.</p>}
        {o.taxNotKnown && <p className="hint">Any sales tax was added on the payment page.</p>}
      </Card>
    </main>
  );
}
