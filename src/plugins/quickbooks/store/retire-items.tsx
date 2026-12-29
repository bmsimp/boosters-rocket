import "server-only";
import { LocalTime } from "@/app/components/local-time";
import { BulkSelect, DataTable, EmptyState, Notice, StatusBadge } from "@/app/components/ui";
import { formatMoney } from "@/lib/cents";
import { db } from "@/lib/db/client";
import { storeItem } from "@/lib/db/schema";
import { inArray } from "drizzle-orm";
import { GROUP_PREFIX } from "@/lib/store/sync";
import { itemUses, openItemChanges, SHIPPING_USE } from "./item-change";
import { bringBackStoreItemsAction, retireStoreItemsAction } from "./item-actions";
import { retiredItems } from "./item-retire";
import { BringBackBulk, RetireBulk } from "./retire-bulk";

/** At most this many of an item's other uses are named in the dialog. */
const USES_SHOWN = 3;

/**
 * Retire, a bulk action on Store items (docs/superpowers/specs/2026-12-22-quickbooks-item-changes-design.md, section 2),
 * the slot `store.retireItems`: its dialog names what else each ticked item is used for. It is given only what it shows.
 */
export async function RetirePress({ items }: { items: readonly { id: string; name: string }[] }) {
  if (items.length === 0) return null;
  const sources = new Map((await db.select({ id: storeItem.id, sourceId: storeItem.sourceId }).from(storeItem).where(inArray(storeItem.id, items.map((i) => i.id)))).map((r) => [r.id, r.sourceId]));
  const uses = await itemUses([...sources.values()].filter((id) => id !== null));
  return <RetireBulk act={retireStoreItemsAction} rows={items.map((i) => {
    const used = uses.get(sources.get(i.id) ?? "") ?? [], more = used.length - USES_SHOWN;
    if (sources.get(i.id)?.startsWith(GROUP_PREFIX)) return { id: i.id, name: i.name, line: `${i.name} is a group of sizes. Ungroup the sizes first.` };
    return { id: i.id, name: i.name, line: used.length === 0 ? i.name
      : `${i.name} is used for ${used.slice(0, USES_SHOWN).join("; ")}${more > 0 ? `; and ${more} more` : ""}. No new invoice for it can be made from the portal.${used.includes(SHIPPING_USE) ? " Families can't have orders shipped until you choose another product in Store settings." : ""}` };
  })} />;
}

/** The items retired from the portal, newest first, with Bring back; QuickBooks' names are drawn as text. */
export async function RetiredItems({ q }: { q: string }) {
  const [items, open] = await Promise.all([retiredItems(q), openItemChanges()]);
  if (items.length === 0) return q !== "" ? <Notice tone="info">No retired item matches that.</Notice> : <EmptyState title="No retired items.">Items you retire are kept here, so you can bring them back.</EmptyState>;
  return (
    <BulkSelect pageIds={items.map((i) => i.id)} noun={{ one: "item", many: "items" }} actions={<BringBackBulk rows={items.map((i) => ({ id: i.id, name: i.name }))} act={bringBackStoreItemsAction} />}>
      <DataTable caption="Retired items, the newest first" captionHidden rows={items} rowKey={(i) => i.id} select={{ label: (i) => i.name }} columns={[
        { key: "item", header: "Item", rowHeader: true, cell: (i) => i.name },
        { key: "price", header: "Price", numeric: true, cell: (i) => (i.low === i.high ? formatMoney(i.low) : `${formatMoney(i.low)} to ${formatMoney(i.high)}`) },
        { key: "retired", header: "Retired", cell: (i) => <LocalTime iso={i.retiredAt} dateOnly /> },
        ...(items.some((i) => open.has(i.itemQboId)) ? [{ key: "state", header: "Status", cell: (i: (typeof items)[number]) => {
          const o = open.get(i.itemQboId);
          return o && <StatusBadge tone={o.stuck ? "late" : "info"}>{o.stuck ? "Change needs a look" : "Change on its way"}</StatusBadge>;
        } }] : []),
      ]} />
    </BulkSelect>
  );
}
