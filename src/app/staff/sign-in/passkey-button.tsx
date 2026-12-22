"use client";
import { useEffect, useState } from "react";
import { staffAuthClient } from "@/lib/auth/client";
import { Button, LinkButton, Notice } from "@/app/components/ui";
import { STAFF_SIGNIN_COPY as COPY } from "@/lib/staff/signin/copy";
import { passkeysWork, readCeremony, toStaffCheck } from "./ceremony";

type Answer = { ok: true } | { ok: false; error: string };

/** "Sign in with a passkey": the browser offers the passkey, so no address is asked. `portalOrigin` is where passkeys work. */
export function PasskeyButton({ primary, portalOrigin }: { primary: boolean; portalOrigin: string }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // Known only in the browser, after mount: the button is drawn first, so the server's page and the first draw agree.
  const [cannot, setCannot] = useState<string | null>(null);
  useEffect(() => {
    /* eslint-disable-next-line react-hooks/set-state-in-effect */
    setCannot(!passkeysWork(window as unknown as Parameters<typeof passkeysWork>[0], "get") ? COPY.passkeyUnsupported
      : window.location.origin !== portalOrigin ? COPY.passkeyElsewhere(portalOrigin) : null);
  }, [portalOrigin]);
  const go = async () => {
    if (busy) return;
    setBusy(true); setProblem(null);
    try {
      const r = readCeremony<Answer>(await staffAuthClient.signIn.passkey({ fetchOptions: toStaffCheck(window.location.origin) }));
      // A new page, not the router: the sign-in set its session's cookie, and nothing drawn before it is kept.
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      if (r.kind === "answer" && r.body.ok) { window.location.assign("/staff"); return; }
      setProblem(r.kind === "cancelled" ? COPY.passkeyCancelled
        : r.kind === "failed" ? (r.status === 429 ? COPY.tooManyTries : COPY.failed)
        : !r.body.ok && r.body.error === "rate_limited" ? COPY.tooManyTries : COPY.passkeyRejected);
    } catch { setProblem(COPY.failed); }
    setBusy(false);
  };
  if (cannot) {
    return (
      <>
        <Notice tone="info" live="none">{cannot}</Notice>
        {cannot !== COPY.passkeyUnsupported && <p><LinkButton size="lg" plain href={`${portalOrigin}/staff/sign-in`}>{COPY.toSignIn}</LinkButton></p>}
      </>
    );
  }
  return (
    <>
      <Button variant={primary ? "filled" : "outlined"} size={primary ? "lg" : "md"} busy={busy} onClick={go}>{COPY.passkeyButton}</Button>
      {problem && <Notice tone="problem">{problem}</Notice>}
    </>
  );
}
