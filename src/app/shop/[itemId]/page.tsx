import { notFound } from "next/navigation";
import { Card, List, ListRow, PageHeader, StatusBadge } from "@/app/components/ui";
import { ItemPhoto, money } from "@/app/(parent)/store/store-parts";
import { getClubSettings } from "@/lib/settings/club";
import { publicItem } from "@/lib/store/public-shop";
import { ShopClosed } from "../shop-closed";

export const metadata = { title: "Shop item" };
export const dynamic = "force-dynamic";

/**
 * One item of the public shop (docs/superpowers/specs/2026-12-22-public-shop-design.md, section 2): its picture, words,
 * prices and sizes, drawn as text. The id in the address is looked for only among the shop's items: a hidden item's,
 * one staff didn't choose and an unknown one are all Not found. How many, and Add to bag, come with the bag (slice S2).
 */
export default async function ShopItemPage({ params }: { params: Promise<{ itemId: string }> }) {
  const { itemId } = await params;
  const item = await publicItem(itemId);
  if (item === "closed") return <ShopClosed clubName={(await getClubSettings()).name} />;
  if (!item) notFound();
  const prices = item.options.map((o) => o.priceCents);
  const low = Math.min(...prices), high = Math.max(...prices);
  return (
    <main className="wrap single shop">
      <PageHeader title={item.name} back={{ href: "/shop", label: "Back to the shop" }}
        lede={<span className="num">{low === high ? money(low) : `${money(low)} to ${money(high)}`}</span>} />
      <ItemPhoto photoId={item.photoId} from="/shop/photos" big />
      {item.soldOut && <p><StatusBadge tone="neutral">Sold out</StatusBadge></p>}
      {item.description && <p className="store-description">{item.description}</p>}
      {item.options.length > 1 && (
        <Card title="Sizes" titleId="sizes-h">
          <List label="Sizes">
            {item.options.map((o) => <ListRow key={o.id} title={o.name} status={o.soldOut ? { tone: "neutral", words: "Sold out" } : undefined} amount={money(o.priceCents)} />)}
          </List>
        </Card>
      )}
    </main>
  );
}
