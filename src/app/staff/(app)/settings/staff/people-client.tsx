"use client";
import { ActionOutcome, Notice } from "@/app/components/notice";
import { startTransition, useActionState, useTransition, useState } from "react";
import { emailSetupLinkAction, inviteStaffAction, resetStaffSigninAction, setStaffStatusAction, setStaffRolesAction, renameStaffAction, renameMyselfAction } from "./actions";
import { ACTION_FAILED, safely } from "@/app/components/action-error";
import { usePageAnswer } from "@/app/components/page-answer";
import { ChoiceGroup, ConfirmDialog, LocalTime, StatusBadge } from "@/app/components/ui";
import { STAFF_OLD_PASSKEYS_COPY } from "@/lib/staff/signin/old-passkeys-copy";
import { RoleChecklist, type RoleOption } from "./role-checklist";

type Done = { ok: true; message: string } | { ok: false; errors: string[] };
const failed: Done = { ok: false, errors: [ACTION_FAILED] };

type Ways = { portal: boolean; outside: ("microsoft" | "google")[] };
const accountWords = (o: Ways["outside"]) => (o.length === 2 ? "Microsoft or Google" : o[0] === "microsoft" ? "Microsoft" : "Google");
const outsideWords = (o: Ways["outside"]) => `With ${accountWords(o)}`;

/** Adding someone. A club with both kinds of sign-in is asked which they will use; one with a single kind isn't. */
export function InviteForm({ roles, ways }: { roles: RoleOption[]; ways: Ways }) {
  const asked = ways.portal && ways.outside.length > 0;
  const [way, setWay] = useState(ways.outside.length > 0 ? "outside" : "portal");
  const byLink = ways.portal && (!asked || way === "portal");
  const [state, action, pending] = useActionState(async (_: unknown, f: FormData) =>
    safely(() => inviteStaffAction(f), { ok: false as const, errors: [ACTION_FAILED] }), null);
  return (
    <form action={action} className="stack">
      <label className="field"><span>Name</span><input name="name" required maxLength={100} autoComplete="off" /></label>
      <label className="field"><span>Email</span><input name="email" type="email" required autoComplete="off" /></label>
      {asked && <ChoiceGroup name="way" legend="How will they sign in?" value={way} onChange={setWay} cols={2}
        options={[{ value: "outside", label: outsideWords(ways.outside) }, { value: "portal", label: "With a passkey or a password" }]} />}
      <RoleChecklist key={state?.ok ? `done-${state.id}` : "new"} roles={roles} initial={[]} legend="Roles" idPrefix="invite" />
      {state && !state.ok && <ActionOutcome state={state} />}
      {state?.ok && <Notice tone="done">{state.message}</Notice>}
      {byLink && <p>We&apos;ll email them a link to set up their sign-in. It works for 3 days.</p>}
      {ways.portal && !byLink && <p>They sign in with their {accountWords(ways.outside)} account using this email.</p>}
      <button className="btn" disabled={pending}>{byLink ? "Add and email a set-up link" : "Add to staff"}</button>
    </form>
  );
}

const STATUS_WORDS: Record<string, string> = { invited: "Hasn't signed in yet", active: "Can sign in", disabled: "Sign-in turned off" };

/**
 * A name, with a quiet "Change name" that opens a field and its own Save. With no `id` it is the signed-in person's own
 * name, saved through the action that takes no id, so anyone may change their own name (the staff home can show it too).
 */
export function NameEdit({ id, name }: { id?: string; name: string }) {
  const self = id === undefined;
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(name);
  const [state, run, pending] = useActionState(async () => {
    const r = await safely(() => (id === undefined ? renameMyselfAction(value) : renameStaffAction(id, value)), failed);
    if (r.ok) setEditing(false);
    return r;
  }, null);
  if (!editing) {
    return (
      <div className="staff-name-edit">
        <button type="button" className="btn btn-text" onClick={() => { setValue(name); setEditing(true); }}>{self ? "Change my name" : "Change name"}<span className="visually-hidden">{self ? "" : ` for ${name}`}</span></button>
        {state?.ok && <Notice tone="done">Name saved.</Notice>}
      </div>
    );
  }
  return (
    <form className="staff-name-edit" onSubmit={(e) => { e.preventDefault(); startTransition(() => run()); }}>
      <label className="field"><span>{self ? "Your name" : "Name"}</span>
        <input value={value} onChange={(e) => setValue(e.target.value)} required maxLength={100} autoComplete={self ? "name" : "off"} /></label>
      {state && !state.ok && <ActionOutcome state={state} />}
      <div className="row-actions">
        <button className="btn btn-outlined" disabled={pending}>{pending ? "Saving…" : "Save name"}</button>
        <button type="button" className="btn btn-text" disabled={pending} onClick={() => setEditing(false)}>Cancel</button>
      </div>
    </form>
  );
}

type Signin = { passkey: boolean; oldPasskeys: number; lockedOut: boolean; password: boolean; account: "Microsoft" | "Google" | null; noSignIn: boolean; linkSentAt: string | null; wasReset: boolean; healthReader: boolean };

