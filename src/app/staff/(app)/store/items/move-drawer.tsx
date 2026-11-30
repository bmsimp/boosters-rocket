import type { MovePlan, MoveRow } from "@/lib/store/books-move";
import { Drawer, List, ListRow, Notice } from "@/app/components/ui";
import { MoveStore } from "../store-presses";
import { MOVE_TOP } from "./move-top";
import { moveStoreAction } from "../actions";
import { leftWords, productOf } from "./move-words";

/**
 * The confirmation of the move of the portal's store into the books (the store spec, section 9.5; the owner's decision
 * of 2026-11-30: it moves only when staff confirm it): what becomes of each item, then the press. Its list and the
 * digest the press sends back are drawn from one plan, so the press confirms just what is shown here
 * (src/lib/store/books-move.ts).
 */
export function MoveDrawer({ plan, books }: { plan: MovePlan; books: string }) {
  const moves = plan.rows.filter((r) => r.outcome === "moves");
  const left = plan.rows.filter((r) => r.outcome !== "moves");
  const hidden = left.filter((r) => r.shown), stays = left.filter((r) => !r.shown);
  const items = (n: number) => `${n} ${n === 1 ? "item" : "items"}`;
  const behind = (rows: MoveRow[], label: string) => (
    <List label={label}>{rows.map((r) => <ListRow key={r.id} title={r.name} meta={leftWords(r, books)} />)}</List>
  );
  // The first line inside the scrolling list takes the focus, so the keyboard reads down to the press.
  const first = { id: MOVE_TOP, tabIndex: -1, "data-autofocus": "" };
  return (
    <Drawer param="move" value="store" label={`Review the move to ${books}`} title={`Move this store to ${books}`} variant="tonal"
      description={plan.rows.length === 0 ? "Families see the change at once. It can't be undone."
        : `${items(moves.length)} will move${hidden.length > 0 ? ` and ${hidden.length} will be hidden` : ""}. This happens at once and can't be undone.`}>
      <div className="stack">
        {plan.rows.length === 0 && <p {...first}>There are no items to move. After the move, items come from {books}.</p>}
        {moves.length > 0 && <>
          <h3 {...first}>{items(moves.length)} will move</h3>
          <p>Photos, sizes, prices, stock, descriptions and orders stay, and families pay as they do now. After the move, names come from {books} and can only be changed there.</p>
          <List label="Items that will move">
            {moves.map((r) => (
              <ListRow key={r.id} title={r.name} meta={[`${r.productName === r.name ? "Product" : "New name, from its product"}: ${productOf(r)}`, r.shown ? "Shown" : "Stays hidden"]}
                detail={r.theirWords === null ? undefined : <p>With no description here, families will read the one in {books}: &ldquo;{r.theirWords}&rdquo;</p>} />
            ))}
          </List>
        </>}
        {hidden.length > 0 && <>
          <h3>{items(hidden.length)} will be hidden</h3>
          <p>Families can&apos;t buy {hidden.length === 1 ? "it" : "them"} after the move, even from a bag. Orders already placed don&apos;t change.</p>
          {behind(hidden, "Items that will be hidden")}
        </>}
        {stays.length > 0 && <>
          <h3>{items(stays.length)} already hidden will be left behind</h3>
          {behind(stays, "Hidden items that will be left behind")}
        </>}
        {left.length > 0 && (
          <Notice tone="warning" live="none" title="Items left behind can't be linked later" titleId="behind-h" level={3}>
            After the move, you can only create them in {books} as new products, under names it doesn&apos;t use. To move one instead, first choose a priced product of its own with Change this item, or add a price in {books} and read the items again.
          </Notice>
        )}
        <MoveStore books={books} hides={hidden.length} seen={plan.digest} act={moveStoreAction} />
      </div>
    </Drawer>
  );
}
