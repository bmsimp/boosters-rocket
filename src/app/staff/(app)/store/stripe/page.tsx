import { requirePluginPage } from "@/lib/guards";
import { formatMoney } from "@/lib/cents";
import { Card, DataTable, Drawer, EmptyState, LinkButton, PageHeader, StatusBadge } from "@/app/components/ui";
import { stripeProducts, type StripeSize } from "@/plugins/stripe/stock";
import { ReadNowButton, StockForm } from "@/plugins/stripe/connect-forms";
import { readStripeNowAction, setStripeStockAction } from "./actions";

export const metadata = { title: "Stripe stock" };
export const dynamic = "force-dynamic";

const sizeWords = (s: StripeSize) => `${s.name}: ${s.left === null ? "not counted" : `${s.left} left`}`;

/**
 * Stripe stock (docs/superpowers/specs/2026-11-29-store-plugin-design.md, section 3: "with Stripe, a size's stock count
 * is set here"): every product copied from Stripe, with its sizes, prices and what is left, and Set stock on its row
 * in a Drawer (`?stock=<item id>`). Products and prices are changed in Stripe; which ones families see, on Store items.
 * Only while Stripe is the club's store. It shows no family's data.
 */
export default async function StripeStockPage() {
  await requirePluginPage("stripe", "Store.Items.ReadWrite");
  const products = await stripeProducts();
  return (
    <main className="wrap single">
      <PageHeader title="Stripe stock" lede="Stripe doesn't count stock, so set how many of each size you have here. Blank means not counted."
        actions={<LinkButton variant="outlined" href="/staff/store/items">Choose items to show</LinkButton>} />
      <Card title="Products from Stripe" titleId="products-h" description="Add products and prices in Stripe. New ones show here within 15 minutes, hidden from families."
        headActions={<ReadNowButton act={readStripeNowAction} />}>
        {products.length === 0 ? <EmptyState title="No products from Stripe yet.">Add a product with a price in Stripe, then read products from Stripe now.</EmptyState> : (
          <DataTable caption="Products from Stripe, shown ones first in the order families see them" captionHidden rows={products} rowKey={(p) => p.id} current={{ params: ["stock"], value: (p) => p.id }} columns={[
            { key: "product", header: "Product", rowHeader: true, cell: (p) => p.name },
            { key: "sizes", header: "Sizes and prices", cell: (p) => p.sizes.map((s) => `${s.name} ${formatMoney(s.priceCents)}`).join("; ") },
            { key: "left", header: "Left", cell: (p) => p.sizes.map(sizeWords).join("; ") },
            { key: "shown", header: "In the store", cell: (p) => <StatusBadge tone={p.shown ? "done" : "neutral"}>{p.shown ? "Shown" : "Hidden"}</StatusBadge> },
            { key: "stock", header: "Stock", quiet: true, cell: (p) => (
              <Drawer param="stock" value={p.id} label={<>Set stock<span className="visually-hidden"> for {p.name}</span></>} size="sm" variant="tonal" title={`Stock for ${p.name}`}
                description="How many of each size you have now. Families can't add more than what's left.">
                <StockForm sizes={p.sizes.map((s) => ({ id: s.id, name: s.name, stock: s.stock, held: s.held }))} save={setStripeStockAction.bind(null, p.id)} />
              </Drawer>
            ) },
          ]} />
        )}
      </Card>
    </main>
  );
}
