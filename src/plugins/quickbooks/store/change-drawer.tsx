import "server-only";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { Drawer, LinkButton, Notice, StatusBadge } from "@/app/components/ui";
import { db } from "@/lib/db/client";
import { qboItem, storeItem, storeOption } from "@/lib/db/schema";
import { can, type Effective } from "@/lib/permissions/effective";
import { GROUP_PREFIX } from "@/lib/store/sync";
import type { StoreItemChange } from "@/plugins/types";
import { getRosterSource } from "@/plugins/quickbooks/books/source";
import { storeBooks } from "./catalog";
import { ChangeItemForm, type ChangeSize } from "./change-form";
import { canCreateItems } from "./item-create";
import { formOf, itemUses, openItemChanges } from "./item-change";
import { changeStoreItemAction } from "./item-actions";

/** At most this many of an item's other uses are named in its Drawer. */
const USES_SHOWN = 3;
/** "Also used for ...": what else a change reaches, or null. */
function usedWords(uses: readonly string[]): string | null {
  if (uses.length === 0) return null;
  const more = uses.length - USES_SHOWN;
  return `Also used for ${uses.slice(0, USES_SHOWN).join("; ")}${more > 0 ? `; and ${more} more` : ""}. A change here changes it there too.`;
}

/**
 * What a new price reaches, under the price. `kept`: an item's sizes kept in the store, or null for any other item. A
 * size whose price is blank follows QuickBooks' price; when none does, the price is QuickBooks' only. With exactly one
 * that doesn't, no hint: the approved words have no line for it.
 */
function priceHint(kept: readonly { follows: boolean }[] | null): string | undefined {
  const own = kept?.filter((s) => !s.follows).length ?? 0;
  if (kept && own === kept.length) return "Families pay each size's own price, in Change store details. This changes the price in QuickBooks only.";
  if (own === 1) return undefined;
  return `New orders use this price. Orders and invoices already made keep theirs.${own === 0 ? "" : ` ${own} sizes keep their own prices.`}`;
}

/**
 * Change in QuickBooks (docs/superpowers/specs/2026-12-22-quickbooks-item-changes-design.md, section 2), the slot
 * `store.changeItem`: for each row of Store items, its entry in the row's menu and Drawer, read together for the whole list. A group of
 * sizes is several QuickBooks items, so its Drawer starts with which size. While a change is on its way, or waits for
 * staff on Reconciliation, its row says so and offers no second one. The form is given only what it shows.
 */
export async function changePresses({ itemIds, e, menuId }: { itemIds: readonly string[]; e: Effective; menuId: (itemId: string) => string }): Promise<Map<string, StoreItemChange>> {
  const realmId = await getRosterSource();
  if (itemIds.length === 0 || realmId === null) return new Map();
  const [items, sizes, open, writable, books] = await Promise.all([
    db.select({ id: storeItem.id, name: storeItem.name, sourceId: storeItem.sourceId, ownSizes: storeItem.ownSizes, ownDescription: storeItem.ownDescription }).from(storeItem)
      .where(and(inArray(storeItem.id, [...itemIds]), eq(storeItem.source, "quickbooks"), isNull(storeItem.goneAt))),
    db.select({ itemId: storeOption.itemId, sourceId: storeOption.sourceId, name: storeOption.name, follows: storeOption.priceFollows }).from(storeOption)
      .where(and(inArray(storeOption.itemId, [...itemIds]), isNull(storeOption.goneAt))).orderBy(asc(storeOption.place)),
    openItemChanges(), canCreateItems(), storeBooks(),
  ]);
  const isGroup = (i: (typeof items)[number]) => i.sourceId?.startsWith(GROUP_PREFIX) === true;
  const partsOf = (i: (typeof items)[number]) => (isGroup(i) ? sizes.filter((s) => s.itemId === i.id).flatMap((s) => (s.sourceId ? [{ id: s.sourceId, label: s.name }] : []))
    : i.sourceId ? [{ id: i.sourceId, label: i.name }] : []);
  const ids = [...new Set(items.flatMap((i) => partsOf(i).map((p) => p.id)))];
  const [rows, uses] = ids.length ? await Promise.all([
    db.select().from(qboItem).where(and(eq(qboItem.realmId, realmId), inArray(qboItem.qboId, ids), eq(qboItem.active, true))), itemUses(ids),
  ]) : [[], new Map<string, string[]>()];
  const inBooks = new Map(rows.map((r) => [r.qboId, r]));
  const drawn = new Map<string, StoreItemChange>();
  for (const i of items) {
    const parts = partsOf(i).filter((p) => inBooks.has(p.id));
    if (parts.length === 0) continue;
    const asked = parts.flatMap((p) => { const o = open.get(p.id); return o ? [o] : []; });
    const stuck = asked.some((a) => a.stuck);
    const state = asked.length > 0 ? <StatusBadge tone={stuck ? "late" : "info"}>{stuck ? "Change needs a look" : "Change on its way"}</StatusBadge> : undefined;
    if (asked.length === parts.length) { drawn.set(i.id, { state }); continue; }
    const own = isGroup(i) || i.ownDescription !== "";
    const choices = parts.map((p): ChangeSize => {
      const r = inBooks.get(p.id)!, o = open.get(p.id);
      return { id: p.id, label: p.label, start: formOf({ name: r.name, priceCents: r.unitPriceCents, description: r.description, taxable: r.taxable }),
        used: usedWords(uses.get(p.id) ?? []), open: o ? (o.stuck ? "stuck" : "waiting") : null };
    });
    drawn.set(i.id, { state, open: { label: "Change in QuickBooks", param: "change", value: i.id, drawer: (
      <Drawer param="change" value={i.id} trigger={false} returnFocusId={menuId(i.id)} label="Change in QuickBooks" title={`Change ${i.name} in QuickBooks`}>
        {writable
          ? <ChangeItemForm sizes={choices} group={isGroup(i)} priceHint={priceHint(i.ownSizes ? sizes.filter((s) => s.itemId === i.id) : null)} ownDescription={own} salesTaxOff={books?.salesTax === false} save={changeStoreItemAction} />
          : <Notice tone="warning" live="none">QuickBooks can&apos;t take a change until it&apos;s connected again.{can(e, "Settings.QuickBooks.ReadWrite")
              ? <div className="box-foot"><LinkButton variant="tonal" href="/staff/settings/quickbooks">Open QuickBooks settings</LinkButton></div> : " Ask an Admin."}</Notice>}
      </Drawer>
    ) } });
  }
  return drawn;
}