/** Their sign-in in words. `signin` is null while portal sign-in is off. */
function Standing({ status, signin }: { status: string; signin: Signin | null }) {
  if (signin?.noSignIn && signin.linkSentAt && status !== "disabled") return <span>Hasn&apos;t set up yet. Link emailed <LocalTime iso={signin.linkSentAt} dateOnly />.</span>;
  if (signin?.noSignIn && signin.wasReset && status !== "disabled") return <span>Sign-in reset. No new link emailed yet.</span>;
  if (signin?.lockedOut && status === "active") return <span><StatusBadge tone="late">{STAFF_OLD_PASSKEYS_COPY.rowStatus}</StatusBadge> {(signin.password ? STAFF_OLD_PASSKEYS_COPY.rowCodeOnly : STAFF_OLD_PASSKEYS_COPY.rowLockedOut)(signin.oldPasskeys)}</span>;
  return <span>{STATUS_WORDS[status] ?? status}{signin?.passkey && status === "active" && ". Signs in with a passkey."}{signin?.password && status === "active" && ". Signs in with a password and an authenticator app."}{signin && signin.oldPasskeys > 0 && status === "active" && ` ${STAFF_OLD_PASSKEYS_COPY.rowOld(signin.oldPasskeys)}`}</span>;
}

/** An Admin's reset of someone else's sign-in: why, and that they were called back, before anything goes. Its answer is the page's, since the button is gone once it has worked. */
function ResetSignin({ person, signin }: { person: { id: string; name: string }; signin: Signin }) {
  const say = usePageAnswer();
  return (
    <ConfirmDialog label="Reset sign-in" context={person.name} title={<>Reset {person.name}&apos;s sign-in?</>} busyLabel="Resetting…" answerHere={false}
      consequence="They'll be signed out, and we'll email them a link to set up a new sign-in."
      reason={{ label: "Why? (staff only)", maxLength: 500 }} check="I called them back on a number the club already has"
      act={async (reason) => {
        const r = await resetStaffSigninAction(person.id, reason, true);
        if (r.ok) say?.(r);
        return r;
      }}>
      {signin.account && <p>They can still sign in with their {signin.account} account after this. If someone else is using it, turn off {person.name}&apos;s sign-in instead.</p>}
      {signin.healthReader && <p>They&apos;ll also stop being able to read students&apos; health details, until an Admin chooses them again.</p>}
    </ConfirmDialog>
  );
}

type Person = { id: string; name: string; email: string; status: string; roles: { id: string; name: string }[] };

/**
 * One person: who they are, their roles as ticks with their own Save, then turning their sign-in off, which is quieter
 * than Save. Without Staff.Users.ReadWrite the row shows their roles in words, and a person's own row can still change
 * their own name.
 */
export function PersonRow({ person, roles, signin, canEdit, self }: { person: Person; roles: RoleOption[]; signin: Signin | null; canEdit: boolean; self: boolean }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const run = (fn: () => Promise<{ ok: boolean; error?: string }>, done: string) => start(async () => {
    const r = await safely(fn, { ok: false, error: ACTION_FAILED });
    setError(r.ok ? null : r.error ?? ACTION_FAILED);
    setSaved(r.ok ? done : null);
  });
  const heldKey = person.roles.map((r) => r.id).sort().join(",");
  const disabled = person.status === "disabled";
  return (
    <li className="staff-person">
      <div className="who">
        <b>{person.name}</b>{self && <span>That&apos;s you</span>}
        <span>{person.email}</span>
        <Standing status={person.status} signin={signin} />
        {(canEdit || self) && <NameEdit key={person.name} id={self ? undefined : person.id} name={person.name} />}
      </div>
      {canEdit
        ? <form className="staff-roles" action={(f) => run(() => setStaffRolesAction(person.id, f), "Roles saved.")}>
            <RoleChecklist key={heldKey} roles={roles} initial={person.roles.map((r) => r.id)} legend={`Roles for ${person.name}`} idPrefix={person.id} />
            <button className="btn btn-outlined" disabled={pending}>Save roles<span className="visually-hidden"> for {person.name}</span></button>
          </form>
        : <p>{person.roles.map((r) => r.name).join(", ") || "No roles"}</p>}
      {canEdit && <div>
        {signin?.noSignIn && !disabled && <button type="button" className="btn btn-outlined" disabled={pending}
          onClick={() => run(async () => {
            const r = await emailSetupLinkAction(person.id);
            return r.ok ? { ok: true } : { ok: false, error: r.errors.join(" ") };
          }, "Set-up link emailed.")}>
          {signin.linkSentAt || signin.wasReset ? "Email a new link" : "Email a set-up link"}<span className="visually-hidden"> to {person.name}</span></button>}
        {signin && !signin.noSignIn && !disabled && !self && <ResetSignin person={{ id: person.id, name: person.name }} signin={signin} />}
        <button type="button" className="btn btn-text" disabled={pending}
          onClick={() => run(() => setStaffStatusAction(person.id, disabled ? "active" : "disabled"), disabled ? "Sign-in turned back on." : "Sign-in turned off.")}>
          {disabled ? "Turn sign-in back on" : "Turn off sign-in"}<span className="visually-hidden"> for {person.name}</span></button>
      </div>}
      {error && <Notice tone="problem">{error}</Notice>}
      {saved && !error && <Notice tone="done">{saved}</Notice>}
    </li>
  );
}
