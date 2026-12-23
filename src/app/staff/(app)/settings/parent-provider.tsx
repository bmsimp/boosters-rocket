import { parentProviderSummaries, pendingOnlyParentSummaries, type ParentProviderKey } from "@/lib/auth/providers";
import { certificateFileName, isCertificateProvider } from "@/lib/auth/certificates";
import { parentReturnAddress } from "@/lib/auth/parent-provider-address";
import { CertificatePanel } from "@/app/components/sign-in-settings/certificate-panel";
import { CopyField } from "@/app/components/sign-in-settings/copy-field";
import { toSummaryView } from "@/app/components/sign-in-settings/labels";
import { PageAnswer } from "@/app/components/page-answer";
import { CalendarDate, Card, KeyValue, LinkButton, LocalTime, Notice, PageHeader, StateWords } from "@/app/components/ui";
import { credentialStanding } from "@/lib/auth/secret-expiry";
import { usingOnly } from "@/lib/parents/account-switch";
import { accountsOn } from "@/lib/parents/accounts-on";
import { getParentSettings } from "@/lib/parents/settings";
import { IntegrationHead } from "./integration-head";
import { parentProviderRow } from "./statuses";
import { ParentProviderForm, RemoveParentProvider, TurnOffParentProvider, TurnOnParentProvider } from "./parent-provider-form";
import {
  discardParentCertificateReplacementAction, removeParentProviderAction, saveParentProviderAction, startParentCertificateReplacementAction, switchParentProviderAction,
} from "./parent-provider-actions";

/**
 * The two pages of each of the club's apps for parents' own accounts, Google and Microsoft (the design of 2026-12-21,
 * section 4; the mock design/mocks/parent-sign-in-settings, approved 2026-12-22): what is set, and the steps. Each
 * page.tsx guards itself first. The first page's card turns the provider on and off for parents (slice 3).
 */
const WORDS = {
  "parent-google": {
    name: "Google", lede: "Parents can use their own Google account instead of a password.",
    before: "Google asks for two pages on the club's own website: a home page and a privacy policy. If the club has no privacy policy, leave Google off.",
  },
  "parent-microsoft": {
    name: "Microsoft", lede: "Parents can use their own Microsoft account instead of a password: Outlook, Hotmail, work or school.",
    before: "You'll need an admin of the club's Microsoft 365 or Entra directory. If the club has neither, leave Microsoft off.",
  },
} as const;
/** What turning it off means, in the confirm: how many use only this, and at Strict what the club does for them. */
const turnOffWords = (only: number, strict: boolean) => only === 0 ? "Parents who use it will sign in another way."
  : only === 1 ? `1 parent uses only this. They'll need to set up a password.${strict ? " Send them a new welcome email." : ""}`
  : `${only} parents use only this. They'll need to set up a password.${strict ? " Send each of them a new welcome email." : ""}`;
const ext = { target: "_blank", rel: "noreferrer" } as const;

export async function ParentProviderView({ of }: { of: ParentProviderKey }) {
  const { name, lede, before } = WORDS[of];
  const provider = of === "parent-google" ? "google" : "microsoft";
  const [saved, row, on, only, { level }] = await Promise.all([parentProviderSummaries(), parentProviderRow(of), accountsOn(), usingOnly(provider), getParentSettings()]);
  const s = saved.find((x) => x.key === of);
  const steps = `/staff/settings/${of}/setup`;
  const secret = of === "parent-google";
  return (
    <main className="wrap single">
      <PageAnswer head={<IntegrationHead of={of} title={`${name} for parents`} lede={lede} status={row.status} />}>
      {!s ? (
        <Card title="Before you start" titleId="pp-before-h">
          <p>{before}</p>
          <p className="settings-open"><LinkButton href={steps} variant="filled">Configure</LinkButton></p>
        </Card>
      ) : (
        <div className="settings-columns">
          <Card title={`Parents signing in with ${name}`} titleId="pp-switch-h">
            {on[provider] ? (
              <>
                <StateWords state="done" words="On" />
                <p>{s.readable ? `Parents see a ${name} button on the sign-in page.` : `Parents don't see a ${name} button until this server can read the app again.`}</p>
                <div className="settings-open"><TurnOffParentProvider name={name} consequence={turnOffWords(only, level === "strict")} act={switchParentProviderAction.bind(null, of, false, only)} /></div>
              </>
            ) : (
              <>
                <StateWords state="waived" words="Off" />
                <p>Parents don&apos;t see a {name} button on the sign-in page.</p>
                {s.readable && <TurnOnParentProvider name={name} act={switchParentProviderAction.bind(null, of, true, null)} />}
              </>
            )}
          </Card>
          <Card title={`The ${name} app`} titleId="pp-app-h">
            {!s.readable
              ? <Notice tone="warning" live="none">{secret ? "This server can't read the saved secret any more. Configure to enter it again." : "This server can't read the certificate's key any more. Configure to replace it."}</Notice>
              : row.expires && <Notice tone="warning" live="none">The {secret ? "client secret" : "certificate"} {row.status.words === "Expired" ? "expired" : "expires"} <CalendarDate iso={row.expires.iso} />. Configure to replace it.</Notice>}
            <KeyValue items={[
              { key: "client", label: secret ? "Client ID" : "Application (client) ID", value: <code>{s.config.clientId}</code> },
              s.config.tenantId ? { key: "tenant", label: "Directory (tenant) ID", value: <code>{s.config.tenantId}</code> } : null,
              secret ? { key: "secret", label: "Client secret", value: <>Saved <LocalTime iso={s.credentialUpdatedAt.toISOString()} />{s.expiresAt && <>, expires <CalendarDate iso={s.expiresAt.toISOString()} /></>}</> } : null,
              s.certificate ? { key: "cert", label: "Certificate", value: <>Expires <CalendarDate iso={s.certificate.notAfter.toISOString()} /></> } : null,
            ]} />
            <p className="settings-open"><LinkButton href={steps} variant="outlined">Configure</LinkButton></p>
          </Card>
        </div>
      )}
      </PageAnswer>
    </main>
  );
}

