"use client";
import { useId, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ACTION_FAILED, safely } from "@/app/components/action-error";
import { usePageAnswer } from "@/app/components/page-answer";
import { ActionOutcome, Button, ConfirmDialog, Drawer, Field, TextInput } from "@/app/components/ui";
import { keptName, tooBigWords } from "@/lib/files/check";
import { CHOOSE_A_FILE, CLUB_FILE_MAX_BYTES, CLUB_FILE_NAME_MAX, NAME_IT, startingName, tidyName } from "@/lib/files/club-rules";
import { FILE_ACCEPT } from "@/lib/files/types";
import { readFilesAgainAction } from "./actions";

// The Files page's Drawers and its Remove (docs/superpowers/specs/2026-12-22-club-files-design.md, section 3). Each is
// given only what it shows, with the bound action that carries the file's id. A file's bytes go to ./upload/route.ts; the
// server checks everything again. On a refusal a Drawer keeps what was typed and chosen.
type Done = { ok: true; message: string } | { ok: false; errors: string[] };
const failed: Done = { ok: false, errors: [ACTION_FAILED] };
const FILE_HINT = "A picture, PDF, Word, Excel or PowerPoint file, up to 10 MB.";

/** Sends a file's bytes; an answer that isn't an action's shape (a proxy's error page) throws, for safely() to put in words. */
async function send(file: File, query: Record<string, string>): Promise<Done> {
  const res = await fetch(`/staff/files/upload?${new URLSearchParams({ file: file.name.slice(-1000), ...query })}`,
    { method: "POST", body: file, credentials: "same-origin", cache: "no-store", headers: { "content-type": "application/octet-stream" } });
  const r: unknown = await res.json();
  if (typeof r !== "object" || r === null || !("ok" in r)) throw new Error("not an answer");
  // The list is back before the answer is said, so closing the Drawer at once still shows it.
  if (r.ok) await safely(() => readFilesAgainAction(), undefined);
  return r as Done;
}

/** What is wrong with the file before it is sent, in the server's words; null when it may go. */
const wrongWith = (file: File | null): string | null =>
  (!file ? CHOOSE_A_FILE : file.size > CLUB_FILE_MAX_BYTES ? tooBigWords(keptName(file.name), CLUB_FILE_MAX_BYTES) : null);

/** A Drawer's press: its answer drawn in the Drawer, taking the focus. Each action it runs brings the page's list back. */
function usePress() {
  const [pending, start] = useTransition();
  const [state, setState] = useState<Done | null>(null);
  const answer = useRef<HTMLDivElement>(null);
  const say = (d: Done | null) => { setState(d); if (d) requestAnimationFrame(() => answer.current?.focus()); };
  const run = (act: () => Promise<Done>, worked?: () => void) => {
    if (pending) return;
    start(async () => {
      const r = await safely(act, failed);
      say(r);
      if (r.ok) worked?.();
    });
  };
  return { pending, say, run, outcome: state && <ActionOutcome state={state} ref={answer} /> };
}

/** Add a file: the file, and the name families will see, which starts as the file's own. Empty again once it is added. */
export function AddFile() {
  const id = useId();
  const { pending, say, run, outcome } = usePress();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [name, setName] = useState("");
  const [started, setStarted] = useState(""); // the name the last file chosen gave, kept up with until someone types their own
  const choose = (f: File | null) => {
    setFile(f); say(null);
    if (!f || (name !== "" && name !== started)) return;
    setName(startingName(f.name)); setStarted(startingName(f.name));
  };
  const submit = () => {
    const wrong = wrongWith(file) ?? (tidyName(name) ? null : NAME_IT);
    if (wrong) { say({ ok: false, errors: [wrong] }); return; }
    run(() => send(file!, { name }), () => { setFile(null); setName(""); setStarted(""); if (input.current) input.current.value = ""; });
  };
  return (
    <Drawer param="add" value="file" label="Add a file" variant="filled" size="lg"
      footer={<Button type="submit" form={`${id}-form`} size="lg" busy={pending}>{pending ? "Adding…" : "Add this file"}</Button>}>
      <form id={`${id}-form`} className="stack" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <Field id={`${id}-file`} label="File" hint={FILE_HINT}>
          {(aria) => <input ref={input} type="file" accept={FILE_ACCEPT} className="file-input" disabled={pending} {...aria} onChange={(e) => choose(e.currentTarget.files?.[0] ?? null)} />}
        </Field>
        <TextInput id={`${id}-name`} label="Name families will see" maxLength={CLUB_FILE_NAME_MAX} readOnly={pending} value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" />
        <p>Every family can open this. Don&apos;t add a file with one family&apos;s or student&apos;s details.</p>
        {outcome}
      </form>
    </Drawer>
  );
}

