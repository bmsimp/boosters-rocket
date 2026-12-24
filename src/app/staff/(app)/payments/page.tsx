import Link from "next/link";
import { notFound } from "next/navigation";
import { requireStaffPage } from "@/lib/guards";
import { can } from "@/lib/permissions/effective";
import { writeAudit } from "@/lib/audit/log";
import { formatMoney } from "@/lib/cents";
import { duesShown } from "@/lib/dues/menu";
import { duesPage, type DuesRow } from "@/lib/dues/staff";
import { isUuid } from "@/lib/seasons/ids";
import { PageAnswer } from "@/app/components/page-answer";
import { CalendarDate, Card, DataTable, Drawer, EmptyState, LinkButton, List, ListRow, LocalTime, PageHeader, StatusBadge, type Column } from "@/app/components/ui";
import { familyProgressPage } from "../family-pages";
import { RowPress } from "../fundraising/fundraising-forms";
import { chooseRefundAction, keepTheExtraAction } from "./actions";
import { RefundForm } from "./refund-form";

export const metadata = { title: "Dues payments" };
export const dynamic = "force-dynamic";

const whatFor = (r: DuesRow) => r.lines.map((l) => l.words).join("; ");

/** Each line's amount to start with: what was said before, then what is still to place, on a line paid more than was owed. */
function refundStart(row: DuesRow) {
  let rest = Math.max(0, row.offCents - row.lines.reduce((n, l) => n + l.refundedCents, 0));
  return row.lines.map((l) => {
    const more = Math.min(rest, l.extraCents, l.cents - l.refundedCents);
    rest -= more;
    return { id: l.id, words: l.words, cents: l.cents, startCents: l.refundedCents + more, savedCents: l.refundedCents };
  });
}

/** Which lines a refund was for, in its Drawer. Its address names what it shows (the stamp), so once saved it closes, and the payment's next one, in the table, doesn't open in its place. */
function RefundDrawer({ row, label }: { row: DuesRow; label: string }) {
  const at = `${row.id}.${row.stamp}`;
  return (
    <Drawer key={at} param="refund" value={at} size="sm" variant={row.needs === "refund" ? "tonal" : "outlined"} title="What was the refund for?" label={<>{label}<span className="visually-hidden">: {row.family.name}</span></>}
      description={`${row.family.name}: ${formatMoney(row.offCents)} of dues was refunded.`}>
      <RefundForm offCents={row.offCents} lines={refundStart(row)} save={chooseRefundAction.bind(null, row.id, row.stamp)} />
    </Drawer>
  );
}

/** Why a payment needs a person, and what to do at the service. */
function Why({ row }: { row: DuesRow }) {
  if (row.needs === "short") return <>Only {formatMoney(row.takenCents)} of {formatMoney(row.totalCents)} came in on {row.service}, so nothing is marked paid. Refund it on {row.service}. Then the family can pay again, or you can mark it paid.</>;
  if (row.needs === "refund") return <>{row.service} says {formatMoney(row.refundedCents)} of {formatMoney(row.takenCents)} was refunded.</>;
  return <>{row.extra.map((e) => {
    const { why } = e, line = row.lines.find((l) => l.id === e.lineId)!, credit = e.creditCents > 0 && <>, {formatMoney(e.creditCents)} came off with fundraising credit</>;
    const net = line.cents - line.refundedCents;
    // Every payment on the line counts, so when there are others the sentence says them all.
    const paid = why.kind !== "waived" && e.paidCents !== net ? <>{formatMoney(e.paidCents)} was paid online in all</> : <>{formatMoney(net)} came in on {row.service} on <LocalTime iso={row.paidAt!} dateOnly /></>;
    return (
      <span key={e.lineId}>
        {row.lines.length > 1 && <>For {line.words}: </>}
        {why.kind === "waived" ? <>{paid}, after it was waived on <LocalTime iso={why.at} dateOnly />. </>
          : why.kind === "marked" ? <>{paid}{credit}, and it was marked paid by hand{why.cents !== null && <> for {formatMoney(why.cents)}</>}{why.on && <> on <CalendarDate iso={why.on} /></>}. {formatMoney(e.owedCents)} was owed. </>
          : <>{paid}{credit}, and {formatMoney(e.owedCents)} is owed. </>}
        {e.keptCents > 0 && <>{formatMoney(e.keptCents)} extra was kept before. </>}
      </span>
    );
  })}{formatMoney(row.extraCents)} {row.extra.some((e) => e.keptCents > 0) ? "more " : ""}is extra. Refund it on {row.service}, or keep it.</>;
}

