import { requireStaffPage } from "@/lib/guards";
import { Card, List, ListRow, LinkButton } from "@/app/components/ui";
import { getClubSettings } from "@/lib/settings/club";
import { addressFitsRelay, portalAddress, registrationHolds, registrationMailto, registrationView, servicesToConnect, type RegistrationHold } from "@/lib/connect/registration";
import { IntegrationHead } from "../integration-head";
import { connectRow } from "../statuses";
import { CONNECT_REGISTRATION_WORDS, RelayRegistration } from "./registration-form";
import { checkConnectAction, makeConnectKeyAction, saveConnectPortalIdAction } from "./actions";

export const metadata = { title: "Boosters Rocket Connect" };
export const dynamic = "force-dynamic";

/** What a service connected, or being connected, through the relay holds, in one line. */
function heldWords(h: RegistrationHold): string {
  return h.held === "connected" ? "Connected through Boosters Rocket with this key."
    : `Connecting through Boosters Rocket now, for ${h.held.connectingMinutes} more ${h.held.connectingMinutes === 1 ? "minute" : "minutes"} at most.`;
}

/**
 * Settings, Boosters Rocket Connect: an integration's page, a row of Integrations, and the core's (it moved here from
 * QuickBooks' setup, which still draws the same form in its step 1). The portal's one registration with the relay,
 * whatever it connects through it: its stage, with Make this portal's key, the email to write, the portal id, the check,
 * and Replace this portal's key. While a service holds tokens issued through the relay, or a connect through it is in
 * progress, the key and the id stay as they are, and the page names each service with the way to its own settings,
 * where it is disconnected (QuickBooks' with its acknowledgement). Admin only (Settings.Integrations.ReadWrite). It is
 * given the public halves alone, never the private key, and shows no family's data, so opening it is not audited.
 */
export default async function ConnectSettingsPage() {
  await requireStaffPage("Settings.Integrations.ReadWrite");
  const [registration, holds, club, row] = await Promise.all([registrationView(), registrationHolds(), getClubSettings(), connectRow()]);
  const [address, next] = [portalAddress(), registration.stage === "ready" ? await servicesToConnect(holds) : []];
  return (
    <main className="wrap single">
      <IntegrationHead of="connect" title="Boosters Rocket Connect" status={row.status}
        lede="Register this portal once, and QuickBooks, Square and Stripe can connect through Boosters Rocket's shared apps. The club needs no app of its own." />
      {holds.length > 0 && (
        // Why the key and the id can't change is said once, in the registration below; this names who holds them.
        <Card title="Using this registration" titleId="connect-held-h">
          <List label="Using this registration">
            {holds.map((h) => (
              <ListRow key={h.name} data-held={h.name} title={h.name} meta={h.disconnectNote && h.held === "connected" ? [heldWords(h), h.disconnectNote] : heldWords(h)}
                action={<LinkButton variant="outlined" size="sm" href={h.settings.href}>{`Open ${h.settings.label}`}</LinkButton>} />
            ))}
          </List>
        </Card>
      )}
      <Card title="This portal's registration" titleId="connect-reg-h">
        <RelayRegistration stage={registration.stage} address={address} addressFits={addressFitsRelay(address)} publicKey={registration.publicKey}
          portalId={registration.portalId} mailto={registration.publicKey ? registrationMailto({ clubName: club.name, address, publicKey: registration.publicKey }) : null}
          mayChange={holds.length === 0} heldBy={holds.map((h) => h.name)} words={CONNECT_REGISTRATION_WORDS} next={next}
          makeKey={makeConnectKeyAction} saveId={saveConnectPortalIdAction} check={checkConnectAction} />
      </Card>
    </main>
  );
}
