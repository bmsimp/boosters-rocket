import { requireStaffPage } from "@/lib/guards";
import { itemsFromBefore, storeItemsForStaff } from "@/lib/store/staff";
import { canSellPublicly, openShop } from "@/lib/store/public-shop";
import { clubShips } from "@/lib/store/shipping";
import { SHIPS_WORDS } from "@/lib/store/shipping-rules";
import { possessive, storeWhere } from "@/lib/store/where";
import { PageAnswer } from "@/app/components/page-answer";
import { RowMenu } from "@/app/components/row-menu";
import { formatMoney } from "@/lib/cents";
import { booksToMoveInto, movePlan } from "@/lib/store/books-move";
import { paceState } from "@/lib/store/pace";
import { failedWords, notMovedWords } from "./move-words";
import { itemsForDetails, portalItemsForEditing, productField, type DetailItem, type EditItem, type ProductField } from "@/lib/store/catalog";
import { BulkResults, BulkSelect, Button, Card, DataTable, Drawer, EmptyState, LinkButton, List, ListRow, Notice, PageHeader, Select, StatusBadge, TextInput, Toolbar, type Column } from "@/app/components/ui";
import type { StaffItem } from "@/lib/store/staff";
import type { StoreItemChange, StoreItemFacts } from "@/plugins/types";
import { GroupBulk, PublicShopBulk, RowPress, ShippingBulk, ShowHideBulk } from "../store-presses";
import { changeShippingAction, groupItemsAction, hideItemsAction, moveItemAction, readItemsAction, saveDetailsAction, saveItemAction, sellInPublicShopAction, showItemsAction, stopPublicShopAction, ungroupItemAction } from "../actions";
import { ItemForm } from "./item-form";
import { sizeRow, type ProductStart } from "./rows";
import { BagIcon } from "@/app/(parent)/store/store-parts";

export const metadata = { title: "Store items" };
export const dynamic = "force-dynamic";

/**
 * Store items (docs/superpowers/specs/2026-11-29-store-plugin-design.md, section 3): every item of the club's store
 * that its source still sells, shown ones first in the order families see them, then the hidden by name. Shown and
 * hidden many at once with the table's selection; a shown item moves up or down. What can be done with one item is in its row's one menu. With a store plugin, items
 * and prices are changed in its own place (its `store.catalog`'s address); with the portal's own store (slice C2), Add an
 * item and each row's Change its details open a Drawer with the item's form.
 *
 * With the store in the club's books (QuickBooks, section 9, slice Q1: the plugin's `store.catalog` with
 * `portalAdditions`): Items from QuickBooks, each with its category and sales tax (`store.itemFacts`); Create an item
 * in QuickBooks, the page's main press (`store.createItem`); Read items from QuickBooks; each row's Change store details
 * (photo, sizes and stock) and Change in QuickBooks (`store.changeItem`); Group as sizes in bulk, and Ungroup on a group's row; Retire in bulk, and Retired items under the filter's Show (`store.retireItems`); and the items from before the store
 * moved into the books, each with Create it in QuickBooks. While the club ships orders, each item's Shipping and its bulk press. It shows no family's data.
 */
