import { requireStaffPage } from "@/lib/guards";
import { storeItemsForStaff } from "@/lib/store/staff";
import { storeWhere } from "@/lib/store/where";
import { formatMoney } from "@/lib/cents";
import { BulkResults, BulkSelect, Card, DataTable, EmptyState, LinkButton, Notice, PageHeader, StatusBadge } from "@/app/components/ui";
import { RowPress, ShowHideBulk } from "../store-presses";
import { hideItemsAction, moveItemAction, showItemsAction } from "../actions";

export const metadata = { title: "Store items" };
export const dynamic = "force-dynamic";

/**
 * Store items (docs/superpowers/specs/2026-11-29-store-plugin-design.md, section 3): every item of the club's store
 * that its source still sells, shown ones first in the order families see them, then the hidden by name. Shown and
 * hidden many at once with the table's selection; a shown item moves up or down on its row. With a store plugin, items
 * and prices are changed in its own place (its `store.catalog`'s address). It shows no family's data.
 */
export default async function StoreItemsPage() {
  await requireStaffPage("Store.Items.ReadWrite");
  const w = await storeWhere();
  const { items } = await storeItemsForStaff();
  const manage = w.kind === "provider" ? w.plugin.slots["store.catalog"]?.manageUrl : undefined;
  const shown = items.filter((i) => i.shown);
  const price = (i: (typeof items)[number]) => (i.low === i.high ? formatMoney(i.low) : `${formatMoney(i.low)} to ${formatMoney(i.high)}`);
  return (
    <main className="wrap single"><BulkResults>
      <PageHeader title="Store items"
        lede={w.kind === "provider" ? `Add items, prices and sizes in ${w.plugin.name}. Here you choose which ones families see.` : "Choose which items families see, and in what order."}
        actions={manage && w.kind === "provider" ? <LinkButton variant="outlined" plain href={manage}>Open {w.plugin.name}&apos;s item list</LinkButton> : undefined} />
      {w.kind === "none" && <Notice tone="info" live="none">The club has no store yet. An Admin chooses where it is on <a href="/staff/settings/store">Settings, Store</a>.</Notice>}
      {w.kind !== "none" && (
        <Card title="Items" titleId="items-h" description={`${shown.length} of ${items.length} shown to families.`}>
          {items.length === 0 ? <EmptyState title="No items yet.">{w.kind === "provider" ? `Items you add in ${w.plugin.name} show here within 15 minutes, hidden until you show them.` : "Items show here once they are added."}</EmptyState> : (
            <BulkSelect pageIds={items.map((i) => i.id)} noun={{ one: "item", many: "items" }}
              actions={<ShowHideBulk rows={items.map((i) => ({ id: i.id, name: i.name }))} show={showItemsAction} hide={hideItemsAction} />}>
              <DataTable caption="Store items, shown ones first in the order families see them" captionHidden rows={items} rowKey={(i) => i.id} select={{ label: (i) => i.name }} columns={[
                { key: "item", header: "Item", rowHeader: true, cell: (i) => i.name },
                { key: "sizes", header: "Sizes", numeric: true, cell: (i) => i.sizes },
                { key: "price", header: "Price", numeric: true, cell: price },
                { key: "left", header: "Left", numeric: true, cell: (i) => (i.left === null ? "Not counted" : i.left) },
                { key: "shown", header: "In the store", cell: (i) => <StatusBadge tone={i.shown ? "done" : "neutral"}>{i.shown ? "Shown" : "Hidden"}</StatusBadge> },
                { key: "order", header: "Order", quiet: true, cell: (i) => {
                  if (!i.shown) return null;
                  const at = shown.findIndex((s) => s.id === i.id);
                  return (
                    <span className="row-actions store-row-buttons">
                      {at > 0 && <RowPress label="Move up" busyLabel="Moving…" who={i.name} act={moveItemAction.bind(null, i.id, "up")} />}
                      {at < shown.length - 1 && <RowPress label="Move down" busyLabel="Moving…" who={i.name} act={moveItemAction.bind(null, i.id, "down")} />}
                    </span>
                  );
                } },
              ]} />
            </BulkSelect>
          )}
        </Card>
      )}
    </BulkResults></main>
  );
}
