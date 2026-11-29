import { requireStaffPage } from "@/lib/guards";
import { payWayOf, storedWhere, storeWhere } from "@/lib/store/where";
import { storePlugins } from "@/lib/store/staff";
import { Card, LinkButton } from "@/app/components/ui";
import { SettingsHeader } from "../back-to-settings";
import { WhereForm } from "./where-form";
import { setStoreWhereAction } from "./actions";

export const metadata = { title: "Store" };
export const dynamic = "force-dynamic";

/**
 * Store settings (docs/superpowers/specs/2026-11-29-store-plugin-design.md, section 3): first, where the club's store
 * is, so the choice is made before anything leaves the portal; then the chosen store plugin's own step (Connect, or the
 * connection with Disconnect), its slot `store.connect`. An Admin's page alone (Settings.Store.ReadWrite). It shows no
 * family's data.
 */
export default async function StoreSettingsPage() {
  const ctx = await requireStaffPage("Settings.Store.ReadWrite");
  const [w, current] = await Promise.all([storeWhere(), storedWhere()]);
  const plugins = storePlugins();
  // How families would pay in the portal's own store: through the accounting system that is on, when it takes payment
  // for an order (slice P3), or at the booster table, where staff mark each order paid (slice C2).
  const portalPay = await payWayOf({ kind: "portal" });
  const options = [
    ...plugins.map((p) => ({ value: p.key, label: p.name, hint: `Your items, sizes and stock are in ${p.name}. Families pay on ${p.name}.` })),
    { value: "portal", label: "The portal's store", hint: portalPay?.kind === "accounting"
      ? `You add items, sizes and stock here. Families pay through ${portalPay.plugin.name}.`
      : "You add items, sizes and stock here. Families pay at the booster table, and staff mark each order paid." },
    { value: "none", label: "No store", hint: "Families don't see a store." },
  ];
  const known = options.some((o) => o.value === current) ? current : "none";
  const step = w.kind === "provider" ? await w.plugin.slots["store.connect"]?.step({ canChange: true }) : null;
  return (
    <main className="wrap single">
      <SettingsHeader effective={ctx.effective} title="Store" lede="Sell spirit wear, tickets and fundraiser items to your families, from wherever the club already sells them."
        actions={w.kind !== "none" ? <LinkButton href={w.kind === "portal" ? "/staff/store/items?add=item" : "/staff/store/items"}>{w.kind === "portal" ? "Add store items" : "Choose items to show"}</LinkButton> : undefined} />
      <Card title="Where is the club's store?" titleId="where-h">
        <WhereForm options={options} current={known} save={setStoreWhereAction} />
      </Card>
      {w.kind === "provider" && step && <Card title={w.plugin.name} titleId="store-step-h">{step}</Card>}
      {w.kind === "portal" && portalPay?.kind === "accounting" && (
        <Card title={`Paid through ${portalPay.plugin.name}`} titleId="store-books-h">
          <p>Each order becomes an invoice on the family&apos;s {portalPay.plugin.nouns?.customer ?? "customer"} in {portalPay.plugin.nouns?.books ?? portalPay.plugin.name}, with its Pay online button. The order reads paid when {portalPay.plugin.nouns?.books ?? portalPay.plugin.name} shows it paid, and an order unpaid after 7 days is cancelled and its invoice voided.</p>
          <p className="hint">A family not linked to {portalPay.plugin.nouns?.books ?? portalPay.plugin.name}, or an item with no {portalPay.plugin.nouns?.books ?? portalPay.plugin.name} product, pays at the booster table instead.</p>
        </Card>
      )}
    </main>
  );
}
