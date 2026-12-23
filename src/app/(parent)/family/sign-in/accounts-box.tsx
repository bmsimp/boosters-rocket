"use client";
import { useEffect, useRef, useState } from "react";
import { safely } from "@/app/components/action-error";
import { LocalTime } from "@/app/components/local-time";
import { ActionOutcome, Button, List, ListRow } from "@/app/components/ui";
import { ACCOUNT_NAMES, type AccountProvider } from "@/lib/parents/account-providers";
import { ACCOUNT_COPY as WORDS, SIGNIN_SETTINGS_COPY as COPY } from "@/lib/parents/signin-settings-copy";
import { disconnectAccountAction } from "./actions";
import { AskAgain, Said, SetupLinkForm, WhenDrawn } from "./signin-forms";

type Result = { ok: true; message: string } | { ok: false; errors: string[] };
/** One line as the page gives it (MyAccount, src/lib/parents/connected-accounts.ts). */
type ShownAccount = { provider: AccountProvider; on: boolean; works: boolean; connected: { since: string; shownEmail: string | null } | null };
type StartAnswer = { ok: true; url: string } | { ok: false; error: string };

/** Asks the door for the address to go to, which sets the round trip's cookie (/portal-account/google/start). */
async function askToConnect(provider: AccountProvider): Promise<StartAnswer> {
  const r = await fetch(`/api/auth/parent/portal-account/${provider}/start`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}", credentials: "same-origin" });
  if (r.status === 429) return { ok: false, error: "rate_limited" };
  if (!r.ok) throw new Error("not_started");
  return await r.json() as StartAnswer;
}

/**
 * The Google and Microsoft accounts on the sign-in settings page (the spec of 2026-12-21, slice 2): a line for each the
 * club has on or the parent has connected, with Connect or Disconnect once the parent has shown it's them in the last 10
 * minutes, as the passkeys' card. `said` is how a round trip that just came back ended. A parent with no password is
 * offered the link to choose one in the buttons' place.
 */
export function AccountsBox({ email, accounts, said, proved, hasPassword, passkey, portalOrigin }: { email: string; accounts: ShownAccount[];
  said: { ok: boolean; words: string } | null; proved: boolean; hasPassword: boolean; passkey: boolean; portalOrigin: string }) {
  const [provedHere, setProvedHere] = useState(false);
  const [busy, setBusy] = useState<AccountProvider | null>(null);
  const [answer, setAnswer] = useState<Result | null>(said && (said.ok ? { ok: true, message: said.words } : { ok: false, errors: [said.words] }));
  const line = useRef<HTMLDivElement>(null);
  useEffect(() => { if (answer) line.current?.focus(); }, [answer]);
  // Back from Google by the browser's Back button, the page may be shown as it was left: its button is ready again.
  useEffect(() => {
    const shown = (e: PageTransitionEvent) => { if (e.persisted) setBusy(null); };
    window.addEventListener("pageshow", shown);
    return () => window.removeEventListener("pageshow", shown);
  }, []);
  const names = accounts.map((a) => ACCOUNT_NAMES[a.provider]);
  const usable = accounts.filter((a) => a.works).map((a) => ACCOUNT_NAMES[a.provider]);
  const canChange = hasPassword && (proved || provedHere);

  const connect = async (provider: AccountProvider) => {
    if (busy) return;
    setBusy(provider); setAnswer(null);
    const r = await askToConnect(provider).catch((): StartAnswer => ({ ok: false, error: "failed" }));
    if (r.ok) { window.location.assign(r.url); return; } // busy until the page is left
    setBusy(null);
    setAnswer({ ok: false, errors: [r.error === "rate_limited" ? COPY.tooManyPresses : r.error === "prove_again" ? COPY.proveAgain : COPY.failed] });
  };
  const disconnect = async (provider: AccountProvider) => {
    if (busy) return;
    setBusy(provider); setAnswer(null);
    const r: Result = await safely(() => disconnectAccountAction(provider), { ok: false as const, errors: [COPY.failed] });
    setBusy(null);
    setAnswer(r);
  };

  return (
    <div className="stack">
      {usable.length > 0 && <p>{WORDS.what(usable)}</p>}
      <ActionOutcome ref={line} state={answer} />
      <List>
        {accounts.map(({ provider, on, works, connected }) => {
          const name = ACCOUNT_NAMES[provider], pressed = busy === provider;
          return (
            // A small static SVG served as it is: next/image has nothing to optimize in it.
            // eslint-disable-next-line @next/next/no-img-element
            <ListRow key={provider} logo={<span className="logo-tile" aria-hidden="true"><img src={`/integrations/${provider}.svg`} alt="" width={20} height={20} /></span>}
              title={name}
              meta={connected ? <>{WORDS.connectedSince} <LocalTime iso={connected.since} dateOnly />{connected.shownEmail && ` (${connected.shownEmail})`}{!works && <>. {on ? WORDS.notWorking(name) : WORDS.offForNow(name)}</>}</> : WORDS.notConnected}
              action={canChange && (connected
                ? <Button size="sm" variant="outlined" busy={pressed} aria-disabled={busy !== null || undefined} onClick={() => void disconnect(provider)}>{pressed ? WORDS.disconnectBusy : WORDS.disconnect(name)}</Button>
                : <Button size="sm" variant="tonal" busy={pressed} aria-disabled={busy !== null || undefined} onClick={() => void connect(provider)}>{pressed ? WORDS.connectBusy(name) : WORDS.connect(name)}</Button>)} />
          );
        })}
      </List>
      {provedHere && <Said message={COPY.proved} />}
      {!hasPassword ? <><p>{COPY.noPassword}</p><SetupLinkForm /></> : !canChange && (
        <AskAgain email={email} proved={false} section={WORDS.title(names)} passkey={passkey} portalOrigin={portalOrigin}>
          <WhenDrawn then={() => { setAnswer(null); setProvedHere(true); }} />
        </AskAgain>
      )}
    </div>
  );
}
