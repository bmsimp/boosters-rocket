import "server-only";
import { LinkButton, List, ListRow, Notice } from "@/app/components/ui";
import { can, type Effective } from "@/lib/permissions/effective";
import { openItemCreates } from "./item-create";

/**
 * The items asked for with Create an item in QuickBooks that QuickBooks doesn't have yet (the slot `store.createItem`'s
 * `open`), on Store items: on their way, or stuck, with the way to Reconciliation for whoever can settle it there. Nothing when
 * there are none. Given what the person may do; each item's name is drawn as text.
 */
export async function OpenItemCreates({ e }: { e: Effective }) {
  const open = await openItemCreates();
  if (open.length === 0) return null;
  const stuck = open.some((o) => o.stuck);
  return (
    <Notice tone={stuck ? "warning" : "info"} live="none" title={stuck ? "New items not in QuickBooks yet" : "On the way to QuickBooks"} titleId="open-creates-h">
      <List label="New items not in QuickBooks yet">
        {open.map((o) => <ListRow key={o.id} title={o.name} status={o.stuck ? { tone: "late", words: "Needs a look" } : { tone: "info", words: "On its way" }} />)}
      </List>
      {stuck && (can(e, "Roster.Read") && can(e, "Roster.Family.ReadWrite")
        ? <div className="box-foot"><LinkButton variant="tonal" href="/staff/reconciliation">Open Reconciliation</LinkButton></div>
        : <p>Ask someone who can change the roster to settle it on Reconciliation.</p>)}
    </Notice>
  );
}
