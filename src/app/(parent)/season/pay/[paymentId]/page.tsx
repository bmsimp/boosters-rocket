import { notFound } from "next/navigation";
import { formatMoney } from "@/lib/cents";
import { myDuesPayment } from "@/lib/dues/my-dues";
import { FEE_WORDS, lineWords, type DuesPaymentState } from "@/lib/dues/rules";
import { duesTakenOn } from "@/lib/dues/service";
import { requireParentPage } from "@/lib/guards";
import { paymentTracking } from "@/lib/settings/payments";
import { installedPlugin } from "@/plugins/index";
import { Card, LinkButton, List, ListRow, ListTotal, PageHeader } from "../../../../components/ui";
import { PaymentButtons } from "./payment-buttons";
import { StateNotice } from "./state-notice";

export const metadata = { title: "Your payment" };
export const dynamic = "force-dynamic";

const TITLES: Record<DuesPaymentState, string> = { open: "Checking", clearing: "On its way", paid: "Paid", refunded: "Refunded", closed: "Not finished" };

/**
 * One of the family's dues payments, where the service's page brings a parent back
 * (docs/superpowers/specs/2026-12-21-online-dues-payment-design.md, section 2). The id in the address is looked for only
 * among the session family's own payments (myDuesPayment()): any other is Not found, the same answer whether it exists
 * or not. It stays readable while no service takes dues and while books are on, so one already started is seen to its
 * end; with payments not tracked at all they show nowhere. Coming back proves nothing: only what the service says does.
 */
export default async function DuesPaymentPage({ params }: { params: Promise<{ paymentId: string }> }) {
  const { paymentId } = await params;
  const ctx = await requireParentPage(`/season/pay/${paymentId}`);
  const payment = (await paymentTracking()).kind === "none" ? null : await myDuesPayment(ctx.familyId, paymentId);
  if (!payment) notFound();
  const service = installedPlugin(payment.plugin)?.name ?? "the payment service";
  const again = payment.state === "closed" && (await duesTakenOn()) !== null;
  const what = payment.state === "open" || payment.state === "clearing" ? "What it's for" : "What it was for";
  return (
    <main className="wrap single">
      <PageHeader back={{ href: "/season", label: "Back to Season" }} title="Your payment" />
      <StateNotice state={payment.state} tone={payment.state === "paid" ? "done" : "info"} title={TITLES[payment.state]}>
        {payment.state === "paid" && <>Thank you. Your payment of {formatMoney(payment.totalCents)} is in.</>}
        {payment.state === "open" && <>We&apos;re checking with {service}.</>}
        {payment.state === "clearing" && <>Your bank payment is on its way. This can take a few days.</>}
        {payment.state === "closed" && <>This payment wasn&apos;t finished, so nothing was charged.</>}
        {payment.state === "refunded" && <>The club refunded this payment.</>}
        {again && <div className="box-foot"><LinkButton href="/season/pay">Pay your dues</LinkButton></div>}
      </StateNotice>
      {payment.state === "open" && <PaymentButtons paymentId={payment.id} payUrl={payment.payUrl} service={service} />}
      <Card title={what} titleId="for-h">
        <List label={what}>
          {payment.lines.map((l) => (
            <ListRow key={l.id} title={lineWords(l.title, l.forName)} amount={formatMoney(l.cents)}
              meta={payment.state === "paid" && l.leftCents !== null ? `${formatMoney(l.leftCents)} is left` : undefined} />
          ))}
          {payment.feeCents > 0 && <ListRow title={FEE_WORDS} amount={formatMoney(payment.feeCents)} />}
        </List>
        <ListTotal label="Total" amount={formatMoney(payment.totalCents)} />
      </Card>
    </main>
  );
}
