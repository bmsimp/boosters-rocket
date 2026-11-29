"use client";
import { startTransition, useActionState, useState } from "react";
import { ActionOutcome, Notice } from "@/app/components/notice";
import { Button, ConfirmDialog, Drawer, KeyValue, LinkButton, TextInput } from "@/app/components/ui";
import { CopyField } from "@/app/components/sign-in-settings/copy-field";
import { ACTION_FAILED, safely } from "@/app/components/action-error";
import type { RelayCheck } from "@/lib/connect/relay";
import type { RegistrationStage } from "@/lib/connect/stage";

// The registration with Boosters Rocket Connect, drawn on Settings, Boosters Rocket Connect, and in QuickBooks' setup
// step 1 (its relay part), each with its own words. Like the QuickBooks forms, no form `action`: the state is the only
// source of truth and each press calls its action inside startTransition (../quickbooks/forms.tsx says why).

type Done = { ok: true; message: string } | { ok: false; errors: string[] };
export type PortalIdSaved = { ok: true; message: string; check: RelayCheck | null } | { ok: false; errors: string[] };
type Checked = { ok: true; check: RelayCheck | null };
const failedDone: Done = { ok: false, errors: [ACTION_FAILED] };

/** The words that differ by where the registration is drawn. Plain strings: a client component is given only these. */
export type RegistrationWords = {
  /** Not registered yet: what the key is for. */
  first: string;
  /** Ready: what comes next. */
  ready: string;
  /** The check's answer, "It may connect …", for each environment the relay allows. */
  environments: { production: string; sandbox: string };
  /** The check's answer when the relay allows none. */
  noEnvironment: string;
  /** Where to come back to, once what blocks the form is settled ("come back to this step"). */
  comeBack: string;
};

/** The words on Settings, Boosters Rocket Connect: the one registration, for whatever the portal connects through it. */
export const CONNECT_REGISTRATION_WORDS: RegistrationWords = {
  first: "Boosters Rocket connects the portal to QuickBooks, Square and Stripe once it knows this portal. First the portal makes its own key: a public half to send to Boosters Rocket, and a private half that never leaves this server.",
  ready: "The portal is registered with Boosters Rocket. Each service connects from its own settings.",
  environments: { production: "to real accounts", sandbox: "to test accounts" },
  noEnvironment: "Boosters Rocket hasn't allowed it to connect to anything yet. Email support@boostersrocket.com.",
  comeBack: "come back here",
};

/** "QuickBooks", "QuickBooks and Square", "QuickBooks, Square and Stripe". */
export const namesInWords = (names: readonly string[]): string =>
  names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;

/**
 * Why no stage offers a form to change it: the registration can't change while a connect through the relay holds it.
 * Waiting, it is the id that can't be saved (QuickBooks' words since step 1 first said it); ready, the id and the key.
 */
export function registrationHeldWords(names: readonly string[], comeBack: string, stage: "waiting" | "ready" = "waiting"): string {
  return `${stage === "waiting" ? "The portal id can't be saved" : "The portal id and key can't change"} while ${namesInWords(names)} ${names.length > 1 ? "are" : "is"} connected, or being connected, through Boosters Rocket. Finish or end that first, then ${comeBack}.`;
}

/** The relay's answer to the check, in words. The registered name is the relay's text: a text child, never markup. */
export function CheckAnswer({ check, again, checking, words }: { check: RelayCheck; again: () => void; checking: boolean; words: RegistrationWords }) {
  if (check.answer === "registered") {
    const may = check.environments.map((e) => words.environments[e]);
    return <Notice tone="done">{`Registered as ${check.name}.`} {may.length ? `It may connect ${may.join(" and ")}.` : words.noEnvironment}</Notice>;
  }
  if (check.answer === "not_matching") {
    return <Notice tone="problem">That portal id and this portal&apos;s key don&apos;t match what Boosters Rocket registered, or this server&apos;s clock is more than 5 minutes off. Check the id against Boosters Rocket&apos;s email, and if it is right, email support@boostersrocket.com. The id is saved as typed.</Notice>;
  }
  return (
    <Notice tone="warning">Boosters Rocket couldn&apos;t be reached just now, so the registration wasn&apos;t checked. The portal id is saved.{" "}
      <Button variant="tonal" size="sm" busy={checking} onClick={again}>{checking ? "Checking…" : "Check again"}</Button></Notice>
  );
}

/**
 * Registration with Boosters Rocket, through its three stages: not registered yet, waiting for the id, ready to
 * connect. One component across them, so the check's answer stays on the page when saving the id moves it on a stage.
 * It is given only what it shows, all of it public: the portal's address, its public key and id, and its words.
 * `mayChange` is false while a service is connected, or being connected, through the relay (`heldBy` names them): then
 * neither the id nor the key may change (Disconnect first, or let the connect finish), and no stage offers a form to
 * change them.
 */
