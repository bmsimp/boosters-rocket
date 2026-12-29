import { notFound } from "next/navigation";
import { requirePluginPage } from "@/lib/guards";
import { can } from "@/lib/permissions/effective";
import { formatMoney } from "@/lib/cents";
import { isUuid } from "@/lib/seasons/ids";
import { clubToday } from "@/lib/settings/club";
import { PageAnswer } from "@/app/components/page-answer";
import { BulkSelect, CalendarDate, Card, DataTable, EmptyState, LinkButton, LocalTime, Notice, PageHeader, StatusBadge, type Column } from "@/app/components/ui";
import { billsPage } from "@/plugins/quickbooks/bills/address";
import { billThemAction, checkWhoAction } from "@/plugins/quickbooks/bills/actions";
import { BillPress, BillTermsForm, CheckAgain } from "@/plugins/quickbooks/bills/bill-forms";
import { billsView, type BillRow, type BillsView } from "@/plugins/quickbooks/bills/view";

export const metadata = { title: "Bill families" };
export const dynamic = "force-dynamic";

const NOUN = { family: { one: "family", many: "families" }, student: { one: "student", many: "students" } } as const;

/** How the last bills asked for are getting on, while some are still on their way. */
const UnderWay = ({ v }: { v: BillsView }) => (v.underWay === null ? null
  : <Notice tone="info">{v.underWay}</Notice>);

/** Step 1: what each is billed, and which invoices count already. */
function Terms({ v, today, maySetCountFrom, mayOpenSeason }: { v: BillsView; today: string; maySetCountFrom: boolean; mayOpenSeason: boolean }) {
  const r = v.requirement, payment = `/staff/seasons/${r.seasonId}/requirements/${r.id}`;
  if (v.product === null) {
    return <EmptyState title="This payment has no QuickBooks product yet." action={mayOpenSeason ? <LinkButton href={payment}>Choose its product</LinkButton> : undefined}>
      {mayOpenSeason ? "Choose it on the payment's page, then bill from there." : "Someone who can change the season chooses it."}</EmptyState>;
  }
  return (
    <>
      <UnderWay v={v} />
      <Card title="The bill" titleId="bill-h" actions={v.billed ? <LinkButton variant="outlined" size="sm" href={`${billsPage(r.id)}?who=1`}>See who is billed</LinkButton> : undefined}>
        {v.sharing.length > 0 && <Notice tone="info" live="none">{v.sharing.join(", ")} {v.sharing.length === 1 ? "is" : "are"} billed as {v.product.name} too, so an invoice for one counts for both.</Notice>}
        {!maySetCountFrom && (r.countFrom === null
          ? <Notice tone="warning" live="none">Nobody can be billed until this payment has a day to count invoices from. Someone who can change the season sets it.</Notice>
          : <p>Invoices for {v.product.name} count from <CalendarDate iso={r.countFrom} />.</p>)}
        {(maySetCountFrom || r.countFrom !== null) && <BillTermsForm each={r.appliesTo} product={v.product.name} today={today} maySetCountFrom={maySetCountFrom} next={`${billsPage(r.id)}?who=1`}
          initial={{ amount: v.start.amountCents === null ? "" : formatMoney(v.start.amountCents), dueOn: v.start.dueOn ?? "", countFrom: r.countFrom ?? "" }} check={checkWhoAction.bind(null, r.id)} />}
      </Card>
    </>
  );
}

/** Who puts a row's trouble right, for someone who can't. */
const fixedBy = (row: BillRow, mayLink: boolean, mayReconcile: boolean) => (row.fix === "link" && !mayLink ? "Someone who can link families does this on Accounting links."
  : row.fix === "stuck" && !mayReconcile ? "It is settled on Reconciliation." : null);

