import { notFound } from "next/navigation";
import { requireStaffPage } from "@/lib/guards";
import { booksToMoveInto, movePlan, type MoveRow } from "@/lib/store/books-move";
import { paceState } from "@/lib/store/pace";
import { booksCatalog, storedWhere } from "@/lib/store/where";
import { Card, LinkButton, List, ListRow, Notice, PageHeader } from "@/app/components/ui";
import { moveStoreAction } from "../../actions";
import { failedWords, leftWords, MOVE_TOP, notMovedWords, productOf } from "../move-words";
import { MoveConfirm } from "./move-confirm";

export const metadata = { title: "Move this store" };
export const dynamic = "force-dynamic";

/**
 * The confirmation of the move of the portal's store into the club's books (the store spec, section 9.5; the owner's
 * decision of 2026-11-30: it moves only when staff confirm it): what becomes of each item, then the press. A step of
 * Store items, with no menu entry. The list and the digest the press sends back are drawn from one plan, worked out now
 * from the list last kept, so the press confirms just what is shown (src/lib/store/books-move.ts). Opening it changes
 * nothing and asks the books nothing. With no plan to confirm it says why, with no press, and it is Not found with no
 * books to move into. Its links are plain: no refresh of the page can hold them up. It shows no family's data.
 */
export default async function MoveStorePage() {
  await requireStaffPage("Store.Items.ReadWrite");
  const catalogOf = await booksCatalog();
  if (!catalogOf?.slots["store.catalog"]?.portalLinks) notFound();
  const books = catalogOf.nouns?.books ?? catalogOf.name;
  const into = await booksToMoveInto();
  const canRead = into ? (await into.slots["store.catalog"]!.pace!.scope()) !== null : false;
  const [plan, pace, where] = [into && canRead ? await movePlan(into) : null, into && canRead ? await paceState(into) : null, await storedWhere()];
  const ready = plan !== null && plan.blocked === null ? plan : null;
  const rows = ready?.rows ?? [];
  const moves = rows.filter((r) => r.outcome === "moves"), left = rows.filter((r) => r.outcome !== "moves");
  const hidden = left.filter((r) => r.shown), stays = left.filter((r) => !r.shown);
  const items = (n: number) => `${n} ${n === 1 ? "item" : "items"}`;
  const behind = (of: MoveRow[], label: string) => (
    <List label={label}>{of.map((r) => <ListRow key={r.id} title={r.name} meta={leftWords(r, books)} />)}</List>
  );
  // Why there is nothing to confirm, in words; null while there is.
  const why = ready ? null
    : into ? notMovedWords(books, canRead, plan, false)
    : where === catalogOf.key ? `This store is in ${books} already, so there is nothing to move.`
    : where === "portal" ? `This store's items can't be moved to ${books}. Store items says why.`
    : `This store isn't the portal's own, so there is nothing to move to ${books}.`;
  // The first heading takes the focus from Go to the top of the list.
  const first = { id: MOVE_TOP, tabIndex: -1 };
  return (
    <main className="wrap single">
      <div>{/* so the page head keeps no room of its own for the way back, a plain link above it */}
        <p className="back-to-settings"><a href="/staff/store/items">Back to Store items</a></p>
        <PageHeader title={`Move this store to ${books}`}
          lede={!ready ? undefined : rows.length === 0 ? "Families see the change at once. It can't be undone."
            : `${items(moves.length)} will move${hidden.length > 0 ? ` and ${hidden.length} will be hidden` : ""}. This happens at once and can't be undone.`} />
      </div>
      <MoveConfirm books={books} hides={hidden.length} seen={ready?.digest ?? null} act={moveStoreAction}>
        {why !== null && <Notice tone="info" live="none">{why}<div className="box-foot"><LinkButton variant="tonal" plain href="/staff/store/items">Open Store items</LinkButton></div></Notice>}
        {pace?.failed && (
          <Notice tone="warning" live="none" title={`The last read of ${books} didn't work`} titleId="read-failed-h">
            {failedWords(pace.why, books)}{ready && " What would move may be out of date."}
          </Notice>
        )}
        {ready && rows.length === 0 && <Card><p {...first}>There are no items to move. After the move, items come from {books}.</p></Card>}
        {moves.length > 0 && (
          <Card title={<span {...first}>{items(moves.length)} will move</span>} titleId="moves-h"
            description={`Photos, sizes, prices, stock, descriptions and orders stay, and families pay as they do now. After the move, names come from ${books} and can only be changed there.`}>
            <List label="Items that will move">
              {moves.map((r) => (
                <ListRow key={r.id} title={r.name} meta={[`${r.productName === r.name ? "Product" : "New name, from its product"}: ${productOf(r)}`, r.shown ? "Shown" : "Stays hidden"]}
                  detail={r.theirWords === null ? undefined : <p>With no description here, families will read the one in {books}: &ldquo;{r.theirWords}&rdquo;</p>} />
              ))}
            </List>
          </Card>
        )}
        {hidden.length > 0 && (
          <Card title={`${items(hidden.length)} will be hidden`} titleId="hidden-h"
            description={`Families can't buy ${hidden.length === 1 ? "it" : "them"} after the move, even from a bag. Orders already placed don't change.`}>
            {behind(hidden, "Items that will be hidden")}
          </Card>
        )}
        {stays.length > 0 && <Card title={`${items(stays.length)} already hidden will be left behind`} titleId="stays-hidden-h">{behind(stays, "Hidden items that will be left behind")}</Card>}
        {left.length > 0 && (
          <Notice tone="warning" live="none" title="Items left behind can't be linked later" titleId="behind-h">
            After the move, you can only create them in {books} as new products, under names it doesn&apos;t use. To move one instead, first choose a priced product of its own with Change this item, or add a price in {books} and read the items again.
          </Notice>
        )}
      </MoveConfirm>
    </main>
  );
}