function NeedsALook({ rows, mayOpen, maySettle }: { rows: DuesRow[]; mayOpen: boolean; maySettle: boolean }) {
  return (
    <Card title="Needs a look" titleId="look-h" description={maySettle ? undefined : "Only staff who may settle dues payments can keep an extra or say what a refund was for."}>
      <List label="Payments that need a look" className="list-under">
        {rows.map((r) => (
          <ListRow key={r.id} status={{ tone: "due", words: r.needs === "short" ? "Came in short" : r.needs === "refund" ? "Refunded in part" : "Paid more than was owed" }}
            title={<><FamilyName row={r} link={mayOpen} />, {whatFor(r)}</>} amount={formatMoney(r.duesCents)} detail={<p><Why row={r} /></p>}
            action={!maySettle || r.needs === "short" ? undefined : r.needs === "refund" ? <RefundDrawer row={r} label="Choose what it was for" /> : (
              <RowPress label="Keep the extra" name={r.family.name} title={`Keep the extra ${formatMoney(r.extraCents)}?`} cancelLabel="Not now" busyLabel="Keeping…" variant="tonal"
                consequence="What the family owes and sees stays the same." act={keepTheExtraAction.bind(null, r.id, r.stamp)} />
            )} />
        ))}
      </List>
    </Card>
  );
}

/** The family, leading to where it stands in the season for someone who may open that page. */
const FamilyName = ({ row, link }: { row: DuesRow; link: boolean }) => (link && row.family.open ? <Link href={familyProgressPage(row.family.id)}>{row.family.name}</Link> : row.family.name);

/**
 * Dues payments (docs/superpowers/specs/2026-12-21-online-dues-payment-design.md, section 3): what families paid online,
 * one season at a time (`?season=`), the newest first, with what needs a person before it, from every season. There
 * while a service takes dues, or once any payment was started: Not found otherwise. It shows every family's payments, so
 * opening it is audited first. Keep the extra and Choose what it was for need Finance.Dues.ReadWrite.
 */
export default async function DuesPaymentsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireStaffPage("Finance.Dues.Read");
  if (!(await duesShown())) notFound();
  const sp = await searchParams, asked = typeof sp.season === "string" ? sp.season : null;
  const page = asked !== null && !isUuid(asked) ? null : await duesPage(asked);
  if (!page) notFound();
  const { season, others, needsALook, payments } = page;
  await writeAudit({ actor: { door: "staff", id: ctx.staffUserId, label: ctx.email }, action: "dues.payments.read", permission: "Finance.Dues.Read", targetType: "dues_payment", ip: ctx.ip,
    after: { season: season?.name ?? null, payments: payments.length, needALook: needsALook.length } });
  const maySettle = can(ctx.effective, "Finance.Dues.ReadWrite"), mayOpen = can(ctx.effective, "Season.Progress.Read");
  const query = season && !season.isCurrent ? `?season=${season.id}` : "";
  const columns: Column<DuesRow>[] = [
    { key: "date", header: "Date", sorted: "descending", cell: (r) => <LocalTime iso={r.at} dateOnly /> },
    { key: "family", header: "Family", rowHeader: true, cell: (r) => <FamilyName row={r} link={mayOpen} /> },
    { key: "for", header: "For", cell: whatFor },
    { key: "dues", header: "Dues", numeric: true, cell: (r) => formatMoney(r.duesCents) },
    ...(payments.some((r) => r.feeCents > 0) ? [{ key: "fee", header: "Fee", numeric: true, cell: (r: DuesRow) => formatMoney(r.feeCents) }] : []),
    { key: "state", header: "State", cell: (r) => <StatusBadge tone={r.state.tone}>{r.state.words}</StatusBadge> },
    // Said once already: a wrong choice is changed here. One still to say is under Needs a look.
    ...(maySettle && payments.some((r) => r.splits && r.needs !== "refund") ? [{ key: "do", header: "Actions", quiet: true, cell: (r: DuesRow) => (r.splits && r.needs !== "refund" ? <RefundDrawer row={r} label="Change what it was for" /> : null) }] : []),
  ];
  return (
    <main className="wrap single"><PageAnswer head={<PageHeader title="Dues payments" lede="What families paid online."
      actions={payments.length > 0 ? <LinkButton variant="outlined" plain href={`/staff/payments/download${query}`}>Download payments</LinkButton> : undefined} />}>
      {needsALook.length > 0 && <NeedsALook rows={needsALook} mayOpen={mayOpen} maySettle={maySettle} />}
      <Card title={season ? season.name : "Payments"} titleId="payments-h">
        {payments.length === 0 ? <EmptyState title="No payments yet." /> : <DataTable caption="Dues payments, the newest first" captionHidden rows={payments} rowKey={(r) => r.id} columns={columns} />}
      </Card>
      {others.length > 0 && (
        <Card title="Other seasons" titleId="others-h">
          <List>{others.map((s) => <ListRow key={s.id} title={s.name} href={s.isCurrent ? "/staff/payments" : `/staff/payments?season=${s.id}`} />)}</List>
        </Card>
      )}
    </PageAnswer></main>
  );
}
