"use client";
import { ActionOutcome, Notice } from "@/app/components/notice";
import { useActionState, useState, type MouseEvent } from "react";
import { useRouter } from "next/navigation";
import { ACTION_FAILED, safely } from "@/app/components/action-error";
import { CalendarDate } from "@/app/components/calendar-date";
import { StateWords } from "@/app/components/state-words";
import type { SaveOutcome } from "@/lib/auth/provider-fields";
import type { SummaryView } from "./labels";
import { Drawer } from "@/app/components/ui/sheet";

export type CertificateActions = { replace: () => Promise<SaveOutcome>; discard: () => Promise<SaveOutcome> };

/** A one-button form for a certificate action (a POST server action), with its own error line. */
function ActionButton({ label, busy, action, confirmText }: { label: string; busy: string; action: () => Promise<SaveOutcome>; confirmText?: string }) {
  const [state, run, pending] = useActionState(async () => safely(action, { ok: false as const, errors: [ACTION_FAILED] }), null);
  return (
    <form action={run} onSubmit={confirmText ? (e) => { if (!confirm(confirmText)) e.preventDefault(); } : undefined}>
      {state && !state.ok && <ActionOutcome state={state} />}
      <button className="btn btn-outlined" disabled={pending}>{pending ? busy : label}</button>
    </form>
  );
}

/**
 * Download certificate. The server makes the certificate on the first download, so the page is read again once the
 * download has finished, not after a guess at how long it takes: the file is fetched here, handed to the browser to
 * save, and only then is the page refreshed to show its thumbprint. Without script the link downloads as a link does.
 */
function DownloadLink({ fileName }: { fileName: string }) {
  const router = useRouter();
  const [failed, setFailed] = useState(false);
  const href = `/setup/certificates/${fileName}`;
  const download = async (e: MouseEvent<HTMLAnchorElement>) => {
    e.preventDefault();
    setFailed(false);
    try {
      const res = await fetch(href, { cache: "no-store", credentials: "same-origin" });
      if (!res.ok) throw new Error(String(res.status));
      const url = URL.createObjectURL(await res.blob());
      const a = Object.assign(document.createElement("a"), { href: url, download: fileName });
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch { setFailed(true); }
    router.refresh();
  };
  return (
    <>
      <p><a className="btn btn-outlined" href={href} download onClick={download}>Download certificate (.cer)</a></p>
      {failed && <Notice tone="problem">The certificate didn&apos;t download. Reload the page and try again.</Notice>}
    </>
  );
}

/**
 * The certificate Microsoft needs on the app registration: download it, then upload it in Entra (or let the script add it).
 * Once one is in use and nothing waits to replace it, the panel says it is done, and Download and Replace are tucked
 * under Manage certificate: there is nothing left to do by hand. **Replace certificate** makes a new pending certificate
 * (the download then serves it); **Discard replacement** drops it.
 *
 * The parents' app's page says more itself: `runningOut` puts the date and Replace in the open once the one in use is
 * near or past its end, and `plain` leaves out where the certificate is made.
 */
export function CertificatePanel({ fileName, summary, actions, runningOut = null, plain = false }: {
  fileName: string; summary: SummaryView | null; actions?: CertificateActions; runningOut?: "expiring" | "expired" | null; plain?: boolean;
}) {
  const active = summary?.certificate ?? null;
  const pending = summary?.pendingCertificate ?? null;
  const pendingReadable = Boolean(summary?.pendingReadable);
  const activeReadable = Boolean(active && summary?.readable);
  const shown = pending ?? active;
  // Replace when there's a certificate but no pending one this server can use: the routine replacement, and recovery
  // when a key can't be decrypted (for example after SETTINGS_ENCRYPTION_KEY changed and setup was reopened).
  const canReplace = Boolean(actions && shown && !pendingReadable);
  const canDiscard = Boolean(actions && pending && active);
  const replace = canReplace && <ActionButton label="Replace certificate" busy="Making a new certificate…" action={actions!.replace} />;
  if (active && activeReadable && !pending && runningOut) {
    return (
      <div className="stack cert-panel">
        <Notice tone="warning" live="none">The certificate {runningOut === "expired" ? "expired" : "expires"} <CalendarDate iso={active.notAfter} />. Replace it here, then add the new one to the app.</Notice>
        {replace}
      </div>
    );
  }
  if (active && activeReadable && !pending) {
    return (
      <div className="stack cert-panel">
        <p className="cert-done"><StateWords state="done" words="Done: Microsoft accepted this certificate" /></p>
        <p className="hint">Thumbprint <code>{active.thumbprintSha1}</code>, expires <CalendarDate iso={active.notAfter} />. Nothing more to do until it nears its expiry.</p>
        <Drawer param="certificate" label="Manage the certificate" description="Download it again to add it to another app registration by hand, or replace it before it expires: the one in use keeps working until the new one checks out.">
          <DownloadLink fileName={fileName} />
          {replace}
        </Drawer>
      </div>
    );
  }
  return (
    <div className="stack cert-panel">
      {active && <p className="hint">In use: thumbprint <code>{active.thumbprintSha1}</code>, expires <CalendarDate iso={active.notAfter} />.
        {!activeReadable && " This server can't read its key with the current encryption key, so it can't be used to sign in. Replace it."}</p>}
      {pending && (pendingReadable
        ? <p className="hint">{active ? "Replacement" : "Certificate"} ready to add to the app: Thumbprint <code>{pending.thumbprintSha1}</code>, expires <CalendarDate iso={pending.notAfter} />. {active ? "The one in use keeps working until the new one checks out." : ""}</p>
        : <p className="hint">The {active ? "replacement " : ""}certificate waiting to be added (thumbprint <code>{pending.thumbprintSha1}</code>) can&apos;t be read with this server&apos;s encryption key. Replace it with a new one.</p>)}
      {!shown && !plain && <p className="hint">Boosters Rocket makes the certificate when you download it. Only the public half leaves the server.</p>}
      <DownloadLink fileName={fileName} />
      {replace}
      {canDiscard && <ActionButton label="Discard replacement" busy="Discarding…" action={actions!.discard}
        confirmText="Discard the replacement certificate? If you already added it to the app registration, remove it there too." />}
    </div>
  );
}
