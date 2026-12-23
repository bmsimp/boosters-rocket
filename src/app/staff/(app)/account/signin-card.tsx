"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { staffAuthClient } from "@/lib/auth/client";
import { ACTION_FAILED, safely } from "@/app/components/action-error";
import { ActionOutcome, Button, ConfirmDialog, Drawer, Field, LinkButton, List, ListRow, LocalTime, Notice, TextInput } from "@/app/components/ui";
import type { MyPasskey, MySignin } from "@/lib/staff/signin/account";
import { STAFF_ACCOUNT_COPY as COPY } from "@/lib/staff/signin/account-copy";
import { STAFF_SIGNIN_COPY } from "@/lib/staff/signin/copy";
import { passkeysWork, readCeremony, toSetUpAction } from "../../sign-in/ceremony";
import { AppScan, CodesToKeep, type AppToScan } from "../../sign-in/shown-once";
import { addMyPasskeyAction, changeMyPasswordAction, finishMyNewAppAction, newMyBackupCodesAction, proveWithPasskeyAction, proveWithPasswordAction, removeMyPasskeyAction, renameMyPasskeyAction,
  signOutEverywhereAction, startMyNewAppAction } from "./signin-actions";

type No = { ok: false; errors: string[]; prove?: true };
type Said = { ok: true; message: string } | No;
type Codes = { ok: true; message: string; codes: string[] };
const no = (error: string): No => ({ ok: false, errors: [error] });
const failed = no(ACTION_FAILED);
/** A change whose answer never came: it may have gone through, so the words don't say it didn't. */
const unsure = no(COPY.unsure), HELD_ALREADY = "ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED";
type Portal = Extract<MySignin, { kind: "portal" }>;

/**
 * Portal sign-in on Your account: the person's ways in, and what they can change. Until they show it's them, the changes
 * are left out and the way to show it is here instead; a passkey's name and Sign out everywhere never wait for it. One
 * component draws every answer, so an answer outlives the row or the form it came from. New backup codes take the place of
 * everything until they are saved, and a press that ended this session leaves only its answer and the way to sign in.
 */
