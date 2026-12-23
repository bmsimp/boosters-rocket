import { notFound } from "next/navigation";
import { requireStaffPage } from "@/lib/guards";
import { formatMoney } from "@/lib/cents";
import { loadFundraiser, type CreditShown } from "@/lib/fundraising/fundraisers";
import { counted } from "@/lib/fundraising/rules";
import { creditSetting, fundraisingShown } from "@/lib/fundraising/setting";
import { isUuid } from "@/lib/seasons/ids";
import { clubToday } from "@/lib/settings/club";
import { paymentTracking } from "@/lib/settings/payments";
import { PageAnswer } from "@/app/components/page-answer";
import { CalendarDate, Card, DataTable, Drawer, KeyValue, LinkButton, Notice, PageHeader, type Column } from "@/app/components/ui";
import { changeFundraiserAction, giveSameShareAction, takeBackAction } from "../actions";
import { CreditNotice } from "../credit-notice";
import { FundraiserForm, RowPress } from "../fundraising-forms";

export const metadata = { title: "Fundraiser" };
export const dynamic = "force-dynamic";

/** What Take back does with one credit, in its dialog. */
const takeWords = (c: CreditShown) => (c.unusedCents < c.cents - c.takenBackCents ? `${formatMoney(c.unusedCents)} goes back to the club. The rest was already used on payments.` : `${formatMoney(c.unusedCents)} goes back to the club.`);

/**
 * One fundraiser (docs/superpowers/specs/2026-12-22-fundraising-credit-design.md, section 2): what it raised, gave and
 * kept, Change in a Drawer (`?change=fundraiser`), Give shares until they are given, then each share with Take back this
 * credit, and whoever has none yet with Give the same share. Not found while the club has no fundraising credit. Not
 * audited: it lists every family, as the Fundraising page does.
 */
export default async function FundraiserPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams?: Promise<Record<string, string | string[] | undefined>> }) {
  await requireStaffPage("Finance.Credit.ReadWrite");
  if (!(await fundraisingShown())) notFound();
  const { id } = await params;
  const f = isUuid(id) ? await loadFundraiser(id) : null;
  if (!f) notFound();
  const [setting, tracking, today, query] = await Promise.all([creditSetting(), paymentTracking(), clubToday(), searchParams]);
  const byHand = tracking.kind === "byHand", gives = setting === "equal" && byHand;
  const clubCents = f.raisedCents - f.givenCents, share = f.given?.shareCents ?? 0, students = f.given?.kind === "student";
  const familyColumn = <R extends { familyName: string; active?: boolean }>(): Column<R> => ({ key: "family", header: "Family", cell: (r) => <>{r.familyName}{r.active === false && <span className="when">Inactive</span>}</> });
  return (
    <main className="wrap single">
      <PageAnswer first={query?.was === "given" && f.given ? { ok: true, message: `${f.credits.length} ${f.credits.length === 1 ? "share" : "shares"} given, ${formatMoney(f.givenCents)} in all.` } : undefined}
        head={<PageHeader title={f.name} back={{ href: "/staff/fundraising", label: "Back to Fundraising" }} lede={<CalendarDate iso={f.heldOn} />}
          actions={gives && !f.given ? <LinkButton size="lg" href={`/staff/fundraising/${f.id}/give`}>Give shares</LinkButton> : undefined} />}>
        <CreditNotice on={setting !== "off"} byHand={byHand} />
        <Card title="What it raised" titleId="raised-h" actions={
          <Drawer param="change" value="fundraiser" label="Change this fundraiser" variant="outlined">
            <FundraiserForm key={f.stamp} id="change-fundraiser" initial={{ name: f.name, heldOn: f.heldOn, raised: formatMoney(f.raisedCents) }} today={today} label="Save this fundraiser" save={changeFundraiserAction.bind(null, f.id, f.stamp)} />
          </Drawer>}>
          <KeyValue items={[
            { key: "raised", label: "Raised", value: formatMoney(f.raisedCents), numeric: true },
            { key: "given", label: "Given to families", value: formatMoney(f.givenCents), numeric: true },
            { key: "club", label: "With the club", value: formatMoney(clubCents), numeric: true },
          ]} />
        </Card>
        {f.given && (
          <Card title="Shares" titleId="shares-h" description={`${formatMoney(share)} for each ${f.given.kind}.`}>
            <DataTable caption="Shares given, by family" captionHidden rows={f.credits} rowKey={(c) => c.id} columns={[
              ...(students ? [{ key: "name", header: "Student", rowHeader: true, cell: (c: CreditShown) => c.name }, familyColumn<CreditShown>()] : [{ ...familyColumn<CreditShown>(), rowHeader: true }]),
              { key: "share", header: "Share", numeric: true, cell: (c) => <>{formatMoney(c.cents)}{c.takenBackCents > 0 && <span className="when">{formatMoney(c.takenBackCents)} taken back</span>}</> },
              { key: "unused", header: "Can be taken back", numeric: true, cell: (c) => formatMoney(c.unusedCents) },
              { key: "do", header: "What you can do", quiet: true, cell: (c) => c.unusedCents > 0 && (
                <RowPress label="Take back this credit" name={c.name} title={`Take back ${c.name}'s credit?`} consequence={takeWords(c)} confirmLabel="Take back this credit" cancelLabel="Leave it" busyLabel="Taking it back…" variant="danger" act={takeBackAction.bind(null, c.id, c.stamp)} />) },
            ]} />
          </Card>
        )}
        {f.given && f.without.length > 0 && (
          <Card title="No share yet" titleId="without-h" description={`${counted(f.without.length, f.given.kind)} ${f.without.length === 1 ? "has" : "have"} no share of this fundraiser.`}>
            {clubCents < share && <Notice tone="info" live="none">{formatMoney(clubCents)} is left with the club, which is less than a share.</Notice>}
            <DataTable caption="Who has no share" captionHidden rows={f.without} rowKey={(w) => w.id} columns={[
              ...(students ? [{ key: "name", header: "Student", rowHeader: true, cell: (w: { name: string }) => w.name }, familyColumn<(typeof f.without)[number]>()] : [{ ...familyColumn<(typeof f.without)[number]>(), rowHeader: true }]),
              ...(gives && clubCents >= share ? [{ key: "do", header: "What you can do", quiet: true, cell: (w: (typeof f.without)[number]) => (
                <RowPress label="Give the same share" name={w.name} title={`Give ${w.name} the same share?`} consequence={`${w.familyName} gets ${formatMoney(share)} of credit.`} confirmLabel="Give the same share" busyLabel="Giving…" variant="tonal" act={giveSameShareAction.bind(null, f.id, w.id, w.stamp)} />) }] : []),
            ]} />
          </Card>
        )}
      </PageAnswer>
    </main>
  );
}
