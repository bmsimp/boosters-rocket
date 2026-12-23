import { requirePluginPage } from "@/lib/guards";
import { can } from "@/lib/permissions/effective";
import { apiFailing, formsSummary } from "@/plugins/documenso/settings";
import { Card, KeyValue, LinkButton, LocalTime } from "@/app/components/ui";
import { formsUsing, leftBehind, signingBlockers } from "@/lib/settings/turn-signing";
import { turnOffSigningAction, turnOffSigningAnywayAction } from "../integrations/actions";
import { IntegrationHead, IntegrationHealth } from "../integration-head";
import { healthLines, signingRow } from "../statuses";
import { TurnOffSigning } from "./turn-off";

export const metadata = { title: "Forms settings" };
export const dynamic = "force-dynamic";

/**
 * How the portal reaches the club's own Documenso, where forms are signed (v1 spec §9), an integration's page (the
 * Settings spec): its head with the status, what is set, its Health line, and the change. Admin only: the API token
 * can read every signed form. The saved token and webhook secret are never sent to this page; it shows only whether
 * each is saved. It shows no family's data, so opening it is not audited. The steps are on their own page
 * (setup/page.tsx). Turning Documenso off is the Integrations page's own permission: Admins hold both.
 */
export default async function FormsSettingsPage() {
  const ctx = await requirePluginPage("documenso", "Settings.Forms.ReadWrite");
  const [summary, row, lines] = await Promise.all([formsSummary(), signingRow(), can(ctx.effective, "Admin.Health.Read") ? healthLines() : []]);
  const when = (iso: string | null) => (iso ? <LocalTime iso={iso} /> : "Not yet");
  const failing = apiFailing(summary.status);
  const mayTurnOff = can(ctx.effective, "Settings.Integrations.ReadWrite");
  const [blockers, forms, left] = mayTurnOff ? await Promise.all([signingBlockers("documenso"), formsUsing("documenso"), leftBehind("documenso")]) : [[], 0, { unfinished: 0, copies: 0 }];
  return (
    <main className="wrap single">
      <IntegrationHead of="documenso" title="Documenso" status={row!.status}
        lede={<>Parents sign the club&apos;s forms inside the portal, in a Documenso the club runs itself. This page connects the two. Only Admins can change it, because the API token can read every signed form.</>} />

      <IntegrationHealth here="/staff/settings/forms" line={lines.find((l) => l.key === "forms")} />

      <div className="settings-columns">
      {summary.origin !== null && (
      <Card title="Connection" titleId="forms-conn-h">
        {(
          <KeyValue items={[
            { key: "origin", label: "Documenso", value: <code>{summary.origin}</code> },
            { key: "token", label: "API token", value: summary.tokenReadable ? "Saved" : "Saved, but it can't be opened with this server's encryption key. Enter it again." },
            { key: "answered", label: "Last answered", value: <>{when(summary.status.lastApiOkAt)}{failing ? <> (the latest call failed, <LocalTime iso={summary.status.lastApiFailureAt!} />)</> : null}</> },
            { key: "secret", label: "Webhook secret", value: summary.webhookSecretSaved ? "Saved" : "Not made yet" },
            { key: "webhook", label: "Last webhook", value: when(summary.status.lastWebhookAt) },
          ]} />
        )}
      </Card>
      )}

      <Card title="Configure" titleId="forms-change-h">
        <p>{summary.origin === null ? "Not connected. Configure Documenso only if a form needs its own PDF."
          : row!.status.tone === "done" ? "Connected and working. Configure to change the address or the API token, check the connection again, or make a new webhook secret."
          : !summary.tokenReadable ? "The API token can't be read. Configure to enter it again."
          : failing ? "The last call to Documenso failed. Configure to check the connection again."
          : "Not checked yet. Configure to check the connection."}</p>
        <p className="settings-open"><LinkButton href="/staff/settings/forms/setup" variant="filled">Configure</LinkButton></p>
      </Card>
      </div>

      <Card title="Turn off" titleId="forms-off-h">
        <p>For a club that no longer needs its own PDFs signed in Documenso.</p>
        {mayTurnOff ? <TurnOffSigning blockers={blockers} forms={forms} left={left} act={turnOffSigningAction.bind(null, "documenso")} actAnyway={turnOffSigningAnywayAction.bind(null, "documenso", left)} />
          : <p className="hint">Only an Admin can turn Documenso off.</p>}
      </Card>
    </main>
  );
}