/** Step 2: everyone the payment is asked of, and the press. */
function Who({ v, today, mayLink, mayReconcile }: { v: BillsView; today: string; mayLink: boolean; mayReconcile: boolean }) {
  const r = v.requirement, noun = NOUN[r.appliesTo], can = v.check ? v.rows.filter((x) => x.may) : [], starts = can.filter((x) => x.ticked).map((x) => x.id);
  /** Whether the row has a way to put its trouble right, for this person: a button in a column of its own. */
  const canFix = (x: BillRow) => x.fix !== null && fixedBy(x, mayLink, mayReconcile) === null;
  const columns: Column<BillRow>[] = [
    { key: "name", header: r.appliesTo === "family" ? "Family" : "Student", rowHeader: true, cell: (x) => x.name },
    ...(r.appliesTo === "student" ? [{ key: "family", header: "Family", cell: (x: BillRow) => x.family }] : []),
    { key: "now", header: "Now", cell: (x) => <><StatusBadge tone={x.now.tone}>{x.now.words}</StatusBadge>{x.note && <span className="when">{x.note}</span>}{fixedBy(x, mayLink, mayReconcile) && <span className="when">{fixedBy(x, mayLink, mayReconcile)}</span>}</> },
    ...(v.rows.some(canFix) ? [{ key: "do", header: "What you can do", quiet: true, cell: (x: BillRow) => canFix(x) && (
      <LinkButton variant="outlined" size="sm" href={x.fix === "link" ? `/staff/links?pick=${x.familyId}#links-pick-h` : "/staff/reconciliation"}>{x.fix === "link" ? "Link the family" : "Open Reconciliation"}<span className="visually-hidden">: {x.name}</span></LinkButton>
    ) }] : []),
  ];
  const table = <DataTable caption="Who to bill" captionHidden columns={columns} rows={v.rows} rowKey={(x) => x.id} select={can.length > 0 ? { label: (x) => (x.family ? `${x.name}, ${x.family}` : x.name), when: (x) => x.may } : undefined} />;
  return (
    <>
      <UnderWay v={v} />
      <Card title={r.appliesTo === "family" ? "Families" : "Students"} titleId="who-h" description={v.check ? <>Checked with QuickBooks <LocalTime iso={v.check.readAt} />.</> : "Check who to bill to see what QuickBooks holds now."}
        actions={!v.check ? undefined : v.check.dueOn >= today ? <CheckAgain check={checkWhoAction.bind(null, r.id, { amount: formatMoney(v.check.amountCents), dueOn: v.check.dueOn, countFrom: r.countFrom })} />
          : <LinkButton variant="outlined" size="sm" href={billsPage(r.id)}>Change the due date</LinkButton>}>
        {v.rows.length === 0 ? <EmptyState title="This payment is asked of nobody right now." />
          : can.length === 0 || !v.check ? table : (
            <BulkSelect pageIds={can.map((x) => x.id)} initial={starts} noun={noun}
              actions={<BillPress each={noun} amountCents={v.check.amountCents} starts={starts} act={billThemAction.bind(null, r.id, v.check.id)} />}>{table}</BulkSelect>
          )}
      </Card>
    </>
  );
}

/**
 * Bill families (docs/superpowers/specs/2026-12-21-bill-families-design.md, slice B2): an invoice in QuickBooks for each
 * family or student who owes a payment. Step 1 is the bill, step 2 (`?who=1`) who gets one, from the staff member's own
 * last check. It lists every family the payment asks, so, as Balances, opening it isn't audited as a read of one.
 */
export default async function BillsPage({ params, searchParams }: { params: Promise<{ requirementId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requirePluginPage("quickbooks", "Finance.Invoices.ReadWrite");
  const { requirementId } = await params, who = (await searchParams).who === "1";
  const v = isUuid(requirementId) ? await billsView(requirementId, ctx.staffUserId) : null;
  if (!v) notFound();
  const today = await clubToday(), r = v.requirement, maySetUp = can(ctx.effective, "Season.Steps.ReadWrite"), maySee = can(ctx.effective, "Season.Steps.Read");
  const back = who ? { href: billsPage(r.id), label: "Back to the bill" } : maySee ? { href: `/staff/seasons/${r.seasonId}/requirements/${r.id}`, label: `Back to ${r.title}` } : undefined;
  return (
    <main className="wrap single">
      <PageAnswer head={<PageHeader back={back} title={who ? "Who to bill" : `Bill ${NOUN[r.appliesTo].many} for ${r.title}`}
        actions={who && !v.check ? <LinkButton href={billsPage(r.id)}>Check who to bill</LinkButton> : undefined}
        lede={who ? <>{r.title}{v.check && <>, {formatMoney(v.check.amountCents)} each, due <CalendarDate iso={v.check.dueOn} /></>}.</> : undefined} />}>
        {who ? <Who v={v} today={today} mayLink={can(ctx.effective, "Accounting.Link.ReadWrite")} mayReconcile={can(ctx.effective, "Roster.Read")} />
          : <Terms v={v} today={today} maySetCountFrom={maySetUp} mayOpenSeason={maySetUp && maySee} />}
      </PageAnswer>
    </main>
  );
}
