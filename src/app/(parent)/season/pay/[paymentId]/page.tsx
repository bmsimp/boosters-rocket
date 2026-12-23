import { notFound } from "next/navigation";
import { formatMoney } from "@/lib/cents";
import { myDuesPayment } from "@/lib/dues/my-dues";
import { lineWords } from "@/lib/dues/rules";
import { duesTakenOn } from "@/lib/dues/service";
import { requireParentPage } from "@/lib/guards";
import { paymentTracking } from "@/lib/settings/payments";
import { installedPlugin } from "@/plugins/index";
import { Card, LinkButton, List, ListRow, Notice, PageHeader } from "../../../../components/ui";
import { PaymentButtons } from "./payment-buttons";

export const metadata = { title: "Your payment" };
export const dynamic = "force-dynamic";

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
      {payment.state === "paid" && <Notice tone="done" live="none" title="Paid" titleId="state-h">Thank you. Your payment of {formatMoney(payment.totalCents)} is in.</Notice>}
      {payment.state === "open" && (
        <>
          <Notice tone="info" live="none" title="Checking" titleId="state-h">We&apos;re checking with {service}.</Notice>
          <PaymentButtons paymentId={payment.id} payUrl={payment.payUrl} service={service} />
        </>
      )}
      {payment.state === "clearing" && <Notice tone="info" live="none">Your bank payment is on its way. This can take a few days.</Notice>}
      {payment.state === "closed" && (
        <Notice tone="info" live="none">
          This payment wasn&apos;t finished, so nothing was charged.
          {again && <div className="box-foot"><LinkButton href="/season/pay">Pay your dues</LinkButton></div>}
        </Notice>
      )}
      {payment.state === "refunded" && <Notice tone="info" live="none">The club refunded this payment.</Notice>}
      <Card title={what} titleId="for-h">
        <List label={what}>
          {payment.lines.map((l) => (
            <ListRow key={l.id} title={lineWords(l.title, l.forName)} amount={formatMoney(l.cents)}
              meta={payment.state === "paid" && l.leftCents !== null ? `${formatMoney(l.leftCents)} is left` : undefined} />
          ))}
        </List>
      </Card>
    </main>
  );
}
