"use client";
import { startTransition, useActionState, useEffect, useId, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { ACTION_FAILED, safely } from "@/app/components/action-error";
import { ActionOutcome } from "@/app/components/notice";
import { usePageAnswer } from "@/app/components/page-answer";
import { ChoiceGroup } from "@/app/components/choice-group";
import { Button, ConfirmDialog, LinkButton, Select, TextArea, TextInput } from "@/app/components/ui";
import { CHOICES_MAX, CHOICE_MAX, HELP_MAX, type QuestionInput } from "@/lib/seasons/question";
import { RETURN_LABELS, RETURN_OF, isReturnOf, type ReturnOf } from "@/lib/lent/return-rules";
import { GroupTicks, reachOf, type GroupOffer } from "../group-ticks";

// The forms of the season pages. No form `action` on a form with a field: React resets a form after one, and what was
// typed would vanish on a refusal. State is the source of truth; a type="button" calls the action inside
// startTransition (as in ../parents/forms.tsx). Each is given only what it shows.
/** `status`: how a change that went through but isn't finished stands (ActionOutcome()); none, done. */
export type Done = { ok: true; message: string; status?: "waiting" | "attention" } | { ok: false; errors: string[] };
const failed: Done = { ok: false, errors: [ACTION_FAILED] };
const noSubmit = (e: { preventDefault: () => void }) => e.preventDefault();

function Outcome({ state }: { state: Done | null }) {
  if (!state) return null;
  return <ActionOutcome state={state} />;
}

/**
 * One button, nothing to type. `context` names its row for a screen reader, after the label. `goTo` is where to go once it has worked, for a page whose subject is then gone.
 * `onPage`: what it did is said under the page's head (PageAnswer), for a press that goes once it has worked. `gone`: the
 * button is no longer offered, and what it did stays where it was.
 */
export function OneButton({ label, context, pendingLabel, act, goTo, primary = false, onPage = false, gone = false }: { label: string; context?: string; pendingLabel: string; act: () => Promise<Done>; goTo?: string; primary?: boolean; onPage?: boolean; gone?: boolean }) {
  const router = useRouter();
  const say = usePageAnswer();
  const [state, run, pending] = useActionState(async (): Promise<Done | null> => {
    const r = await safely(() => act(), failed);
    if (r.ok && goTo) router.push(goTo);
    if (r.ok && onPage && say) { say(r); return null; }
    return r;
  }, null);
  return (
    <form action={run} className="one-button">
      {!gone && <button className={primary ? "btn" : "btn btn-outlined"} disabled={pending}>{pending ? pendingLabel : label}{context && <span className="visually-hidden">: {context}</span>}</button>}
      <Outcome state={state} />
    </form>
  );
}

/** A text field and one button: a name to add or change, or the reason for a waiver. */
export function TextAction({ field, label, pendingLabel, initial = "", maxLength, multiline = false, act }: {
  field: string; label: string; pendingLabel: string; initial?: string; maxLength: number; multiline?: boolean; act: (text: string) => Promise<Done>;
}) {
  const [text, setText] = useState(initial);
  const [state, run, pending] = useActionState(async () => {
    const r = await safely(() => act(text), failed);
    if (r.ok && initial === "") setText(""); // a field for adding starts empty again; a field for changing keeps what was saved
    return r;
  }, null);
  return (
    <form onSubmit={noSubmit} className="stack">
      <label className="field"><span>{field}</span>
        {multiline ? <textarea rows={2} maxLength={maxLength} value={text} onChange={(e) => setText(e.target.value)} />
          : <input maxLength={maxLength} value={text} onChange={(e) => setText(e.target.value)} />}</label>
      <Outcome state={state} />
      <button type="button" className="btn btn-outlined" disabled={pending} onClick={() => startTransition(() => run())}>{pending ? pendingLabel : label}</button>
    </form>
  );
}

/**
 * A new season: its name, and how it starts. `lastName` is the season a copy would be taken from, when there is one.
 * Once it is made, the page goes on to the new season, where its steps are set up, as a new volunteer event does.
 */
export function NewSeasonForm({ lastName, create }: { lastName: string | null; create: (name: string, start: "empty" | "template" | "last") => Promise<Done & { seasonId?: string }> }) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [state, run, pending] = useActionState(async (_: Done | null, start: "empty" | "template" | "last") => {
    const r = await safely(() => create(name, start), failed);
    if (r.ok) setName("");
    if (r.ok && "seasonId" in r && r.seasonId) router.push(`/staff/seasons/${r.seasonId}`);
    return r;
  }, null);
  const go = (start: "empty" | "template" | "last") => () => startTransition(() => run(start));
  return (
    <form onSubmit={noSubmit} className="stack">
      <label className="field"><span>Season name, such as Fall 2027</span><input maxLength={60} value={name} onChange={(e) => setName(e.target.value)} /></label>
      <Outcome state={state} />
      <div className="row-actions">
        {lastName !== null && <button type="button" className="btn" disabled={pending} onClick={go("last")}>Copy {lastName}</button>}
        <button type="button" className={lastName === null ? "btn" : "btn btn-outlined"} disabled={pending} onClick={go("template")}>Start from the template</button>
        <button type="button" className="btn btn-outlined" disabled={pending} onClick={go("empty")}>Start with no steps</button>
      </div>
    </form>
  );
}

