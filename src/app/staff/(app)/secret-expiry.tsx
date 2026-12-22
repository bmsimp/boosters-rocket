import { isParentProviderKey, parentProviderSummaries, providerSummaries } from "@/lib/auth/providers";
import { PROVIDER_LABELS } from "@/app/components/sign-in-settings/labels";
import { usesCertificate } from "@/lib/auth/provider-fields";
import { CalendarDate } from "@/app/components/calendar-date";
import { Notice } from "@/app/components/notice";
import { LinkButton } from "@/app/components/ui";
import { expiringSecrets, certificateNextStep } from "./secret-expiry-rule";

/** Shown to people who manage sign-in: secrets and certificates that expire within 30 days, or that can't be read. */
export async function SecretExpiryWarning() {
  const items = expiringSecrets([...(await providerSummaries()), ...(await parentProviderSummaries())]);
  if (items.length === 0) return null;
  const parents = items.filter((i) => isParentProviderKey(i.key));
  // A parents' app has a button of its own, which says what to do: its line only says what is wrong.
  const next = (i: (typeof items)[number]) => (isParentProviderKey(i.key) ? "." : <>{i.pendingCertificate ? ", and " : ". "}{certificateNextStep(i)}</>);
  return (
    <Notice tone="warning" title="Sign-in needs attention" titleId="exp-h">
      <ul className="notice-list">{items.map((i) => (
        <li key={i.key}>{PROVIDER_LABELS[i.key]}: {usesCertificate(i.key)
          ? (i.unreadable
            ? <>the certificate&apos;s key can&apos;t be read with this server&apos;s encryption key{next(i)}</>
            : <>the certificate expires <CalendarDate iso={i.expiresAt!.toISOString()} />{next(i)}</>)
          : (i.unreadable
            ? "the saved secret can't be read with this server's encryption key. Enter it again."
            : <>the client secret expires <CalendarDate iso={i.expiresAt!.toISOString()} />. Create a new one and save it.</>)}</li>
      ))}</ul>
      <p className="box-foot">
        {parents.length < items.length && <LinkButton plain variant="outlined" href="/staff/settings/sign-in">Open sign-in settings</LinkButton>}
        {parents.map((i) => <LinkButton key={i.key} plain variant="outlined" href={`/staff/settings/${i.key}/setup#${usesCertificate(i.key) ? "pp-cert-h" : "pp-values-h"}`}>{usesCertificate(i.key) ? "Replace the Microsoft certificate" : "Enter a new Google secret"}</LinkButton>)}
      </p>
    </Notice>
  );
}