type Row = { id: string; name: string; revision: number };

/** Replace this file: a new copy in its place, its name and its place in the list kept. */
export function ReplaceFile({ file: row }: { file: Row }) {
  const id = useId();
  const { pending, say, run, outcome } = usePress();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const submit = () => {
    const wrong = wrongWith(file);
    if (wrong) { say({ ok: false, errors: [wrong] }); return; }
    run(() => send(file!, { replace: row.id, revision: String(row.revision) }), () => { setFile(null); if (input.current) input.current.value = ""; });
  };
  return (
    <Drawer param="replace" value={row.id} label={<>Replace this file<span className="visually-hidden">: {row.name}</span></>} title={`Replace ${row.name}`} variant="tonal" size="sm"
      footer={<Button type="submit" form={`${id}-form`} size="lg" busy={pending}>{pending ? "Replacing…" : "Replace this file"}</Button>}>
      <form id={`${id}-form`} className="stack" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <Field id={`${id}-file`} label="New copy" hint={FILE_HINT}>
          {(aria) => <input ref={input} type="file" accept={FILE_ACCEPT} className="file-input" disabled={pending} {...aria} onChange={(e) => { setFile(e.currentTarget.files?.[0] ?? null); say(null); }} />}
        </Field>
        <p>Families get the new copy from now on. The old one is deleted.</p>
        {outcome}
      </form>
    </Drawer>
  );
}

/** Change the name families see. */
export function RenameFile({ file: row, act }: { file: Row; act: (revision: number, name: string) => Promise<Done> }) {
  const id = useId();
  const { pending, say, run, outcome } = usePress();
  const [name, setName] = useState(row.name);
  // The field follows the file: once the page has read a newer revision, it starts from that name again, so a name typed
  // over an older one is never sent as if it were typed over this one.
  const [from, setFrom] = useState(row.revision);
  if (from !== row.revision) { setFrom(row.revision); setName(row.name); }
  const submit = () => {
    if (!tidyName(name)) { say({ ok: false, errors: [NAME_IT] }); return; }
    run(() => act(row.revision, name));
  };
  return (
    <Drawer param="rename" value={row.id} label={<>Change the name<span className="visually-hidden">: {row.name}</span></>} title={`Change the name of ${row.name}`} variant="text" size="sm"
      footer={<Button type="submit" form={`${id}-form`} size="lg" busy={pending}>{pending ? "Saving…" : "Save the name"}</Button>}>
      <form id={`${id}-form`} className="stack" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <TextInput id={`${id}-name`} label="Name families will see" maxLength={CLUB_FILE_NAME_MAX} readOnly={pending} value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" />
        {outcome}
      </form>
    </Drawer>
  );
}

/** Remove this file, asking first; its answer is drawn under the page's head, since the row goes. */
export function RemoveFile({ name, act }: { name: string; act: () => Promise<Done> }) {
  const router = useRouter();
  const sayOnPage = usePageAnswer();
  return (
    <ConfirmDialog label="Remove this file" context={name} title={`Remove ${name}?`} cancelLabel="Keep this file" busyLabel="Removing…" size="sm" answerHere={sayOnPage === null}
      consequence="Families can't open it any more, and this can't be undone."
      act={async () => {
        const r = await safely(act, failed);
        if (r.ok) { sayOnPage?.(r); router.refresh(); }
        return r;
      }} />
  );
}
