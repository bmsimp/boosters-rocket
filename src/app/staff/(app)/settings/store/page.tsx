import { requireStaffPage } from "@/lib/guards";
import { storedWhere, storeWhere } from "@/lib/store/where";
import { storePlugins } from "@/lib/store/staff";
import { Card, LinkButton, Notice } from "@/app/components/ui";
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
  const options = [
    ...plugins.map((p) => ({ value: p.key, label: p.name, hint: `Your items, sizes and stock are in ${p.name}. Families pay on ${p.name}.` })),
    // The portal's own store is offered once its items can be added here (the store spec's slice C2); until then only
    // while it is already the club's choice.
    ...(current === "portal" ? [{ value: "portal", label: "The portal's store", hint: "You add items, sizes and stock here. Families pay at the booster table." }] : []),
    { value: "none", label: "No store", hint: "Families don't see a store." },
  ];
  const known = options.some((o) => o.value === current) ? current : "none";
  const step = w.kind === "provider" ? await w.plugin.slots["store.connect"]?.step({ canChange: true }) : null;
  return (
    <main className="wrap single">
      <SettingsHeader effective={ctx.effective} title="Store" lede="Sell spirit wear, tickets and fundraiser items to your families, from wherever the club already sells them."
        actions={w.kind !== "none" ? <LinkButton href="/staff/store/items">Choose items to show</LinkButton> : undefined} />
      <Card title="Where is the club's store?" titleId="where-h">
        {plugins.length === 0 && w.kind === "none" && <Notice tone="info" live="none">No store service is installed in this release yet, so the store stays off.</Notice>}
        <WhereForm options={options} current={known} save={setStoreWhereAction} />
      </Card>
      {w.kind === "provider" && step && <Card title={w.plugin.name} titleId="store-step-h">{step}</Card>}
    </main>
  );
}