export function RelayRegistration({ stage, address, addressFits, publicKey, portalId, mailto, mayChange, heldBy, words, next = [], makeKey, saveId, check }: {
  stage: RegistrationStage; address: string; addressFits: boolean; publicKey: string | null; portalId: string | null; mailto: string | null; mayChange: boolean;
  heldBy: readonly string[]; words: RegistrationWords;
  /** Ready: the services to connect next, each a button to its own connect (the Connect page's; step 1 has step 2). */
  next?: readonly { href: string; label: string }[];
  makeKey: (f: FormData) => Promise<Done>; saveId: (f: FormData) => Promise<PortalIdSaved>; check: () => Promise<Checked>;
}) {
  const [typed, setTyped] = useState("");
  const [answer, setAnswer] = useState<RelayCheck | null>(null);
  const [made, runMake, making] = useActionState(async (_: Done | null, replace: boolean) => {
    const f = new FormData(); if (replace) f.append("replace", "yes");
    const r = await safely(() => makeKey(f), failedDone);
    if (r.ok) setAnswer(null); // a new key: the last check was of the old one
    return r;
  }, null);
  const [saved, runSave, saving] = useActionState(async (_: PortalIdSaved | null, id: string): Promise<PortalIdSaved> => {
    const f = new FormData(); f.append("portalId", id);
    const r = await safely<PortalIdSaved>(() => saveId(f), { ok: false, errors: [ACTION_FAILED] });
    if (r.ok) { setTyped(""); setAnswer(r.check); }
    return r;
  }, null);
  const [, runCheck, checking] = useActionState(async () => {
    const r = await safely(check, { ok: true as const, check: { answer: "unreachable" as const } });
    setAnswer(r.check);
    return null;
  }, null);
  const again = () => { if (!checking) startTransition(() => runCheck()); };
  const idForm = (label: string) => (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); if (!saving) startTransition(() => runSave(typed)); }}>
      <TextInput id="relay-portal-id" name="portalId" label={label} hint="From Boosters Rocket's email: brp_ and 16 letters or digits." autoComplete="off" spellCheck={false}
        value={typed} onChange={(e) => setTyped(e.target.value)} />
      {saved && !saved.ok && <ActionOutcome state={saved} />}
      <p><Button type="submit" busy={saving}>{saving ? "Saving…" : "Save the portal id"}</Button></p>
    </form>
  );
  const copies = publicKey && (
    <>
      <CopyField label="This portal's address" value={address} />
      <CopyField label="This portal's public key" value={publicKey} />
    </>
  );
  const https = addressFits ? null
    : <Notice tone="problem">Boosters Rocket can register only a portal with an https address, and this one is {address}. Whoever installed the portal sets its address (APP_URL). Once it starts with https, {words.comeBack}.</Notice>;
  return (
    <section className="box-section stack" aria-labelledby="relay-stage-h">
      <h3 id="relay-stage-h">{stage === "not_registered" ? "Not registered yet" : stage === "waiting" ? "Waiting for the id" : "Ready to connect"}</h3>
      {stage === "not_registered" && (
        <>
          <p>{words.first}</p>
          <ActionOutcome state={made} />
          <p><Button busy={making} onClick={() => { if (!making) startTransition(() => runMake(false)); }}>{making ? "Making the key…" : "Make this portal's key"}</Button></p>
        </>
      )}
      {stage === "waiting" && (
        <>
          {made?.ok && <ActionOutcome state={made} />}
          <p>Email these to support@boostersrocket.com. Boosters Rocket registers the portal and emails you back its id.</p>
          {copies}
          {mailto && <p><LinkButton plain variant="outlined" href={mailto}>Write the email</LinkButton></p>}
          {https ?? (mayChange ? idForm("Portal id") : <Notice tone="info" live="none">{registrationHeldWords(heldBy, words.comeBack)}</Notice>)}
        </>
      )}
      {stage === "ready" && (
        <>
          <p>{words.ready}</p>
          {next.length > 0 && <div className="row-actions">{next.map((n) => <LinkButton key={n.href} href={n.href}>{n.label}</LinkButton>)}</div>}
          <KeyValue items={[{ key: "id", label: "Portal id", value: <code>{portalId}</code> }]} />
          {copies}
          {https}
          {answer ? <CheckAnswer check={answer} again={again} checking={checking} words={words} />
            : <p><Button variant="outlined" busy={checking} onClick={again}>{checking ? "Checking…" : "Check the registration"}</Button></p>}
          {answer && answer.answer !== "unreachable" && <p><Button variant="text" busy={checking} onClick={again}>{checking ? "Checking…" : "Check again"}</Button></p>}
          {!mayChange && <Notice tone="info" live="none">{registrationHeldWords(heldBy, words.comeBack, "ready")}</Notice>}
          {mayChange && (
            <div className="row-actions">
              {!https && <Drawer param="portal-id" label="Change the portal id" description="Use the new id from Boosters Rocket's email.">{idForm("New portal id")}</Drawer>}
              <ConfirmDialog label="Replace this portal's key" variant="outlined" busyLabel="Making the key…"
                consequence="The saved portal id is cleared, so you'll need to register again before the portal can connect."
                act={async () => { const f = new FormData(); f.append("replace", "yes"); const r = await makeKey(f); if (r.ok) setAnswer(null); return r; }} />
            </div>
          )}
        </>
      )}
      {stage !== "ready" && answer && <CheckAnswer check={answer} again={again} checking={checking} words={words} />}
    </section>
  );
}
