"use client";
import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ActionOutcome } from "@/app/components/notice";
import { ChoiceGroup } from "@/app/components/choice-group";
import { Button, Checkbox, Field, LinkButton, List, ListRow, TextInput } from "@/app/components/ui";
import { RichTextEditor, type RichTextHandle } from "@/app/components/rich-text-editor";
import { ACTION_FAILED, safely } from "@/app/components/action-error";
import { checkBody, hasContent, NO_BODY, type MessageBody } from "@/lib/messages/body";
import { fileSizeWords, MESSAGE_FILE_MAX_BYTES, MESSAGE_FILE_WORDS, MESSAGE_FILES_MAX, type MessageFileType } from "@/lib/messages/file-types";
import { FILE_ACCEPT, PICTURE_ACCEPT } from "@/lib/files/types";
import { GroupTicks, reachOf, type GroupOffer } from "../group-ticks";
import { editMessageAction, postMessageAction, removeHeldFileAction, saveScheduledAction, scheduleMessageAction } from "./actions";
import { STAFF_UPLOAD_HREF, staffFileHref, staffFileIdOf } from "./paths";

type Done = { ok: true; message: string } | { ok: false; errors: string[] };
const failed = { ok: false as const, errors: [ACTION_FAILED] };
/** A file the form lists: `held` while it is this form's upload, not yet saved in a version. */
export type FormFile = { id: string; name: string; type: MessageFileType; size: number; picture: boolean; held?: boolean };

/** A group the form offers, with the addresses its email would go to, as numbers that stand for nothing outside the page. */
export type MessageGroupOffer = GroupOffer & { addresses: number[] };

/** A file sent as a picture that is kept as an attachment instead: said as done, not as a refusal. */
class KeptAsFile extends Error {}

/**
 * Sends one file's bytes to the staff upload route, which answers as an action does: the file kept, or why not. An
 * answer that isn't that shape (a proxy's error page, say) throws, and safely() turns it into the usual sentence.
 */
async function uploadTo(href: string, file: File): Promise<{ ok: true; message: string; file: Omit<FormFile, "held"> } | { ok: false; errors: string[] }> {
  const res = await fetch(href, { method: "POST", body: file, credentials: "same-origin", cache: "no-store", headers: { "content-type": "application/octet-stream" } });
  const r: unknown = await res.json();
  if (typeof r !== "object" || r === null || !("ok" in r)) throw new Error("not an answer");
  return r as { ok: true; message: string; file: Omit<FormFile, "held"> } | { ok: false; errors: string[] };
}

/**
 * The form for a new message or an edit (spec section 4): a title, the body in the rich editor with its pictures, the
 * files attached, and Post or Save. The editor is what staff see: there is no preview. Each file is uploaded as it is
 * added and held until the save. A body with no words and no picture is refused here before it is sent, as the
 * server refuses it (NO_BODY). Given only what it shows: for an edit, the message's id and its current version's
 * title, body, files and who it is for, which can't be changed; for a new message, who it can be for: how many families
 * everyone is, and the club's groups with whom each reaches, so both counts follow the ticks; and, only while the club allows messages to be emailed, how many addresses it would go to
 * (`emailTo`), said beside its box, ticked: "Also email families" for a post, "Email families about this change" for
 * an edit. For a message to one family (`toFamily`), that family's name stands where the choice would be, and the
 * counts are its own.
 *
 * A new message posts now or at a day and time on the club's clock (`When to post`). `scheduled` is one not posted yet,
 * being edited: the same form filled in, everything but its one family still open to change; choosing Now posts it. A
 * posted message's edit is never scheduled.
 */
