import Link from "next/link";
import { notFound } from "next/navigation";
import { requireStaffPage } from "@/lib/guards";
import { can } from "@/lib/permissions/effective";
import { formatMoney } from "@/lib/cents";
import { itemForStaff, type PieceRow } from "@/lib/lent/items";
import { OWNER_WORDS, SORT_WORDS, countsWords, itemStillLentWords, piecesWords } from "@/lib/lent/rules";
import { partInUse } from "@/lib/settings/parts";
import { PageAnswer } from "@/app/components/page-answer";
import { Card, DataTable, Drawer, EmptyState, KeyValue, Notice, PageHeader } from "@/app/components/ui";
import { addPiecesAction, changeItemAction, removeItemAction, retireItemAction } from "../actions";
import { AddPiecesForm, ItemForm, Remove, Retire } from "../lent-forms";
import { BackBy, WhereItIs } from "../where-it-is";

export const metadata = { title: "Lent item" };
export const dynamic = "force-dynamic";

const SHOWS = ["all", "lent", "late", "ready"] as const;
type Show = (typeof SHOWS)[number];
const SHOW: Record<Show, { label: string; none: string; keeps: (p: PieceRow) => boolean }> = {
  all: { label: "All", none: "No pieces yet.", keeps: () => true },
  lent: { label: "Lent", none: "Nothing is lent.", keeps: (p) => p.lentTo !== null },
  late: { label: "Late", none: "Nothing is late.", keeps: (p) => p.lentTo?.late === true },
  ready: { label: "Ready to lend", none: "Nothing is ready to lend.", keeps: (p) => p.lentTo === null && p.state === "ready" },
};

/** Which pieces are shown: links in a connected group, so Back and a shared address both work. */
function ShowChoice({ here, show }: { here: string; show: Show }) {
  return (
    <nav className="connected" aria-label="Show">
      <div className="connected-options">
        {SHOWS.map((s) => <Link key={s} className="connected-option" href={s === "all" ? here : `${here}?show=${s}`} aria-current={s === show ? "page" : undefined}>{SHOW[s].label}</Link>)}
      </div>
    </nav>
  );
}

/**
 * One lent item (docs/superpowers/specs/2026-12-22-lent-items-design.md, section 2): its pieces by number, each with
 * its size, where it is and its back-by date, shown All, Lent, Late or Ready to lend (`?show=`); Add pieces and Change
 * this item in Drawers; and Retire, or Remove while none of it was ever lent. Not found while lending is off. Not
 * audited: like a group's page it lists students of every family, not one family's data.
 */
export default async function LentItemPage({ params, searchParams }: { params: Promise<{ itemId: string }>; searchParams?: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireStaffPage("Lent.Items.Read");
  if (!(await partInUse("lending"))) notFound();
  const { itemId } = await params;
  const found = await itemForStaff(itemId);
  if (!found) notFound();
  const { item, pieces, everLent } = found;
  const sp = (await searchParams) ?? {};
  const show = SHOWS.find((s) => s === sp.show) ?? "all";
  const mayChange = can(ctx.effective, "Lent.Items.ReadWrite"), mayEdit = mayChange && item.active;
  const shown = pieces.filter(SHOW[show].keeps), here = `/staff/lent/${item.id}`, out = item.counts.lent;
  const add = mayEdit ? (
    <Drawer param="add" value="pieces" label="Add pieces" title={`Add pieces of ${item.name}`} variant={pieces.length === 0 ? "filled" : "outlined"}>
      <AddPiecesForm add={addPiecesAction.bind(null, item.id)} />
    </Drawer>
  ) : undefined;
  return (
    <main className="wrap single">
      <PageAnswer head={<PageHeader title={item.name} back={{ href: "/staff/lent", label: "Back to Lent items" }}
        lede={item.active ? countsWords(item.counts) : `Retired. ${countsWords(item.counts, "No pieces.")}`} actions={add} />}>
        {!mayChange && <Notice tone="info" live="none">Only staff who may keep the lent items can change them.</Notice>}
        <Card title="Pieces" titleId="pieces-h">
          {pieces.length > 0 && <ShowChoice here={here} show={show} />}
          {shown.length === 0 ? <EmptyState title={pieces.length > 0 ? SHOW[show].none : item.active ? SHOW.all.none : "No pieces."} /> : (
            <DataTable caption={`${item.name}, by number`} captionHidden rows={shown} rowKey={(p) => p.id} columns={[
              { key: "number", header: "Number", rowHeader: true, sorted: "ascending", cell: (p) => <Link href={`/staff/lent/pieces/${p.id}`}>{p.number}</Link> },
              ...(shown.some((p) => p.size !== null) ? [{ key: "size", header: "Size", cell: (p: PieceRow) => p.size }] : []),
              { key: "where", header: "Where it is", cell: (p) => <WhereItIs piece={p} /> },
              ...(shown.some((p) => p.lentTo?.backBy) ? [{ key: "back", header: "Back by", cell: (p: PieceRow) => p.lentTo && <BackBy backBy={p.lentTo.backBy} late={p.lentTo.late} /> }] : []),
            ]} />
          )}
        </Card>
        <Card title="About this item" titleId="about-h" actions={mayEdit ? (
          <Drawer param="change" value="item" label="Change this item" variant="outlined">
            <ItemForm id="change-item" label="Save this item" save={changeItemAction.bind(null, item.id)}
              initial={{ name: item.name, sort: item.sort, belongsTo: item.belongsTo, cost: item.replacementCents === null ? "" : formatMoney(item.replacementCents) }} />
          </Drawer>
        ) : undefined}>
          <KeyValue items={[
            { key: "sort", label: "What it is", value: SORT_WORDS[item.sort] },
            { key: "owner", label: "Belongs to", value: OWNER_WORDS[item.belongsTo] },
            item.replacementCents !== null && { key: "cost", label: "Cost to replace one", value: formatMoney(item.replacementCents), numeric: true },
          ]} />
        </Card>
        {mayChange && (item.active || !everLent) && (
          <Card title={everLent ? "Retire" : item.active ? "Retire or remove" : "Remove"} titleId="end-h"
            description={everLent ? "For an item the club no longer lends." : item.active ? "Retire an item the club no longer lends. Remove one added by mistake." : "For an item added by mistake."}>
            {out > 0 ? <Notice tone="info" live="none">{itemStillLentWords(out)}</Notice> : <div className="row-actions">
              {item.active && <Retire label="Retire this item" cancelLabel="Keep it in use" act={retireItemAction.bind(null, item.id)}
                consequence="It stays on the list for the record, and you can't bring it back into use." />}
              {!everLent && <Remove label="Remove this item" goTo="/staff/lent" act={removeItemAction.bind(null, item.id)}
                consequence={pieces.length === 0 ? "It leaves the list for good." : `It leaves the list for good, with its ${piecesWords(pieces.length)}.`} />}
            </div>}
          </Card>
        )}
      </PageAnswer>
    </main>
  );
}