export default async function StoreItemsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireStaffPage("Store.Items.ReadWrite");
  const sp = await searchParams;
  const w = await storeWhere();
  const { items } = await storeItemsForStaff();
  const ships = await clubShips(w);
  const catalog = w.kind === "provider" ? w.plugin.slots["store.catalog"] : undefined;
  const adds = catalog?.portalAdditions === true;
  const books = w.kind === "provider" ? (w.plugin.nouns?.books ?? w.plugin.name) : "";
  // The public shop (docs/superpowers/specs/2026-12-22-public-shop-design.md): only a store in Square or Stripe has one.
  const hasShop = canSellPublicly(w);
  const shopOpen = hasShop && (await openShop()) !== null;
  const editing = w.kind === "portal" ? new Map((await portalItemsForEditing()).map((e) => [e.id, e])) : new Map<string, EditItem>();
  const details = adds ? new Map((await itemsForDetails()).map((e) => [e.id, e])) : new Map<string, DetailItem>();
  const facts: Map<string, StoreItemFacts> = adds && w.kind === "provider" ? await (w.plugin.slots["store.itemFacts"]?.(items.flatMap(factIds)) ?? Promise.resolve(new Map())) : new Map();
  const create = adds && w.kind === "provider" ? w.plugin.slots["store.createItem"] : undefined;
  const changeAtSource: Map<string, StoreItemChange> = adds && w.kind === "provider" ? await (w.plugin.slots["store.changeItem"]?.({ itemIds: items.map((i) => i.id), e: ctx.effective, menuId }) ?? Promise.resolve(new Map())) : new Map();
  const changeWords = [...changeAtSource.values()].find((c) => c.open)?.open?.label;
  const retire = adds && w.kind === "provider" ? w.plugin.slots["store.retireItems"] : undefined;
  const onRetired = retire !== undefined && sp.show === "retired";
  const before = adds ? await itemsFromBefore() : [];
  const createMain = create ? await create.drawer({ from: null, e: ctx.effective }) : null;
  const createFrom = create ? new Map(await Promise.all(before.map(async (b) => [b.id, await create.drawer({ from: b, e: ctx.effective })] as const))) : new Map();
  const shown = items.filter((i) => i.shown);
  // The portal's store: each item's product while the books pay for it, and how its move into them stands (section 9.5).
  const products = w.kind === "portal" ? await productField(items.map((i) => i.id)) : null;
  const noProduct = products ? shown.filter((i) => !products.chosen.get(i.id)?.active).length : 0;
  const into = w.kind === "portal" ? await booksToMoveInto() : null;
  const canRead = into ? (await into.slots["store.catalog"]!.pace!.scope()) !== null : false;
  const plan = into && canRead ? await movePlan(into) : null;
  const notMoved = into ? notMovedWords(into.nouns?.books ?? into.name, canRead, plan, true) : null;
  const intoPace = into && canRead ? await paceState(into) : null;
  const wouldHide = new Set(plan && !plan.blocked ? plan.rows.filter((r) => r.shown && r.outcome !== "moves").map((r) => r.id) : []);
  const price = (i: StaffItem) => (i.low === i.high ? formatMoney(i.low) : `${formatMoney(i.low)} to ${formatMoney(i.high)}`);
  const categoriesOf = (i: StaffItem) => [...new Set(factIds(i).flatMap((id) => facts.get(id)?.category ?? []))];
  // Each size of a group is taxed by its own item: one word only when they all agree.
  const taxOf = (i: StaffItem): string => {
    const each = new Set(factIds(i).map((id) => facts.get(id)?.taxable ?? null));
    if (each.size === 0 || each.has(null)) return "Not known";
    return each.size > 1 ? "Varies by size" : each.has(true) ? "Taxable" : "Tax exempt";
  };
  // Search and category (section 9.3). A category is matched only against those the items have.
  const categories = [...new Set(items.flatMap(categoriesOf))].sort((a, b) => a.localeCompare(b));
  const q = adds && typeof sp.q === "string" ? sp.q.trim().slice(0, 100) : "";
  const category = adds && typeof sp.category === "string" && (sp.category === "" || categories.includes(sp.category) || sp.category === NO_CATEGORY) ? sp.category : "";
  const filtered = q !== "" || category !== "";
  const listed = items.filter((i) => i.name.toLowerCase().includes(q.toLowerCase())
    && (category === "" || (category === NO_CATEGORY ? categoriesOf(i).length === 0 : categoriesOf(i).includes(category))));
  const columns: Column<StaffItem>[] = [
    { key: "item", header: "Item", rowHeader: true, cell: (i) => (
      <span className="store-item-cell">
        {/* eslint-disable-next-line @next/next/no-img-element -- the portal's own route, which checks the session */}
        {i.photoId ? <img className="store-thumb" src={`/staff/store/photos/${i.photoId}`} alt="" loading="lazy" /> : <span className="store-thumb" aria-hidden="true"><BagIcon size={20} /></span>}
        <span>{i.name}{categoriesOf(i).length > 0 && <span className="when">{categoriesOf(i).join(", ")}</span>}</span>
      </span>
    ) },
    { key: "sizes", header: "Sizes", numeric: !adds, cell: (i) => (adds ? sizesWords(i) : i.sizes) },
    { key: "price", header: "Price", numeric: true, cell: (i) => (i.sizes === 0 ? "None" : price(i)) },
    ...(adds ? [{ key: "tax", header: "Sales tax", cell: taxOf }] : []),
    { key: "left", header: "Left", numeric: true, cell: (i) => (i.left === null ? "Not counted" : i.sizes === 0 ? "None" : i.countedAtSource === "none" ? i.left : <>{i.left}<span className="when">{i.countedAtSource === "all" ? "In" : "Some in"} {books}</span></>) },
    { key: "shown", header: "In the store", cell: (i) => (adds && i.sizes === 0 ? <StatusBadge tone="due">Can&apos;t be sold now</StatusBadge>
      : <><StatusBadge tone={i.shown ? "done" : "neutral"}>{i.shown ? "Shown" : "Hidden"}</StatusBadge>{wouldHide.has(i.id) && <span className="when">Would be hidden by the move</span>}</>) },
    ...(hasShop ? [{ key: "public", header: "Public shop", cell: (i: StaffItem) => (
      <><StatusBadge tone={i.publicShop && i.shown && shopOpen ? "done" : "neutral"}>{i.publicShop ? "Sold there" : "Not sold there"}</StatusBadge>{i.publicShop && !i.shown && <span className="when">Once it&apos;s shown</span>}</>
    ) }] : []),
    ...(ships ? [{ key: "ships", header: "Shipping", cell: (i: StaffItem) => SHIPS_WORDS[i.ships] }] : []),
    ...([...changeAtSource.values()].some((c) => c.state) ? [{ key: "state", header: "Status", cell: (i: StaffItem) => changeAtSource.get(i.id)?.state }] : []),
    ...(w.kind === "portal" || adds || shown.length > 1 ? [{ key: "actions", header: "Actions", quiet: true, cell: (i: StaffItem) => {
      const id = menuId(i.id), at = filtered ? -1 : shown.findIndex((s) => s.id === i.id);
      const e = editing.get(i.id), d = i.sizes > 0 ? details.get(i.id) : undefined, change = changeAtSource.get(i.id)?.open; // a group whose items are all gone has only Ungroup
      const empty = i.sizes === 0, group = i.sizesAre === "group";
      const none = { off: true } as const;
      return (
        <RowMenu id={id} label={w.kind === "portal" || adds ? "Change this item" : "Move this item"} context={i.name} entries={[
          ...(w.kind === "portal" ? [{ key: "change", label: "Change its details", ...(e ? { drawer: { param: "change-item", value: i.id } } : none) }] : []),
          ...(adds ? [{ key: "details", label: "Change store details", ...(d ? { drawer: { param: "details", value: i.id } } : none) }] : []),
          ...(changeWords ? [{ key: "source", label: changeWords, ...(change ? { drawer: { param: change.param, value: change.value } } : none) }] : []),
          { key: "up", label: "Move up", off: at < 1, quiet: true, busy: "Moving…", act: moveItemAction.bind(null, i.id, "up") },
          { key: "down", label: "Move down", off: at < 0 || at === shown.length - 1, quiet: true, busy: "Moving…", act: moveItemAction.bind(null, i.id, "down") },
          ...(adds ? [{ key: "ungroup", label: group && empty ? "Remove this group" : "Ungroup these sizes", danger: true, ...(group ? { onPage: true, act: ungroupItemAction.bind(null, i.id), ask: {
            title: empty ? `Remove ${i.name}?` : `Ungroup ${i.name}?`, busyLabel: empty ? "Removing…" : "Ungrouping…",
            consequence: empty ? "The group, its description and its photo are removed, and its items come back separately, hidden, if they can be sold again."
              : `The group's name, description and size names are removed, and ${i.shown ? "families see each size as its own item" : "each size is its own hidden item"}.`,
          } } : none) }] : []),
        ]}>
          {e && <ChangeItem item={e} product={productStart(products, e.id)} menuId={id} />}
          {d && <ChangeDetails item={d} books={books} menuId={id} />}
          {change?.drawer}
        </RowMenu>
      );
    } }] : []),
  ];
  return (
    <main className="wrap single"><BulkResults><PageAnswer head={<PageHeader title="Store items"
        lede={adds ? `Your products and services from ${books}. Choose which ones families see.` : w.kind === "provider" ? `Add items, prices and sizes in ${w.plugin.name}. Here you choose which ones families see.` : w.kind === "portal" ? "Add items, then choose which ones families see, and in what order." : "Choose which items families see, and in what order."}
        actions={adds ? <>
            <RowPress label={`Read items from ${books}`} busyLabel="Reading…" who="" variant="outlined" size="lg" onPage act={readItemsAction} />
            {createMain}
          </>
          : catalog?.manageUrl && w.kind === "provider" ? <LinkButton variant="outlined" plain href={catalog.manageUrl}>Open {w.plugin.name}&apos;s item list</LinkButton>
          : w.kind === "portal" ? <>
            {into && canRead && <RowPress label={`Read items from ${into.nouns?.books ?? into.name}`} busyLabel="Reading…" who="" variant="outlined" size="lg" onPage act={readItemsAction} />}
            <AddItem product={productStart(products, null)} />
          </> : undefined} />}>
      {w.kind === "none" && <Notice tone="info" live="none">The club has no store yet. An Admin chooses where it is on <a href="/staff/settings/store">Settings, Store</a>.</Notice>}
      {notMoved && into && (
        <Notice tone="info" live="none" title={`This store hasn't moved to ${into.nouns?.books ?? into.name} yet`} titleId="not-moved-h">
          {notMoved}
          {plan && !plan.blocked && <div className="box-foot"><LinkButton variant="tonal" plain href="/staff/store/items/move">Review moving this store</LinkButton></div>}
        </Notice>
      )}
      {into && intoPace?.failed && (
        <Notice tone="warning" live="none" title={`The last read of ${into.nouns?.books ?? into.name} didn't work`} titleId="read-failed-h">
          {failedWords(intoPace.why, into.nouns?.books ?? into.name)}{plan && " What would move may be out of date."}
        </Notice>
      )}
      {noProduct > 0 && products && (
        <Notice tone="warning" live="none" title={`${noProduct === 1 ? "1 item has" : `${noProduct} items have`} no ${products.label}`} titleId="no-product-h">
          Families pay for {noProduct === 1 ? "it" : "them"} at the booster table, not online. {noProduct === 1 ? "Choose one" : "Choose a product for each one"} with Change this item.
        </Notice>
      )}
      {create && await create.open({ e: ctx.effective })}
      {before.length > 0 && !onRetired && (
        <Notice tone="info" live="none" title={`${before.length === 1 ? "1 item" : `${before.length} items`} from the portal's old store ${before.length === 1 ? "isn't" : "aren't"} linked to ${books}`} titleId="before-h">
          {before.length === 1 ? "Create it only if you still sell it. It stays hidden until you show it." : "Create only the ones you still sell. They stay hidden until you show them."}
          <div className="box-foot"><LinkButton variant="tonal" href="#old-items-h">{before.length === 1 ? "See the item" : `See the ${before.length} items`}</LinkButton></div>
        </Notice>
      )}
      {w.kind !== "none" && (
        <Card title={onRetired ? "Retired items" : adds ? `Items from ${books}` : "Items"} titleId="items-h" description={onRetired ? "Tick items to bring them back. They come back hidden." : `${shown.length} of ${items.length} shown to families.${adds ? ` To add an item with no price, give it one in ${books}.` : ""}${hasShop && !shopOpen ? " The public shop isn't open yet." : ""}`}>
          {adds && (items.length > 0 || retire) && (
            <form method="get" action="/staff/store/items" role="search">
              <Toolbar label="Filter the items">
                <TextInput id="items-q" label="Search" name="q" type="search" maxLength={100} defaultValue={q} autoComplete="off" />
                {retire && (
                  <Select id="items-show" label="Show" name="show" defaultValue={onRetired ? "retired" : ""}>
                    <option value="">Items for sale</option>
                    <option value="retired">Retired items</option>
                  </Select>
                )}
                {categories.length > 0 && !onRetired && (
                  <Select id="items-category" label="Category" name="category" defaultValue={category}>
                    <option value="">All categories</option>
                    {categories.map((c) => <option key={c} value={c}>{c}</option>)}
                    <option value={NO_CATEGORY}>No category</option>
                  </Select>
                )}
                <Button type="submit" variant="outlined">Find items</Button>
                {onRetired ? q !== "" && <LinkButton variant="text" href="/staff/store/items?show=retired">Show every retired item</LinkButton> : filtered && <LinkButton variant="text" href="/staff/store/items">Show every item</LinkButton>}
              </Toolbar>
            </form>
          )}
          {onRetired ? await retire.list({ q }) : items.length > 0 && listed.length === 0 ? <Notice tone="info">No item matches that.</Notice> : items.length === 0 ? <EmptyState title="No items yet.">{adds ? `Create one in ${books}, or read the items again.` : w.kind === "provider" ? `Items you add in ${w.plugin.name} show here within 15 minutes, hidden until you show them.` : w.kind === "portal" ? "Add the first one with Add an item." : "Items show here once they are added."}</EmptyState> : (
            <BulkSelect pageIds={listed.map((i) => i.id)} noun={{ one: "item", many: "items" }}
              actions={<>
                <ShowHideBulk rows={listed.map((i) => ({ id: i.id, name: i.name, publicShop: i.publicShop }))} shopOpen={shopOpen} show={showItemsAction} hide={hideItemsAction} />
                {hasShop && <PublicShopBulk rows={listed.map((i) => ({ id: i.id, name: i.name, shown: i.shown }))} open={shopOpen} sell={sellInPublicShopAction} stop={stopPublicShopAction} />}
                {ships && <ShippingBulk rows={listed.map((i) => ({ id: i.id, name: i.name, ships: i.ships }))} act={changeShippingAction} />}
                {adds && <GroupBulk rows={listed.filter((i) => i.sizesAre === "source").map((i) => ({ id: i.id, name: i.name, shown: i.shown, photo: i.photoId !== null }))} books={books} act={groupItemsAction} />}
                {retire && await retire.press({ items: listed.map((i) => ({ id: i.id, name: i.name })) })}
              </>}>
              <DataTable caption="Store items, shown ones first in the order families see them" captionHidden className={adds ? "store-table" : undefined} rows={listed} rowKey={(i) => i.id} select={{ label: (i) => i.name }} columns={columns} />
            </BulkSelect>
          )}
        </Card>
      )}
      {before.length > 0 && !onRetired && (
        <Card title="Items from the portal's old store" titleId="old-items-h" description={`After you create each one in ${books}, tick it in the items above to show it to families.`}>
          <List label="Items from the portal's old store" className="store-before">
            {before.map((b) => <ListRow key={b.id} title={b.name} action={createFrom.get(b.id)} />)}
          </List>
        </Card>
      )}
    </PageAnswer></BulkResults></main>
  );
}

