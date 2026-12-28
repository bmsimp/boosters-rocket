import { env } from "@/env";
import { requireStaffPage } from "@/lib/guards";
import { booksToMoveInto, movePlan } from "@/lib/store/books-move";
import { publicShopForStaff } from "@/lib/store/public-shop-staff";
import { shippingSetting, wayShips } from "@/lib/store/shipping";
import { booksCatalog, payWayOf, storedWhere, storeWhere } from "@/lib/store/where";
import { storePlugins } from "@/lib/store/staff";
import { shippingProductField } from "@/lib/store/shipping-staff";
import { Card, LinkButton } from "@/app/components/ui";
import { SettingsHeader } from "../back-to-settings";
import { WhereForm } from "./where-form";
import { PublicShopCard } from "./public-shop-card";
import { ShippingForm } from "./shipping-form";
import { closeShopAction, openShopAction, savePickUpAction, saveShippingAction, setStoreWhereAction } from "./actions";

export const metadata = { title: "Store" };
export const dynamic = "force-dynamic";

/**
 * Store settings (docs/superpowers/specs/2026-11-29-store-plugin-design.md, section 3): first, where the club's store
 * is, so the choice is made before anything leaves the portal; then the chosen store plugin's own step (Connect, or the
 * connection with Disconnect), its slot `store.connect`, Public shop while that store can sell to people who aren't signed in, and Shipping while families pay online through a plugin that can charge for it. An Admin's page alone (Settings.Store.ReadWrite). It shows no
 * family's data.
 */
export default async function StoreSettingsPage() {
  const ctx = await requireStaffPage("Settings.Store.ReadWrite");
  const [w, current] = await Promise.all([storeWhere(), storedWhere()]);
  const plugins = storePlugins();
  // The books' own items can be the store (QuickBooks, the store spec's section 9); while such books are on, the portal's
  // own store isn't offered (no item is sold that the books don't know), though a club that has it keeps it.
  const books = await booksCatalog();
  const portalPay = w.kind === "portal" ? await payWayOf(w) : null;
  const options = [
    ...(books ? [{ value: books.key, label: books.name, hint: `Your products and services are in ${books.nouns?.books ?? books.name}. Families pay an invoice online.` }] : []),
    ...plugins.map((p) => ({ value: p.key, label: p.name, hint: `Your items, sizes and stock are in ${p.name}. Families pay on ${p.name}.` })),
    ...(!books || current === "portal" ? [{ value: "portal", label: "The portal's store", hint: portalPay?.kind === "accounting"
      ? `You add items, sizes and stock here. Families pay through ${portalPay.plugin.name}.`
      : "You add items, sizes and stock here. Families pay at the booster table, and staff mark each order paid." }] : []),
    { value: "none", label: "No store", hint: "Families don't see a store." },
  ];
  // Leaving the portal's own store while books with a catalog are on is one way: said before the press.
  const noWayBack = books && current === "portal" ? `You can't choose the portal's store again while ${books.name} is on.` : undefined;
  const into = await booksToMoveInto(); // staff may move the store, with its items, on Store items
  // But not while a product chosen there is already in the store: then no one is sent there to bring the items along.
  const plan = into && (await into.slots["store.catalog"]!.pace!.scope()) !== null ? await movePlan(into) : null;
  const canBring = into !== null && plan?.blocked !== "already_there";
  const offered = options.map((o) => ({ ...o, warn: o.value === "portal" || !noWayBack ? undefined
    : o.value === books!.key ? (canBring ? "Your items won't move, families stop seeing them, and this can't be undone. To bring items along, use Store items instead."
      : `Your current items leave the store, and none of them moves with it. ${noWayBack}`)
    : into ? `Your items won't move with the store, and you can't choose the portal's store again while ${books!.name} is on.` : noWayBack,
    warnLink: canBring && o.value !== "portal" ? { href: "/staff/store/items", label: "Open Store items" } : undefined }));
  const known = options.some((o) => o.value === current) ? current : "none";
  const step = w.kind === "provider" ? await w.plugin.slots["store.connect"]?.step({ canChange: true }) : null;
  // How families pay decides whether the club can ship, and that plugin may have a word to say about it.
  const way = await payWayOf(w);
  const shipping = wayShips(way) ? await shippingSetting() : null;
  const shipsNote = way && way.kind !== "table" ? way.plugin.slots["store.checkout"]?.shipsNote : undefined;
  const product = shipping ? await shippingProductField(way, shipping) : null;
  const shop = await publicShopForStaff();
  return (
    <main className="wrap single">
      <SettingsHeader effective={ctx.effective} title="Store" lede="Sell spirit wear, tickets and fundraiser items to your families, from wherever the club already sells them."
        actions={w.kind !== "none" ? <LinkButton href={w.kind === "portal" ? "/staff/store/items?add=item" : "/staff/store/items"}>{w.kind === "portal" ? "Add store items" : "Choose items to show"}</LinkButton> : undefined} />
      <Card title="Where is the club's store?" titleId="where-h">
        <WhereForm options={offered} current={known} save={setStoreWhereAction} />
      </Card>
      {w.kind === "provider" && step && <Card title={w.plugin.name} titleId="store-step-h">{step}</Card>}
      {w.kind === "portal" && portalPay?.kind === "accounting" && (
        <Card title={`Paid through ${portalPay.plugin.name}`} titleId="store-books-h">
          <p>Families pay each order online, on an invoice in {portalPay.plugin.nouns?.books ?? portalPay.plugin.name}. A family not linked to {portalPay.plugin.nouns?.books ?? portalPay.plugin.name}, or an item with no {portalPay.plugin.nouns?.books ?? portalPay.plugin.name} product, pays at the booster table.</p>
        </Card>
      )}
      {w.kind === "provider" && w.plugin.kind === "accounting" && (
        <Card title="How families pay" titleId="store-books-h">
          <p>Each order becomes an invoice in {w.plugin.nouns?.books ?? w.plugin.name}, with its Pay online button. A family not linked to {w.plugin.nouns?.books ?? w.plugin.name} pays at the booster table, but can&apos;t order items counted in {w.plugin.nouns?.books ?? w.plugin.name}.</p>
        </Card>
      )}
      {shop && w.kind === "provider" && (
        <Card title="Public shop" titleId="public-shop-h">
          <PublicShopCard key={`${current}-${shop.open}`} open={shop.open} pickUp={shop.pickUp} items={shop.items} missing={shop.missing} service={w.plugin.name}
            address={`${env.APP_URL.replace(/\/+$/, "")}/shop`} openShop={openShopAction} save={savePickUpAction} closeShop={closeShopAction} />
        </Card>
      )}
      {shipping && (
        <Card title="Shipping" titleId="store-shipping-h">
          <ShippingForm key={current} on={shipping.on} flatCents={shipping.flatCents} heavyCents={shipping.heavyCents} product={product} note={shipsNote} save={saveShippingAction} />
        </Card>
      )}
    </main>
  );
}
