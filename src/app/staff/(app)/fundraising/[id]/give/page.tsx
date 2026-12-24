import { notFound, redirect } from "next/navigation";
import { requireStaffPage } from "@/lib/guards";
import { formatMoney } from "@/lib/cents";
import { loadCreditsPage, loadFundraiser, loadGivePage } from "@/lib/fundraising/fundraisers";
import { creditSetting, fundraisingShown } from "@/lib/fundraising/setting";
import { isUuid } from "@/lib/seasons/ids";
import { paymentTracking } from "@/lib/settings/payments";
import { Card, EmptyState, PageHeader } from "@/app/components/ui";
import { giveCreditsAction, giveSharesAction } from "../../actions";
import { CreditNotice } from "../../credit-notice";
import { CreditsForm, GiveForm } from "../../fundraising-forms";

export const metadata = { title: "Give credit" };
export const dynamic = "force-dynamic";

/**
 * Giving from one fundraiser, the way the club gives now (docs/superpowers/specs/2026-12-22-fundraising-credit-design.md,
 * section 2). Give shares: every active family or every active student counts, whoever took part, and the page does the
 * sum. Give credits: a box for each family with none from it yet, until every family has one. Once shares
 * are given it leads to the
 * fundraiser's page, which says how many: the press itself lands there this way, since its answer draws this page again
 * before the form can go anywhere. Not found while the club has no fundraising credit.
 */
export default async function GivePage({ params }: { params: Promise<{ id: string }> }) {
  await requireStaffPage("Finance.Credit.ReadWrite");
  if (!(await fundraisingShown())) notFound();
  const { id } = await params;
  if (!isUuid(id)) notFound();
  const [setting, tracking] = await Promise.all([creditSetting(), paymentTracking()]);
  const byHand = tracking.kind === "byHand";
  const given = async (): Promise<never> => { if (!(await loadFundraiser(id))) notFound(); redirect(`/staff/fundraising/${id}?was=given`); };
  if (setting === "family") {
    const c = (await loadCreditsPage(id)) ?? (await given()), leftCents = c.raisedCents - c.givenCents;
    return (
      <main className="wrap single">
        <PageHeader title={`Give credits from ${c.name}`} back={{ href: `/staff/fundraising/${c.id}`, label: `Back to ${c.name}` }}
          lede={`${formatMoney(c.raisedCents)} raised${c.givenCents > 0 ? `, ${formatMoney(c.givenCents)} already given` : ""}.`} />
        <CreditNotice on byHand={byHand} />
        {byHand && (c.families.length === 0 && c.givenCents === 0 ? <EmptyState title="There is no family to give credit to." />
          : <CreditsForm fundraiserId={c.id} name={c.name} leftCents={leftCents} families={c.families} stamp={c.stamp} give={giveCreditsAction.bind(null, c.id)} />)}
      </main>
    );
  }
  const g = (await loadGivePage(id)) ?? (await given());
  return (
    <main className="wrap single">
      <PageHeader title={`Give shares of ${g.name}`} back={{ href: `/staff/fundraising/${g.id}`, label: `Back to ${g.name}` }} />
      <CreditNotice on={setting !== "off"} byHand={byHand} />
      {setting === "equal" && byHand && (
        <Card description="Everyone counts, whether they took part or not. What is over stays with the club.">
          <GiveForm fundraiserId={g.id} name={g.name} raisedCents={g.raisedCents} splits={g.splits} give={giveSharesAction.bind(null, g.id)} />
        </Card>
      )}
    </main>
  );
}
