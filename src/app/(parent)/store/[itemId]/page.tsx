import { notFound } from "next/navigation";
import { requireParentPage } from "@/lib/guards";
import { forChoices, shownItem } from "@/lib/store/my-store";
import { payWayOf, storeWhere } from "@/lib/store/where";
import { Card, PageHeader } from "../../../components/ui";
import { ItemPhoto, money } from "../store-parts";
import { AddToBag } from "./add-to-bag";
import { addToBagAction } from "../actions";

export const metadata = { title: "Store item" };
export const dynamic = "force-dynamic";

/**
 * One item of the club store (the store spec, section 2): its picture, name, prices and words, drawn as text, then a
 * quantity for each size, who it's for, and Add to bag. The id in the address is looked for only among the items shown
 * now in the store the club chose: any other id is Not found, the same answer whatever it is. The form is given only
 * what it shows: the sizes' ids, names, prices and how many may be added, and the family's "For" choices.
 */
export default async function StoreItemPage({ params }: { params: Promise<{ itemId: string }> }) {
  const { itemId } = await params;
  const ctx = await requireParentPage(`/store/${itemId}`);
  const w = await storeWhere();
  const [item, choices] = await Promise.all([shownItem(w, itemId), forChoices(ctx.familyId)]);
  if (!item || !choices) notFound();
  // A size its source counts is never sold at the booster table: a family that pays there is told before it adds one.
  const atTable = item.options.some((o) => o.onlineOnly) && (await payWayOf(w, undefined, { familyId: ctx.familyId, itemIds: [item.id] }))?.kind === "table";
  const prices = [...new Set(item.options.map((o) => o.priceCents))].sort((a, b) => a - b);
  return (
    <main className="wrap single">
      <PageHeader title={item.name} back={{ href: "/store", label: "Back to the store" }}
        lede={<span className="num">{prices.length === 1 ? money(prices[0]!) : `${money(prices[0]!)} to ${money(prices[prices.length - 1]!)}`}</span>} />
      <ItemPhoto photoId={item.photoId} big />
      {item.description && <p className="store-description">{item.description}</p>}
      <Card title={item.options.length === 1 ? "How many" : "Choose sizes"} titleId="sizes-h">
        <AddToBag itemName={item.name} options={item.options.map((o) => ({ id: o.id, name: o.name, priceCents: o.priceCents, upTo: o.upTo, soldOut: o.soldOut, notAtTable: atTable && o.onlineOnly }))}
          choices={choices} add={addToBagAction.bind(null, item.id)} />
      </Card>
    </main>
  );
}