export function SignInCard({ signin }: { signin: Portal }) {
  const router = useRouter();
  const [answer, setAnswer] = useState<Said | null>(null);
  const [codes, setCodes] = useState<Codes | null>(null);
  const [out, setOut] = useState<string | null>(null);
  // The server asked for a proof the page thought it had: it is asked for here, whatever the page was drawn with.
  const [askAgain, setAskAgain] = useState(false);
  const line = useRef<HTMLDivElement>(null);
  // The answer takes the focus: at once, or when the dialog its press was in has closed and given the focus back, or is gone.
  useEffect(() => {
    const put = () => line.current?.focus();
    const dialog = document.querySelector("dialog:modal");
    if (!dialog) { put(); return; }
    dialog.addEventListener("close", put, { once: true });
    // One drawn away with its row or its button (a new passkey asks for the proof again) sends no close.
    const gone = new MutationObserver(() => { if (!dialog.isConnected) { gone.disconnect(); put(); } });
    gone.observe(document.body, { childList: true, subtree: true });
    return () => { gone.disconnect(); dialog.removeEventListener("close", put); };
  }, [answer, codes, out]);

  /** An answer drawn here: what went through, and a proof that has run out, whose page is drawn again to ask for one. */
  const tell = <R extends { ok: true; message: string } | No>(r: R): R => {
    if (r.ok) setAnswer({ ok: true, message: r.message });
    else if (r.prove) { setAnswer(r); setAskAgain(true); router.refresh(); }
    return r;
  };
  const showCodes = (r: Codes | No) => { if (!r.ok) return tell(r); setAnswer(null); setCodes(r); return r; };
  const leave = (r: Said) => { if (!r.ok) return tell(r); setOut(r.message); return r; };

  if (out !== null) return <div className="stack signed-out"><Notice tone="done" ref={line} tabIndex={-1}>{out}</Notice><p><LinkButton size="lg" plain href="/staff/sign-in">{COPY.toSignIn}</LinkButton></p></div>;
  if (codes) {
    return (
      <div className="stack">
        <Notice tone="done" ref={line} tabIndex={-1}>{codes.message}</Notice>
        <CodesToKeep codes={codes.codes} done={COPY.codesDone} onSaved={() => { setCodes(null); router.refresh(); }} />
      </div>
    );
  }
  const { passkeys, password, app, codesLeft, stay } = signin, proved = signin.proved && !askAgain;
  return (
    <div className="stack">
      <ActionOutcome ref={line} state={answer} />
      {!proved && <ShowItsYou passkey={passkeys.length > 0} password={password && app !== null} onProved={(message) => { setAskAgain(false); setAnswer({ ok: true, message }); }} />}
      <List label={COPY.title} className="list-under">
        {passkeys.map((k) => (
          <ListRow key={k.id} title={<span className="passkey-name">{nameOf(k)}</span>}
            meta={[...(k.name ? [COPY.passkey, <span key="a">{COPY.added} <LocalTime iso={k.createdAt} dateOnly /></span>] : []),
              k.lastUsedAt ? <span key="u">{COPY.lastUsed} <LocalTime iso={k.lastUsedAt} /></span> : COPY.notUsed]}
            action={<>
              <Rename passkey={k} tell={tell} />
              {proved && !stay.includes(k.id) && <ConfirmDialog label={COPY.remove} context={nameOf(k)}
                consequence={<>{COPY.removeStart} <span className="passkey-name">{k.name ?? <>{COPY.removeUnnamed} <LocalTime iso={k.createdAt} dateOnly /></>}</span> {COPY.removeEnd}</>} busyLabel={COPY.removing} size="sm" answerHere={false}
                act={async () => tell(await safely<Said>(() => removeMyPasskeyAction(k.id), unsure))} />}
            </>}
            detail={proved && stay.includes(k.id) ? <p>{COPY.lastWay}</p> : undefined} />
        ))}
        {password && <ListRow title={COPY.password} action={proved && <ChangePassword leave={leave} />} />}
        {app && <ListRow title={COPY.app} meta={<>{COPY.appSetUp} <LocalTime iso={app.createdAt} dateOnly /></>} action={proved && <NewApp showCodes={showCodes} />} />}
        {app && <ListRow title={COPY.codes} meta={COPY.codesLeft(codesLeft)} action={proved && (
          <ConfirmDialog label={COPY.newCodes} consequence={COPY.newCodesConsequence} busyLabel={COPY.newCodesBusy} variant="outlined" size="sm" answerHere={false}
            act={async () => showCodes(await safely<Codes | No>(() => newMyBackupCodesAction(), unsure))} />)} />}
      </List>
      <div className="row-actions">
        {proved && <AddPasskey tell={tell} />}
        <ConfirmDialog label={COPY.everywhere} consequence={COPY.everywhereConsequence} busyLabel={COPY.everywhereBusy} variant="outlined" answerHere={false}
          act={async () => leave(await safely<Said>(() => signOutEverywhereAction(), unsure))} />
      </div>
    </div>
  );
}

/** A passkey's own name, or when it was added. */
const nameOf = (k: MyPasskey): ReactNode => k.name ?? <>{COPY.noName} <LocalTime iso={k.createdAt} dateOnly /></>;

/** A press's own state: whether it is running, and why it didn't go through, or `lost` when no answer came. `done` runs once one that went through is drawn, no longer busy. */
function usePress(done?: () => void, lost: No = failed) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<No | null>(null);
  const [through, setThrough] = useState(0);
  const last = useRef(done);
  useEffect(() => { last.current = done; });
  useEffect(() => { if (through > 0) last.current?.(); }, [through]);
  const press = async <R extends { ok: true } | No>(act: () => Promise<R>): Promise<R | null> => {
    if (busy) return null;
    setBusy(true); setProblem(null);
    const r = await safely<R | No>(act, lost);
    setBusy(false);
    if (!r.ok) { setProblem(r); return null; }
    setThrough((n) => n + 1);
    return r as R;
  };
  return { busy, problem, press };
}

/** Whether this browser can use a passkey (`get`) or add one (`create`); known only after mount, so it is assumed at first. */
function usePasskeysHere(how: "get" | "create"): boolean {
  const [here, setHere] = useState(true);
  useEffect(() => {
    /* eslint-disable-next-line react-hooks/set-state-in-effect */
    setHere(passkeysWork(window as unknown as Parameters<typeof passkeysWork>[0], how));
  }, [how]);
  return here;
}

