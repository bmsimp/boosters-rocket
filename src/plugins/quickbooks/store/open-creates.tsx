import "server-only";
import { LinkButton, List, ListRow, Notice } from "@/app/components/ui";
import { can, type Effective } from "@/lib/permissions/effective";
import { openItemChanges } from "./item-change";
import { openItemCreates } from "./item-create";

/** The way to Reconciliation for whoever can settle it there, or whom to ask. */
function SettleThere({ e }: { e: Effective }) {
  return can(e, "Roster.Read") && can(e, "Roster.Family.ReadWrite")
    ? <div className="box-foot"><LinkButton variant="tonal" href="/staff/reconciliation">Open Reconciliation</LinkButton></div>
    : <p>Ask someone who can change the roster to settle it on Reconciliation.</p>;
}

/**
 * The items asked for with Create an item in QuickBooks that QuickBooks doesn't have yet (the slot `store.createItem`'s
 * `open`), on Store items: on their way, or stuck, with the way to Reconciliation; and the changes to items that are
 * stuck (one on its way is said on its own row). Nothing when there are none. Given what the person may do; each item's
 * name is drawn as text.
 */
export async function OpenItemCreates({ e }: { e: Effective }) {
  const [open, changes] = await Promise.all([openItemCreates(), openItemChanges()]);
  const stuckChanges = [...changes.values()].filter((c) => c.stuck);
  const stuck = open.some((o) => o.stuck);
  return (
    <>
      {open.length > 0 && (
        <Notice tone={stuck ? "warning" : "info"} live="none" title={stuck ? "New items not in QuickBooks yet" : "On the way to QuickBooks"} titleId="open-creates-h">
          <List label="New items not in QuickBooks yet">
            {open.map((o) => <ListRow key={o.id} title={o.name} status={o.stuck ? { tone: "late", words: "Needs a look" } : { tone: "info", words: "On its way" }} />)}
          </List>
          {stuck && <SettleThere e={e} />}
        </Notice>
      )}
      {stuckChanges.length > 0 && (
        <Notice tone="warning" live="none" title="Changes QuickBooks hasn't taken" titleId="open-changes-h">
          <List label="Changes QuickBooks hasn't taken">
            {stuckChanges.map((c) => <ListRow key={c.id} title={c.name} status={{ tone: "late", words: "Needs a look" }} />)}
          </List>
          <SettleThere e={e} />
        </Notice>
      )}
    </>
  );
}
