"use client";
import { startTransition, useActionState, useEffect, useRef, useState } from "react";
import { ACTION_FAILED, safely } from "../../components/action-error";
import { useSay } from "../announce";
import { ActionOutcome, Button, Card, ChoiceGroup, Notice } from "../../components/ui";

/**
 * The things a parent does on the Volunteer pages: sign someone up for a shift, cancel a sign-up, and check in. Each is given
 * only what it shows: the family's own people and the words for what a place would count toward. The server action is
 * bound to the shift or sign-up on the server, and checks it again against the session's family.
 */
type Result = { ok: true; message: string } | { ok: false; errors: string[] };
const failed: Result = { ok: false, errors: [ACTION_FAILED] };

function Outcome({ state }: { state: Result | null }) {
  if (!state) return null;
  return state.ok ? <Done message={state.message} /> : <ActionOutcome state={state} />;
}

/** The words for a thing done, in place of the form that did it: they take the focus, which the form's button had. */
function Done({ message }: { message: string }) {
  const line = useRef<HTMLDivElement>(null);
  useEffect(() => { line.current?.focus(); }, []);
  return <Notice tone="done" ref={line} tabIndex={-1}>{message}</Notice>;
}

const COUNTS_NOTHING = "This shift doesn't count toward anything the club asks of your family this season.";

export type Choice = { value: string; label: string; taken: boolean; waiting: boolean; countsToward: { title: string; whoMust: string; counts: string; standing: string }[] };

/** What differs between taking a free place and asking for one: the words, and who can't (`off` is said on their choice). */
const MODES = {
  signup: {
    title: "Sign up", legend: "Who will do this shift?", under: null, off: (c: Choice) => (c.taken ? "signed up already" : null), busy: "Signing up…",
    nobody: "Everyone in your family who could take a place here has one already.", button: (c?: Choice) => (c?.value === "me" ? "Sign me up" : `Sign up ${c?.label ?? ""}`),
  },
  wait: {
    title: "Join the waitlist", legend: "Who is it for?", under: "Waiting doesn't count toward what the club asks until you get a place.",
    off: (c: Choice) => (c.taken ? "signed up already" : c.waiting ? "on the waitlist already" : null), busy: "Joining…",
    nobody: "Everyone in your family who could take a place here is signed up or on the waitlist already.", button: (c?: Choice) => (c?.value === "me" ? "Put me on the waitlist" : `Put ${c?.label ?? ""} on the waitlist`),
  },
} as const;

/**
 * A shift's card: who will fill the place, each choice with what it would count toward, then the one button that signs
 * them up; or, on a full shift (`wait`, with `about` saying how a place that opens is given), that puts them on the
 * waitlist. One component for both, because a press can turn one into the other (the last place taken, or a place that
 * opened meanwhile): its answer stays, under the title it was pressed in.
 */
export function ShiftCard({ mode, about, choices, act }: { mode: keyof typeof MODES; about?: string; choices: Choice[]; act: (who: string) => Promise<Result> }) {
  const [picked, setWho] = useState("");
  const m = MODES[mode];
  const chosen = choices.find((c) => c.value === picked && !m.off(c)) ?? choices.find((c) => !m.off(c)), who = chosen?.value ?? "";
  const [state, run, pending] = useActionState(async () => ({ title: m.title, r: await safely(() => act(who), failed) }), null);
  if (state?.r.ok) return <Card title={state.title} titleId="signup-h"><Outcome state={state.r} /></Card>;
  const countsNothing = choices.every((c) => c.countsToward.length === 0);
  return (
    <Card title={m.title} titleId="signup-h">
      {about && <p>{about}</p>}
      {!chosen ? <><Outcome state={state?.r ?? null} /><p>{m.nobody}</p></> : (
        <form onSubmit={(e) => { e.preventDefault(); if (!pending) startTransition(() => run()); }}>
          {/* When the shift counts toward nothing for anyone, that is said once, under the question, not on every tile. */}
          <ChoiceGroup name="who" legend={m.legend} value={who} onChange={setWho} cols={1}
            hint={[mode === "signup" ? "Students don't sign in. You sign them up here." : null, countsNothing ? COUNTS_NOTHING : null].filter(Boolean).join(" ") || undefined}
            options={choices.map((c) => ({
              value: c.value, label: `${c.label}${m.off(c) ? ` (${m.off(c)})` : ""}`, disabled: m.off(c) !== null,
              hint: countsNothing ? undefined : c.countsToward.length === 0 ? COUNTS_NOTHING
                : c.countsToward.map((t) => `Counts as ${t.counts} toward ${t.title}. ${t.whoMust}. ${t.standing}.`).join(" "),
            }))} />
          {m.under && <p className="hint volunteer-under">{m.under}</p>}
          <Outcome state={state?.r ?? null} />
          {/* Busy is aria-disabled, not disabled: a disabled button drops the focus, and the keyboard's place with it. */}
          <Button type="submit" className="volunteer-confirm" busy={pending}>{pending ? m.busy : m.button(chosen)}</Button>
        </form>
      )}
    </Card>
  );
}

