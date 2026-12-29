"use client";
import { startTransition, useActionState, useEffect, useRef, useState, useTransition } from "react";
import { usePathname, useRouter } from "next/navigation";
import { ACTION_FAILED, safely } from "@/app/components/action-error";
import { usePageAnswer } from "@/app/components/page-answer";
import { ActionOutcome, Button, ConfirmDialog, LinkButton, Notice, TextInput, type Confirmed } from "@/app/components/ui";

type Done = { ok: true; message: string } | { ok: false; errors: string[] };

/**
 * The club's own key: one field, never filled back in, kept by the browser only while it is typed (no autofill, no
 * spelling check). `codes`: whether the store's discount codes go through this key. A refusal is said in the Drawer, taking the focus; once connected, the Drawer closes (its address
 * part taken off) and the step says so with the connection drawn (JustConnected).
 */
export function OwnKeyForm({ codes, save }: { codes: boolean; save: (key: string) => Promise<Done> }) {
  const router = useRouter();
  const pathname = usePathname();
  const [key, setKey] = useState("");
  const answer = useRef<HTMLDivElement>(null);
  const [state, run, pending] = useActionState(async () => {
    const r = await safely(() => save(key), { ok: false, errors: [ACTION_FAILED] } as Done);
    if (r.ok) {
      setKey("");
      router.replace(pathname);
      router.refresh();
      return null;
    }
    requestAnimationFrame(() => answer.current?.focus());
    return r;
  }, null);
  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); if (!pending) startTransition(() => run()); }}>
      <TextInput id="stripe-key" label="Secret key" type="password" autoComplete="off" spellCheck={false} maxLength={300} value={key} onChange={(e) => setKey(e.target.value)}
        hint={`In Stripe, Developers, API keys; it starts with sk_ or rk_.${codes ? " For discount codes, a restricted key needs write access to Coupons." : ""}`} required />
      {state && <ActionOutcome state={state} ref={answer} />}
      <p><Button type="submit" size="lg" busy={pending} aria-disabled={key.trim() === "" || undefined}>{pending ? "Connecting…" : "Connect with this key"}</Button></p>
    </form>
  );
}

/** Said once Stripe is connected, either way: the connect's answer, taking the focus when it is drawn. */
export function JustConnected({ message }: { message: string }) {
  const answer = useRef<HTMLDivElement>(null);
  useEffect(() => { answer.current?.focus(); }, []);
  return <ActionOutcome state={{ ok: true, message }} ref={answer} />;
}

/** How sales tax stands: a warning while it is on and can't do its work, a plain line otherwise. */
export function TaxWords({ words, warn }: { words: string; warn: boolean }) {
  return warn ? <Notice tone="warning" live="none">{words}</Notice> : <p>{words}</p>;
}

/**
 * Sales tax on Stripe's card (the store sales tax spec, section 3): what Stripe said when the page was drawn, and the
 * presses that state offers. A press's answer is drawn by the PageAnswer around it (./step.tsx), so it stays, with the
 * focus, when the button that was pressed is gone. After Check again the focus goes to the words, which may have changed.
 */
export function SalesTax({ words, warn, note, setup, checkAgain, turn, consequence, turnOn, turnOff }: {
  words: string; warn: boolean; note: string | null; setup: string | null; checkAgain: boolean; turn: "on" | "off" | null; consequence: string;
  turnOn: () => Promise<Done>; turnOff: () => Promise<Done>;
}) {
  const router = useRouter();
  const say = usePageAnswer();
  const state = useRef<HTMLDivElement>(null), asked = useRef(false);
  const [checking, startCheck] = useTransition();
  const [turning, startTurn] = useTransition();
  useEffect(() => {
    if (checking || !asked.current) return;
    asked.current = false;
    state.current?.focus();
  }, [checking]);
  const press = (act: () => Promise<Done>) => safely(act, { ok: false, errors: [ACTION_FAILED] } as Done);
  const on = async (): Promise<Confirmed> => {
    // A refusal is said in the card too, and closes the dialog: the card drawn again has the buttons its words name.
    say?.(await press(turnOn));
    router.refresh();
    return { ok: true, message: "" };
  };
  const off = () => { if (!turning) startTurn(async () => { say?.(await press(turnOff)); router.refresh(); }); };
  const check = () => { if (!checking) { say?.(null); asked.current = true; startCheck(() => router.refresh()); } };
  return (
    <>
      <div ref={state} tabIndex={-1}><TaxWords words={words} warn={warn} /></div>
      {note && <p>{note}</p>}
      {(setup || checkAgain || turn) && (
        <div className="row-actions">
          {setup && <LinkButton variant="tonal" plain href={setup}>Open tax setup in Stripe</LinkButton>}
          {checkAgain && <Button variant="outlined" busy={checking} onClick={check}>{checking ? "Checking…" : "Check again"}</Button>}
          {turn === "on" && <ConfirmDialog label="Turn on Stripe Tax" busyLabel="Turning on…" variant="tonal" consequence={consequence} answerHere={false} act={on} />}
          {turn === "off" && <Button variant="outlined" busy={turning} onClick={off}>{turning ? "Turning off…" : "Turn off Stripe Tax"}</Button>}
        </div>
      )}
    </>
  );
}

/** Read products from Stripe now: one press, its answer in place. */
export function ReadNowButton({ act }: { act: () => Promise<Done> }) {
  const router = useRouter();
  const answer = useRef<HTMLDivElement>(null);
  const [state, run, pending] = useActionState(async () => {
    const r = await safely(() => act(), { ok: false, errors: [ACTION_FAILED] } as Done);
    router.refresh();
    requestAnimationFrame(() => answer.current?.focus());
    return r;
  }, null);
  return (
    <span className="stack">
      <Button variant="outlined" busy={pending} onClick={() => { if (!pending) startTransition(() => run()); }}>{pending ? "Reading…" : "Read products from Stripe now"}</Button>
      {state && <ActionOutcome state={state} ref={answer} />}
    </span>
  );
}

/** One product's stock: a count for each size, blank for not counted. */
export function StockForm({ sizes, save }: { sizes: { id: string; name: string; stock: number | null; held: number }[]; save: (counts: Record<string, string>) => Promise<Done> }) {
  const router = useRouter();
  const [counts, setCounts] = useState<Record<string, string>>(() => Object.fromEntries(sizes.map((s) => [s.id, s.stock === null ? "" : String(s.stock)])));
  const answer = useRef<HTMLDivElement>(null);
  const [state, run, pending] = useActionState(async () => {
    const r = await safely(() => save(counts), { ok: false, errors: [ACTION_FAILED] } as Done);
    if (r.ok) router.refresh();
    requestAnimationFrame(() => answer.current?.focus());
    return r;
  }, null);
  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); if (!pending) startTransition(() => run()); }}>
      {sizes.map((s) => (
        <TextInput key={s.id} id={`stock-${s.id}`} label={s.name} inputMode="numeric" pattern="[0-9]*" maxLength={6} autoComplete="off" value={counts[s.id] ?? ""}
          onChange={(e) => setCounts((c) => ({ ...c, [s.id]: e.target.value }))}
          hint={s.held > 0 ? `${s.held} held by orders waiting for payment.` : undefined} />
      ))}
      {state && <ActionOutcome state={state} ref={answer} />}
      <p><Button type="submit" size="lg" busy={pending}>{pending ? "Saving…" : "Save the stock"}</Button></p>
    </form>
  );
}
