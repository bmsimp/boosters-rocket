"use client";
// The Square store plugin's forms (docs/superpowers/specs/2026-11-29-store-plugin-design.md, section 3). Each is given
// only what it shows: never a token or a saved secret, only whether one is saved.
import { startTransition, useActionState, useRef, useState } from "react";
import { useFormStatus } from "react-dom";
import { ACTION_FAILED, safely } from "@/app/components/action-error";
import { ActionOutcome, Button, ChoiceGroup, ConfirmDialog, TextInput, type Confirmed } from "@/app/components/ui";
import type { ServiceUse } from "@/lib/dues/service-use";

type Done = { ok: true; message: string } | { ok: false; errors: string[] };
const failed: Done = { ok: false, errors: [ACTION_FAILED] };

/** Connect Square: a plain form whose action ends in a redirect to Square's sign-in (or the relay's), busy while it goes. */
export function ConnectSquare({ connect, label = "Connect Square" }: { connect: () => Promise<void>; label?: string }) {
  return <form action={connect}><ConnectPress label={label} /></form>;
}

function ConnectPress({ label }: { label: string }) {
  const { pending } = useFormStatus();
  return <Button type="submit" size="lg" busy={pending}>{pending ? "Opening Square…" : label}</Button>;
}

const WAYS = [
  { value: "relay", label: "Through Boosters Rocket", hint: "The club needs no Square app of its own. Boosters Rocket passes the connection and Square's notices on." },
  { value: "own_app", label: "With the club's own Square app", hint: "For a club that made an app in Square's Developer Console: its keys go here." },
];
const SQUARES = [
  { value: "production", label: "The club's real Square", hint: "Families pay real money." },
  { value: "sandbox", label: "Square's sandbox", hint: "Square's test accounts, for trying the store out. No money moves." },
];

const SQUARES_FOR_DUES = SQUARES.map((s) => (s.value === "sandbox" ? { ...s, hint: "Square's test accounts, for trying it out. No money moves." } : s));

/** How the portal connects, and to which Square: one press saves both. Refused on the server while Square is connected. */
export function ConnectWayForm({ mode, environment, registered, locked, use, save }: {
  mode: "relay" | "own_app"; environment: "production" | "sandbox"; registered: boolean; locked: boolean; use: ServiceUse; save: (f: FormData) => Promise<Done>;
}) {
  // Through Boosters Rocket needs this portal registered there; until it is, the club's own app is the way.
  const [way, setWay] = useState(registered || locked ? mode : "own_app"), [where, setWhere] = useState(environment);
  const ways = WAYS.map((w) => (w.value === "relay" && !registered && !locked ? { ...w, disabled: true, hint: "Needs this portal registered with Boosters Rocket, which it isn't yet." } : w));
  const answer = useRef<HTMLDivElement>(null);
  const [state, run, pending] = useActionState(async () => {
    const f = new FormData(); f.append("mode", way); f.append("environment", where);
    const r = await safely(() => save(f), failed);
    requestAnimationFrame(() => answer.current?.focus());
    return r;
  }, null);
  const same = way === mode && where === environment;
  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); if (!pending && !locked) startTransition(() => run()); }}>
      <ChoiceGroup name="square-way" legend="Which way" options={ways} value={way} onChange={(v) => setWay(v === "own_app" ? "own_app" : "relay")} cols={1} />
      <ChoiceGroup name="square-environment" legend="Which Square" options={use === "store" ? SQUARES : SQUARES_FOR_DUES} value={where} onChange={(v) => setWhere(v === "sandbox" ? "sandbox" : "production")} cols={1} />
      {state && <ActionOutcome state={state} ref={answer} />}
      {locked ? <p className="hint">To change these, disconnect Square first.</p>
        : <p><Button type="submit" variant="tonal" busy={pending} aria-disabled={same || undefined}>{pending ? "Saving…" : "Save how Square connects"}</Button></p>}
    </form>
  );
}

/** The club's own Square app's keys. A saved secret is never sent here; a blank field keeps it. */
export function OwnAppForm({ applicationId, secretSaved, webhookKeySaved, save }: {
  applicationId: string | null; secretSaved: boolean; webhookKeySaved: boolean; save: (f: FormData) => Promise<Done>;
}) {
  const [id, setId] = useState(applicationId ?? ""), [secret, setSecret] = useState(""), [hook, setHook] = useState("");
  const answer = useRef<HTMLDivElement>(null);
  const [state, run, pending] = useActionState(async () => {
    const f = new FormData(); f.append("applicationId", id); f.append("applicationSecret", secret); f.append("webhookKey", hook);
    const r = await safely(() => save(f), failed);
    if (r.ok) { setSecret(""); setHook(""); }
    requestAnimationFrame(() => answer.current?.focus());
    return r;
  }, null);
  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); if (!pending) startTransition(() => run()); }}>
      <TextInput id="sq-app-id" label="Application ID" autoComplete="off" spellCheck={false} value={id} onChange={(e) => setId(e.target.value)} />
      <TextInput id="sq-app-secret" type="password" autoComplete="new-password" label="Application secret" hint={secretSaved ? "Saved. Leave blank to keep it." : undefined}
        value={secret} onChange={(e) => setSecret(e.target.value)} />
      <TextInput id="sq-webhook-key" type="password" autoComplete="new-password" label="Webhook signature key" hint={webhookKeySaved ? "Saved. Leave blank to keep it." : "From the webhook subscription you made for the address above."}
        value={hook} onChange={(e) => setHook(e.target.value)} />
      {state && <ActionOutcome state={state} ref={answer} />}
      <p><Button type="submit" variant="tonal" busy={pending}>{pending ? "Saving…" : "Save the app's keys"}</Button></p>
    </form>
  );
}

/** What disconnecting stops, by what the club uses Square for. */
const STOPS: Record<ServiceUse, string> = {
  store: "The portal stops reading Square, and families can't pay for new orders until it is connected again. Orders already paid stay in Square and here.",
  dues: "The portal stops reading Square, and families can't pay their dues online until it is connected again. Dues already paid stay in Square and here.",
  both: "The portal stops reading Square, and families can't pay for new orders or pay their dues online until it is connected again. Orders and dues already paid stay in Square and here.",
};

/** Disconnect Square, behind a confirm. */
export function DisconnectSquare({ disconnect, use }: { disconnect: () => Promise<Done>; use: ServiceUse }) {
  const act = async (): Promise<Confirmed> => safely(() => disconnect(), failed);
  return (
    <ConfirmDialog label="Disconnect Square" busyLabel="Disconnecting…" cancelLabel="Keep it connected"
      consequence={STOPS[use]}
      act={act} />
  );
}
