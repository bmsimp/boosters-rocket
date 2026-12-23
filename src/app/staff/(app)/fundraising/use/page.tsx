import { notFound } from "next/navigation";
import { requireStaffPage } from "@/lib/guards";
import { fundraisingShown } from "@/lib/fundraising/setting";
import { loadUsePlan, paymentsForCredit } from "@/lib/fundraising/using";
import { paymentTracking } from "@/lib/settings/payments";
import { PageAnswer } from "@/app/components/page-answer";
import { Button, Card, EmptyState, PageHeader, Select } from "@/app/components/ui";
import { applyCreditAction } from "../actions";
import { CreditNotice } from "../credit-notice";
import { UseForm } from "../fundraising-forms";

export const metadata = { title: "Use credit on a payment" };
export const dynamic = "force-dynamic";

/**
 * Use credit on a payment (docs/superpowers/specs/2026-12-22-fundraising-credit-design.md, section 2): the payment, in
 * the address (`?payment=`, the season's first otherwise), then each family or student who owes on it and has a balance,
 * with what would come off. Not found while the club has no fundraising credit; there with the setting Off, since
 * balances can still be used. Not audited, as the Fundraising page isn't.
 */
export default async function UseCreditPage({ searchParams }: { searchParams?: Promise<Record<string, string | string[] | undefined>> }) {
  await requireStaffPage("Finance.Credit.ReadWrite");
  if (!(await fundraisingShown())) notFound();
  const byHand = (await paymentTracking()).kind === "byHand", payments = byHand ? await paymentsForCredit() : [];
  const asked = (await searchParams)?.payment, chosen = payments.find((p) => p.id === asked) ?? payments[0];
  const plan = chosen ? await loadUsePlan(chosen.id) : null;
  const twice = (title: string) => payments.filter((p) => p.title === title).length > 1;
  return (
    <main className="wrap single">
      <PageAnswer head={<PageHeader title="Use credit on a payment" back={{ href: "/staff/fundraising", label: "Back to Fundraising" }} />}>
        <CreditNotice on byHand={byHand} />
        {byHand && payments.length === 0 && <Card><EmptyState title="No payments to use credit on.">Credit comes off a payment in the current season that has an amount on it.</EmptyState></Card>}
        {chosen && payments.length > 1 && (
          <Card>
            <form method="get" className="stack">
              <Select id="payment" name="payment" label="Which payment does it come off?" defaultValue={chosen.id} key={chosen.id}>
                {payments.map((p) => <option key={p.id} value={p.id}>{twice(p.title) ? `${p.title} (${p.step})` : p.title}</option>)}
              </Select>
              <p><Button type="submit" variant="outlined">Show this payment</Button></p>
            </form>
          </Card>
        )}
        {plan && (plan.lines.length === 0
          ? <Card title={plan.title} titleId="use-h"><EmptyState title="Nobody with credit owes on this payment." /></Card>
          : <UseForm key={plan.id} title={plan.title} noun={plan.appliesTo} stamp={plan.stamp} use={applyCreditAction.bind(null, plan.id)}
              lines={plan.lines.map((l) => ({ id: l.id, name: l.name, ...(plan.appliesTo === "student" ? { familyName: l.familyName } : {}), familyId: l.familyId, owesCents: l.owesCents, balanceCents: l.balanceCents, busy: l.busy }))} />)}
      </PageAnswer>
    </main>
  );
}
