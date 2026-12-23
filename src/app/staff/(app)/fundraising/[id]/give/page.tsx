import { notFound, redirect } from "next/navigation";
import { requireStaffPage } from "@/lib/guards";
import { loadFundraiser, loadGivePage } from "@/lib/fundraising/fundraisers";
import { creditSetting, fundraisingShown } from "@/lib/fundraising/setting";
import { isUuid } from "@/lib/seasons/ids";
import { paymentTracking } from "@/lib/settings/payments";
import { Card, PageHeader } from "@/app/components/ui";
import { giveSharesAction } from "../../actions";
import { CreditNotice } from "../../credit-notice";
import { GiveForm } from "../../fundraising-forms";

export const metadata = { title: "Give shares" };
export const dynamic = "force-dynamic";

/**
 * Give shares (docs/superpowers/specs/2026-12-22-fundraising-credit-design.md, section 2): every active family or every
 * active student counts, whoever took part, and the page does the sum. Once shares are given it leads to the
 * fundraiser's page, which says how many: the press itself lands there this way, since its answer draws this page again
 * before the form can go anywhere. Not found while the club has no fundraising credit.
 */
export default async function GiveSharesPage({ params }: { params: Promise<{ id: string }> }) {
  await requireStaffPage("Finance.Credit.ReadWrite");
  if (!(await fundraisingShown())) notFound();
  const { id } = await params;
  if (!isUuid(id)) notFound();
  const g = await loadGivePage(id);
  if (!g) {
    if (!(await loadFundraiser(id))) notFound();
    redirect(`/staff/fundraising/${id}?was=given`);
  }
  const [setting, tracking] = await Promise.all([creditSetting(), paymentTracking()]);
  const byHand = tracking.kind === "byHand";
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
