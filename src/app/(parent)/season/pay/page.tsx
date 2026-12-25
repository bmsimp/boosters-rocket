import { notFound } from "next/navigation";
import { formatMoney } from "@/lib/cents";
import { duesOwed, duesStamp } from "@/lib/dues/my-dues";
import { lineWords } from "@/lib/dues/rules";
import { duesTakenOn } from "@/lib/dues/service";
import { storedDuesFee } from "@/lib/dues/stored";
import { requireParentPage } from "@/lib/guards";
import { getClubSettings } from "@/lib/settings/club";
import { Card, EmptyState, LinkButton, List, ListRow, PageHeader } from "../../../components/ui";
import { NotSetUpBox } from "../../family-boxes";
import { PayForm } from "./pay-form";

export const metadata = { title: "Pay your dues" };
export const dynamic = "force-dynamic";

/**
 * Everything the signed-in family still owes this season, to pay at once, in full or in part, on the payment service's
 * own page (docs/superpowers/specs/2026-12-21-online-dues-payment-design.md, section 2). Reached from Home and Season;
 * it has no tab. Not found unless payments are tracked by hand and a service takes them (duesTakenOn()). The lines are
 * the session family's own (duesOwed()); one with a payment under way has the way to it in place of its tick. One an earlier
 * family of the student has under way can't be ticked either, and the words say nothing of why.
 */
export default async function PayDuesPage() {
  const ctx = await requireParentPage("/season/pay");
  const service = await duesTakenOn();
  if (!service) notFound();
  const [owed, club, feeCents] = await Promise.all([duesOwed(ctx.familyId), getClubSettings(), storedDuesFee()]);
  const started = (owed ?? []).filter((l) => l.startedId !== null);
  const held = (owed ?? []).filter((l) => l.held);
  const open = (owed ?? []).filter((l) => l.startedId === null && !l.held);
  return (
    <main className="wrap single">
      <PageHeader back={{ href: "/season", label: "Back to Season" }} title="Pay your dues" />
      {!owed ? <NotSetUpBox treasurerEmail={club.treasurerEmail} />
        : owed.length === 0 ? <Card><EmptyState title="You're all paid up. Thank you!" /></Card>
        : (
          <>
            {started.length > 0 && (
              <Card title="Payment started" titleId="started-h">
                <List label="Payment started">
                  {started.map((l) => (
                    <ListRow key={l.key} status={{ tone: "info", words: "Payment started" }} title={lineWords(l.title, l.forName)} meta={`${formatMoney(l.leftCents)} left`}
                      action={<LinkButton size="sm" variant="tonal" href={`/season/pay/${l.startedId}`}>See payment<span className="visually-hidden">: {lineWords(l.title, l.forName)}</span></LinkButton>} />
                  ))}
                </List>
              </Card>
            )}
            {open.length > 0 ? (
              <PayForm service={service.name} feeCents={feeCents} stamp={duesStamp(service.key, owed, feeCents)}
                lines={open.map((l) => ({ key: l.key, title: l.title, forName: l.forName, required: l.required, leftCents: l.leftCents }))} />
            ) : null}
            {held.length > 0 && (
              <Card>
                <List label="Not online right now">
                  {held.map((l) => (
                    <ListRow key={l.key} title={lineWords(l.title, l.forName)} meta={`${formatMoney(l.leftCents)} left`}
                      detail={<p className="hint">We can&apos;t take this one online right now. Try again in a few days, or ask the club.</p>} />
                  ))}
                </List>
              </Card>
            )}
          </>
        )}
    </main>
  );
}
