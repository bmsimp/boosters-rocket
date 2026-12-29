import Link from "next/link";
import { EmptyState, PageHeader, StatusBadge } from "@/app/components/ui";
import { ItemPhoto, money } from "@/app/(parent)/store/store-parts";
import { getClubSettings } from "@/lib/settings/club";
import { publicItems } from "@/lib/store/public-shop";
import { priceFrom } from "@/lib/store/rules";
import { BagLink } from "./bag-link";
import { ShopClosed } from "./shop-closed";

export const metadata = { title: "Shop" };
export const dynamic = "force-dynamic";

/**
 * The public shop (docs/superpowers/specs/2026-12-22-public-shop-design.md, section 2): the items staff chose for it, in
 * the store's order, for anyone, with no sign-in. It reads no session and no family, and says the same line about
 * signing in to everyone. That link goes to the parent's Store, whose own guard asks for the sign-in; it is never
 * prefetched, so opening the shop asks no parent page anything.
 */
export default async function ShopPage() {
  const [club, items] = await Promise.all([getClubSettings(), publicItems()]);
  if (!items) return <ShopClosed clubName={club.name} />;
  return (
    <main className="wrap single">
      <PageHeader title={`${club.name} shop`} lede={<>Is your student in the club? <Link href="/store" prefetch={false}>Sign in</Link> to shop for them.</>} actions={<BagLink />} />
      {items.length === 0 ? <EmptyState title="Nothing in the shop right now.">The club adds items here when it has something to sell.</EmptyState> : (
        <ul className="store-grid" aria-label="Items">
          {items.map((i) => (
            <li key={i.id}>
              <Link className="store-item" href={`/shop/${i.id}`}>
                <ItemPhoto photoId={i.photoId} from="/shop/photos" />
                <span className="store-item-name">{i.name}</span>
                <span className="store-item-price num">{priceFrom(i.options.map((o) => o.priceCents), money)}</span>
                {i.soldOut && <StatusBadge tone="neutral">Sold out</StatusBadge>}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
