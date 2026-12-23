"use client";
import { LinkButton, Notice } from "@/app/components/ui";
import { useEffect, useRef, useState } from "react";
import { APP_ASKED, APP_CODE_LABEL, APP_REJECTED, APP_STEP_ENDED, APP_STEP_OVER, CODE_SENT, CODE_REJECTED, CODE_STEP_ENDED, PASSWORD_REJECTED, SIGNIN_LEDE, TOO_MANY_TRIES, signinFailure,
  PASSKEY_ASKED, PASSKEY_BUTTON, PASSKEY_CANCELLED, PASSKEY_EXPLAINED, PASSKEY_ONLY, PASSKEY_OR_APP, PASSKEY_OR_BACKUP, BACKUP_CODE_LABEL, BACKUP_REJECTED, PASSKEY_REJECTED, PASSKEY_STEP_ENDED, PASSKEY_UNSUPPORTED, PASSKEY_USE,
  SIGNIN_LEDE_ACCOUNTS, ACCOUNT_APP_REJECTED, ACCOUNT_BACKUP_REJECTED, ACCOUNT_CANCELLED, ACCOUNT_CODE_FAILED, ACCOUNT_REFUSED, ACCOUNT_STEP_ENDED, ACCOUNT_STEP_OVER, accountButton, accountOpening,
  PASSKEY_STEP_CANCELLED, PASSKEY_STEP_FAILED, PASSKEY_STEP_REJECTED, PASSKEY_STEP_UNSUPPORTED, passkeyElsewhere, passkeyStepElsewhere } from "@/lib/parents/signin-copy";
import { ACCOUNT_NAMES, SIGNIN_RETURN_PARAM, type AccountProvider, type SigninReturn } from "@/lib/parents/account-providers";
import { parentAuthClient } from "@/lib/auth/client";
import { CODE_STEP_LIFE_MS, clearCodeStep, deviceStore, loadCodeStep, saveCodeStep, type CodeStepKind } from "./code-step";
import { passkeysWorkIn, readCeremony, toPortalCheck } from "./passkey-ceremony";

const BASE = "/api/auth/parent";
const RESEND_SECONDS = 60;