/** Runs a browser's passkey prompt, whose answer goes to `act`; every other end is put in words. */
async function ceremony(prompt: () => Promise<unknown>, words: { cancelled: string; failed: string; held?: string }): Promise<Said> {
  try {
    const came = (await prompt()) as Parameters<typeof readCeremony>[0];
    // A device that holds one already: readCeremony() reads every `ERROR_` code as a cancel, so it is looked for first.
    if (words.held && came?.error?.code === HELD_ALREADY) return no(words.held);
    const r = readCeremony<Said>(came);
    // A 404 for the challenge: the proof has run out, or the sign-in is over.
    return r.kind === "answer" ? r.body : r.kind === "cancelled" ? no(words.cancelled) : r.status === 404 ? { ...no(COPY.proveAgain), prove: true } : no(r.status === 429 ? COPY.tooManyTries : words.failed);
  } catch { return no(words.failed); }
}

/** "Show it's you", with one of their passkeys, or their password and a code. */
function ShowItsYou({ passkey, password, onProved }: { passkey: boolean; password: boolean; onProved: (message: string) => void }) {
  const here = usePasskeysHere("get");
  const { busy, problem, press } = usePress();
  const [word, setWord] = useState("");
  const [code, setCode] = useState("");
  const [way, setWay] = useState<"passkey" | "password">("passkey");
  const done = (r: Said | null) => { if (r?.ok) onProved(r.message); };
  const byPasskey = () => { if (!busy) setWay("passkey"); return press(() => ceremony(() => staffAuthClient.signIn.passkey({ fetchOptions: toSetUpAction((response) => safely<Said>(() => proveWithPasskeyAction(response), failed)) }),
    { cancelled: COPY.passkeyCancelled, failed: COPY.passkeyRejected })).then(done); };
  return (
    <section className="stack" aria-labelledby="prove-h">
      <h3 id="prove-h">{COPY.proveTitle}</h3>
      <p>{COPY.proveLede}</p>
      <ActionOutcome state={problem} />
      {passkey && (here ? <p><Button busy={busy && way === "passkey"} onClick={() => void byPasskey()}>{busy && way === "passkey" ? COPY.provePasskeyBusy : COPY.provePasskey}</Button></p> : <Notice tone="info" live="none">{STAFF_SIGNIN_COPY.passkeyUnsupported}</Notice>)}
      {password && (
        <form className="stack" onSubmit={(e) => { e.preventDefault(); if (!busy) setWay("password"); void press(() => proveWithPasswordAction(word, code)).then(done); }}>
          <TextInput id="prove-password" label={COPY.password} type="password" autoComplete="current-password" required maxLength={1024} value={word} onChange={(e) => setWord(e.target.value)} />
          <TextInput id="prove-code" label={COPY.proveCode} autoComplete="one-time-code" required maxLength={40} value={code} onChange={(e) => setCode(e.target.value)} />
          <p><Button type="submit" variant={passkey ? "outlined" : "filled"} busy={busy && way === "password"}>{busy && way === "password" ? COPY.checking : COPY.provePassword}</Button></p>
        </form>
      )}
    </section>
  );
}

/** Closes the Drawer that is open, as its own Close does. */
const closeDrawer = () => document.querySelector<HTMLElement>("dialog.sheet[open] .sheet-close")?.click();

function AddPasskey({ tell }: { tell: (r: Said) => Said }) {
  const here = usePasskeysHere("create");
  const [name, setName] = useState("");
  const { busy, problem, press } = usePress(() => { setName(""); closeDrawer(); });
  const add = () => press(async () => tell(await ceremony(
    () => staffAuthClient.passkey.addPasskey({ context: "account", fetchOptions: toSetUpAction((response) => safely<Said>(() => addMyPasskeyAction(name, response), unsure)) }),
      { cancelled: COPY.addCancelled, failed: COPY.addFailed, held: COPY.addHeldAlready })));
  return (
    <Drawer param="signin" value="add-passkey" label={COPY.addPasskey} description={COPY.addLede} variant="filled" busy={busy}>
      {here ? (
        <form className="stack" onSubmit={(e) => { e.preventDefault(); void add(); }}>
          <TextInput id="new-passkey-name" label={COPY.name} hint={COPY.nameHint} maxLength={50} autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} />
          <ActionOutcome state={problem} />
          <Button type="submit" size="lg" busy={busy}>{busy ? COPY.adding : COPY.addThis}</Button>
        </form>
      ) : <Notice tone="info" live="none">{COPY.addUnsupported}</Notice>}
    </Drawer>
  );
}