function GoogleSteps() {
  return (
    <ol className="steps-list">
      <li>Open <a href="https://console.cloud.google.com/auth/branding" {...ext}>Branding in the Google Cloud console</a> with the club&apos;s Google account, and create or pick a project.</li>
      <li>Enter the club&apos;s name and support email. Add the club&apos;s own <b>home page</b> and <b>privacy policy</b> addresses.</li>
      <li>Under <b>Authorized domains</b>, add the club&apos;s website and this portal&apos;s domain, such as example.org for portal.example.org.</li>
      <li>Open <b>Audience</b>. Choose <b>External</b>, then select <b>Publish app</b>, so any parent&apos;s account works.</li>
      <li>Open <b>Clients</b>, select <b>Create client</b> and choose <b>Web application</b>. Under <b>Authorized redirect URIs</b>, add:<CopyField label="Redirect URI" value={parentReturnAddress("parent-google")} /></li>
    </ol>
  );
}

function MicrosoftSteps() {
  return (
    <ol className="steps-list">
      <li>Open <a href="https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade" {...ext}>App registrations in the Microsoft Entra admin center</a> and select <b>New registration</b>.</li>
      <li>Name it for the club. Parents see this name.</li>
      <li>Under <b>Supported account types</b>, choose <b>Any Entra ID Tenant + Personal Microsoft accounts</b>.</li>
      <li>Under <b>Redirect URI</b>, choose <b>Web</b>, enter this, then select <b>Register</b>.<CopyField label="Redirect URI" value={parentReturnAddress("parent-microsoft")} /></li>
    </ol>
  );
}

export async function ParentProviderSetup({ of }: { of: ParentProviderKey }) {
  const { name } = WORDS[of];
  const [saved, on] = await Promise.all([parentProviderSummaries(), accountsOn()]);
  const inUse = on[of === "parent-google" ? "google" : "microsoft"];
  const s = [...saved, ...(await pendingOnlyParentSummaries(saved.map((x) => x.key)))].find((x) => x.key === of);
  const summary = s ? toSummaryView(s) : null;
  const cert = isCertificateProvider(of);
  const standing = s ? credentialStanding(s) : null;
  const runningOut = standing === "expiring" || standing === "expired" ? standing : null;
  // One in use with nothing waiting has no file to upload: the panel says how it stands instead.
  const toUpload = !s?.certificate || !s.readable || s.pendingCertificate !== null;
  return (
    <main className="wrap single">
      <PageAnswer head={<PageHeader back={{ href: `/staff/settings/${of}`, label: `${name} for parents` }} title={`Set up ${name} for parents`}
        lede={`Make the app at ${name}, then enter its values here. Don't reuse the staff app.`} />}>
        <Card title={`1. Make the app at ${name}`} titleId="pp-make-h">{cert ? <MicrosoftSteps /> : <GoogleSteps />}</Card>
        {cert && (
          <Card title="2. Add the portal's certificate" titleId="pp-cert-h">
            {toUpload && <p>In the app, open <b>Certificates &amp; secrets</b>, <b>Certificates</b>, <b>Upload certificate</b>, and choose this file.</p>}
            <CertificatePanel fileName={certificateFileName(of)} summary={summary} runningOut={runningOut} plain
              actions={{ replace: startParentCertificateReplacementAction.bind(null, of), discard: discardParentCertificateReplacementAction.bind(null, of) }} />
          </Card>
        )}
        <Card title={`${cert ? 3 : 2}. Enter its values`} titleId="pp-values-h">
          <ParentProviderForm providerKey={of} summary={summary} on={inUse} action={saveParentProviderAction.bind(null, of)} />
        </Card>
        {saved.some((x) => x.key === of) && (
          <Card title={`Remove the ${name} app`} titleId="pp-remove-h">
            {inUse ? <p>To remove it, turn off {name} for parents first.</p> : <>
              <p>This deletes the saved values.</p>
              <div className="settings-open"><RemoveParentProvider name={name} act={removeParentProviderAction.bind(null, of)} /></div>
            </>}
          </Card>
        )}
      </PageAnswer>
    </main>
  );
}
