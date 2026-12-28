"use client";
import { ActionOutcome, Notice } from "@/app/components/notice";
import { startTransition, useActionState, useState, type ReactNode } from "react";
import { Button, ChoiceGroup, ConfirmDialog, type Confirmed, LinkButton } from "@/app/components/ui";
import { ACTION_FAILED, safely } from "@/app/components/action-error";
import type { MembershipShape, TypeRow } from "@/plugins/quickbooks/books/shape";
import type { ShapePreview } from "@/plugins/quickbooks/books/queries";
import type { QboMode } from "@/lib/db/schema";
import type { RegistrationWords } from "../connect/registration-form";
import { STEP2_WORDS, SWITCH_WORDS } from "./switch-words";

// These forms deliberately use no form `action`/`formAction`. React 19 calls the form's native reset() after
// such an action, and a reset puts every control back to its mount-time value while component state keeps the
// new one, so a later press would send the reverted values. Instead the state is the only source of truth: a
// `type="button"` builds the FormData from state and calls the dispatch from useActionState inside
// startTransition, which does not request a reset (only startHostTransition, used for form actions, does).

type Saved = { ok: true } | { ok: false; errors: string[] };
const failed = { ok: false as const, errors: [ACTION_FAILED] };
const Errors = ({ errors }: { errors: string[] }) => <ActionOutcome state={{ ok: false, errors }} />;
const noSubmit = (e: { preventDefault: () => void }) => e.preventDefault();

export type AppKeys = { clientId: string; clientSecret: string; environment: "sandbox" | "production" };
/** The fields saveQboAppAction reads. A blank secret is sent blank, which keeps the saved one. */
export function appKeysFormData(k: AppKeys): FormData {
  const f = new FormData();
  f.append("clientId", k.clientId); f.append("clientSecret", k.clientSecret); f.append("environment", k.environment);
  return f;
}

/** Step 1: the Intuit app's keys. A saved secret is never sent here; a blank field keeps it. */
export function AppKeysForm({ configured, clientId: savedId, environment: savedEnvironment, save }: {
  configured: boolean; clientId: string | null; environment: "sandbox" | "production" | null; save: (f: FormData) => Promise<Saved>;
}) {
  const [clientId, setClientId] = useState(savedId ?? "");
  const [clientSecret, setClientSecret] = useState(""); // never initialized from props: there is no secret to give it
  const [environment, setEnvironment] = useState<"sandbox" | "production">(savedEnvironment ?? "sandbox");
  const [state, run, pending] = useActionState(async (_: Saved | null, keys: AppKeys) => {
    const r = await safely(() => save(appKeysFormData(keys)), failed);
    if (r.ok) setClientSecret("");
    return r;
  }, null);
  return (
    <form onSubmit={noSubmit} className="stack">
      <label className="field"><span>Client ID</span>
        <input name="clientId" required autoComplete="off" spellCheck={false} value={clientId} onChange={(e) => setClientId(e.target.value)} /></label>
      <label className="field"><span>Client secret{configured ? " (leave blank to keep the saved one)" : ""}</span>
        <input name="clientSecret" type="password" autoComplete="new-password" required={!configured} value={clientSecret} onChange={(e) => setClientSecret(e.target.value)} /></label>
      <fieldset className="field"><legend>Which QuickBooks</legend>
        <label><input type="radio" name="environment" value="sandbox" checked={environment === "sandbox"} onChange={() => setEnvironment("sandbox")} /> Sandbox (Intuit&apos;s test companies, with the app&apos;s Development keys)</label>
        <label><input type="radio" name="environment" value="production" checked={environment === "production"} onChange={() => setEnvironment("production")} /> Production (the club&apos;s real books, with the app&apos;s Production keys)</label>
      </fieldset>
      {state && !state.ok && <Errors errors={state.errors} />}
      {state?.ok && <Notice tone="done">Saved. <LinkButton plain href="/staff/settings/quickbooks/setup?step=connect">Next: connect to QuickBooks</LinkButton></Notice>}
      <button type="button" className="btn" disabled={pending} onClick={() => startTransition(() => run({ clientId, clientSecret, environment }))}>{pending ? "Saving…" : "Save"}</button>
    </form>
  );
}

type PreviewResult = { ok: true; preview: ShapePreview } | { ok: false; errors: string[] };
type ShapeSaved = { ok: true; refreshed: boolean } | { ok: false; errors: string[] };
const names = (list: string[], total: number) => (list.length ? ` (${list.join(", ")}${total > list.length ? ", and more" : ""})` : "");

