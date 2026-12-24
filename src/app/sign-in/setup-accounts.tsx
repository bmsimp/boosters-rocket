"use client";
import { useEffect, useRef, useState } from "react";
import { ACCOUNT_NAMES, SIGNIN_RETURN_PARAM, type AccountProvider, type SetupReturn } from "@/lib/parents/account-providers";
import { PASSWORD_COPY, continueWith } from "@/lib/parents/password-copy";
import { TOO_MANY_TRIES, accountOpening, signinFailure } from "@/lib/parents/signin-copy";
import { Notice } from "@/app/components/ui";

/** Said above the buttons. `refused` or not: a Cancel is only told. */
type Said = { words: string; refused: boolean };
const REFUSED: Said = { words: PASSWORD_COPY.accountRefused, refused: true };
const BUSY: Said = { words: TOO_MANY_TRIES, refused: true };
const saidOf = (b: SetupReturn | null): Said | null => b === "refused" ? REFUSED : b === "busy" ? BUSY : b === "cancelled" ? { words: PASSWORD_COPY.accountCancelled, refused: false } : null;

/**
 * "Continue with Google" and "Continue with Microsoft" on a set-up link's page (the spec of 2026-12-21, slice 4): a press
 * sends the link's token, which is in the page's address already, to the door, which sets the round trip's cookie and
 * answers where to go. The person comes back signed in, or to this page with `back`, one fixed word of how it ended, which
 * is taken off the address so a reload doesn't say it again.
 */
export function SetupAccounts({ token, accounts, back }: { token: string; accounts: AccountProvider[]; back: SetupReturn | null }) {
  const [opening, setOpening] = useState<AccountProvider | null>(null);
  const [said, setSaid] = useState<Said | null>(saidOf(back));
  const line = useRef<HTMLDivElement>(null);
  useEffect(() => { if (said) line.current?.focus(); }, [said]);
  useEffect(() => {
    if (!back) return;
    const clean = new URL(window.location.href);
    clean.searchParams.delete(SIGNIN_RETURN_PARAM);
    window.history.replaceState(null, "", `${clean.pathname}${clean.search}`);
  }, [back]);
  // Back from Google by the browser's Back button, the page may be shown as it was left: its buttons are ready again.
  useEffect(() => {
    const shown = (e: PageTransitionEvent) => { if (e.persisted) setOpening(null); };
    window.addEventListener("pageshow", shown);
    return () => window.removeEventListener("pageshow", shown);
  }, []);

  const go = async (provider: AccountProvider) => {
    if (opening) return;
    setOpening(provider); setSaid(null);
    try {
      const r = await fetch(`/api/auth/parent/portal-account/${provider}/set-up`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token }), credentials: "same-origin" });
      if (!r.ok) setSaid({ words: signinFailure(r.status), refused: true });
      else {
        const a = await r.json() as { ok: boolean; url?: string; error?: string };
        if (a.ok && a.url) { window.location.assign(a.url); return; } // busy until the page is left
        // The link was used or ran out since the page was drawn: drawn again, the page says so itself.
        if (a.error === "link") { window.location.reload(); return; }
        setSaid(a.error === "rate_limited" ? BUSY : REFUSED);
      }
    } catch { setSaid({ words: signinFailure(null), refused: true }); }
    setOpening(null);
  };

  return (
    <>
      <div className="stack">
        <p className="lede">{PASSWORD_COPY.setupWaysLede}</p>
        {said && <Notice ref={line} tabIndex={-1} tone={said.refused ? "problem" : "info"}>{said.words}</Notice>}
      </div>
      <div>{/* no stack: each button brings its own gap here, as on the sign-in page */}
        {accounts.map((p) => (
          <button key={p} type="button" className="btn btn-outlined" aria-disabled={opening !== null || undefined} onClick={() => void go(p)}>
            {/* A small static SVG served as it is: next/image has nothing to optimize in it. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={`/integrations/${p}.svg`} alt="" width={20} height={20} />
            {opening === p ? accountOpening(ACCOUNT_NAMES[p]) : continueWith(ACCOUNT_NAMES[p])}
          </button>
        ))}
      </div>
    </>
  );
}