/** Delete this season, behind its dialog; once it is gone, on to Seasons, which says so. */
export function DeleteSeason({ name, act }: { name: string; act: () => Promise<Done> }) {
  const router = useRouter();
  return (
    <ConfirmDialog label="Delete this season" title={`Delete ${name}?`} cancelLabel="Keep it" busyLabel="Deleting…"
      consequence="Its steps and requirements are deleted with it. This can't be undone."
      act={async () => {
        const r = await act();
        if (r.ok) router.replace("/staff/seasons?deleted=1"); // so Back never opens the season that is gone
        return r;
      }} />
  );
}

/** What Seasons says after a delete, taking the focus as any press's answer does. */
export function SeasonDeleted() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { ref.current?.focus(); }, []);
  return <ActionOutcome state={{ ok: true, message: "The season is deleted." }} ref={ref} />;
}

/** A step's name and its optional dates. An empty date is no date. */
export function StepForm({ initial, save }: { initial: { name: string; startsOn: string | null; endsOn: string | null }; save: (name: string, startsOn: string | null, endsOn: string | null) => Promise<Done> }) {
  const [name, setName] = useState(initial.name);
  const [startsOn, setStartsOn] = useState(initial.startsOn ?? "");
  const [endsOn, setEndsOn] = useState(initial.endsOn ?? "");
  const [state, run, pending] = useActionState(async () => safely(() => save(name, startsOn || null, endsOn || null), failed), null);
  return (
    <form onSubmit={noSubmit} className="stack">
      <label className="field"><span>Step name</span><input maxLength={60} value={name} onChange={(e) => setName(e.target.value)} /></label>
      <label className="field"><span>Starts on (optional)</span><input type="date" value={startsOn} onChange={(e) => setStartsOn(e.target.value)} /></label>
      <label className="field"><span>Ends on (optional)</span><input type="date" value={endsOn} onChange={(e) => setEndsOn(e.target.value)} /></label>
      <Outcome state={state} />
      <button type="button" className="btn btn-outlined" disabled={pending} onClick={() => startTransition(() => run())}>{pending ? "Saving…" : "Save step"}</button>
    </form>
  );
}

export type RequirementFields = { title: string; required: boolean; amount: number | null; amountUnit: "shifts" | "hours" | null; dueOn: string | null; question?: QuestionInput | null; returnOf?: ReturnOf | null };

const NOT_HEALTH = "Don't ask about health, allergies or medicines here.";
type ChoiceRow = { key: number; id: string | null; label: string };
/**
 * A question's choices, to change: each with its own words, its place and a way out. A choice keeps its id whatever
 * its words become, so fixing them fixes them on every answer. One somebody picked is refused by the save, in words.
 */
