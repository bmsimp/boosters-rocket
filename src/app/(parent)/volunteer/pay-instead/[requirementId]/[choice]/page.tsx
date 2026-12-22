import Link from "next/link";
import { notFound } from "next/navigation";
import { requireParentPage } from "@/lib/guards";
import { pluginOn } from "@/plugins";
import { findMyBuyout } from "@/plugins/quickbooks/buyouts/my-buyouts";
import { BUYOUT_WORDS, perUnitWords, unitsWords } from "@/plugins/quickbooks/buyouts/rules";
import { formatMoney } from "@/lib/cents";
import { loadMyFamily } from "@/lib/parents/my-family";
import { shapeHolds } from "@/plugins/quickbooks/books/shape";
import { getClubSettings } from "@/lib/settings/club";
import { partInUse } from "@/lib/settings/parts";
import { loadMyWaits } from "@/lib/volunteer/my-waitlist";
import { NotSetUpBox } from "../../../../family-boxes";
import { confirmBuyoutAction, switchBackAction } from "../../actions";
import { ConfirmBuyout, SwitchBack } from "../../pay-instead-forms";
import { leaveWaitlistAction } from "../../../actions";
import { LeaveWaitlist } from "../../../volunteer-forms";
import { Announcer } from "../../../../announce";
import { Card, List, ListRow, PageHeader } from "../../../../../components/ui";

export const metadata = { title: "Pay instead of volunteering" };
export const dynamic = "force-dynamic";

/**
 * Paying instead of volunteering, for one requirement and one of the family's own (the family, or one student), and
 * switching back (v1 spec §11.5). The requirement and the choice in the address are untrusted: findMyBuyout() looks
 * them up within the session's family and the current season, and anything else answers 404. The amount is worked out
 * on the server, and the confirm works it out again.
 */
