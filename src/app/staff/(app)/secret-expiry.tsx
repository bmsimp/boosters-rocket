import { isParentProviderKey, parentProviderSummaries, providerSummaries } from "@/lib/auth/providers";
import { PROVIDER_LABELS } from "@/app/components/sign-in-settings/labels";
import { usesCertificate } from "@/lib/auth/provider-fields";
import { CalendarDate } from "@/app/components/calendar-date";
import { Notice } from "@/app/components/notice";
import { LinkButton } from "@/app/components/ui";
import { expiringSecrets, expiryWords } from "@/lib/auth/secret-expiry";
import { getStoredMailConfig } from "@/lib/mail/settings";

/** Shown to people who manage sign-in: secrets and certificates that expire within 30 days, or that can't be read. */
export async function SecretExpiryWarning() {
  const items = expiringSecrets([...(await providerSummaries()), ...(await parentProviderSummaries())]);
  if (items.length === 0) return null;
  const parents = items.filter((i) => isParentProviderKey(i.key));
  const mailStops = (await getStoredMailConfig())?.method === "graph";
  return (
    <Notice tone="warning" title="Sign-in needs attention" titleId="exp-h">
      <ul className="notice-list">{items.map((i) => {
        const w = expiryWords(i, { mailStops });
        return <li key={i.key}>{PROVIDER_LABELS[i.key]}: {w.before}{w.date && <CalendarDate iso={w.date.toISOString()} />}{w.after}</li>;
      })}</ul>
      <p className="box-foot">
        {parents.length < items.length && <LinkButton plain variant="outlined" href="/staff/settings/sign-in">Open sign-in settings</LinkButton>}
        {parents.map((i) => <LinkButton key={i.key} plain variant="outlined" href={`/staff/settings/${i.key}/setup#${usesCertificate(i.key) ? "pp-cert-h" : "pp-values-h"}`}>{usesCertificate(i.key) ? "Replace the Microsoft certificate" : "Enter a new Google secret"}</LinkButton>)}
      </p>
    </Notice>
  );
}