export function MessageForm({ emailTo, noneGet = false, post, toFamily, edit, scheduled }: {
  /** The addresses a message for everyone would be emailed to, or an edit's own message; null leaves the box out. */
  emailTo: number | null;
  /** One family whose parents have all turned these emails off: said where the box would be. */
  noneGet?: boolean;
  scheduled?: { id: string; title: string; body: MessageBody; files: FormFile[]; audience: "everyone" | "groups" | "family"; groupIds: string[]; email: boolean; day: string; time: string };
} & ({ post: { families: number; groups: MessageGroupOffer[]; mayAddGroup: boolean }; toFamily?: undefined; edit?: undefined }
  | { toFamily: { id: string; words: string; parents: number }; post?: undefined; edit?: undefined }
  | { edit: { messageId: string; title: string; body: MessageBody; files: FormFile[]; isFor: string; toFamily: boolean }; post?: undefined; toFamily?: undefined })) {
  const router = useRouter();
  const [title, setTitle] = useState(edit?.title ?? scheduled?.title ?? "");
  const [files, setFiles] = useState<FormFile[]>(edit?.files ?? scheduled?.files ?? []);
  const [outcome, setOutcome] = useState<Done | null>(null);
  const [saving, startSaving] = useTransition();
  const [uploading, setUploading] = useState(false);
  const [email, setEmail] = useState(scheduled ? scheduled.email : emailTo !== null);
  const [audience, setAudience] = useState<string>(scheduled?.audience ?? "everyone");
  const [ticked, setTicked] = useState<string[]>(scheduled?.groupIds ?? []);
  const [when, setWhen] = useState(scheduled ? "later" : "now");
  const [day, setDay] = useState(scheduled?.day ?? "");
  const [time, setTime] = useState(scheduled?.time ?? "");
  const later = when === "later";
  const groups = post?.groups ?? [];
  const forGroups = audience === "groups";
  const outcomeRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<RichTextHandle>(null);

  const say = (d: Done) => { setOutcome(d); requestAnimationFrame(() => outcomeRef.current?.focus()); };

  /** Sends one file, checking the form's own limits first: the file kept, or the sentences saying why not. */
  async function send(file: File): Promise<FormFile | string[]> {
    if (files.length >= MESSAGE_FILES_MAX) return [`A message can hold at most ${MESSAGE_FILES_MAX} files, its pictures included. Remove one to add another.`];
    if (file.size > MESSAGE_FILE_MAX_BYTES) return [`${file.name.slice(0, 200)} is over 10 MB. Make it smaller, or share it another way.`];
    const q = new URLSearchParams({ name: file.name });
    if (edit) q.set("message", edit.messageId);
    if (scheduled) q.set("scheduled", scheduled.id);
    const r = await safely(() => uploadTo(`${STAFF_UPLOAD_HREF}?${q}`, file), failed, { press: false }); // an upload, never queued behind a page; several go one after another
    if (!r.ok) return r.errors;
    const added: FormFile = { ...r.file, held: true };
    setFiles((fs) => [...fs, added]);
    return added;
  }

  async function upload(file: File): Promise<FormFile | null> {
    const r = await send(file);
    if (Array.isArray(r)) { say({ ok: false, errors: r }); return null; }
    return r;
  }

  async function addFiles(list: FileList | null) {
    if (!list?.length) return;
    setUploading(true);
    setOutcome(null);
    for (const f of [...list]) if (!(await upload(f))) break;
    setUploading(false);
  }

  /**
   * A picture from the editor's upload box: uploaded with the other files, its id given back to be shown in the body.
   * A refusal is thrown in the form's words, which the editor hands to onPictureError; so is a file that turned out not
   * to be a picture, which is kept as an attachment.
   */
  async function uploadPicture(file: File): Promise<string> {
    setUploading(true);
    setOutcome(null);
    try {
      const r = await send(file);
      if (Array.isArray(r)) throw new Error(r.join(" "));
      if (!r.picture) throw new KeptAsFile(`${r.name} isn't a picture, so it is attached below instead of shown in the message.`);
      return r.id;
    } finally {
      setUploading(false);
    }
  }
  const onPictureError = (e: Error) => say(e instanceof KeptAsFile ? { ok: true, message: e.message } : { ok: false, errors: [e.message] });

  async function remove(f: FormFile) {
    if (f.held) {
      const r = await safely(() => removeHeldFileAction(f.id), failed);
      if (!r.ok) { say(r); return; }
    }
    setFiles((fs) => fs.filter((x) => x.id !== f.id));
    if (f.picture) bodyRef.current?.removePicture(f.id);
  }

  function save() {
    const editor = bodyRef.current;
    if (!editor || saving || uploading) return;
    const body = editor.getJSON();
    // The server's check, asked first so an empty message is answered without a round trip; the server asks it again.
    const checked = checkBody(body, new Set(files.filter((f) => f.picture).map((f) => f.id)));
    if (checked.ok && !hasContent(checked.body)) { say({ ok: false, errors: [NO_BODY] }); return; }
    const draft = { title, body, files: files.map((f) => f.id), email: emailTo !== null && email };
    startSaving(async () => {
      if (edit) {
        const r = await safely(() => editMessageAction(edit.messageId, draft), failed);
        if (r.ok) router.push(`/staff/messages/${edit.messageId}`); else say(r);
      } else {
        const full = { ...draft, ...(toFamily ? { audience: "family", groupIds: [], familyId: toFamily.id } : { audience, groupIds: forGroups ? ticked : [] }), ...(later ? { day, time } : {}) };
        if (scheduled) {
          // With no box shown the choice isn't sent, and the one saved with it stays.
          const r = await safely(() => saveScheduledAction(scheduled.id, { ...full, email: emailTo === null ? undefined : email, postNow: !later }), failed);
          if (r.ok) router.push(r.posted ? `/staff/messages/${r.id}` : `/staff/messages/scheduled/${r.id}`); else say(r);
        } else {
          const r = await safely(() => (later ? scheduleMessageAction(full) : postMessageAction(full)), failed);
          if (r.ok) router.push(later ? `/staff/messages/scheduled/${r.id}` : `/staff/messages/${r.id}`); else say(r);
        }
      }
    });
  }

  const families = forGroups ? reachOf(groups, ticked) : post?.families ?? 0;
  const addresses = forGroups ? reachOf(groups.map((g) => ({ ...g, reaches: g.addresses })), ticked) : emailTo ?? 0;
  const goesTo = `Goes to ${addresses} ${addresses === 1 ? "address" : "addresses"}.`;
  const oneFamily = toFamily !== undefined || edit?.toFamily === true;
  const emailLabel = edit ? `Email ${oneFamily ? "this family" : "families"} about this change` : `Also email ${oneFamily ? "this family" : "families"}`;
  const emailHint = edit ? `${goesTo} The email says the message was updated, and ${oneFamily ? "this family sees" : "families see"} it as new again. Untick it for a small fix.`
    : oneFamily ? goesTo : `${goesTo} Each parent gets it once at the address they sign in with. Files and pictures stay in the portal; the email links to it.`;
  return (
    <form className="stack message-form" onSubmit={(e) => { e.preventDefault(); save(); }}>
      <TextInput id="msg-title" label="Title" required maxLength={120} value={title} onChange={(e) => setTitle(e.target.value)} hint="Up to 120 characters." />
      <RichTextEditor ref={bodyRef} id="msg-body" label="Message" hint="Some words or a picture. Headings, bold, italic, underline, lists, links and pictures (select one to describe it)."
        initial={edit?.body ?? scheduled?.body ?? null}
        pictures={{ fileHref: staffFileHref, idOf: staffFileIdOf, upload: uploadPicture, onError: onPictureError, accept: PICTURE_ACCEPT }} />
      <Field id="msg-files" label="Files" hint={`PDF, Word, Excel, PowerPoint or pictures, up to 10 MB each and ${MESSAGE_FILES_MAX} in all, pictures in the message included.`}>
        {(aria) => <input type="file" multiple accept={FILE_ACCEPT} className="file-input" disabled={uploading} {...aria}
          onChange={async (e) => { const input = e.currentTarget; await addFiles(input.files); input.value = ""; }} />}
      </Field>
      {files.length > 0 && (
        <List label="Files in this message">
          {files.map((f) => (
            <ListRow key={f.id} title={f.name} meta={[f.picture ? "Picture" : MESSAGE_FILE_WORDS[f.type], fileSizeWords(f.size)]}
              action={<Button size="sm" variant="text" onClick={() => void remove(f)}>Remove<span className="visually-hidden"> {f.name}</span></Button>} />
          ))}
        </List>
      )}
      {post && (
        <ChoiceGroup name="msg-for" legend="Who it's for" cols={1} value={audience} onChange={setAudience} options={[
          { value: "everyone", label: "Everyone", hint: "Every family in the club." },
          { value: "groups", label: "Chosen groups", hint: groups.length === 0 ? "No groups yet." : "Families with a student in a group you tick.",
            disabled: groups.length === 0 && !forGroups },
        ]} />
      )}
      {toFamily && (
        <div className="field">
          <p className="field-label">Who it&apos;s for</p>
          <p>For {toFamily.words}</p>
        </div>
      )}
      {post && groups.length === 0 && post.mayAddGroup && (
        <div className="stack">
          <p className="hint">What you&apos;ve written here isn&apos;t saved if you leave to add a group.</p>
          <p><LinkButton variant="outlined" href="/staff/groups?add=group">Add a group</LinkButton></p>
        </div>
      )}
      {forGroups && <GroupTicks id="msg" groups={groups} ticked={ticked} onChange={setTicked} />}
      {edit && <p>This message is for {edit.isFor}. You can&apos;t change who it&apos;s for.</p>}
      {!edit && (
        <ChoiceGroup name="msg-when" legend="When to post" cols={1} value={when} onChange={setWhen} options={[
          { value: "now", label: "Now" }, { value: "later", label: "At a day and time" }]} />
      )}
      {!edit && later && (
        <div className="when-fields">
          <TextInput id="msg-day" label="Day" type="date" required value={day} onChange={(e) => setDay(e.target.value)} />
          <TextInput id="msg-time" label="Time" type="time" required value={time} onChange={(e) => setTime(e.target.value)} />
        </div>
      )}
      {emailTo !== null && (
        <Checkbox id="msg-email" label={emailLabel} checked={email} onChange={(e) => setEmail(e.target.checked)} hint={emailHint} />
      )}
      {noneGet && <p>No one in this family gets message emails. They&apos;ll see it in the portal.</p>}

      {outcome && <ActionOutcome state={outcome} ref={outcomeRef} />}
      <div className="row-actions">
        <Button type="submit" busy={saving} aria-disabled={uploading || undefined}>{edit || (scheduled && later) ? "Save changes" : later ? "Schedule message" : "Post"}</Button>
      </div>
      {toFamily && <p className="hint">{`This goes to ${toFamily.parents} ${toFamily.parents === 1 ? "parent" : "parents"} in ${toFamily.words}.`}</p>}
      {post && <p className="hint" aria-live="polite">{`This goes to ${families} ${families === 1 ? "family" : "families"}.`}</p>}
    </form>
  );
}
