"use client";
import { startTransition, useActionState, useState } from "react";
import { useRouter } from "next/navigation";
import { ACTION_FAILED, safely } from "@/app/components/action-error";
import { ActionOutcome } from "@/app/components/notice";
import { ChoiceGroup } from "@/app/components/choice-group";
import { dayWords } from "@/lib/calendar/absence-rules";
import { Button, Checkbox, LinkButton, Select, Sheet, TextArea, TextInput } from "@/app/components/ui";

// The Add an event and Change this event form (docs/superpowers/specs/2026-11-29-calendar-design.md, section 6), in a
// Drawer. As on the season pages, state is the source of truth and the press calls the action, so a refusal keeps what
// was typed. It is given only what it shows: the event's own fields, the club's groups by name with their counts, and
// how many families each choice reaches (a group's families as numbers that stand for nothing outside the page, so the
// count of families the groups ticked reach is right with no family named).

export type EventFields = {
  title: string; kind: string; startsOn: string; endsOn: string; allDay: boolean; startsAt: string; endsAt: string;
  place: string; details: string; staffNote: string; repeatsUntil: string;
  /** "everyone", or "groups" with the groups ticked. */
  audience: string; groupIds: string[];
  /** Whether it asks families to say if a student can't make it, and the staff member emailed each time ("" for no one). */
  asksAbsence: boolean; absenceToldTo: string;
};
/** A group the form offers: its name, its count of active students, and the families it reaches, as numbers. */
export type GroupOffer = { id: string; name: string; students: number; reaches: number[] };
/** `families` and `marks`: a new day would clear what this many families said and who staff marked, so it isn't saved until the person agrees. */
type Done = { ok: true; message: string; eventId?: string } | { ok: false; errors: string[]; families?: number; marks?: number; cantEmail?: number; cantEmailNames?: string[] };
const failed: Done = { ok: false, errors: [ACTION_FAILED] };

const KINDS = [["practice", "Practice"], ["game", "Game"], ["concert", "Concert"], ["meeting", "Meeting"], ["other", "Other"]] as const;
const EMPTY: EventFields = { title: "", kind: "practice", startsOn: "", endsOn: "", allDay: false, startsAt: "", endsAt: "", place: "", details: "", staffNote: "", repeatsUntil: "", audience: "everyone", groupIds: [], asksAbsence: false, absenceToldTo: "" };

/** Names as a sentence lists them: "Rivera Family", "Rivera Family and Lee Family". */
const listWords = (names: string[]) => new Intl.ListFormat("en-US", { type: "conjunction" }).format(names);