function Rename({ passkey, tell }: { passkey: MyPasskey; tell: (r: Said) => Said }) {
  const { busy, problem, press } = usePress(closeDrawer);
  const [name, setName] = useState(passkey.name ?? "");
  const save = () => press(async () => tell(await renameMyPasskeyAction(passkey.id, name)));
  return (
    <Drawer param="rename" value={passkey.id} label={<>{COPY.rename}<span className="visually-hidden">: {nameOf(passkey)}</span></>} title={COPY.renameTitle} variant="text" size="sm" busy={busy}>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <TextInput id={`rename-${passkey.id}`} label={COPY.newName} maxLength={50} autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} />
        <ActionOutcome state={problem} />
        <Button type="submit" size="lg" busy={busy}>{busy ? COPY.savingName : COPY.saveName}</Button>
      </form>
    </Drawer>
  );
}

function ChangePassword({ leave }: { leave: (r: Said) => Said }) {
  const { busy, problem, press } = usePress(undefined, unsure);
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  return (
    <Drawer param="signin" value="password" label={COPY.changePassword} description={COPY.changePasswordLede} size="sm" busy={busy}>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); void press(async () => leave(await changeMyPasswordAction(password, again))); }}>
        <p className="help" id="my-password-rule">{STAFF_SIGNIN_COPY.passwordRule}</p>
        <Field id="my-new-password" label={COPY.newPassword}>
          {(aria) => <input {...aria} aria-describedby="my-password-rule" type="password" autoComplete="new-password" required maxLength={1024} value={password} onChange={(e) => setPassword(e.target.value)} />}
        </Field>
        <TextInput id="my-new-password-again" label={COPY.newPasswordAgain} type="password" autoComplete="new-password" required maxLength={1024} value={again} onChange={(e) => setAgain(e.target.value)} />
        <ActionOutcome state={problem} />
        <Button type="submit" size="lg" busy={busy}>{busy ? COPY.changing : COPY.changePassword}</Button>
      </form>
    </Drawer>
  );
}

/** The new app's QR code, asked for, then its first code. The page holds the key in this state alone, so a reload starts over. */
function NewApp({ showCodes }: { showCodes: (r: Codes | No) => Codes | No }) {
  const { busy, problem, press } = usePress();
  const [app, setApp] = useState<AppToScan | null>(null);
  const [code, setCode] = useState("");
  const start = async () => {
    const r = await press(async () => { const s = await startMyNewAppAction(); if (!s.ok) showCodes(s); return s; });
    if (r?.ok) { setCode(""); setApp(r.app); }
  };
  const finish = () => press(async () => {
    const r = showCodes(await safely<Codes | No>(() => finishMyNewAppAction(code), no(COPY.newAppUnsure)));
    if (!r.ok && r.errors.includes(COPY.newAppGone)) setApp(null);
    return r;
  });
  return (
    <Drawer param="signin" value="app" label={COPY.newApp} description={COPY.newAppLede} size="sm" busy={busy}>
      {!app ? (
        <div className="stack">
          <ActionOutcome state={problem} />
          <Button size="lg" busy={busy} onClick={() => void start()}>{busy ? COPY.checking : COPY.newAppStart}</Button>
        </div>
      ) : (
        <div className="stack">
          <AppScan app={app} />
          <form className="stack" onSubmit={(e) => { e.preventDefault(); void finish(); }}>
            <p id="new-app-code-words">{STAFF_SIGNIN_COPY.appCodeLede}</p>
            <Field id="new-app-code" label={STAFF_SIGNIN_COPY.appCode}>
              {(aria) => <input {...aria} aria-describedby="new-app-code-words" type="text" inputMode="numeric" autoComplete="one-time-code" maxLength={20} required value={code} onChange={(e) => setCode(e.target.value)} />}
            </Field>
            <ActionOutcome state={problem} />
            <Button type="submit" size="lg" busy={busy}>{busy ? COPY.checking : COPY.newAppFinish}</Button>
          </form>
          <p className="help">{COPY.newAppKeepOpen}</p>
        </div>
      )}
    </Drawer>
  );
}