function ChoicesEditor({ rows, onChange }: { rows: ChoiceRow[]; onChange: (rows: ChoiceRow[]) => void }) {
  const id = useId();
  const next = useRef(rows.length);
  // Taking a choice out takes the pressed button with it, so the focus goes to the choice in its place, else to Add; a new choice's field takes it too.
  const goTo = useRef<string | null>(null);
  useEffect(() => { if (goTo.current) document.getElementById(goTo.current)?.focus(); goTo.current = null; }, [rows]);
  const remove = (i: number) => { const near = rows[i + 1] ?? rows[i - 1]; goTo.current = near ? `${id}-${near.key}` : `${id}-add`; onChange(rows.filter((_, x) => x !== i)); };
  const addOne = () => { const key = ++next.current; goTo.current = `${id}-${key}`; onChange([...rows, { key, id: null, label: "" }]); };
  const move = (i: number, by: -1 | 1) => { const to = [...rows]; [to[i], to[i + by]] = [to[i + by]!, to[i]!]; onChange(to); };
  return (
    <fieldset className="setting">
      <legend>Choices</legend>
      <p className="hint">{NOT_HEALTH} Fixing a choice&apos;s words fixes them on every answer.</p>
      <div className="stack">
        {rows.map((c, i) => {
          const named = <span className="visually-hidden"> {c.label || `choice ${i + 1}`}</span>;
          return (
            <div key={c.key}>
              <TextInput id={`${id}-${c.key}`} label={`Choice ${i + 1}`} maxLength={CHOICE_MAX} value={c.label} onChange={(e) => onChange(rows.map((x) => (x.key === c.key ? { ...x, label: e.target.value } : x)))} />
              <div className="row-actions">
                <Button size="sm" variant="text" aria-disabled={i === 0} onClick={() => { if (i > 0) move(i, -1); }}>Move up{named}</Button>
                <Button size="sm" variant="text" aria-disabled={i === rows.length - 1} onClick={() => { if (i < rows.length - 1) move(i, 1); }}>Move down{named}</Button>
                <Button size="sm" variant="text" onClick={() => remove(i)}>Remove{named}</Button>
              </div>
            </div>
          );
        })}
        {rows.length < CHOICES_MAX && <Button id={`${id}-add`} variant="outlined" onClick={addOne}>Add a choice</Button>}
      </div>
    </fieldset>
  );
}

/** `why`: a few words for a kind that can't be chosen now ("coming later" when none is given). */
export type KindChoice = { value: string; label: string; available: boolean; why?: string };

/**
 * A requirement's settings (v1 spec §10.1). With `kinds` it is the form for a new one, which also asks the kind and
 * who it applies to: both are fixed once it is made. A kind that can't be met yet is listed and can't be picked.
 * An amount is asked only of a volunteering requirement, and what has to come back only of one to bring back lent items,
 * which is always asked of each student. With `perStudent` false (noStudentsToAsk(): nobody
 * is a student) a new one can only be asked of each family. With `reminders` false (lending is off) no hint says families are reminded.
 */
