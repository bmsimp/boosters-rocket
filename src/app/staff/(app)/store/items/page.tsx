import { requireStaffPage } from "@/lib/guards";
import { storeItemsForStaff } from "@/lib/store/staff";
import { storeWhere } from "@/lib/store/where";
import { formatMoney } from "@/lib/cents";
import { portalItemsForEditing, type EditItem } from "@/lib/store/catalog";
import { BulkResults, BulkSelect, Card, DataTable, Drawer, EmptyState, LinkButton, Notice, PageHeader, StatusBadge } from "@/app/components/ui";
import { RowPress, ShowHideBulk } from "../store-presses";
import { hideItemsAction, moveItemAction, saveItemAction, showItemsAction } from "../actions";
import { ItemForm } from "./item-form";
import { sizeRow } from "./rows";
import { BagIcon } from "@/app/(parent)/store/store-parts";

export const metadata = { title: "Store items" };
export const dynamic = "force-dynamic";

/**
 * Store items (docs/superpowers/specs/2026-11-29-store-plugin-design.md, section 3): every item of the club's store
 * that its source still sells, shown ones first in the order families see them, then the hidden by name. Shown and
 * hidden many at once with the table's selection; a shown item moves up or down on its row. With a store plugin, items
 * and prices are changed in its own place (its `store.catalog`'s address); with the portal's own store (slice C2), Add an
 * item and each row's Change open a Drawer with the item's form. It shows no family's data.
 */
export default async function StoreItemsPage() {
  await requireStaffPage("Store.Items.ReadWrite");
  const w = await storeWhere();
  const { items } = await storeItemsForStaff();
  const manage = w.kind === "provider" ? w.plugin.slots["store.catalog"]?.manageUrl : undefined;
  const editing = w.kind === "portal" ? new Map((await portalItemsForEditing()).map((e) => [e.id, e])) : new Map<string, EditItem>();
  const shown = items.filter((i) => i.shown);
  const price = (i: (typeof items)[number]) => (i.low === i.high ? formatMoney(i.low) : `${formatMoney(i.low)} to ${formatMoney(i.high)}`);
  return (
    <main className="wrap single"><BulkResults>
      <PageHeader title="Store items"
        lede={w.kind === "provider" ? `Add items, prices and sizes in ${w.plugin.name}. Here you choose which ones families see.` : w.kind === "portal" ? "Add items, then choose which ones families see, and in what order." : "Choose which items families see, and in what order."}
        actions={manage && w.kind === "provider" ? <LinkButton variant="outlined" plain href={manage}>Open {w.plugin.name}&apos;s item list</LinkButton>
          : w.kind === "portal" ? <AddItem /> : undefined} />
      {w.kind === "none" && <Notice tone="info" live="none">The club has no store yet. An Admin chooses where it is on <a href="/staff/settings/store">Settings, Store</a>.</Notice>}
      {w.kind !== "none" && (
        <Card title="Items" titleId="items-h" description={`${shown.length} of ${items.length} shown to families.`}>
          {items.length === 0 ? <EmptyState title="No items yet.">{w.kind === "provider" ? `Items you add in ${w.plugin.name} show here within 15 minutes, hidden until you show them.` : w.kind === "portal" ? "Add the first one with Add an item." : "Items show here once they are added."}</EmptyState> : (
            <BulkSelect pageIds={items.map((i) => i.id)} noun={{ one: "item", many: "items" }}
              actions={<ShowHideBulk rows={items.map((i) => ({ id: i.id, name: i.name }))} show={showItemsAction} hide={hideItemsAction} />}>
              <DataTable caption="Store items, shown ones first in the order families see them" captionHidden rows={items} rowKey={(i) => i.id} select={{ label: (i) => i.name }} columns={[
                { key: "item", header: "Item", rowHeader: true, cell: (i) => (
                  <span className="store-item-cell">
                    {/* eslint-disable-next-line @next/next/no-img-element -- the portal's own route, which checks the session */}
                    {i.photoId ? <img className="store-thumb" src={`/staff/store/photos/${i.photoId}`} alt="" /> : <span className="store-thumb" aria-hidden="true"><BagIcon size={20} /></span>}
                    {i.name}
                  </span>
                ) },
                { key: "sizes", header: "Sizes", numeric: true, cell: (i) => i.sizes },
                { key: "price", header: "Price", numeric: true, cell: price },
                { key: "left", header: "Left", numeric: true, cell: (i) => (i.left === null ? "Not counted" : i.left) },
                { key: "shown", header: "In the store", cell: (i) => <StatusBadge tone={i.shown ? "done" : "neutral"}>{i.shown ? "Shown" : "Hidden"}</StatusBadge> },
                ...(w.kind === "portal" ? [{ key: "change", header: "Change", quiet: true, cell: (i: (typeof items)[number]) => {
                  const e = editing.get(i.id);
                  return e ? <ChangeItem item={e} /> : null;
                } }] : []),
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

/** Add an item, the page's main press with the portal's own store: its Drawer holds the item's form, empty. */
function AddItem() {
  return (
    <Drawer param="add" value="item" label="Add an item" variant="filled" size="lg" description="It starts hidden. Show it to families when it's ready.">
      <ItemForm start={{ name: "", description: "", photoId: null, sizes: [] }} label="Add this item" busyLabel="Adding…" fresh save={saveItemAction.bind(null, null)} />
    </Drawer>
  );
}

/** A row's Change: its Drawer holds the item's form, filled with the item as it is now. */
function ChangeItem({ item }: { item: EditItem }) {
  return (
    <Drawer param="change-item" value={item.id} label={<>Change this item<span className="visually-hidden">: {item.name}</span></>} title={`Change ${item.name}`} variant="tonal" size="sm">
      <ItemForm start={{ name: item.name, description: item.description, photoId: item.photoId, sizes: item.sizes.map(sizeRow) }} label="Save the item" busyLabel="Saving…"
        save={saveItemAction.bind(null, item.id)} />
    </Drawer>
  );
}