export type ShapeChoice = { kind: "flat" | "layered"; family: string; student: string; parent: string; members: string[] };
/** The fields previewShapeAction and saveShapeAction read; nothing for the kind that isn't chosen. Preview and Save both use it. */
export function shapeFormData(c: ShapeChoice): FormData {
  const f = new FormData();
  f.append("kind", c.kind);
  if (c.kind === "layered") { f.append("family", c.family); f.append("student", c.student); f.append("parent", c.parent); }
  else for (const m of c.members) f.append("members", m);
  return f;
}
/** Whether two choices would send the same thing: only the fields of the chosen kind count, and member order doesn't. */
export function sameChoice(a: ShapeChoice, b: ShapeChoice): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "layered") return a.family === b.family && a.student === b.student && a.parent === b.parent;
  const x = [...a.members].sort(), y = [...b.members].sort();
  return x.length === y.length && x.every((m, i) => m === y[i]);
}

type Previewed = { choice: ShapeChoice; result: PreviewResult };

/** Step 3: flat or layered, chosen from the customer types found, with a preview before saving. */
export function ShapeForm({ types, shape, preview, save }: {
  types: TypeRow[]; shape: MembershipShape | null; preview: (f: FormData) => Promise<PreviewResult>; save: (f: FormData) => Promise<ShapeSaved>;
}) {
  const layered = shape?.kind === "layered" ? shape : null, flat = shape?.kind === "flat" ? shape : null;
  const [kind, setKind] = useState<"flat" | "layered">(shape?.kind ?? "layered");
  const [family, setFamily] = useState(layered?.familyTypeId ?? "");
  const [student, setStudent] = useState(layered?.studentTypeId ?? "");
  const [parent, setParent] = useState(layered?.parentTypeId ?? "");
  const [members, setMembers] = useState<string[]>(flat?.memberTypeIds ?? []);
  const choice: ShapeChoice = { kind, family, student, parent, members };
  const [seen, runPreview, previewing] = useActionState(async (_: Previewed | null, c: ShapeChoice): Promise<Previewed> => ({ choice: c, result: await safely(() => preview(shapeFormData(c)), failed) }), null);
  const [saved, runSave, saving] = useActionState(async (_: ShapeSaved | null, c: ShapeChoice) => safely(() => save(shapeFormData(c)), failed), null);
  const pick = (name: string, label: string, value: string, set: (v: string) => void, optional: boolean) => (
    <label className="field"><span>{label}</span>
      <select name={name} value={value} onChange={(e) => set(e.target.value)} required={!optional}>
        <option value="">{optional ? "Not identified in QuickBooks" : "Choose a type"}</option>
        {types.map((t) => <option key={t.qboId} value={t.qboId}>{t.name}</option>)}
      </select></label>
  );
  const current = seen && sameChoice(seen.choice, choice);
  const p = seen && current && seen.result.ok ? seen.result.preview : null;
  return (
    <form className="stack" onSubmit={noSubmit}>
      <fieldset className="field"><legend>How is the club&apos;s membership laid out in QuickBooks?</legend>
        <label><input type="radio" name="kind" value="layered" checked={kind === "layered"} onChange={() => setKind("layered")} /> Layered: a family customer, with its students and parents as sub-customers under it</label>
        <label><input type="radio" name="kind" value="flat" checked={kind === "flat"} onChange={() => setKind("flat")} /> Flat: each member is a customer of their own</label>
      </fieldset>
      {kind === "layered" ? (
        <>
          {pick("family", "A family is a customer of this type", family, setFamily, false)}
          {pick("student", "A student is a sub-customer of this type", student, setStudent, true)}
          {pick("parent", "A parent is a sub-customer of this type", parent, setParent, true)}
        </>
      ) : (
        <fieldset className="field"><legend>A member is a customer of any of these types</legend>
          {types.map((t) => <label key={t.qboId}><input type="checkbox" name="members" value={t.qboId} checked={members.includes(t.qboId)} onChange={(e) => setMembers((m) => (e.target.checked ? [...m, t.qboId] : m.filter((x) => x !== t.qboId)))} /> {t.name}</label>)}
        </fieldset>
      )}
      {seen && current && !seen.result.ok && <Errors errors={seen.result.errors} />}
      {seen && !current && <Notice tone="info">The choice has changed since this preview. Select Preview again to see what it would show.</Notice>}
      {p && (
        <div role="status" className="stack">
          <p><b>With this choice the portal would show:</b></p>
          {seen?.choice.kind === "layered" ? (
            <ul>
              <li>{p.families} families{names(p.samples.families, p.families)}</li>
              <li>{p.students} students{names(p.samples.students, p.students)}</li>
              <li>{p.parents} parents{names(p.samples.parents, p.parents)}</li>
              <li>{p.outside} customers outside the portal</li>
            </ul>
          ) : (
            <ul><li>{p.members} members{names(p.samples.members, p.members)}</li><li>{p.outside} customers outside the portal</li></ul>
          )}
          <p className="hint">If that isn&apos;t what you expect, change the choice and preview again before saving.</p>
        </div>
      )}
      {saved && !saved.ok && <Errors errors={saved.errors} />}
      {saved?.ok && <Notice tone="done">Saved. {saved.refreshed ? "The roster was read again with this shape." : "The roster couldn't be read again just now; it will be on the next refresh."} <LinkButton plain variant="outlined" size="sm" href="/staff/settings/quickbooks">Back to QuickBooks settings</LinkButton></Notice>}
      <div className="row-actions">
        <button type="button" className="btn btn-outlined" disabled={previewing || saving} onClick={() => startTransition(() => runPreview(choice))}>{previewing ? "Counting…" : "Preview"}</button>
        <button type="button" className="btn" disabled={previewing || saving} onClick={() => startTransition(() => runSave(choice))}>{saving ? "Saving…" : "Save this shape"}</button>
      </div>
    </form>
  );
}

