// The Stripe step on Store settings (slot `store.connect`), drawn under "Where is the club's store?" once Stripe is
// chosen: Connect Stripe through Boosters Rocket (Stripe's own sign-in, and back here), or the club's own key in a
// Drawer; once connected, the account and its mode, the way to the stock, and Disconnect Stripe asking first. Just
// after connecting (either way) it says so, taking the focus. Stripe's account name is drawn as text. A server
// component: its client forms are given only what they show, and never a key.
import "server-only";
import { Button, ConfirmDialog, Drawer, KeyValue, LinkButton, Notice, StatusBadge } from "@/app/components/ui";
import { connectOwnKeyAction, connectStripeAction, disconnectStripeAction } from "@/app/staff/(app)/store/stripe/actions";
import { stripeView } from "./connection";
import { relayRegistered } from "./relay";
import { JustConnected, OwnKeyForm } from "./connect-forms";

/** What Disconnect Stripe does, by its button and in its dialog. */
const DISCONNECT_CONSEQUENCE = "Families can't pay for new orders until Stripe is connected again.";

export async function stripeStep({ canChange }: { canChange: boolean }) {
  const [v, registered] = await Promise.all([stripeView(), relayRegistered()]);
  if (v.connected) {
    return (
      <div className="stack">
        {v.justConnected && (
          <JustConnected message={`Stripe is connected${v.accountName ? ` to ${v.accountName}` : ""}. Its products are in Store items, hidden until you show them.`} />
        )}
        <KeyValue items={[
          { key: "account", label: "Account", value: v.accountName ?? v.accountId },
          { key: "mode", label: "Mode", value: v.livemode ? "Live" : <StatusBadge tone="due">Test mode</StatusBadge> },
          { key: "way", label: "Connected", value: v.way === "relay" ? "Through Boosters Rocket" : "With the club's own key" },
        ]} />
        {!v.livemode && <p>Test mode takes no real money. Connect the live account before families pay.</p>}
        {!v.webhook && <p>Stripe can&apos;t reach this portal&apos;s address, so a payment shows here within 15 minutes.</p>}
        <div className="row-actions">
          <LinkButton href="/staff/store/stripe" variant="tonal">Set stock for Stripe products</LinkButton>
        </div>
        {canChange && (
          <>
            <p>{DISCONNECT_CONSEQUENCE}</p>
            <ConfirmDialog label="Disconnect Stripe" busyLabel="Disconnecting…" consequence={DISCONNECT_CONSEQUENCE} act={disconnectStripeAction} />
          </>
        )}
      </div>
    );
  }
  if (!canChange) return <p>Stripe isn&apos;t connected yet. An Admin connects it here.</p>;
  const ownKey = (
    <Drawer param="stripe" value="own-key" label="Use the club's own Stripe key" variant={registered ? "outlined" : "filled"}
      description="The portal keeps the key sealed and uses it only to read products and open payment pages.">
      <OwnKeyForm save={connectOwnKeyAction} />
    </Drawer>
  );
  return (
    <div className="stack">
      {v.refusal && <Notice tone="warning" live="none">{v.refusal}</Notice>}
      <p>Families pay on Stripe&apos;s own page, and the money goes to the club&apos;s Stripe account.</p>
      {registered ? (
        <>
          <p>You sign in to Stripe, then come back here.</p>
          {/* The connect's form holds its button alone: the Drawer's own form is beside it, never inside it. */}
          <div className="row-actions"><form action={connectStripeAction}><Button type="submit" size="lg">Connect Stripe</Button></form>{ownKey}</div>
        </>
      ) : (
        <>
          <p>Connect with a key from the club&apos;s Stripe account, or register this portal with Boosters Rocket to sign in to Stripe instead.</p>
          <div className="row-actions">{ownKey}<LinkButton variant="outlined" href="/staff/settings/connect">Register this portal</LinkButton></div>
        </>
      )}
    </div>
  );
}
