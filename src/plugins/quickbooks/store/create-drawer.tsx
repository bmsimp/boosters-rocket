import "server-only";
import { Drawer, LinkButton, Notice, StatusBadge } from "@/app/components/ui";
import { can, type Effective } from "@/lib/permissions/effective";
import { booksProblem, lastIncomeAccount, storeBooks } from "./catalog";
import { CreateItemForm } from "./create-form";
import { canCreateItems, openItemCreates } from "./item-create";
import { createStoreItemAction } from "./item-actions";

/**
 * Create an item in QuickBooks (docs/superpowers/specs/2026-11-29-store-plugin-design.md, section 9.4), the slot
 * `store.createItem`: a Drawer on Store items, the page's main press (`from` null), and beside each item from before
 * the store moved into QuickBooks (`from` that item, its name, price and description filled in, section 9.5). Its form
 * is given only what it shows: the Income accounts by id and name, as last read from the roster's company, which one
 * to start on (the owner's answer 4: the last one used, else QuickBooks' own Sales of Product Income), and whether the
 * company counts stock and taxes sales. The page's own Drawer takes a photo and sizes too, which stay in the store.
 */
export async function CreateItemDrawer({ from, e }: { from: { id: string; name: string; priceCents: number; description: string } | null; e: Effective }) {
  // One already asked for says where it stands, rather than a form that would be refused.
  const asked = from ? (await openItemCreates()).find((o) => o.fromItemId === from.id) : undefined;
  if (asked) return <StatusBadge tone={asked.stuck ? "late" : "info"}>{asked.stuck ? "Needs a look" : "On its way"}</StatusBadge>;
  const [books, last, open, problem] = await Promise.all([storeBooks(), lastIncomeAccount(), canCreateItems(), booksProblem()]);
  const income = (books?.accounts ?? []).filter((a) => a.type === "Income").map((a) => ({ id: a.id, name: a.name }));
  const start = income.find((a) => a.id === last)?.id ?? income.find((a) => /^sales of product income$/i.test(a.name))?.id ?? income[0]?.id ?? "";
  const label = from ? <>Create it in QuickBooks<span className="visually-hidden">: {from.name}</span></> : "Create an item in QuickBooks";
  return (
    <Drawer param={from ? "create-from" : "create"} value={from ? from.id : "item"} label={label} title={from ? `Create ${from.name} in QuickBooks` : "Create an item in QuickBooks"}
      variant={from ? "tonal" : "filled"} size={from ? "sm" : "lg"} description={from ? "Its photo, sizes, prices, stock and orders stay as they are." : "It's hidden in the store until you show it."}>
      {!open
        ? <Notice tone="warning" live="none">QuickBooks can&apos;t take a new item until it&apos;s connected again.{can(e, "Settings.QuickBooks.ReadWrite")
            ? <div className="box-foot"><LinkButton variant="tonal" href="/staff/settings/quickbooks">Open QuickBooks settings</LinkButton></div> : " Ask an Admin."}</Notice>
        : !books
        ? <Notice tone="info" live="none">{problem ?? "QuickBooks' accounts haven't been read yet. Press Read items from QuickBooks, then open this again."}</Notice>
        : income.length === 0
        ? <Notice tone="info" live="none">QuickBooks has no active income account. Add one there, then press Read items from QuickBooks.</Notice>
        : <>{problem && <Notice tone="info" live="none">{problem}</Notice>}<CreateItemForm accounts={income} startAccount={start} countsStock={books.tracksQuantity === true} salesTaxOff={books.salesTax === false}
            start={from ? { name: from.name.slice(0, 100).replace(/:/g, " "), price: (from.priceCents / 100).toFixed(2), description: from.description } : null} fresh={!from}
            save={createStoreItemAction.bind(null, from ? from.id : null)} /></>}
    </Drawer>
  );
}