type Disconnected = { ok: true; revoked: boolean } | { ok: false; error: string };
/** What the view says after a disconnect. When Intuit didn't confirm, the portal's access may still stand there. */
export function disconnectedNote(revoked: boolean): string {
  const kept = "The roster stays as it was last read, and is marked as no longer current.";
  return revoked ? `Disconnected. ${kept}` : `Disconnected here, but Intuit didn't confirm that it canceled the portal's access. ${kept}`;
}
/** What Disconnect says about other portals that hold the same grant (spec §3 and §5, Disconnect). */
export const DISCONNECT_WORDS = {
  relayWarning: "Other portals connected to this QuickBooks company through Boosters Rocket may be disconnected too, such as a trial copy of this portal.",
  relayAck: "I understand other portals on this company through Boosters Rocket may be disconnected too.",
  ownApp: "Another portal using this same Intuit app for this company is disconnected too.",
  consequence: "The portal stops reading QuickBooks. The last roster stays, marked as no longer current.",
} as const;

/**
 * On the view: what a disconnect ends, in one sentence by the button, and the button, which asks again in a
 * ConfirmDialog. It stays mounted when the page comes back disconnected, so it can say so: the page renders it whether
 * or not QuickBooks is connected. `warning`, when given, is shown above the button while connected. `through` is which
 * app issued the tokens held: through Boosters Rocket the Admin must tick the acknowledgement in the dialog first (its
 * button is aria-disabled until then, and the server refuses without it, and answers a page drawn for another app than
 * the one holding the tokens now that it is out of date); with the club's own app, one line says what else it ends.
 */
export function Disconnect({ connected, disconnect, warning, through }: {
  connected: boolean; disconnect: (f: FormData) => Promise<Disconnected>; warning?: string; through: QboMode | null;
}) {
  const relay = through === "relay";
  const [done, setDone] = useState<boolean | null>(null); // revoked, once a disconnect went through
  if (!connected) return done !== null ? <Notice tone="done">{disconnectedNote(done)}</Notice> : null;
  const act = async (): Promise<Confirmed> => {
    // `drawnFor`: the app this page was drawn for, so the server can tell a page that showed no box from one that did.
    // Through the relay the dialog's press is usable only once its box is ticked, so a press is the acknowledgement.
    const f = new FormData(); f.append("drawnFor", through ?? "none"); if (relay) f.append("ack", "yes");
    const r = await disconnect(f);
    if (!r.ok) return { ok: false, errors: [r.error] };
    setDone(r.revoked);
    return { ok: true, message: disconnectedNote(r.revoked) };
  };
  return (
    <div className="stack">
      {warning && <Notice tone="warning" live="none">{warning}</Notice>}
      <p>{relay ? DISCONNECT_WORDS.relayWarning : DISCONNECT_WORDS.ownApp}</p>
      <ConfirmDialog label="Disconnect QuickBooks" busyLabel="Disconnecting…" consequence={DISCONNECT_WORDS.consequence}
        check={relay ? DISCONNECT_WORDS.relayAck : undefined} act={act} />
    </div>
  );
}

