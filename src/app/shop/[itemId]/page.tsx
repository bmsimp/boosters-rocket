import { notFound } from "next/navigation";
import { Card, PageHeader, StatusBadge } from "@/app/components/ui";
import { ItemPhoto, money } from "@/app/(parent)/store/store-parts";
import { getClubSettings } from "@/lib/settings/club";
import { publicItem } from "@/lib/store/public-shop";
import { BagLink } from "../bag-link";
import { ShopClosed } from "../shop-closed";
import { AddToBag } from "./add-to-bag";

export const metadata = { title: "Shop item" };
export const dynamic = "force-dynamic";

/**
 * One item of the public shop (docs/superpowers/specs/2026-12-22-public-shop-design.md, section 2): its picture, words,
 * prices and sizes, drawn as text. The id in the address is looked for only among the shop's items: a hidden item's,
 * one staff didn't choose and an unknown one are all Not found. Add to bag keeps the size and how many in the browser.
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
        lede={<span className="num">{low === high ? money(low) : `${money(low)} to ${money(high)}`}</span>} actions={<BagLink />} />
      <ItemPhoto photoId={item.photoId} from="/shop/photos" big />
      {item.soldOut && <p><StatusBadge tone="neutral">Sold out</StatusBadge></p>}
      {item.description && <p className="store-description">{item.description}</p>}
      {!item.soldOut && (
        <Card title={item.options.length === 1 ? "Add to your bag" : "Choose a size"} titleId="sizes-h">
          <AddToBag itemId={item.id} itemName={item.name} options={item.options.map((o) => ({ id: o.id, name: o.name, priceCents: o.priceCents, upTo: o.upTo, soldOut: o.soldOut }))} />
        </Card>
      )}
    </main>
  );
}
