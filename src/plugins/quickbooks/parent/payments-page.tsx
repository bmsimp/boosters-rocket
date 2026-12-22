import type { ParentCtx } from "@/lib/guards";
import { loadFamilyMoney } from "@/plugins/quickbooks/money/family-money";
import { loadMyBuyoutInvoices } from "@/plugins/quickbooks/money/my-buyout-invoices";
import { loadMyFamily } from "@/lib/parents/my-family";
import { getClubSettings } from "@/lib/settings/club";
import { NotSetUpBox } from "@/app/(parent)/family-boxes";
import { MoneySection, PaidSection } from "@/app/(parent)/payments/money-box";
import { PageHeader } from "@/app/components/ui/page-header";

/** The parent's Payments page while QuickBooks is on (the slot `parent.payments`), for the session's family; its page is src/app/(parent)/payments/page.tsx. */
export async function quickbooksPaymentsPage(ctx: ParentCtx) {
  // Money is shown only for a family the portal may show, the rule Home goes by (loadMyFamily): not for a family whose
  // own record is inactive. Whose figures may show, from which company and under which shape, is loadFamilyMoney()'s.
  const [family, club] = await Promise.all([loadMyFamily(ctx), getClubSettings()]);
  if (!family) {
    return (
      <main className="wrap single">
        <PageHeader title="Payments" />
        <NotSetUpBox treasurerEmail={club.treasurerEmail} />
      </main>
    );
  }
  // The family comes from the session and nothing else: no address, query string or form chooses whose invoices these are.
  // The money first: a stale row is read again before anything is drawn. Then which invoices are the family's own
  // volunteer buy-outs, by the family's own buy-outs (never an invoice id the browser names).
  const money = await loadFamilyMoney(ctx.familyId);
  const buyouts = await loadMyBuyoutInvoices(ctx.familyId);
  return (
    <main className="wrap single">
      <PageHeader title="Payments" lede={<>What your family owes the boosters, and what you&apos;ve paid.</>} />
      <MoneySection money={money} buyouts={buyouts} />
      <PaidSection money={money} buyouts={buyouts} />
    </main>
  );
}