type Done = { ok: true; message: string } | { ok: false; errors: string[] };
const failedDone: Done = { ok: false, errors: [ACTION_FAILED] };
const MODES: { value: QboMode; label: string; hint: string }[] = [
  { value: "relay", label: "Connect through Boosters Rocket", hint: "The usual way: register this portal once by email, then sign in to Intuit. The club needs no Intuit app of its own." },
  { value: "own_app", label: "Use our own Intuit app", hint: "For a club that has registered an app with Intuit itself: its Client ID and secret go here." },
];

/**
 * Step 1, "How to connect". The choice shows its own part of the step underneath (`relay` or `ownApp`) as soon as it is
 * picked; saving it is one press. The club's own app is saved with its keys (saving them is the choice), so with none
 * saved yet that choice has no press of its own. Leaving the relay while connected through it is refused here and on
 * the server.
 */
export function ConnectModeForm({ saved, keysSaved, relayConnected, save, relay, ownApp }: {
  saved: QboMode; keysSaved: boolean; relayConnected: boolean; save: (f: FormData) => Promise<Done>; relay: ReactNode; ownApp: ReactNode;
}) {
  const [mode, setMode] = useState<QboMode>(saved);
  const [state, run, pending] = useActionState(async (_: Done | null, m: QboMode) => {
    const f = new FormData(); f.append("mode", m);
    return safely(() => save(f), failedDone);
  }, null);
  const blocked = mode === "own_app" && relayConnected;
  const pressable = mode !== saved && !blocked && (mode === "relay" || keysSaved);
  return (
    <div className="stack">
      <ChoiceGroup name="mode" legend="How the portal connects to QuickBooks" options={MODES} value={mode} onChange={(v) => setMode(v === "own_app" ? "own_app" : "relay")} cols={1} />
      {mode !== saved && !blocked && !pressable && <Notice tone="info">Save the Intuit app&apos;s keys below to use the club&apos;s own app. Saving them saves this choice too.</Notice>}
      {pressable && <p><Button busy={pending} onClick={() => { if (!pending) startTransition(() => run(mode)); }}>{pending ? "Saving…" : "Save this choice"}</Button></p>}
      <ActionOutcome state={state} />
      {blocked
        ? <Notice tone="warning">QuickBooks is connected through Boosters Rocket. Disconnect first, from QuickBooks settings, then choose the club&apos;s own Intuit app. <LinkButton plain variant="tonal" size="sm" href="/staff/settings/quickbooks">QuickBooks settings</LinkButton></Notice>
        : mode === "relay" ? relay : ownApp}
    </div>
  );
}

/**
 * The registration's words in step 1, where it is QuickBooks' first step: the same form as Settings, Boosters Rocket
 * Connect draws (../connect/registration-form.tsx), in words about QuickBooks.
 */
export const QBO_REGISTRATION_WORDS: RegistrationWords = {
  first: "Boosters Rocket connects the portal to QuickBooks once it knows this portal. First the portal makes its own key: a public half to send to Boosters Rocket, and a private half that never leaves this server.",
  ready: "The portal is registered with Boosters Rocket. Next, connect to QuickBooks in step 2.",
  environments: { production: "to the club's real books", sandbox: "to Intuit sandbox (test) companies" },
  noEnvironment: "Boosters Rocket hasn't allowed it to connect to any QuickBooks yet. Email support@boostersrocket.com.",
  comeBack: "come back to this step",
};

const ENVIRONMENTS: { value: "production" | "sandbox"; label: string; hint: string }[] = [
  { value: "production", label: "The club's real books", hint: "The club's own QuickBooks Online company." },
  { value: "sandbox", label: "An Intuit sandbox (test) company", hint: "One of the test companies Intuit gives a developer account, for trying the portal out." },
];

/**
 * "Which QuickBooks" through Boosters Rocket, sent as the form's `environment`: the club's real books or an Intuit
 * sandbox company, the saved one chosen first. Step 2's form and the switch page's (the owner's finding of 2026-11-25)
 * both draw it, inside their own plain form. While connected (`locked`), the other can't be chosen (the server refuses
 * it too): connecting again renews the one connected. It is given only what it shows. Step 2 passes `value` and
 * `onChange` to hold the choice itself, since its company question follows it.
 */
