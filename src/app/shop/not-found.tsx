import { LinkButton, PageHeader } from "@/app/components/ui";

export const metadata = { title: "We can't find that page" };

/**
 * A shop page that answers notFound(): the words alone, inside the shop's own layout. The root not-found page's
 * words are for the portal's own pages; for a shop address it reads no session (src/lib/shop-request.ts).
 */
export default function ShopNotFound() {
  return (
    <main className="wrap single">
      <PageHeader title="We can't find that page" lede="The item may not be sold here any more." />
      <p><LinkButton href="/shop">Go to the shop</LinkButton></p>
    </main>
  );
}
