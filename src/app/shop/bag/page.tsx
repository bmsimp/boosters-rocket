import { PageHeader } from "@/app/components/ui";
import { getClubSettings } from "@/lib/settings/club";
import { openShop } from "@/lib/store/public-shop";
import { checkoutShopAction, priceShopBagAction } from "../actions";
import { ShopClosed } from "../shop-closed";
import { ShopBag } from "./shop-bag";

export const metadata = { title: "Your bag" };
export const dynamic = "force-dynamic";

/**
 * A buyer's bag in the public shop (docs/superpowers/specs/2026-12-22-public-shop-design.md, section 5). What is in it is
 * the browser's own, so the page is the same for everyone and the bag is priced once it is open. Opening it writes
 * nothing and asks no service anything.
 */
export default async function ShopBagPage() {
  if (!(await openShop())) return <ShopClosed clubName={(await getClubSettings()).name} />;
  return (
    <main className="wrap single shop">
      <PageHeader title="Your bag" back={{ href: "/shop", label: "Back to the shop" }} />
      <ShopBag price={priceShopBagAction} checkout={checkoutShopAction} />
    </main>
  );
}