export function WhichQuickBooks({ environment, locked = false, value, onChange }: {
  environment: "production" | "sandbox" | null; locked?: boolean; value?: "production" | "sandbox"; onChange?: (v: "production" | "sandbox") => void;
}) {
  const [own, setOwn] = useState<"production" | "sandbox">(environment ?? "production");
  const chosen = value ?? own;
  const options = ENVIRONMENTS.map((o) => ({ ...o, disabled: locked && o.value !== environment }));
  return (
    <ChoiceGroup name="environment" legend="Which QuickBooks" hint={locked ? "To connect the other, disconnect first, from QuickBooks settings." : undefined}
      options={options} value={chosen} onChange={(v) => { const e = v === "sandbox" ? "sandbox" : "production"; setOwn(e); onChange?.(e); }} cols={1} />
  );
}

/**
 * What step 2 asks while nothing is connected and the roster names a company (the owner's finding of 2026-11-25):
 * whether this is that company again or a different one. `companyName` is QuickBooks text, drawn as text only;
 * `rosterEnvironment` which QuickBooks the families were read from, null when no read recorded it; `ends` and `kept`
 * the switch page's lists, in its words, shown once "A different company" is chosen.
 */
export type CompanyQuestion = { companyName: string | null; rosterEnvironment: "production" | "sandbox" | null; ends: string[]; kept: string[] };

/**
 * Step 2's form, in either mode: through Boosters Rocket, which QuickBooks (WhichQuickBooks); with `question`, which
 * company (CompanyQuestion), and for a different one the switch page's lists and its checkbox; then the one press,
 * "Connect to QuickBooks", a plain form post that ends in a redirect (beginConnectAction, which checks all of it
 * again). A QuickBooks other than the roster company's (chosen through Boosters Rocket, or the one the club's own app's
 * keys are for, `ownAppEnvironment`) makes it a different company, and "the same company" can't be chosen. It is given
 * only what it shows.
 */
export function ConnectForm({ relay, environment, locked, ownAppEnvironment, question, begin }: {
  relay: boolean; environment: "production" | "sandbox" | null; locked: boolean; ownAppEnvironment: "production" | "sandbox" | null;
  question: CompanyQuestion | null; begin: (f: FormData) => Promise<void>;
}) {
  const [chosenEnv, setChosenEnv] = useState<"production" | "sandbox">(environment ?? "production");
  const [company, setCompany] = useState<"" | "same" | "different">("");
  const connecting = relay ? chosenEnv : ownAppEnvironment;
  const forced = question !== null && question.rosterEnvironment !== null && connecting !== null && connecting !== question.rosterEnvironment;
  const effective = forced ? "different" : company;
  const options = [
    { value: "same", label: STEP2_WORDS.same(question?.companyName ?? null), hint: STEP2_WORDS.sameHint, disabled: forced },
    { value: "different", label: STEP2_WORDS.different, hint: STEP2_WORDS.differentHint },
  ];
  return (
    <form action={begin} className="stack">
      {relay && <WhichQuickBooks environment={environment} locked={locked} value={chosenEnv} onChange={setChosenEnv} />}
      {question && (
        <>
          <ChoiceGroup name="company" legend={STEP2_WORDS.legend} options={options} value={effective} onChange={(v) => setCompany(v === "same" ? "same" : "different")} cols={1} />
          {forced && question.rosterEnvironment && connecting && <p>{STEP2_WORDS.forced(question.rosterEnvironment, connecting, relay)}</p>}
          {question.rosterEnvironment === null && <p className="hint">{STEP2_WORDS.unknown}</p>}
          {effective === "different" && (
            <section className="stack" aria-labelledby="step2-ends-h">
              <h3 id="step2-ends-h">{SWITCH_WORDS.endsTitle}</h3>
              <ul className="notice-list">{question.ends.map((w) => <li key={w}>{w}</li>)}</ul>
              <h3>{SWITCH_WORDS.keptTitle}</h3>
              <ul className="notice-list">{question.kept.map((w) => <li key={w}>{w}</li>)}</ul>
              <p>{SWITCH_WORDS.backup}</p>
              <fieldset className="checks"><legend>Confirm</legend>
                <label><input type="checkbox" name="confirm" value="yes" required /> {SWITCH_WORDS.confirm}</label>
              </fieldset>
            </section>
          )}
        </>
      )}
      <p><Button type="submit">Connect to QuickBooks</Button></p>
    </form>
  );
}