/** A row's menu button, which its Drawers give the focus back to. */
const menuId = (itemId: string) => `item-${itemId}`;

/** The Category filter's value for items with none: never a category's own name, whose colons are replaced as it is read. */
const NO_CATEGORY = ":none";

/** The source's ids an item's facts are read by: its own, or, for a group, its sizes'. */
const factIds = (i: StaffItem): string[] => (i.sizesAre === "group" ? i.sizeSourceIds : i.sourceId ? [i.sourceId] : []);

/** How an item's sizes are held, in words. */
const sizesWords = (i: StaffItem): string => {
  const n = `${i.sizes} ${i.sizes === 1 ? "size" : "sizes"}`;
  return i.sizesAre === "group" ? `${n}, grouped` : i.sizesAre === "here" ? `${n}, kept here` : "One size";
};

/**
 * The product field as one item's form starts it: the active products to choose from, and the item's own, kept in the
 * list even when it is no longer active there, so a save doesn't drop it unasked. Undefined while the books don't pay.
 */
function productStart(p: ProductField | null, itemId: string | null): ProductStart | undefined {
  if (!p) return undefined;
  const own = itemId === null ? undefined : p.chosen.get(itemId);
  const choices = p.choices.map((c) => ({ value: c.value, label: c.label }));
  if (own && !choices.some((c) => c.value === own.value)) choices.unshift({ value: own.value, label: `${own.label} (no longer active)` });
  return { label: p.label, hint: p.hint, choices, value: own?.value ?? null };
}

