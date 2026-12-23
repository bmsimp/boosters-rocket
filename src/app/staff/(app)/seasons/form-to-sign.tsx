"use client";
import { useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import { useSearchParams } from "next/navigation";
import { ACTION_FAILED, safely } from "@/app/components/action-error";
import { ActionOutcome, Button, ChoiceGroup, KeyValue } from "@/app/components/ui";
import { RichTextEditor, type RichTextHandle } from "@/app/components/rich-text-editor";
import { checkWords } from "@/lib/forms/words-check";
import { renderBody, type MessageBody } from "@/lib/messages/body";
import { WHO_SIGNS } from "./who-signs";

type Done = { ok: true; message: string } | { ok: false; errors: string[] };
type Signers = "any" | "every";
const failed: Done = { ok: false, errors: [ACTION_FAILED] };

/**
 * The form to sign, for staff who may change it (screens 1a to 1c of design/mocks/signing/index.html): how it is
 * signed, and for a form signed in the portal its words and who must sign. Once saved the card rests, showing the
 * words, until Change the form. `template` is the signing service's part, drawn by the server. "Signed in" the service is
 * offered only while one is connected (`service.ready`), or while the form is signed there already.
 */
export function FormToSign({ how: savedHow, signers: savedSigners, words, version, service, save, template }: {
  how: "portal" | "service" | null; signers: Signers; words: MessageBody | null; version: string | null; service: { name: string; ready: boolean } | null;
  save: (body: MessageBody, signers: Signers, basedOn: string | null) => Promise<Done>;
  template: ReactNode;
}) {
  // The address the template's drawer has when it is open (or the page is loaded again with it): the service's part is what it shows.
  const attaching = useSearchParams().has("template") && Boolean(service?.ready);
  const [editing, setEditing] = useState(savedHow !== "portal" || attaching);
  const [how, setHow] = useState<"portal" | "service">(attaching ? "service" : savedHow ?? "portal");
  const [signers, setSigners] = useState<Signers>(savedSigners);
  const [answer, setAnswer] = useState<Done | null>(null);
  const [pending, start] = useTransition();
  // The version the editor was opened on: a save says so, and one made on words replaced since is refused.
  const basedOn = useRef(version);
  const editor = useRef<RichTextHandle>(null);
  const outcome = useRef<HTMLDivElement>(null);
  const form = useRef<HTMLFormElement>(null);
  // The button that was pressed is gone once the card changes: the answer takes the focus, or the form it opened does.
  useEffect(() => { if (answer) outcome.current?.focus(); }, [answer]);
  const opened = useRef(false);
  useEffect(() => { if (editing && opened.current) { opened.current = false; form.current?.focus(); } }, [editing]);

  if (!editing && words) {
    return (
      <div className="stack">
        <ActionOutcome state={answer} ref={outcome} />
        {renderBody(words, { fileHref: () => "" })}
        <KeyValue items={[{ key: "how", label: "How it's signed", value: "In the portal" }, { key: "who", label: "Who must sign", value: WHO_SIGNS[savedSigners] }]} />
        <div className="box-foot"><Button variant="tonal" onClick={() => { opened.current = true; basedOn.current = version; setAnswer(null); setHow("portal"); setSigners(savedSigners); setEditing(true); }}>Change the form</Button></div>
      </div>
    );
  }

  const press = () => {
    if (pending) return;
    const checked = checkWords(editor.current?.getJSON());
    if (!checked.ok) { setAnswer({ ok: false, errors: [checked.error] }); return; }
    start(async () => {
      const r = await safely(() => save(checked.body, signers, basedOn.current), failed);
      start(() => { setAnswer(r); if (r.ok) setEditing(false); });
    });
  };
  const choice = service !== null && (service.ready || savedHow === "service");
  return (
    <form ref={form} tabIndex={-1} aria-labelledby="form-template-h" className="stack" onSubmit={(e) => { e.preventDefault(); press(); }}>
      {choice && (
        <ChoiceGroup name="how-signed" legend="How it's signed" value={how} onChange={(v) => { setAnswer(null); setHow(v === "service" ? "service" : "portal"); }} cols={2}
          options={[{ value: "portal", label: "Signed in the portal", hint: "Families read it and type their name." },
            { value: "service", label: `Signed in ${service.name}`, hint: `Families sign a PDF you set up in ${service.name}.` }]} />
      )}
      <div hidden={how !== "service"}>{template}</div>
      {/* Kept while the other way is looked at, so words already written aren't lost. */}
      <div hidden={how !== "portal"}><div className="stack">
        <RichTextEditor ref={editor} id="form-words" label="The form's words" initial={words}
          hint="Don't ask for allergies, medicines or other health details: signed forms are kept for good." />
        <p className="hint">Have the club&apos;s lawyer read the words before families sign them.</p>
        <ChoiceGroup name="who-signs" legend="Who must sign" value={signers} onChange={(v) => setSigners(v === "every" ? "every" : "any")} cols={2}
          options={[{ value: "any", label: WHO_SIGNS.any }, { value: "every", label: WHO_SIGNS.every }]} />
        <p className="hint">{savedHow === "portal" ? "A form anyone has signed keeps its words. Everyone else signs the new ones." : "Families can sign this form as soon as you save it."}</p>
        <ActionOutcome state={answer} ref={outcome} />
        <div className="box-foot"><Button type="submit" size="lg" busy={pending}>{pending ? "Saving…" : "Save the form"}</Button></div>
      </div></div>
    </form>
  );
}
