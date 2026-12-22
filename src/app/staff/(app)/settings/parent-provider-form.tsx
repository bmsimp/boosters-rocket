"use client";
import { useActionState } from "react";
import { ACTION_FAILED, safely } from "@/app/components/action-error";
import { ActionOutcome, Button, CalendarDate, ConfirmDialog, LocalTime, Notice, TextInput, type Confirmed } from "@/app/components/ui";
import { usePageAnswer } from "@/app/components/page-answer";
import type { SummaryView } from "@/app/components/sign-in-settings/labels";
import type { ParentProviderKey, SaveOutcome } from "@/lib/auth/provider-fields";

type Typed = { clientId: string; tenantId: string; secretExpiresAt: string };
type State = { outcome: SaveOutcome; typed: Typed } | null;
const typedIn = (f: FormData): Typed => {
  const at = (n: string) => { const v = f.get(n); return typeof v === "string" ? v : ""; };
  return { clientId: at("clientId"), tenantId: at("tenantId"), secretExpiresAt: at("secretExpiresAt") };
};

/** The app's values, checked with Google or Microsoft before they are saved. What was typed stays after a refusal, but for the secret. */
export function ParentProviderForm({ providerKey, summary, action }: {
  providerKey: ParentProviderKey; summary: SummaryView | null; action: (form: FormData) => Promise<SaveOutcome>;
}) {
  const google = providerKey === "parent-google";
  const [state, run, pending] = useActionState(
    async (_: State, f: FormData): Promise<State> => ({ outcome: await safely(() => action(f), { ok: false as const, errors: [ACTION_FAILED] }), typed: typedIn(f) }), null);
  const refused = state && !state.outcome.ok ? state.typed : null;
  const keepSecret = Boolean(summary?.readable);
  const switching = Boolean(summary?.pendingCertificate && summary.certificate);
  return (
    <form action={run} className="stack">
      <TextInput id={`${providerKey}-client`} name="clientId" label={google ? "Client ID" : "Application (client) ID"} hint={google ? undefined : "On the app's Overview page."}
        defaultValue={refused?.clientId ?? summary?.config.clientId ?? ""} required autoComplete="off" spellCheck={false} />
      {!google && <TextInput id={`${providerKey}-tenant`} name="tenantId" label="Directory (tenant) ID" hint="On the same page."
        defaultValue={refused?.tenantId ?? summary?.config.tenantId ?? ""} required autoComplete="off" spellCheck={false} />}
      {google && <>
        <TextInput id={`${providerKey}-secret`} name="secret" type="password" autoComplete="new-password" required={!keepSecret}
          label={keepSecret ? "Client secret (leave blank to keep the saved one)" : "Client secret"}
          hint={!summary ? "Google shows it once, when the client is made."
            : summary.readable ? <>Secret saved <LocalTime iso={summary.credentialUpdatedAt} />{summary.expiresAt && <>, expires <CalendarDate iso={summary.expiresAt} /></>}.</>
            : "The saved secret can't be read with this server's encryption key. Enter it again."} />
        <TextInput id={`${providerKey}-expiry`} name="secretExpiresAt" type="date" label="Secret expiry date (optional)" defaultValue={refused?.secretExpiresAt ?? ""} />
      </>}
      {state && !state.outcome.ok && <ActionOutcome state={state.outcome} />}
      {state?.outcome.ok && <Notice tone="done">Checked and saved.{state.outcome.replaced && " You can now remove the old certificate from the app in Entra."}</Notice>}
      <div><Button type="submit" busy={pending}>{pending ? `Checking with ${google ? "Google" : "Microsoft"}…` : switching ? "Check and switch" : "Check and save"}</Button></div>
    </form>
  );
}

/** Removing the app: its card goes with it, so the answer is said under the page's head. */
export function RemoveParentProvider({ name, act }: { name: "Google" | "Microsoft"; act: () => Promise<Confirmed> }) {
  const say = usePageAnswer();
  return (
    <ConfirmDialog label={`Remove the ${name} app`} cancelLabel="Keep it" busyLabel="Removing…" answerHere={!say}
      consequence={`Someone will have to set it up again before parents can use ${name}.`}
      act={async () => { const r = await act(); if (r.ok) say?.(r); return r; }} />
  );
}