export default async function PayInsteadPage({ params }: { params: Promise<{ requirementId: string; choice: string }> }) {
  const { requirementId, choice } = await params;
  const ctx = await requireParentPage(`/volunteer/pay-instead/${encodeURIComponent(requirementId)}/${encodeURIComponent(choice)}`);
  // A buy-out is QuickBooks' (stage 5's slice P5): while it is off there is no offer, no invoice and no Payments page to
  // point to, so the page answers 404 before anything else.
  if (!(await pluginOn("quickbooks"))) notFound();
  // While the membership shape can't say whose customers are the family's, nothing can be billed: the page says the
  // family isn't set up, as it did when loadMyFamily() went by the shape (shapeHolds(), the buy-out's and money's rule).
  const [family, club, holds] = await Promise.all([loadMyFamily(ctx), getClubSettings(), shapeHolds()]);
  if (!family || !holds) {
    return <main className="wrap single"><PageHeader title="Pay instead of volunteering" /><NotSetUpBox treasurerEmail={club.treasurerEmail} /></main>;
  }
  const found = await findMyBuyout(ctx, requirementId, choice);
  if (!found) notFound();
  const v = found.view;
  const forWhom = v.key === "family" ? "your family" : v.who;
  const b = v.buyout;
  // A family that pays instead stays in line (the waitlist spec, the owner's answer 2): what it still waits for toward
  // this, for whoever it is asked of, with the way to leave.
  const waits = b && b.state !== "being_voided" && (await partInUse("volunteering")) ? await loadMyWaits(ctx, { requirementId: v.requirementId }) : [];
  const still = v.key === "family" ? waits : waits.filter((w) => w.studentId !== null && w.studentId === String(found.studentId));
  return (
    <main className="wrap single volunteer-page">
      <PageHeader title="Pay instead of volunteering" back={{ href: "/volunteer", label: "Back to Volunteer" }} lede={<>{v.title}, for {forWhom}.</>} />

      <Card title="Where it stands" titleId="where-h">
        <p className="state">{v.standing}</p>
        {v.refusedBefore && <p className="help">The last time, the club&apos;s invoice couldn&apos;t be set up, so nothing was billed. You can try again, or ask the club.</p>}
        {v.endedForCompany && <p className="help">The club moved to new books, so your earlier buy-out for this was ended. If anything is still owed on it, the club will be in touch.</p>}
      </Card>

      {/* The answer to a confirm or a switch-back outlives the section it was pressed in: the page redraws into another. */}
      <Announcer>
      {b ? (
        <Card title="Your buy-out" titleId="buyout-h">
          <p>{unitsWords(v.unit, b.units)} at {formatMoney(b.unitCents)} {perUnitWords(v.unit)}: <b className="num">{formatMoney(b.amountCents)}</b>.</p>
          {b.state === "being_invoiced" && <p>The club is setting up the invoice. It&apos;ll be on your <Link href="/payments">Payments</Link> page soon with a Pay button, and you can still switch back after that.</p>}
          {b.clubLooking && b.state !== "paid" && !b.invoicePaid && <p>The club is looking at this invoice, so it can&apos;t be changed here for now. Questions? Please ask the club.</p>}
          {b.state === "invoiced" && !b.invoicePaid && !b.clubLooking && <p>The invoice is on your <Link href="/payments">Payments</Link> page, with a Pay button. This is done once it&apos;s paid.</p>}
          {(b.state === "paid" || b.invoicePaid) && <p>{BUYOUT_WORDS.paid}. Thank you!</p>}
          {b.state === "being_voided" && <p>The invoice is being cancelled, so you don&apos;t need to pay it, and it will leave your <Link href="/payments">Payments</Link> page. You can sign up for shifts now.</p>}
          {b.state === "stuck" && <p>This is waiting for the club to look at it. There&apos;s nothing you need to do. Questions? Please ask the club.</p>}
          {v.may === "switch_back" && (
            <>
              <h3>Changed your mind?</h3>
              <p>{v.asked ? "Until the invoice is paid, you can switch back to volunteering, and the invoice is cancelled."
                : "The club isn't asking you for this now. Until the invoice is paid, you can switch back, and the invoice is cancelled."}</p>
              <SwitchBack act={switchBackAction.bind(null, v.requirementId, v.key, v.subjectStamp)} />
            </>
          )}
          {b.state === "invoiced" && b.invoicePaid && <p className="help">It&apos;s paid, so it can&apos;t be switched back here. If something isn&apos;t right, the club&apos;s treasurer can sort it out.</p>}
          {still.length > 0 && (
            <List>
              {still.map((w) => (
                <ListRow key={w.id} title={w.who === "You" ? `You're still on the waitlist for ${w.eventName}.` : `${w.who} is still on the waitlist for ${w.eventName}.`} meta={<>{w.dateWords}, {w.timeWords}</>}
                  detail={<LeaveWaitlist label={w.who === "You" ? "Leave the waitlist" : `Take ${w.who} off the waitlist`} about={`${w.eventName}, ${w.timeWords}`} act={leaveWaitlistAction.bind(null, w.id)} />} />
              ))}
            </List>
          )}
        </Card>
      ) : v.quote.ok && v.stamp ? (
        <Card title="What it costs" titleId="cost-h">
          <p>{unitsWords(v.unit, v.quote.units)} still to do, at {formatMoney(v.quote.unitCents)} {perUnitWords(v.unit)}{v.unit === "hours" ? ", rounded up to whole hours" : ""}:</p>
          <p className="buyout-amount num">{formatMoney(v.quote.amountCents)}</p>
          <h3>What happens when you confirm</h3>
          <ul className="buyout-points">
            <li>An invoice from the club for {formatMoney(v.quote.amountCents)} will appear on your Payments page, with a Pay button.</li>
            <li>The amount is fixed now: volunteering later doesn&apos;t lower it.</li>
            <li>You can switch back to volunteering until it&apos;s paid, and the invoice is then cancelled.</li>
          </ul>
          <ConfirmBuyout label={`Confirm: invoice me ${formatMoney(v.quote.amountCents)}`} act={confirmBuyoutAction.bind(null, v.requirementId, v.key, v.subjectStamp, v.stamp)} />
        </Card>
      ) : (
        <Card title="Nothing to pay" titleId="cost-h">
          <p>{!v.asked ? "The club isn't asking you for this now, so there's nothing to pay." : v.quote.ok || v.quote.why === "met" ? "This is done already, so there's nothing to pay. Thank you!" : "Paying instead isn't offered for this right now. If you'd like to, please ask the club."}</p>
        </Card>
      )}
      </Announcer>
    </main>
  );
}
