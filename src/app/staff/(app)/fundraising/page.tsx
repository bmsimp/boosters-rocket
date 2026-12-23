import Link from "next/link";
import { notFound } from "next/navigation";
import { requireStaffPage } from "@/lib/guards";
import { formatMoney } from "@/lib/cents";
import { familyBalances, listFundraisers } from "@/lib/fundraising/fundraisers";
import { creditSetting, fundraisingShown } from "@/lib/fundraising/setting";
import { clubToday } from "@/lib/settings/club";
import { paymentTracking } from "@/lib/settings/payments";
import { CalendarDate, Card, DataTable, Drawer, EmptyState, LinkButton, PageHeader } from "@/app/components/ui";
import { addFundraiserAction } from "./actions";
import { CreditNotice } from "./credit-notice";
import { FundraiserForm } from "./fundraising-forms";

export const metadata = { title: "Fundraising" };
export const dynamic = "force-dynamic";

/**
 * Fundraising (docs/superpowers/specs/2026-12-22-fundraising-credit-design.md, section 2): each fundraiser with what it
 * raised, what was given and what stays with the club, Add a fundraiser in a Drawer (`?add=fundraiser`), and every
 * family's balance with the way to use it on a payment. There while the club gives credit, or once any was given: Not
 * found otherwise. With the setting Off, balances still show and can be used. Not audited: like the roster it lists
 * every family, and shows no one family's page.
 */
export default async function FundraisingPage() {
  await requireStaffPage("Finance.Credit.ReadWrite");
  if (!(await fundraisingShown())) notFound();
  const [setting, tracking, fundraisers, balances, today] = await Promise.all([creditSetting(), paymentTracking(), listFundraisers(), familyBalances(), clubToday()]);
  const byHand = tracking.kind === "byHand", gives = setting === "equal" && byHand;
  const add = gives ? (
    <Drawer param="add" value="fundraiser" label="Add a fundraiser" variant="filled" description="Next, give every family or student a share.">
      <FundraiserForm id="add-fundraiser" initial={{ name: "", heldOn: today, raised: "" }} today={today} label="Add this fundraiser" save={addFundraiserAction} />
    </Drawer>
  ) : undefined;
  return (
    <main className="wrap single">
      <PageHeader title="Fundraising" lede="What the club raised, and the credit it gives families toward their dues." actions={add} />
      <CreditNotice on={setting !== "off"} byHand={byHand} />
      <Card title="Fundraisers" titleId="fundraisers-h">
        {fundraisers.length === 0 ? <EmptyState title="No fundraisers yet.">{gives ? "Add one, such as Car wash, with the total it raised." : undefined}</EmptyState> : (
          <DataTable caption="Fundraisers, the newest first" captionHidden rows={fundraisers} rowKey={(f) => f.id} columns={[
            { key: "name", header: "Fundraiser", rowHeader: true, cell: (f) => <Link href={`/staff/fundraising/${f.id}`}>{f.name}</Link> },
            { key: "date", header: "Date", sorted: "descending", cell: (f) => <CalendarDate iso={f.heldOn} /> },
            { key: "raised", header: "Raised", numeric: true, cell: (f) => formatMoney(f.raisedCents) },
            { key: "given", header: "Given", numeric: true, cell: (f) => formatMoney(f.givenCents) },
            { key: "club", header: "With the club", numeric: true, cell: (f) => formatMoney(f.raisedCents - f.givenCents) },
          ]} />
        )}
      </Card>
      <Card title="Balances" titleId="balances-h" description="What each family was given and hasn't used. It carries over to the next season."
        actions={byHand && balances.some((b) => b.active) ? <LinkButton variant="outlined" href="/staff/fundraising/use">Use credit on a payment</LinkButton> : undefined}>
        {balances.length === 0 ? <EmptyState title="No family has credit left to use." /> : (
          <DataTable caption="Families' balances, by name" captionHidden rows={balances} rowKey={(b) => String(b.id)} columns={[
            { key: "family", header: "Family", rowHeader: true, cell: (b) => <>{b.name}{!b.active && <span className="when">Inactive</span>}</> },
            { key: "balance", header: "Balance", numeric: true, cell: (b) => formatMoney(b.cents) },
          ]} />
        )}
      </Card>
    </main>
  );
}