/** How many events a weekly repeat makes from the first day to the last one's, counting the first. */
function weeksOf(from: string, until: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(until)) return 1;
  const days = Math.round((Date.parse(`${until}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
  return days >= 7 ? Math.floor(days / 7) + 1 : 1;
}

/**
 * An event's fields. `initial` fills it for a change, which never repeats. An added event opens its page (the first of
 * a weekly series); a change says what it did here. `reach`: how many families Everyone reaches. `mayAddGroup`: the
 * person may keep groups, so with none yet the form offers the way to add one. `offerEmail`, for a change while the club
 * allows email: "Email the families", ticked to begin with, to the families it's for after the save (the count above),
 * sent only for a new day, time or place, which the server decides. `tellable`: the staff an event that asks may name to be emailed each time, by name. A change to a
 * day families have already answered for asks first, in a dialog that says how many it clears.
 */
export function EventForm({ id, initial, reach, groups, mayAddGroup = false, offerEmail: offered = false, tellable, save }: {
  id: string; initial?: EventFields; reach: number; groups: GroupOffer[]; mayAddGroup?: boolean; offerEmail?: boolean; tellable: { id: string; name: string }[];
  save: (f: EventFields, email?: boolean, clearing?: number) => Promise<Done>;
}) {
  const router = useRouter();
  const [f, setF] = useState<EventFields>(initial ?? EMPTY);
  const [weekly, setWeekly] = useState(false);
  const [email, setEmail] = useState(true);
  const offersEmail = !!initial && offered;
  const set = (k: keyof EventFields) => (e: { target: { value: string } }) => setF((old) => ({ ...old, [k]: e.target.value }));
  const forGroups = f.audience === "groups";
  const sent = (): EventFields => ({ ...f, repeatsUntil: weekly ? f.repeatsUntil : "", ...(f.allDay ? { startsAt: "", endsAt: "" } : {}), groupIds: forGroups ? f.groupIds : [] });
  const tick = (groupId: string, on: boolean) => setF((old) => ({ ...old, groupIds: on ? [...old.groupIds, groupId] : old.groupIds.filter((g) => g !== groupId) }));
  const reaches = forGroups ? new Set(groups.filter((g) => f.groupIds.includes(g.id)).flatMap((g) => g.reaches)).size : reach;
  const [asking, setAsking] = useState<{ families: number; marks: number; cantEmail: number; names: string[] } | null>(null);
  const [state, run, pending] = useActionState(async (_was: Done | null, clearing: number | undefined) => {
    const r = await safely(() => (clearing !== undefined ? save(sent(), offersEmail && email, clearing) : offersEmail ? save(sent(), email) : save(sent())), failed);
    // A new day that clears what families said is asked about first, in the dialog, and never shown as a refusal.
    setAsking(!r.ok && r.families !== undefined ? { families: r.families, marks: r.marks ?? 0, cantEmail: r.cantEmail ?? 0, names: r.cantEmailNames ?? [] } : null);
    if (!r.ok && r.families !== undefined) return null;
    if (r.ok && r.eventId && !initial) router.push(`/staff/calendar/${r.eventId}`);
    return r;
  }, null);
  const many = weekly ? weeksOf(f.startsOn, f.repeatsUntil) : 1;
  const label = initial ? "Save the event" : many > 1 ? `Add ${many} events` : "Add the event";
  const keep = () => { if (!pending) setAsking(null); };
  return (
    <>
    <form className="stack" onSubmit={(e) => { e.preventDefault(); if (!pending) startTransition(() => run(undefined)); }}>
      <TextInput id={`${id}-title`} label="Title" maxLength={120} value={f.title} onChange={set("title")} autoComplete="off" />
      <Select id={`${id}-kind`} label="Kind" value={f.kind} onChange={set("kind")}>
        {KINDS.map(([value, words]) => <option key={value} value={value}>{words}</option>)}
      </Select>
      <TextInput id={`${id}-day`} label="Day" type="date" value={f.startsOn} onChange={set("startsOn")} />
      <TextInput id={`${id}-last`} label="Last day (optional)" hint="For an event over several days, such as band camp." type="date" value={f.endsOn} onChange={set("endsOn")} />
      <Checkbox id={`${id}-all`} label="All day" checked={f.allDay} onChange={(e) => setF((old) => ({ ...old, allDay: e.target.checked }))} />
      {!f.allDay && <>
        <TextInput id={`${id}-start`} label="Starts" type="time" value={f.startsAt} onChange={set("startsAt")} />
        <TextInput id={`${id}-end`} label="Ends" type="time" value={f.endsAt} onChange={set("endsAt")} />
      </>}
      {!initial && <>
        <Select id={`${id}-repeats`} label="Repeats" value={weekly ? "weekly" : "no"} onChange={(e) => setWeekly(e.target.value === "weekly")}>
          <option value="no">Doesn&apos;t repeat</option>
          <option value="weekly">Every week</option>
        </Select>
        {weekly && <TextInput id={`${id}-until`} label="Last one on" hint="Each week becomes its own event, so one can move or be cancelled alone." type="date" value={f.repeatsUntil} onChange={set("repeatsUntil")} />}
      </>}
      <TextInput id={`${id}-place`} label="Place" maxLength={200} value={f.place} onChange={set("place")} autoComplete="off" />
      <ChoiceGroup name={`${id}-for`} legend="Who it's for" cols={1} value={f.audience} onChange={(v) => setF((old) => ({ ...old, audience: v }))} options={[
        { value: "everyone", label: "Everyone", hint: "Every family in the club." },
        { value: "groups", label: "Chosen groups", hint: groups.length === 0 ? "No groups yet." : "Families with a student in a group you tick.",
          disabled: groups.length === 0 && !forGroups },
      ]} />
      {groups.length === 0 && mayAddGroup && <p><LinkButton variant="outlined" href="/staff/calendar/groups?add=group">Add a group</LinkButton></p>}
      {forGroups && (
        <fieldset className="checks">
          <legend>Groups</legend>
          {groups.map((g) => (
            <Checkbox key={g.id} id={`${id}-group-${g.id}`} label={`${g.name} (${g.students} ${g.students === 1 ? "student" : "students"})`}
              checked={f.groupIds.includes(g.id)} onChange={(e) => tick(g.id, e.target.checked)} />
          ))}
        </fieldset>
      )}
      <TextArea id={`${id}-details`} label="Details for families (optional)" rows={3} maxLength={2000} value={f.details} onChange={set("details")} />
      <TextInput id={`${id}-note`} label="Note for staff (optional)" hint="Families never see this." maxLength={500} value={f.staffNote} onChange={set("staffNote")} autoComplete="off" />
      <Checkbox id={`${id}-asks`} label="Ask families to say if a student can't make it" checked={f.asksAbsence} onChange={(e) => setF((old) => ({ ...old, asksAbsence: e.target.checked }))} />
      {f.asksAbsence && (
        <Select id={`${id}-told`} label="Email this person each time (optional)" value={f.absenceToldTo} onChange={set("absenceToldTo")}>
          <option value="">No one</option>
          {tellable.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </Select>
      )}
      <p className="hint" aria-live="polite">Goes to {reaches} {reaches === 1 ? "family" : "families"}.</p>
      {offersEmail && (
        <Checkbox id={`${id}-email`} label="Email the families" checked={email} onChange={(e) => setEmail(e.target.checked)}
          hint="Sent to the families above, only if the day, time or place changes." />
      )}
      {state && <ActionOutcome state={state} />}
      <p><Button type="submit" size="lg" busy={pending}>{pending ? "Saving…" : label}</Button></p>
    </form>
    <Sheet open={asking !== null} busy={pending} kind="confirm" title={`Move ${f.title.trim()} to ${/^\d{4}-\d{2}-\d{2}$/.test(f.startsOn) ? dayWords(f.startsOn) : "the new day"}?`} onClose={keep} footer={
      <>
        <Button variant="text" data-autofocus onClick={keep}>Keep the old day</Button>
        <Button busy={pending} onClick={() => { if (!pending && asking !== null) startTransition(() => run(asking.families)); }}>{pending ? "Moving…" : "Move this event"}</Button>
      </>
    }>
      {asking !== null && asking.families > 0 && <p>Moving the day clears what {asking.families === 1 ? "1 family" : `${asking.families} families`} told you{asking.cantEmail < asking.families && ", and we'll email them to ask again"}.</p>}
      {asking !== null && asking.cantEmail > 0 && <p>We can&apos;t email {asking.names.length > 0 ? listWords(asking.names) : asking.cantEmail === 1 ? "1 family" : `${asking.cantEmail} families`}, so please ask them yourself.</p>}
      {asking !== null && asking.marks > 0 && <p>Moving the day {asking.families > 0 && "also "}clears who came, which staff have already marked.</p>}
    </Sheet>
    </>
  );
}