/**
 * Takes one person off a waitlist, in one press with no question: it gives up no place, and joining again is easy. The
 * row leaves the list, and this with it, so the words that say so go to the box's Announcer, which stays: a refusal's
 * too, whose row may be gone because the wait became a place.
 */
export function LeaveWaitlist({ label, about, act }: { label: string; about: string; act: () => Promise<Result> }) {
  const say = useSay();
  const [state, run, pending] = useActionState(async () => {
    const r = await safely(() => act(), failed);
    say?.(r.ok ? r.message : r.errors.join(" "));
    return r;
  }, null);
  if (state?.ok) return say ? null : <Outcome state={state} />;
  return (
    <div className="row-actions">
      <Button size="sm" variant="tonal" busy={pending} onClick={() => { if (!pending) startTransition(() => run()); }}>
        {pending ? "Leaving…" : <>{label}<span className="visually-hidden">: {about}</span></>}
      </Button>
      {!say && <Outcome state={state} />}
    </div>
  );
}

/**
 * Cancel a sign-up, asked twice so a slip of the thumb doesn't give the place away. The question takes the focus on
 * "Keep it", the choice that changes nothing, inside a group named for what is asked; "Keep it" gives the focus back
 * to the button that asked. A cancelled place leaves the list, and this with it, so the words that say so go to the
 * box's Announcer, which stays.
 */
export function CancelSignup({ label, act }: { label: string; act: () => Promise<Result> }) {
  const say = useSay();
  const [asking, setAsking] = useState(false);
  const moved = useRef(false);
  const ask = useRef<HTMLButtonElement>(null), keep = useRef<HTMLButtonElement>(null);
  const [state, run, pending] = useActionState(async () => {
    const r = await safely(() => act(), failed);
    if (r.ok) say?.(r.message);
    return r;
  }, null);
  useEffect(() => {
    if (!moved.current) return; // not on the first drawing: the focus moves only when the parent asked or answered
    (asking ? keep : ask).current?.focus();
  }, [asking]);
  const toggle = (next: boolean) => { moved.current = true; setAsking(next); };
  if (state?.ok) return say ? null : <Outcome state={state} />;
  return (
    <div className="row-actions volunteer-cancel">
      {!asking ? <Button ref={ask} size="sm" variant="tonal" onClick={() => toggle(true)}>{label}</Button> : (
        <div className="row-actions" role="group" aria-label={`${label}?`}>
          <Button size="sm" variant="danger" busy={pending} onClick={() => { if (!pending) startTransition(() => run()); }}>{pending ? "Cancelling…" : "Yes, cancel it"}</Button>
          <Button ref={keep} size="sm" variant="text" aria-disabled={pending || undefined} onClick={() => { if (!pending) toggle(false); }}>Keep it</Button>
        </div>
      )}
      <Outcome state={state} />
    </div>
  );
}

/**
 * One press checks someone in (or everyone, with `wide`). The action is bound to the code and the sign-up on the server,
 * and checks both again. The page is drawn again without this button once the person reads "Checked in", so the words
 * that say so go to the box's Announcer, which stays.
 */
export function CheckInButton({ label, act, wide, variant = "filled" }: { label: string; act: () => Promise<Result>; wide?: boolean; variant?: "filled" | "tonal" }) {
  const say = useSay();
  const [state, run, pending] = useActionState(async () => {
    const r = await safely(() => act(), failed);
    if (r.ok) say?.(r.message);
    return r;
  }, null);
  if (state?.ok) return say ? null : <Outcome state={state} />;
  return (
    <div className={wide ? "checkin-all" : "checkin-one"}>
      <Button variant={wide ? "filled" : variant} className={wide ? "volunteer-confirm" : "pay"} busy={pending}
        onClick={() => { if (!pending) startTransition(() => run()); }}>{pending ? "Checking in…" : label}</Button>
      <Outcome state={state} />
    </div>
  );
}
