"use client";
import { useEffect, useId, useRef, useState, useTransition } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { ACTION_FAILED, safely } from "@/app/components/action-error";
import { usePageAnswer } from "@/app/components/page-answer";
import { ChoiceGroup } from "@/app/components/choice-group";
import { ActionOutcome, Button, ConfirmDialog, Drawer, Field, LinkButton, TextInput } from "@/app/components/ui";
import { keptName, tooBigWords } from "@/lib/files/check";
import { CHOOSE_A_FILE, CLUB_FILE_MAX_BYTES, CLUB_FILE_NAME_MAX, NAME_IT, startingName, tidyName } from "@/lib/files/club-rules";
import { checkAudience } from "@/lib/calendar/rules";
import { FILE_ACCEPT } from "@/lib/files/types";
import { GroupTicks, reachOf, type GroupOffer } from "../group-ticks";
import { readFilesAgainAction } from "./actions";

// The Files page's Drawers and its Remove (docs/superpowers/specs/2026-12-22-club-files-design.md, section 3). Each is
// given only what it shows, with the bound action that carries the file's id. A file's bytes go to ./upload/route.ts; the
// server checks everything again. On a refusal a Drawer keeps what was typed and chosen.
type Done = { ok: true; message: string } | { ok: false; errors: string[] };
const failed: Done = { ok: false, errors: [ACTION_FAILED] };
const FILE_HINT = "A picture, PDF, Word, Excel or PowerPoint file, up to 10 MB.";

