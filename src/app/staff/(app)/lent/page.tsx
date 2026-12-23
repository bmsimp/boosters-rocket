import Link from "next/link";
import { notFound } from "next/navigation";
import { requireStaffPage } from "@/lib/guards";
import { can } from "@/lib/permissions/effective";
import { listItems, type ItemRow } from "@/lib/lent/items";
import { partInUse } from "@/lib/settings/parts";
import { Card, DataTable, Drawer, EmptyState, LinkButton, Notice, PageHeader, type Column } from "@/app/components/ui";
import { addItemAction } from "./actions";
import { ItemForm } from "./lent-forms";

export const metadata = { title: "Lent items" };
export const dynamic = "force-dynamic";

const nameColumn: Column<ItemRow> = { key: "item", header: "Item", rowHeader: true, cell: (i) => <Link href={`/staff/lent/${i.id}`}>{i.name}</Link> };
const count = (key: string, header: string, of: (i: ItemRow) => number): Column<ItemRow> => ({ key, header, numeric: true, cell: of });

/**
 * Lent items (docs/superpowers/specs/2026-12-22-lent-items-design.md, section 2): what the club lends, a row an item
 * with its pieces counted by where they are, Add an item in a Drawer (`?add=item`), and Hand out, the page's main button,
 * once a piece is ready to lend, with Take back beside it while anything is lent. The retired items are a list of their own below. Not found while lending is off. Not audited: it names no student.
 */
export default async function LentItemsPage() {
  const ctx = await requireStaffPage("Lent.Items.Read");
  if (!(await partInUse("lending"))) notFound();
  const mayChange = can(ctx.effective, "Lent.Items.ReadWrite");
  const { active, retired } = await listItems();
  const ready = active.some((i) => i.counts.ready > 0), out = active.some((i) => i.counts.lent > 0);
  const add = mayChange ? (
    <Drawer param="add" value="item" label="Add an item" variant={ready || out ? "outlined" : "filled"}>
      <ItemForm id="add-item" label="Add this item" save={addItemAction} />
    </Drawer>
  ) : undefined;
  return (
    <main className="wrap single">
      <PageHeader title="Lent items" lede="What the club lends to students, and what is still out."
        actions={mayChange && (ready || out) ? <>
          {ready && <LinkButton href="/staff/lent/out" size="lg">Hand out</LinkButton>}
          {out && <LinkButton href="/staff/lent/in" size="lg" variant={ready ? "outlined" : "filled"}>Take back</LinkButton>}
        </> : undefined} />
      {!mayChange && <Notice tone="info" live="none">Only staff who may keep the lent items can change them.</Notice>}
      <Card title="Items" titleId="items-h" headActions={add}>
        {active.length === 0 ? <EmptyState title="No items yet.">{mayChange ? "Add one, such as Marching jacket, then add its numbered pieces." : undefined}</EmptyState> : (
          <DataTable caption="What the club lends, by name" captionHidden rows={active} rowKey={(i) => i.id} columns={[
            nameColumn, count("pieces", "Pieces", (i) => i.counts.pieces), count("lent", "Lent", (i) => i.counts.lent), count("late", "Late", (i) => i.counts.late),
            count("ready", "Ready to lend", (i) => i.counts.ready), count("aside", "Set aside", (i) => i.counts.setAside), count("lost", "Lost", (i) => i.counts.lost),
          ]} />
        )}
      </Card>
      {retired.length > 0 && (
        <Card title="Retired items" titleId="retired-h" description="Kept for the record. The club no longer lends them.">
          <DataTable caption="Retired items, by name" captionHidden rows={retired} rowKey={(i) => i.id} columns={[nameColumn, count("pieces", "Pieces", (i) => i.counts.pieces + i.counts.retired)]} />
        </Card>
      )}
    </main>
  );
}