async function post<T>(path: string, body: unknown): Promise<T> {
  const r = await fetch(`${BASE}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), credentials: "same-origin" });
  if (!r.ok) throw new HttpStatus(r.status);
  return (await r.json()) as T;
}
class HttpStatus extends Error { constructor(readonly status: number) { super(`HTTP ${status}`); } }
const failure = (e: unknown) => signinFailure(e instanceof HttpStatus ? e.status : null);

type Answer = { ok: boolean; next?: string; step?: "code" | "app" | "passkey"; app?: boolean; backup?: boolean; error?: string; ended?: boolean };
/** Where passkeys can be used from this page: here, not in this browser at all, or not at this address. */
type PasskeysHere = "here" | "unsupported" | "elsewhere";
/** What went wrong, in words, with whether to show the way to set up or reset a password beside it. */
type Problem = { words: string; passwordLink: boolean };
/** What an account's return left to draw: a second step, or words above the form. Null for a plain visit. */
const stepOf = (b: SigninReturn | null): { kind: CodeStepKind; app: boolean; backup: boolean } | null =>
  b === "app" ? { kind: "app", app: false, backup: false } : b === "passkey" || b === "passkey-app" || b === "passkey-backup"
    ? { kind: "passkey", app: b === "passkey-app", backup: b === "passkey-backup" } : null;
/** Said above the whole form, about an account's button and not what is typed below it. `late` is a refusal. */
type Above = { words: string; late: boolean; passwordLink: boolean };
const REFUSED: Above = { words: ACCOUNT_REFUSED, late: true, passwordLink: true };
const BUSY: Above = { words: TOO_MANY_TRIES, late: true, passwordLink: false };
const aboveOf = (b: SigninReturn | null): Above | null => b === "refused" ? REFUSED : b === "busy" ? BUSY
  : b === "cancelled" ? { words: ACCOUNT_CANCELLED, late: false, passwordLink: false } : null;

/**
 * Spec §1 The pages, as the sign-in release's slice SI-3b made them: the email and the password on one form, then, on a
 * device the portal doesn't remember, the 6-digit code it emails, or, since slice SI-6a, for a parent with an
 * authenticator app, the app's code or a backup code (the app step: nothing is emailed, so there is no Resend), and,
 * since slice SI-7a, for a parent with a passkey, the passkey (with the app's code beside it when they have an app too,
 * and since slice SI-7b a backup code beside it when they have no app and hold unspent backup codes).
 * The first screen also offers "Sign in with a passkey" to everyone, with no address asked (open question 30): the
 * passkey library's ceremony, whose one verify request goes to the portal's own check (./passkey-ceremony.ts). The page
 * never says whether the address is on file. `portalOrigin` is APP_URL's origin, where passkeys work; reached at
 * another address, the page says so in the button's place.
 * The step between the two is the server's (a signed cookie this component never sets or reads); the device keeps only
 * when the second step was asked for, which one it is, and where to go (./code-step.ts). `next` is the page the parent asked for, already checked
 * by the sign-in page; the portal checks it again when the sign-in finishes.
 * `accounts` are the providers the club has on (slice 3 of the spec of 2026-12-21): a button each, which goes out to
 * Google or Microsoft and comes back to this page signed in, or with `back`, one fixed word: how it ended, or the second
 * step to draw, which takes the place of any step the browser kept.
 */
export function PasswordSignIn({ next, portalOrigin, accounts = [], back: cameBack = null }: { next: string | null; portalOrigin: string;
  accounts?: AccountProvider[]; back?: SigninReturn | null }) {
  const [step, setStep] = useState<"password" | CodeStepKind>("password");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  // When the step began (the right password: the server's pending step ends CODE_STEP_LIFE_MS after it, however late a
  // code is resent), and when its newest code was asked for (for Resend's one-a-minute wait).
  const [startedAt, setStartedAt] = useState(0);
  const [sentAt, setSentAt] = useState(0);
  const [now, setNow] = useState(0);
  const [back, setBack] = useState(next);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [above, setAbove] = useState<Above | null>(aboveOf(cameBack));
  const [opening, setOpening] = useState<AccountProvider | null>(null);
  // Whether the open second step followed an account, so nothing it says asks for a password again.
  const [byAccount, setByAccount] = useState(false);
  // At the passkey step: whether the app's code or a backup code is offered beside the passkey, or (slice SI-7b) a
  // backup code alone, for a parent with no app who holds unspent ones.
  const [appBeside, setAppBeside] = useState(false);
  const [backupBeside, setBackupBeside] = useState(false);
  // Known only in the browser, after mount: drawn as "here" first, so the server's page and the first draw agree.
  const [passkeys, setPasskeys] = useState<PasskeysHere>("here");
  useEffect(() => {
    /* eslint-disable-next-line react-hooks/set-state-in-effect */
    setPasskeys(!passkeysWorkIn(window as unknown as Parameters<typeof passkeysWorkIn>[0]) ? "unsupported" : window.location.origin !== portalOrigin ? "elsewhere" : "here");
  }, [portalOrigin]);
  // Moving between the steps draws the other form, so the first field of the new step takes the focus (not on first drawing).
  const field = useRef<HTMLInputElement>(null);
  // The passkey step's first stop, which has no field of its own to take the focus.
  const firstButton = useRef<HTMLButtonElement>(null);
  const moved = useRef(false);
  useEffect(() => { if (moved.current) (field.current ?? firstButton.current)?.focus(); }, [step]);

  // A reload in the middle (a phone reloads an installed app when the parent comes back from their mail) picks the
  // code step up where it was. What the device kept is unknowable on the server, so it is read after mount.
  useEffect(() => {
    if (cameBack) {
      // Back from Google or Microsoft: what the browser kept of an earlier step is over. The word is taken off the address,
      // so a reload picks the new step up at the time it has left, and doesn't say an old refusal again.
      const store = deviceStore(), began = stepOf(cameBack);
      clearCodeStep(store);
      const clean = new URL(window.location.href);
      clean.searchParams.delete(SIGNIN_RETURN_PARAM);
      window.history.replaceState(null, "", `${clean.pathname}${clean.search}`);
      if (!began) return;
      const t = Date.now();
      saveCodeStep(store, { sentAt: t, next, kind: began.kind, ...(began.kind === "passkey" ? { app: began.app } : {}), ...(began.backup ? { backup: true } : {}), account: true });
      moved.current = true;
      /* eslint-disable-next-line react-hooks/set-state-in-effect */
      setStartedAt(t); setSentAt(t); setNow(t); setAppBeside(began.app); setBackupBeside(began.backup); setByAccount(true); setStep(began.kind);
      return;
    }
    const saved = loadCodeStep(deviceStore(), Date.now());
    if (!saved) return;
    setStartedAt(saved.sentAt); setSentAt(saved.sentAt); setNow(Date.now()); setStep(saved.kind); setAppBeside(saved.app === true); setBackupBeside(saved.backup === true); setByAccount(saved.account === true);
    if (!next) setBack(saved.next);
  }, [next, cameBack]);

  // Back from Google by the browser's Back button, the page may be shown as it was left: its buttons are ready again.
  useEffect(() => {
    const shown = (e: PageTransitionEvent) => { if (e.persisted) { setBusy(false); setOpening(null); } };
    window.addEventListener("pageshow", shown);
    return () => window.removeEventListener("pageshow", shown);
  }, []);

  // Once the step's time is over no code can work, so the page goes back to the password step and says so.
  useEffect(() => {
    if (step === "password") return;
    const t = setInterval(() => {
      const at = Date.now();
      if (at - startedAt < CODE_STEP_LIFE_MS) { setNow(at); return; }
      clearCodeStep(deviceStore()); moved.current = true;
      setStep("password"); setEmail(""); setPassword(""); setBack(next); setCode("");
      setProblem({ words: byAccount ? ACCOUNT_STEP_ENDED : step === "app" ? APP_STEP_ENDED : step === "passkey" ? PASSKEY_STEP_ENDED : CODE_STEP_ENDED, passwordLink: false });
    }, 1000);
    return () => clearInterval(t);
  }, [step, startedAt, next, byAccount]);

  const toCodeStep = (kind: CodeStepKind, app = false, backup = false) => {
    const t = Date.now();
    const alone = kind === "passkey" && !app && backup;
    saveCodeStep(deviceStore(), { sentAt: t, next: back, kind, ...(kind === "passkey" ? { app } : {}), ...(alone ? { backup: true } : {}) });
    moved.current = true; setStartedAt(t); setSentAt(t); setNow(t); setCode(""); setPassword(""); setAppBeside(app); setBackupBeside(alone); setByAccount(false); setAbove(null); setStep(kind);
  };
  // A step the server ended (it never says why): back to the password step, as when its time runs out.
  const stepOver = (words: string) => {
    clearCodeStep(deviceStore()); moved.current = true;
    setStep("password"); setEmail(""); setPassword(""); setBack(next); setCode("");
    setProblem({ words: `${words} ${byAccount ? ACCOUNT_STEP_OVER : APP_STEP_OVER}`, passwordLink: false });
  };
  // Out to Google or Microsoft: the door sets the round trip's cookie and answers where to go. Nothing typed is sent.
  const signInWithAccount = async (provider: AccountProvider) => {
    setBusy(true); setOpening(provider); setProblem(null); setAbove(null);
    try {
      const r = await post<{ ok: boolean; url?: string; error?: string }>(`/portal-account/${provider}/sign-in`, back ? { next: back } : {});
      if (r.ok && r.url) { window.location.assign(r.url); return; } // busy until the page is left
      setAbove(r.error === "rate_limited" ? BUSY : REFUSED);
    } catch (e) { setAbove({ words: failure(e), late: true, passwordLink: false }); }
    setBusy(false); setOpening(null);
  };
  const signIn = async () => {
    setBusy(true); setProblem(null); setAbove(null);
    try {
      const r = await post<Answer>("/portal-password/check", { email, password, ...(back ? { next: back } : {}) });
      if (r.ok && r.next) { clearCodeStep(deviceStore()); window.location.assign(r.next); return; }
      if (r.ok && r.step === "passkey") { toCodeStep("passkey", r.app === true, r.backup === true); return; }
      if (r.ok && (r.step === "code" || r.step === "app")) { toCodeStep(r.step); return; }
      // Too many tries is said as such, with no way to a reset: a reset ends every session and doesn't shorten the wait.
      setProblem(r.error === "rate_limited" ? { words: TOO_MANY_TRIES, passwordLink: false } : { words: PASSWORD_REJECTED, passwordLink: true });
    } catch (e) { setProblem({ words: failure(e), passwordLink: false }); } finally { setBusy(false); }
  };
  const resend = async () => {
    setBusy(true); setProblem(null);
    try {
      await post<{ ok: true }>("/portal-code/resend", {});
      // The stored step keeps its first time: a resent code ends when the step does, so a reload never outlives it.
      const t = Date.now();
      setSentAt(t); setNow(t); setCode("");
      // Resend is now waiting (disabled), so its focus goes to the field.
      field.current?.focus();
    } catch (e) { setProblem({ words: failure(e), passwordLink: false }); } finally { setBusy(false); }
  };
  const check = async () => {
    setBusy(true); setProblem(null);
    // The app's code or a backup code at the app step, or beside a passkey at the passkey step (a backup code alone
    // there for a parent with no app, slice SI-7b): the same check, /portal-app/check.
    const app = step !== "code";
    // The one answer for every refusal of the field: a backup code's own words where no app is offered.
    const rejected = step === "passkey" && !appBeside && backupBeside ? (byAccount ? ACCOUNT_BACKUP_REJECTED : BACKUP_REJECTED)
      : byAccount ? ACCOUNT_APP_REJECTED : APP_REJECTED;
    try {
      const r = await post<Answer>(app ? "/portal-app/check" : "/portal-code/check", { code, ...(back ? { next: back } : {}) });
      if (r.ok && r.next) { clearCodeStep(deviceStore()); window.location.assign(r.next); return; }
      if (app && r.ended) { stepOver(byAccount ? ACCOUNT_CODE_FAILED : rejected); return; }
      setProblem({ words: r.error === "rate_limited" ? TOO_MANY_TRIES : app ? rejected : CODE_REJECTED, passwordLink: false });
    } catch (e) { setProblem({ words: failure(e), passwordLink: false }); } finally { setBusy(false); }
  };
  // A passkey: the passkey library's ceremony (the browser's own prompt), its verify request sent to the portal's check,
  // alone from the first screen (`alone`, so a step the browser still carries from a password whose step was left is
  // cleared there and never read), and as the pending step's second step from the passkey step. The passkey step's
  // words never send the parent back to their email and password, which lead to this same step.
  const signInWithPasskey = async () => {
    setBusy(true); setProblem(null); setAbove(null);
    const atStep = step === "passkey";
    try {
      const r = readCeremony<Answer>(await parentAuthClient.signIn.passkey({ fetchOptions: toPortalCheck(window.location.origin, back, !atStep) }));
      if (r.kind === "cancelled") { setProblem({ words: atStep ? PASSKEY_STEP_CANCELLED : PASSKEY_CANCELLED, passwordLink: false }); return; }
      if (r.kind === "failed") { setProblem({ words: signinFailure(r.status), passwordLink: false }); return; }
      if (r.body.ok && r.body.next) { clearCodeStep(deviceStore()); window.location.assign(r.body.next); return; }
      if (atStep && r.body.ended) { stepOver(PASSKEY_STEP_FAILED); return; }
      setProblem({ words: r.body.error === "rate_limited" ? TOO_MANY_TRIES : atStep ? PASSKEY_STEP_REJECTED : PASSKEY_REJECTED, passwordLink: false });
    } catch (e) { setProblem({ words: failure(e), passwordLink: false }); } finally { setBusy(false); }
  };
  // Starting again keeps nothing of the step it leaves, which on a shared device may have been somebody else's: not the
  // address, not the password, and not the page they were heading to. Only what this page load itself was asked for stays.
  const startAgain = () => {
    clearCodeStep(deviceStore()); moved.current = true;
    setStep("password"); setEmail(""); setPassword(""); setBack(next); setCode(""); setProblem(null);
  };
  const wait = Math.max(0, RESEND_SECONDS - Math.floor((now - sentAt) / 1000));
  // In the step's last minute the server sends no new code (it would be dead before it was read), so none is offered.
  const lastMinute = CODE_STEP_LIFE_MS - (now - startedAt) < RESEND_SECONDS * 1000;
  const shown = problem && (
    <div role="alert">
      <p className="errors">{problem.words}</p>
      {problem.passwordLink && <p><LinkButton plain variant="outlined" href="/sign-in/password">Set up or reset my password</LinkButton></p>}
    </div>
  );

  if (step === "password") {
    return (
      <>
      {/* An account's answer, above the whole form (mock screen 2): its button is below, and nothing typed here was wrong. */}
      {above && (
        <Notice tone={above.late ? "problem" : "info"}>
          <p>{above.words}</p>
          {above.passwordLink && <p><LinkButton plain variant="outlined" href="/sign-in/password">Set up or reset my password</LinkButton></p>}
        </Notice>
      )}
      <form className="stack" onSubmit={(e) => { e.preventDefault(); if (!busy) void signIn(); }}>
        {!above && <p className="lede">{accounts.length > 0 ? SIGNIN_LEDE_ACCOUNTS : SIGNIN_LEDE}</p>}
        <label className="field"><span>Email</span>
          <input ref={field} name="email" type="email" required autoComplete="username" maxLength={320} value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        <label className="field"><span>Password</span>
          <input name="password" type="password" required autoComplete="current-password" maxLength={1024} value={password} onChange={(e) => setPassword(e.target.value)} />
        </label>
        {shown}
        {/* Busy is aria-disabled, not disabled: a disabled button drops the focus, and the keyboard's place with it. */}
        <button className="btn" aria-disabled={busy || undefined}>{busy && !opening ? "Signing in…" : "Sign in"}</button>
      </form>
      {accounts.length > 0 && (
        <div>{/* no stack: each button brings its own gap here, as the ones below do */}
          {accounts.map((provider) => (
            <button key={provider} type="button" className="btn btn-outlined" aria-disabled={busy || undefined} onClick={() => { if (!busy) void signInWithAccount(provider); }}>
              {/* A small static SVG served as it is: next/image has nothing to optimize in it. */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={`/integrations/${provider}.svg`} alt="" width={20} height={20} />
              {opening === provider ? accountOpening(ACCOUNT_NAMES[provider]) : accountButton(ACCOUNT_NAMES[provider])}
            </button>
          ))}
        </div>
      )}
      {/* The same for every visitor: no address is asked, the browser offers the passkey (open question 30). */}
      <div className="stack">
        <p className="help" id="passkey-words">{PASSKEY_EXPLAINED}</p>
        {passkeys === "here" ? (
          <button type="button" className="btn btn-outlined" aria-describedby="passkey-words" aria-disabled={busy || undefined}
            onClick={() => { if (!busy) void signInWithPasskey(); }}>{PASSKEY_BUTTON}</button>
        ) : <p className="help">{passkeys === "elsewhere" ? passkeyElsewhere(portalOrigin) : PASSKEY_UNSUPPORTED}</p>}
      </div>
      </>
    );
  }
  if (step === "passkey") {
    // The passkey first; the app's code or a backup code beside it for a parent who has an app too, or a backup code
    // alone for one with no app who holds unspent ones (slice SI-7b). No Resend: nothing is emailed.
    const beside = appBeside || backupBeside;
    return (
      <div className="stack">
        <p role="status" id="passkey-step-words">{PASSKEY_ASKED} {appBeside ? PASSKEY_OR_APP : backupBeside ? PASSKEY_OR_BACKUP : PASSKEY_ONLY}</p>
        {passkeys === "here" ? (
          <button ref={firstButton} type="button" className="btn" aria-describedby="passkey-step-words" aria-disabled={busy || undefined}
            onClick={() => { if (!busy) void signInWithPasskey(); }}>{PASSKEY_USE}</button>
        ) : <p className="help">{passkeys === "elsewhere" ? passkeyStepElsewhere(portalOrigin) : PASSKEY_STEP_UNSUPPORTED}</p>}
        {beside && (
          <form className="stack" onSubmit={(e) => { e.preventDefault(); if (!busy) void check(); }}>
            <label className="field"><span>{appBeside ? APP_CODE_LABEL : BACKUP_CODE_LABEL}</span>
              <input name="code" aria-describedby="passkey-step-words" inputMode="text" autoCapitalize="characters" autoCorrect="off" spellCheck={false}
                autoComplete="one-time-code" maxLength={20} required value={code} onChange={(e) => setCode(e.target.value)} />
            </label>
            <button className="btn btn-outlined" aria-disabled={busy || undefined}>{busy ? "Checking…" : "Confirm"}</button>
          </form>
        )}
        {shown}
        <button type="button" className="btn btn-outlined" onClick={startAgain}>Start again</button>
      </div>
    );
  }
  if (step === "app") {
    // One field for the app's 6-digit code or a backup code, so its keyboard is a text one. No Resend: nothing is emailed.
    return (
      <form className="stack" onSubmit={(e) => { e.preventDefault(); if (!busy) void check(); }}>
        <p role="status" id="app-step-words">{APP_ASKED}</p>
        <label className="field"><span>{APP_CODE_LABEL}</span>
          <input ref={field} name="code" aria-describedby="app-step-words" inputMode="text" autoCapitalize="characters" autoCorrect="off" spellCheck={false}
            autoComplete="one-time-code" maxLength={20} required value={code} onChange={(e) => setCode(e.target.value)} />
        </label>
        {shown}
        <button className="btn" aria-disabled={busy || undefined}>{busy ? "Checking…" : "Confirm"}</button>
        <button type="button" className="btn btn-outlined" onClick={startAgain}>Start again</button>
      </form>
    );
  }
  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); if (!busy) void check(); }}>
      <p role="status">{CODE_SENT}</p>
      <label className="field"><span>6-digit code</span>
        <input ref={field} name="code" inputMode="numeric" autoComplete="one-time-code" maxLength={9} required value={code} onChange={(e) => setCode(e.target.value)} />
      </label>
      {shown}
      <button className="btn" aria-disabled={busy || undefined}>{busy ? "Checking…" : "Sign in"}</button>
      <div className="stack">
        <button type="button" className="btn btn-outlined" disabled={busy || wait > 0 || lastMinute} onClick={() => void resend()}>
          {wait > 0 ? `Resend code (${wait} s)` : "Resend code"}
        </button>
        <button type="button" className="btn btn-outlined" onClick={startAgain}>Start again</button>
      </div>
    </form>
  );
}