/** Sends a file's bytes; an answer that isn't an action's shape (a proxy's error page) throws, for safely() to put in words. */
async function send(file: File, query: Record<string, string>, groups: readonly string[] = []): Promise<Done> {
  const q = new URLSearchParams({ file: file.name.slice(-1000), ...query });
  for (const id of groups) q.append("group", id);
  const res = await fetch(`/staff/files/upload?${q}`,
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

/** A Drawer's press: its answer drawn in the Drawer, taking the focus. Each action it runs brings the page's list back.
 *  `param` and `value` are the Drawer's own: once it closes its answer is gone, so it opens again with none. */
function usePress(param: string, value: string) {
  const [pending, start] = useTransition();
  const [state, setState] = useState<Done | null>(null);
  const answer = useRef<HTMLDivElement>(null);
  const open = useSearchParams()?.get(param) === value;
  const [was, setWas] = useState(open);
  if (was !== open) { setWas(open); if (!open) setState(null); }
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

/**
 * Add a file: the file, the name families will see, which starts as the file's own, and who it's for, with how many
 * families that is, counted from the ticks. Empty again once it is added. `groups` are the club's active ones; one that
 * is no longer offered is never sent, since its tick isn't on the page to be seen.
 */
export function AddFile({ families, groups, mayAddGroup }: { families: number; groups: GroupOffer[]; mayAddGroup: boolean }) {
  const id = useId();
  const { pending, say, run, outcome } = usePress("add", "file");
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [name, setName] = useState("");
  const [started, setStarted] = useState(""); // the name the last file chosen gave, kept up with until someone types their own
  const [audience, setAudience] = useState("everyone");
  const [marked, setMarked] = useState<string[]>([]);
  const forGroups = audience === "groups";
  const ticked = marked.filter((id) => groups.some((g) => g.id === id));
  const reached = forGroups ? reachOf(groups, ticked) : families;
  const choose = (f: File | null) => {
    setFile(f); say(null);
    if (!f || (name !== "" && name !== started)) return;
    setName(startingName(f.name)); setStarted(startingName(f.name));
  };
  const submit = () => {
    const whoFor = checkAudience(audience, ticked);
    const wrong = wrongWith(file) ?? (tidyName(name) ? null : NAME_IT) ?? (whoFor.ok ? null : whoFor.error);
    if (wrong) { say({ ok: false, errors: [wrong] }); return; }
    run(() => send(file!, { name, audience }, forGroups ? ticked : []), () => { setFile(null); setName(""); setStarted(""); setAudience("everyone"); setMarked([]); if (input.current) input.current.value = ""; });
  };
  return (
    <Drawer param="add" value="file" label="Add a file" variant="filled" size="lg"
      footer={<Button type="submit" form={`${id}-form`} size="lg" busy={pending}>{pending ? "Adding…" : "Add this file"}</Button>}>
      <form id={`${id}-form`} className="stack" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <Field id={`${id}-file`} label="File" hint={FILE_HINT}>
          {(aria) => <input ref={input} type="file" accept={FILE_ACCEPT} className="file-input" disabled={pending} {...aria} onChange={(e) => choose(e.currentTarget.files?.[0] ?? null)} />}
        </Field>
        <TextInput id={`${id}-name`} label="Name families will see" maxLength={CLUB_FILE_NAME_MAX} readOnly={pending} value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" />
        <p>Don&apos;t add a file with one family&apos;s or student&apos;s details.</p>
        <ChoiceGroup name={`${id}-for`} legend="Who it's for" hint="To change this later, remove the file and add it again." cols={1} value={audience} onChange={(v) => { if (!pending) { setAudience(v); say(null); } }} options={[
          { value: "everyone", label: "Everyone", hint: "Every family in the club." },
          { value: "groups", label: "Chosen groups", hint: groups.length === 0 ? "No groups yet." : "Families with a student in a group you tick.",
            disabled: groups.length === 0 && !forGroups },
        ]} />
        {groups.length === 0 && mayAddGroup && (
          <div className="stack">
            <p className="hint">What you&apos;ve chosen here isn&apos;t saved if you leave to add a group.</p>
            <p><LinkButton variant="outlined" href="/staff/groups?add=group">Add a group</LinkButton></p>
          </div>
        )}
        {forGroups && <GroupTicks id={id} groups={groups} ticked={ticked} onChange={(t) => { if (!pending) { setMarked(t); say(null); } }} />}
        <p className="hint" aria-live="polite">{`This goes to ${reached} ${reached === 1 ? "family" : "families"}.`}</p>
        {outcome}
      </form>
    </Drawer>
  );
}

type Row = { id: string; name: string; revision: number };

/** Replace this file: a new copy in its place, its name and its place in the list kept. */
export function ReplaceFile({ file: row }: { file: Row }) {
  const id = useId();
  const { pending, say, run, outcome } = usePress("replace", row.id);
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
  const { pending, say, run, outcome } = usePress("rename", row.id);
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
        <TextInput id={`${id}-name`} label="Name families will see" maxLength={CLUB_FILE_NAME_MAX} readOnly={pending} value={name} onChange={(e) => { setName(e.target.value); say(null); }} autoComplete="off" />
        {outcome}
      </form>
    </Drawer>
  );
}

type Move = (() => Promise<Done>) | null;

/**
 * Move up and Move down: each saves at once, and the focus stays with the file, so it can be moved again. At an end of the
 * list the button pressed is gone, and the file's other one takes the focus. The row's new place shows that it worked,
 * said in words to a screen reader; a refusal is drawn by the buttons. `null`: there is no place that way.
 */
export function MoveFile({ name, up, down }: { name: string; up: Move; down: Move }) {
  const [pending, start] = useTransition();
  const [going, setGoing] = useState<"up" | "down" | null>(null);
  const [state, setState] = useState<Done | null>(null);
  const box = useRef<HTMLSpanElement>(null);
  const pressed = useRef(false);
  const first = up === null, last = down === null;
  useEffect(() => {
    if (!pressed.current) return;
    pressed.current = false;
    if (document.activeElement === null || document.activeElement === document.body) box.current?.querySelector("button")?.focus();
  }, [first, last]);
  const button = (way: "up" | "down", act: Move, label: string) => act && (
    <Button variant="text" size="sm" busy={pending && going === way} onClick={() => {
      if (pending) return;
      pressed.current = true; setGoing(way);
      start(async () => { setState(await safely(act, failed)); });
    }}>{pending && going === way ? "Moving…" : label}<span className="visually-hidden">: {name}</span></Button>
  );
  return (
    <span className="row-actions" ref={box}>
      {button("up", up, "Move up")}
      {button("down", down, "Move down")}
      <span role="status" className="visually-hidden">{state?.ok ? state.message : ""}</span>
      {state && !state.ok && <ActionOutcome state={state} />}
    </span>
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