/** Add an item, the page's main press with the portal's own store: its Drawer holds the item's form, empty. */
function AddItem({ product }: { product?: ProductStart }) {
  return (
    <Drawer param="add" value="item" label="Add an item" variant="filled" size="lg" description="It starts hidden. Show it to families when it's ready.">
      <ItemForm start={{ name: "", description: "", photoId: null, sizes: [] }} product={product} label="Add this item" busyLabel="Adding…" fresh save={saveItemAction.bind(null, null)} />
    </Drawer>
  );
}

/** A row's Change: its Drawer holds the item's form, filled with the item as it is now. */
function ChangeItem({ item, product, menuId }: { item: EditItem; product?: ProductStart; menuId: string }) {
  return (
    <Drawer param="change-item" value={item.id} trigger={false} returnFocusId={menuId} label="Change its details" title={`Change ${item.name}`}>
      <ItemForm start={{ name: item.name, description: item.description, photoId: item.photoId, sizes: item.sizes.map(sizeRow) }} product={product} label="Save the item" busyLabel="Saving…"
        save={saveItemAction.bind(null, item.id)} />
    </Drawer>
  );
}

/** A row's Change store details, for an item from the club's books: its description for families, photo, sizes and stock. */
function ChangeDetails({ item, books, menuId }: { item: DetailItem; books: string; menuId: string }) {
  return (
    <Drawer param="details" value={item.id} trigger={false} returnFocusId={menuId} label="Change store details" title={item.name}
      description={item.sizesAre === "here" ? `Its name and sales tax come from ${books}. Its description, sizes, stock and filled-in prices are kept here.`
        : item.sizesAre === "group" ? `Each size's price and sales tax come from ${books}. Here you change the description, photo, size names and any stock kept here.`
        : item.sizes.some((s) => s.atSource) ? `Its name, price, sales tax and stock come from ${books}. Here you add a description, photo and sizes.`
        : `Its name, price and sales tax come from ${books}. Here you add a description, photo, sizes and stock.`}>
      <ItemForm start={{ name: item.name, description: item.description, photoId: item.photoId, sizes: item.sizes.map(sizeRow) }} details={{ sizesAre: item.sizesAre, booksName: books, booksOf: possessive(books), booksPrice: item.sourcePriceCents === null ? null : formatMoney(item.sourcePriceCents) }}
        label="Save store details" busyLabel="Saving…" save={saveDetailsAction.bind(null, item.id)} />
    </Drawer>
  );
}
