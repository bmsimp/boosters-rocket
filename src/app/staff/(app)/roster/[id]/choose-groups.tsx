"use client";
import { useEffect, useRef, useState, useTransition } from "react";
import { useSearchParams } from "next/navigation";
import { ACTION_FAILED, safely } from "@/app/components/action-error";
import { ActionOutcome, Button, ConfirmDialog, Drawer } from "@/app/components/ui";
import { firstName } from "@/lib/parents/first-name";
import { groupsWords, stopsWords, stoppedBy, type GroupAsk } from "@/lib/groups/words";
import { GroupTicks } from "../../group-ticks";

type Done = { ok: true; message: string } | { ok: false; errors: string[] };
const failed: Done = { ok: false, errors: [ACTION_FAILED] };

/**
 * Choose groups, on a student's row of their family's page: a Drawer (`?groups=<student>`) with a tick box for each
 * active group, the student's own ticked, saved at once. It sends only what was changed here. A save that stops a
 * requirement asks first, in the words Remove from the group uses on the group's page. `inactive`: the inactive groups
 * the student is in, named and not changeable here. `menuId`: the row's menu that opens it, in place of its own button. `asks`: what they could stop being asked for (asksToLose()).
 */
export function ChooseGroups({ menuId, id, name, groups, on, inactive, asks, save }: { menuId?: string; id: string; name: string; groups: { id: string; name: string; students: number }[]; on: string[]; inactive: string[]; asks: GroupAsk[];
  save: (join: string[], leave: string[]) => Promise<Done> }) {
  const [ticked, setTicked] = useState(on);
  const [answer, setAnswer] = useState<Done | null>(null);
  const [pending, start] = useTransition();
  const said = useRef<HTMLDivElement>(null);
  // The groups as last read: once a save has the page read again, the ticks start from what is stored now.
  const stored = on.join();
  const [from, setFrom] = useState(stored);
  if (from !== stored) { setFrom(stored); setTicked(on); }
  // Opened or closed: a choice left unsaved, and an old answer, never wait there for the next save.
  const open = useSearchParams()?.get("groups") === id;
  const [wasOpen, setWasOpen] = useState(open);
  if (wasOpen !== open) { setWasOpen(open); setTicked(on); setAnswer(null); }
  // The answer takes the focus, after the dialog that asked first has given it back.
  useEffect(() => {
    if (!answer) return;
    let t: ReturnType<typeof setTimeout>;
    const take = () => { if (document.querySelector("dialog.sheet-confirm[open]")) t = setTimeout(take, 50); else said.current?.focus(); };
    t = setTimeout(take, 0);
    return () => clearTimeout(t);
  }, [answer]);

  const first = firstName(name) ?? name;
  const stops = stopsWords(name, stoppedBy(asks, ticked));
  const send = async () => {
    const r = await safely(() => save(ticked.filter((g) => !on.includes(g)), on.filter((g) => !ticked.includes(g))), failed);
    return r;
  };
  const label = "Save groups";
  return (
    <Drawer param="groups" value={id} label={<>Choose groups<span className="visually-hidden">: {name}</span></>} title={`Choose groups for ${name}`} variant="tonal" size="sm" trigger={!menuId} returnFocusId={menuId}
      footer={stops !== null
        ? <ConfirmDialog label={label} variant="filled" size="lg" title={`Save ${first}'s groups?`} consequence={`${stops} Anything already signed or paid is kept.`} cancelLabel="Keep choosing" busyLabel="Saving…" answerHere={false}
          act={async () => { const r = await send(); if (r.ok) setAnswer(r); return r; }} />
        : <Button size="lg" busy={pending} onClick={() => { if (!pending) start(async () => { const r = await send(); setAnswer(r); }); }}>{pending ? "Saving…" : label}</Button>}>
      <div className="stack">
        <GroupTicks id={`choose-${id}`} groups={groups.map((g) => ({ ...g, active: true }))} ticked={ticked} onChange={(t) => { if (pending) return; setTicked(t); setAnswer(null); }} />
        {inactive.length > 0 && <p className="hint">{first} is also in {groupsWords(inactive.map((n) => ({ name: n, active: false })))}, which can&apos;t be changed here.</p>}
        <p className="hint">{first} is asked for what these groups are asked for.</p>
        {answer && <ActionOutcome state={answer} ref={said} />}
      </div>
    </Drawer>
  );
}
