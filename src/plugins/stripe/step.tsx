// The Stripe step on Store settings (slot `store.connect`), drawn under "Where is the club's store?" once Stripe is
// chosen: Connect Stripe through Boosters Rocket (Stripe's own sign-in, and back here), or the club's own key in a
// Drawer; once connected, the account, its mode, how payments are heard, the way to the stock, and Disconnect Stripe
// asking first. Stripe's account name is drawn as text. A server component: its client forms are given only what they
// show, and never a key.
import "server-only";
import { Badge, Button, ConfirmDialog, Drawer, KeyValue, LinkButton, Notice } from "@/app/components/ui";
import { connectOwnKeyAction, connectStripeAction, disconnectStripeAction } from "@/app/staff/(app)/store/stripe/actions";
import { stripeView } from "./connection";
import { relayRegistered } from "./relay";
import { OwnKeyForm } from "./connect-forms";

export async function stripeStep({ canChange }: { canChange: boolean }) {
  const [v, registered] = await Promise.all([stripeView(), relayRegistered()]);
  if (v.connected) {
    return (
      <div className="stack">
        <KeyValue items={[
          { key: "account", label: "Account", value: v.accountName ?? v.accountId },
          { key: "mode", label: "Mode", value: v.livemode ? "Live" : <Badge>Test mode</Badge> },
          { key: "way", label: "Connected", value: v.way === "relay" ? "Through Boosters Rocket" : "With the club's own key" },
          { key: "paid", label: "Payments", value: v.webhook ? "Stripe tells the portal at once" : "Checked every 15 minutes" },
        ]} />
        {!v.livemode && <p>Test mode takes no real money. Connect the live account before families pay.</p>}
        <div className="row-actions">
          <LinkButton href="/staff/store/stripe" variant="tonal">Set stock for Stripe products</LinkButton>
          {canChange && (
            <ConfirmDialog label="Disconnect Stripe" consequence="Families can't pay for new orders until Stripe is connected again." act={disconnectStripeAction} />
          )}
        </div>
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
          <p>This portal isn&apos;t registered with Boosters Rocket, so connect with a key from the club&apos;s Stripe account.</p>
          <div className="row-actions">{ownKey}</div>
        </>
      )}
    </div>
  );
}
