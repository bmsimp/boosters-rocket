import { notFound } from "next/navigation";
import Link from "next/link";
import { requireParentPage } from "@/lib/guards";
import { bagPieces, myOrders, shownItems } from "@/lib/store/my-store";
import { piecesWords, priceFrom } from "@/lib/store/rules";
import { clubShips } from "@/lib/store/shipping";
import { storeWhere } from "@/lib/store/where";
import { activeFamilyOf } from "@/lib/families/session-family";
import { Card, EmptyState, LinkButton, List, ListRow, LocalTime, PageHeader, StatusBadge } from "../../components/ui";
import { BagIcon, ItemPhoto, money, orderStatus, orderSummary } from "./store-parts";

export const metadata = { title: "Store" };
export const dynamic = "force-dynamic";

/**
 * The club store (docs/superpowers/specs/2026-11-29-store-plugin-design.md, section 2): the items staff chose, in their
 * order, each opening its own page, the Bag with its count, and the family's own orders, newest first. The same page
 * whichever store the club chose: only the checkout's words differ, on the Bag page. Not found while the club has no
 * store, or for a family whose record isn't active.
 */
export default async function StorePage() {
  const ctx = await requireParentPage("/store");
  const w = await storeWhere();
  if (w.kind === "none" || !(await activeFamilyOf(ctx.familyId))) notFound();
  const [items, pieces, orders, ships] = await Promise.all([shownItems(w), bagPieces(ctx.familyId), myOrders(ctx.familyId), clubShips(w)]);
  const go = ships ? items.filter((i) => i.ships !== "no").length : 0;
  return (
    <main className="wrap single">
      <PageHeader title="Store" lede={`Spirit wear, tickets and fundraisers. Pick up your order at the booster table${go === 0 ? "." : go === items.length ? ", or have it shipped." : ". Some items can be shipped."}`}
        actions={<LinkButton variant="tonal" href="/store/bag"><BagIcon />Bag ({pieces})<span className="visually-hidden">: {piecesWords(pieces)}</span></LinkButton>} />
      {items.length === 0 ? <EmptyState title="Nothing in the store right now.">The club adds items here when it has something to sell.</EmptyState> : (
        <ul className="store-grid" aria-label="Items">
          {items.map((i) => (
            <li key={i.id}>
              <Link className="store-item" href={`/store/${i.id}`}>
                <ItemPhoto photoId={i.photoId} />
                <span className="store-item-name">{i.name}</span>
                <span className="store-item-price num">{priceFrom(i.options.map((o) => o.priceCents), money)}</span>
                {i.soldOut && <StatusBadge tone="neutral">Sold out</StatusBadge>}
              </Link>
            </li>
          ))}
        </ul>
      )}
      <Card title="Your orders" titleId="orders-h">
        {orders.length === 0 ? <EmptyState title="No orders yet.">Your orders show here once you check out.</EmptyState> : (
          <List label="Your orders">
            {orders.map((o) => (
              <ListRow key={o.id} href={`/store/orders/${o.id}`} title={orderSummary(o.lines)} status={orderStatus(o.state, o.pickedUp, o.ship)}
                meta={[<LocalTime key="at" iso={o.placedAt.toISOString()} dateOnly />, money(o.tax ? o.tax.takenCents : o.totalCents)]} />
            ))}
          </List>
        )}
      </Card>
    </main>
  );
}