export function RequirementForm({ kinds, kind, initial, perStudent = true, reminders = true, add, save }: {
  kinds?: KindChoice[]; kind?: string; initial?: RequirementFields; perStudent?: boolean; reminders?: boolean;
  add?: (kind: string, appliesTo: "family" | "student", fields: RequirementFields) => Promise<Done>;
  save?: (fields: RequirementFields) => Promise<Done & { choices?: { id: string; label: string }[] }>;
}) {
  const formId = useId();
  const [chosenKind, setKind] = useState(kind ?? kinds?.find((k) => k.available)?.value ?? "checklist");
  const [appliesTo, setAppliesTo] = useState<"family" | "student">(perStudent ? "student" : "family");
  const [title, setTitle] = useState(initial?.title ?? "");
  const [required, setRequired] = useState(initial?.required ?? true);
  const [amount, setAmount] = useState(initial?.amount === null || initial?.amount === undefined ? "" : String(initial.amount));
  const [unit, setUnit] = useState<"shifts" | "hours">(initial?.amountUnit ?? "shifts");
  const [dueOn, setDueOn] = useState(initial?.dueOn ?? "");
  // A question's choices: typed one on each line for a new one, each with its own field once it is made.
  const [lines, setLines] = useState("");
  const [choices, setChoices] = useState<ChoiceRow[]>(() => (initial?.question?.choices ?? []).map((c, key) => ({ ...c, key })));
  // The choices as the page showed them, sent back so a save never undoes what someone else changed meanwhile.
  const [shown, setShown] = useState(() => (initial?.question?.choices ?? []).flatMap((c) => (c.id === null ? [] : [{ id: c.id, label: c.label }])));
  const [help, setHelp] = useState(initial?.question?.help ?? "");
  const volunteer = chosenKind === "volunteer", asks = chosenKind === "question", brings = chosenKind === "return";
  const [returnOf, setReturnOf] = useState<ReturnOf>(initial?.returnOf ?? "everything");
  const [state, run, pending] = useActionState(async () => {
    const fields: RequirementFields = { title, required, amount: volunteer ? Number(amount) : null, amountUnit: volunteer ? unit : null, dueOn: dueOn || null, returnOf: brings ? returnOf : null,
      question: asks ? { help: help || null, choices: add ? lines.split("\n").map((label) => ({ id: null, label })) : choices.map((c) => ({ id: c.id, label: c.label })), ...(add ? {} : { shown }) } : null };
    const r: Done & { choices?: { id: string; label: string }[] } = await safely(() => (add ? add(chosenKind, brings ? "student" : appliesTo, fields) : save!(fields)), failed);
    if (r.ok && add) { setTitle(""); setDueOn(""); setLines(""); setHelp(""); }
    // The choices as saved, each with its id: a new one is then changed, not added again, by the next save.
    if (r.ok && r.choices) setShown(r.choices.map((c) => ({ id: c.id, label: c.label })));
    if (r.ok && r.choices) setChoices((old) => r.choices!.map((c, i) => ({ ...c, key: old.filter((x) => x.label.trim() !== "")[i]?.key ?? 1000 + i })));
    return r;
  }, null);
  return (
    <form onSubmit={noSubmit} className="stack">
      {kinds && (
        <label className="field"><span>Kind</span>
          <select value={chosenKind} aria-describedby={brings ? `${formId}-kind-hint` : undefined} onChange={(e) => setKind(e.target.value)}>
            {kinds.map((k) => <option key={k.value} value={k.value} disabled={!k.available}>{k.label}{k.available ? "" : ` (${k.why ?? "coming later"})`}</option>)}
          </select></label>
      )}
      {kinds && brings && <p className="hint" id={`${formId}-kind-hint`}>A student with nothing out counts as done, so put this in the season&apos;s last step.</p>}
      <label className="field"><span>What it is, in your club&apos;s words</span><input maxLength={120} value={title} onChange={(e) => setTitle(e.target.value)} /></label>
      {asks && add && <TextArea id={`${formId}-choices`} label="Choices, one on each line" hint={NOT_HEALTH} rows={7} value={lines} onChange={(e) => setLines(e.target.value)} />}
      {asks && !add && <ChoicesEditor rows={choices} onChange={setChoices} />}
      {asks && <TextInput id={`${formId}-help`} label="A line of help (optional)" maxLength={HELP_MAX} value={help} onChange={(e) => setHelp(e.target.value)} />}
      {brings && <ChoiceGroup name="return-of" legend="What has to come back?" cols={1} value={returnOf} onChange={(v) => { if (isReturnOf(v)) setReturnOf(v); }} options={RETURN_OF.map((value) => ({ value, label: RETURN_LABELS[value] }))} />}
      {add && !brings && (
        <ChoiceGroup name="applies-to" legend="Asked of" value={appliesTo} onChange={(v) => setAppliesTo(v === "family" ? "family" : "student")}
          options={[...(perStudent ? [{ value: "student", label: "Each student" }] : []), { value: "family", label: "Each family, once" }]} />
      )}
      <ChoiceGroup name="required" legend="Required or optional" hint="An optional one is shown, and never holds the step open." value={required ? "required" : "optional"}
        onChange={(v) => setRequired(v === "required")} options={[{ value: "required", label: "Required" }, { value: "optional", label: "Optional" }]} />
      {volunteer && (
        <>
          <label className="field"><span>How much</span><input type="number" min={1} max={1000} step={1} value={amount} onChange={(e) => setAmount(e.target.value)} /></label>
          <ChoiceGroup name="unit" legend="Counted in" value={unit} onChange={(v) => setUnit(v === "hours" ? "hours" : "shifts")}
            options={[{ value: "shifts", label: "Shifts" }, { value: "hours", label: "Hours" }]} />
        </>
      )}
      <label className="field"><span>Due date (optional)</span><input type="date" value={dueOn} aria-describedby={brings && required && reminders ? `${formId}-due-hint` : undefined} onChange={(e) => setDueOn(e.target.value)} /></label>
      {brings && required && reminders && <p className="hint" id={`${formId}-due-hint`}>Families who still have something are reminded 14 and 3 days before.</p>}
      <Outcome state={state} />
      <button type="button" className="btn btn-outlined" disabled={pending} onClick={() => startTransition(() => run())}>{pending ? "Saving…" : add ? "Add requirement" : "Save requirement"}</button>
    </form>
  );
}

