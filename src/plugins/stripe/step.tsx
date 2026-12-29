// The Stripe step (slot `store.connect`), drawn on Store settings under "Where is the club's store?" once Stripe is
// chosen, and on Integrations under "Can families pay online?" once dues are paid there. Its words are for what the club
// uses Stripe for: the store, dues, or both. It holds the club's own key in a Drawer, the only way since issue #236; once
// connected, the account and its mode, the store's own (the way to the stock, and sales tax as Stripe says it stands just
// now: dues are never taxed, so with dues alone Stripe isn't asked), and Disconnect Stripe asking first. Just after
// connecting it says so, taking the focus. Stripe's account name is drawn as text. A server component: its client forms are given only what they show, and never a key.
import "server-only";
import { ConfirmDialog, Drawer, KeyValue, LinkButton, StatusBadge } from "@/app/components/ui";
import { PageAnswer } from "@/app/components/page-answer";
import { duesUnderWay, underWayWords } from "@/lib/dues/under-way";
import { connectOwnKeyAction, disconnectStripeAction, turnOffStripeTaxAction, turnOnStripeTaxAction } from "@/app/staff/(app)/store/stripe/actions";
import { stripeView } from "./connection";
import { JustConnected, OwnKeyForm, SalesTax, TaxWords } from "./connect-forms";
import { stripeKey } from "./keys";
import { taxPlaces, taxSettings } from "./tax-setup";
import { taxCard, TURN_ON_CONSEQUENCE, type TaxCard } from "./tax-words";
import { stripeUse } from "./use";

/** What families can no longer do once Stripe is disconnected: by its button, where nothing is disconnected yet, and in its dialog. */
const lost = (use: { store: boolean; dues: boolean }) => (!use.dues ? "pay for new orders" : use.store ? "pay for new orders or pay their dues online" : "pay their dues online");

/** How long the page waits for Stripe to say how its tax setup stands. */
const TAX_WAIT_MS = 5000;

/** Sales tax's words and buttons, asked of Stripe each time the card is drawn. A key that can't be opened can't read it. */
async function salesTaxCard(on: boolean, livemode: boolean): Promise<TaxCard> {
  let key: string;
  try { key = (await stripeKey()).key; } catch { return taxCard(on, "denied", "denied", livemode); }
  const [settings, places] = await Promise.all([taxSettings(key, TAX_WAIT_MS), taxPlaces(key, TAX_WAIT_MS)]);
  return taxCard(on, settings, places, livemode);
}

export async function stripeStep({ canChange }: { canChange: boolean }) {
  const [v, use] = await Promise.all([stripeView(), stripeUse()]);
  if (v.connected) {
    const [underWay, tax] = await Promise.all([duesUnderWay("stripe"), use.store ? salesTaxCard(v.salesTax, v.livemode === true) : null]);
    const dues = underWayWords(underWay, "Stripe", "You can disconnect");
    return (
      <div className="stack">
        {v.justConnected && (
          <JustConnected message={`Stripe is connected${v.accountName ? ` to ${v.accountName}` : ""}.${use.store ? " Its products are in Store items, hidden until you show them." : ""}${use.dues && v.livemode ? " Families can pay their dues now." : ""}`} />
        )}
        <KeyValue items={[
          { key: "account", label: "Account", value: v.accountName ?? v.accountId },
          { key: "mode", label: "Mode", value: v.livemode ? "Live" : <StatusBadge tone="due">Test mode</StatusBadge> },
        ]} />
        {!v.livemode && <p>Test mode takes no real money. Connect the live account before families pay.</p>}
        {!v.webhook && <p>Stripe can&apos;t reach this portal&apos;s address, so a payment shows here within 15 minutes.</p>}
        {use.store && (
          <div className="row-actions">
            <LinkButton href="/staff/store/stripe" variant="tonal">Set stock for Stripe products</LinkButton>
          </div>
        )}
        {tax && (
          <div className="stack">
            {canChange ? (
              <PageAnswer head={<h3>Sales tax</h3>}>
                <SalesTax {...tax} consequence={TURN_ON_CONSEQUENCE} turnOn={turnOnStripeTaxAction} turnOff={turnOffStripeTaxAction} />
              </PageAnswer>
            ) : <><h3>Sales tax</h3><TaxWords words={tax.words} warn={tax.warn} />{tax.note && <p>{tax.note}</p>}</>}
          </div>
        )}
        {canChange && (
          <div className="stack">
            <h3>Disconnect Stripe</h3>
            {dues ? <p className="hint">{dues}</p> : (
              <>
                <p>If you disconnect Stripe, families can&apos;t {lost(use)} until it&apos;s connected again.</p>
                <ConfirmDialog label="Disconnect Stripe" busyLabel="Disconnecting…" consequence={`Families can't ${lost(use)} until Stripe is connected again.`} act={disconnectStripeAction} />
              </>
            )}
          </div>
        )}
      </div>
    );
  }
  if (!canChange) return <p>Stripe isn&apos;t connected yet. An Admin connects it here.</p>;
  return (
    <div className="stack">
      <p>Families pay on Stripe&apos;s own page, and the money goes to the club&apos;s Stripe account.</p>
      <p>Connect with a secret key from the club&apos;s Stripe account. Stripe shows a live key only once, so copy it here as soon as you make it.</p>
      <div className="row-actions">
        <Drawer param="stripe" value="own-key" label="Use the club's own Stripe key" variant="filled"
          description={`The portal keeps the key sealed and uses it only to ${use.store ? "read products and the club's tax setup, and to open payment pages" : "open payment pages and check payments"}.`}>
          <OwnKeyForm codes={use.store} save={connectOwnKeyAction} />
        </Drawer>
      </div>
    </div>
  );
}
