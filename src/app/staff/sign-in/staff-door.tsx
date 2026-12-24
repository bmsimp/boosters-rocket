"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button, Field, LinkButton, Notice, TextInput } from "@/app/components/ui";
import { STAFF_SIGNIN_COPY as COPY } from "@/lib/staff/signin/copy";

/** The server's step ends 10 minutes after the right password (STAFF_STEP_LIFE_MS); the page goes back when it does. */
const STEP_LIFE_MS = 10 * 60 * 1000;
type Answer = { ok: true } | { ok: false; error: string };

async function ask(path: string, body: unknown): Promise<Answer | { status: number }> {
  const r = await fetch(`/api/auth/staff${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), credentials: "same-origin" });
  return r.ok ? ((await r.json()) as Answer) : { status: r.status };
}

/**
 * The staff door while portal sign-in is on (the staff sign-in spec, section 3): the ways the server drew (`children`:
 * the page's heading, Microsoft, Google, a passkey), then the email and password; and after a right password the step
 * that asks for the app's code or a backup code, always. What was proved is the server's to remember, in a cookie this
 * page can't read. Nothing here says whether an address is staff.
 */
export function StaffDoor({ children }: { children: ReactNode }) {
  const [step, setStep] = useState<"password" | "code">("password");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // Moving between the steps draws another form, whose first field takes the focus (not when the page is first drawn).
  const field = useRef<HTMLInputElement>(null);
  const moved = useRef(false);
  useEffect(() => { if (moved.current) field.current?.focus(); }, [step]);
  const go = (to: "password" | "code", said: string | null) => {
    moved.current = true;
    setStep(to); setPassword(""); setCode(""); setProblem(said);
    if (to === "password") setEmail("");
  };
  useEffect(() => {
    if (step !== "code") return;
    const t = setTimeout(() => go("password", COPY.stepEnded), STEP_LIFE_MS);
    return () => clearTimeout(t);
  }, [step]);

  const send = async (path: string, body: unknown, rejected: string, done: () => void) => {
    if (busy) return;
    setBusy(true); setProblem(null);
    try {
      const r = await ask(path, body);
      if ("status" in r) setProblem(r.status === 429 ? COPY.tooManyTries : COPY.failed);
      else if (r.ok) done();
      else setProblem(r.error === "rate_limited" ? COPY.tooManyTries : rejected);
    } catch { setProblem(COPY.failed); }
    setBusy(false);
  };
  const said = problem && <Notice tone="problem">{problem}</Notice>;

  if (step === "code") {
    return (
      <>
        <h1 className="page-title">{COPY.stepTitle}</h1>
        <form className="stack" onSubmit={(e) => {
          e.preventDefault();
          // A new page, not the router: the sign-in set its session's cookie, and nothing drawn before it is kept.
          // eslint-disable-next-line @next/next/no-location-assign-relative-destination
          void send("/portal-code/check", { code }, COPY.codeRejected, () => window.location.assign("/staff"));
        }}>
          <p className="lede" id="staff-step-words">{COPY.stepLede}</p>
          {/* A backup code has letters, so the keyboard is a text one. */}
          <Field id="staff-code" label={COPY.code}>
            {(aria) => <input {...aria} ref={field} aria-describedby="staff-step-words" type="text" name="code" required autoComplete="one-time-code" autoCapitalize="characters" autoCorrect="off" spellCheck={false}
              maxLength={20} value={code} onChange={(e) => setCode(e.target.value)} />}
          </Field>
          {said}
          <Button type="submit" size="lg" busy={busy}>{busy ? COPY.checking : COPY.confirm}</Button>
          <Button variant="outlined" onClick={() => go("password", null)}>{COPY.startAgain}</Button>
        </form>
        <p className="help">{COPY.lost}</p>
      </>
    );
  }
  return (
    <>
      {children}
      <form className="stack" onSubmit={(e) => { e.preventDefault(); void send("/portal-password/check", { email, password }, COPY.passwordRejected, () => go("code", null)); }}>
        <TextInput ref={field} id="staff-email" label={COPY.email} name="email" type="email" required autoComplete="username" maxLength={320} value={email} onChange={(e) => setEmail(e.target.value)} />
        <TextInput id="staff-password" label={COPY.password} name="password" type="password" required autoComplete="current-password" maxLength={1024} value={password} onChange={(e) => setPassword(e.target.value)} />
        {said}
        <Button type="submit" variant="outlined" busy={busy}>{busy ? COPY.signingIn : COPY.signIn}</Button>
      </form>
      <p><LinkButton variant="text" plain href="/staff/sign-in/password">{COPY.resetMine}</LinkButton></p>
      <p className="help">{COPY.lost}</p>
    </>
  );
}