type Covers = "everyone" | "groups" | "chosen";
/**
 * Who a requirement is asked of: everyone, the students in the groups ticked (or their families), or those ticked in a
 * list from the roster, by the app's own ids. `groups` are the ones on offer, `on` those it is on now, and `everyone`
 * how many Everyone is; each choice says how many it asks. `mayAddGroup`: the person may keep groups, so with none yet
 * the form offers the way to add one.
 */
export function CoverageForm({ covers, chosen, candidates, noun, everyone, groups, on, mayAddGroup, save }: {
  covers: Covers; chosen: string[]; candidates: { id: string; label: string }[]; noun: "families" | "students";
  everyone: number; groups: GroupOffer[]; on: string[]; mayAddGroup: boolean;
  save: (covers: Covers, ids: string[]) => Promise<Done>;
}) {
  const [mode, setMode] = useState<Covers>(covers);
  const [picked, setPicked] = useState(() => new Set(chosen));
  const [ticked, setTicked] = useState(on);
  const [state, run, pending] = useActionState(async () => safely(() => save(mode, mode === "chosen" ? [...picked] : mode === "groups" ? ticked : []), failed), null);
  const students = noun === "students", asks = mode === "everyone" ? everyone : mode === "groups" ? reachOf(groups, ticked) : picked.size;
  const toggle = (id: string) => setPicked((old) => { const next = new Set(old); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  return (
    <form onSubmit={noSubmit} className="stack">
      <ChoiceGroup name="covers" legend="Asked of" value={mode} cols={1} onChange={(v) => setMode(v === "chosen" || v === "groups" ? v : "everyone")}
        options={[
          { value: "everyone", label: "Everyone" },
          { value: "groups", label: "Chosen groups", disabled: groups.length === 0 && mode !== "groups", hint: groups.length === 0 ? "No groups yet."
            : `${students ? "Students in a group you tick" : "Families with a student in a group you tick"}. It follows the group as students join and leave.` },
          { value: "chosen", label: `Only the ${noun} I choose` },
        ]} />
      {groups.length === 0 && mayAddGroup && <p><LinkButton variant="outlined" href="/staff/groups?add=group">Add a group</LinkButton></p>}
      {mode === "groups" && groups.length > 0 && <GroupTicks id="cover" groups={groups} ticked={ticked} onChange={setTicked} />}
      {mode === "chosen" && (
        <fieldset className="field checks">
          <legend>Choose {noun} ({picked.size} chosen)</legend>
          {candidates.length === 0 ? <p>The roster lists no {noun} to choose from.</p>
            : candidates.map((c) => <label key={c.id}><input type="checkbox" checked={picked.has(c.id)} onChange={() => toggle(c.id)} /> {c.label}</label>)}
        </fieldset>
      )}
      <p className="hint" aria-live="polite">Asks {asks} {asks === 1 ? (students ? "student" : "family") : noun}.</p>
      <Outcome state={state} />
      <p><Button size="lg" busy={pending} onClick={() => { if (!pending) startTransition(() => run()); }}>{pending ? "Saving…" : "Save who it is asked of"}</Button></p>
    </form>
  );
}

type AnswerFor = { choices: { id: string; label: string }[]; seen: string | null; save: (choiceId: string, seen: string | null) => Promise<Done> };
/**
 * A question answered for one family or student, `who`, inside its Drawer (`?answer=who`): its choices and one button.
 * `seen` is the answer that stands, if any. It is drawn only while its Drawer is open: a page lists hundreds of
 * students, and each would otherwise bring every choice.
 */
export function AnswerForForm({ who, ...form }: AnswerFor & { who: string }) {
  return useSearchParams()?.get("answer") === who ? <AnswerFields {...form} /> : null;
}
function AnswerFields({ choices, seen: given, save }: AnswerFor) {
  const id = useId();
  const [pick, setPick] = useState(given ?? "");
  const [seen, setSeen] = useState(given);
  const [state, run, pending] = useActionState(async () => {
    const r = await safely(() => save(pick, seen), failed);
    if (r.ok) setSeen(pick);
    return r;
  }, null);
  return (
    <form onSubmit={noSubmit} className="stack">
      <Select id={id} label="Answer" value={pick} onChange={(e) => setPick(e.target.value)}>
        {pick === "" && <option value="">Choose one</option>}
        {choices.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
      </Select>
      <Outcome state={state} />
      <Button size="lg" busy={pending} onClick={() => { if (!pending) startTransition(() => run()); }}>{pending ? "Saving…" : "Save this answer"}</Button>
    </form>
  );
}
