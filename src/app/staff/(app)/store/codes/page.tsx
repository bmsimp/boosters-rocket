import { notFound } from "next/navigation";
import { requireStaffPage } from "@/lib/guards";
import { can } from "@/lib/permissions/effective";
import { PageAnswer } from "@/app/components/page-answer";
import { CalendarDate } from "@/app/components/calendar-date";
import { clubToday } from "@/lib/settings/club";
import { offOf } from "@/lib/store/code-words";
import { codesStanding } from "@/lib/store/codes";
import { codesForStaff, type CodeItem, type StaffCode } from "@/lib/store/staff-codes";
import { payWayOf, storeWhere } from "@/lib/store/where";
import { Card, DataTable, Drawer, EmptyState, LinkButton, Notice, PageHeader, StatusBadge } from "@/app/components/ui";
import { CodeForm, EndCode, type CodeFields } from "./code-form";
import { changeCodeAction, endCodeAction, makeCodeAction } from "./actions";

export const metadata = { title: "Discount codes" };
export const dynamic = "force-dynamic";

const NEW: CodeFields = { words: "", kind: "amount", off: "", itemIds: null, endsOn: "", usesMax: "", onceEach: true };

/**
 * Discount codes (docs/superpowers/specs/2026-12-22-store-discount-codes-design.md, section 3): every code, what it takes
 * off and how many orders used it, with Make a code and each running one's Change in a Drawer, and End this code behind
 * a confirm. Only while the club's store has codes (codesStanding()): the portal's own paid at the booster table, or one
 * paid through a plugin that can charge the lower total (QuickBooks, Stripe, Square); Not found otherwise. While the books
 * don't allow a discount, or haven't said, no family can use a code and a notice says what to do; staff still make
 * them. It shows no family's data.
 */
export default async function DiscountCodesPage() {
  const ctx = await requireStaffPage("Store.Codes.ReadWrite");
  const w = await storeWhere(), standing = await codesStanding(w);
  if (standing === "none") notFound();
  const [{ codes, items }, today, way] = await Promise.all([codesForStaff(), clubToday(), payWayOf(w)]);
  const books = way && way.kind !== "table" ? way.plugin.nouns?.books ?? way.plugin.name : "";
  // Reading the items again is Store items' press, which not everyone who keeps codes may open.
  const readAgain = can(ctx.effective, "Store.Items.ReadWrite")
    ? <div className="box-foot"><LinkButton variant="tonal" plain href="/staff/store/items">Go to Store items</LinkButton></div>
    : <> Only staff who may change store items can press it.</>;
  return (
    <main className="wrap single"><PageAnswer head={<PageHeader title="Discount codes" lede="A family types a code in their bag, and their order costs less."
        actions={<Drawer param="make" value="code" label="Make a code" variant="filled" size="lg"><CodeForm start={NEW} items={items} today={today} fresh save={makeCodeAction} /></Drawer>} />}>
      {standing === "off" && <Notice tone="warning" live="none">{books} isn&apos;t set to allow discounts, so codes don&apos;t work. Turn on Discount in {books}, under Sales. Then press Read items from {books} on Store items.{readAgain}</Notice>}
      {standing === "unknown" && <Notice tone="warning" live="none">We haven&apos;t been able to check whether {books} allows discounts. Press Read items from {books} on Store items.{readAgain}</Notice>}
      <Card title="Codes" titleId="codes-h">
        {codes.length === 0 ? <EmptyState title="No codes yet.">Make the first one with Make a code.</EmptyState> : (
          <DataTable caption="Discount codes, running ones first" captionHidden rows={codes} rowKey={(c) => c.id} columns={[
            { key: "code", header: "Code", rowHeader: true, cell: (c) => c.words },
            { key: "off", header: "Takes off", numeric: true, cell: (c) => offOf(c.kind, c.off) },
            { key: "on", header: "On", cell: (c) => <>{c.items === null ? "The whole bag" : c.items.map((i) => i.name).join(", ")}{c.running && c.noneInStore && <span className="when">None of its items are in the store</span>}</> },
            { key: "uses", header: "Uses", numeric: true, cell: (c) => (c.usesMax === null ? c.uses : `${c.uses} of ${c.usesMax}`) },
            { key: "ends", header: "Ends", cell: (c) => (c.endsOn === null ? "When you end it" : <CalendarDate iso={c.endsOn} />) },
            { key: "state", header: "State", cell: (c) => <StatusBadge tone={c.running && standing === "yes" ? "done" : "neutral"}>{!c.running ? "Ended" : standing === "yes" ? "Running" : "Not working yet"}</StatusBadge> },
            { key: "actions", header: "Actions", quiet: true, cell: (c) => (c.running ? <RowPresses code={c} items={items} today={today} /> : null) },
          ]} />
        )}
      </Card>
    </PageAnswer></main>
  );
}

/** A running code's presses: Change in its Drawer, with its own items even when families no longer see them, and End this code. */
function RowPresses({ code: c, items, today }: { code: StaffCode; items: CodeItem[]; today: string }) {
  const offered = [...items, ...(c.items ?? []).filter((m) => !items.some((i) => i.id === m.id))];
  return (
    <span className="row-actions store-row-buttons code-row-buttons">
      <Drawer param="change-code" value={c.id} label={<>Change<span className="visually-hidden"> {c.words}</span></>} title={`Change ${c.words}`} variant="tonal" size="sm">
        <CodeForm used={c.used} items={offered} today={today} save={changeCodeAction.bind(null, c.id)}
          start={{ words: c.words, kind: c.kind, off: c.kind === "amount" ? (c.off / 100).toFixed(2) : String(c.off), itemIds: c.items && c.items.map((i) => i.id),
            endsOn: c.endsOn ?? "", usesMax: c.usesMax === null ? "" : String(c.usesMax), onceEach: c.onceEach }} />
      </Drawer>
      <EndCode words={c.words} act={endCodeAction.bind(null, c.id)} />
    </span>
  );
}
