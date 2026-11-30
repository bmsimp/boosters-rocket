"use client";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { safely } from "@/app/components/action-error";
import { ActionOutcome, Button, Checkbox, LinkButton, Notice } from "@/app/components/ui";
import { MOVE_TOP } from "../move-words";

type Done = { ok: true; message: string; status?: "waiting" | "attention" } | { ok: false; errors: string[] };

/**
 * The press of the page that moves the portal's store into the books (./page.tsx), under what the server drew of it
 * (`children`). It confirms the list staff have looked at (`seen`, its digest; null when there is nothing to press): an
 * answer, or anyone's change, may draw another while the page is open, and then staff tick that they have checked that
 * one before the press is there again. Every change unticks it, one back to an earlier list too. Ticking moves nothing,
 * the focus neither, and the press is drawn below the box, never in its place, so no double click or held key on the
 * box reaches it. Its place is kept while it can't be seen: were the page to grow with the tick, the browser could
 * scroll it then, for a change of its layout that it had no room to follow before (scroll anchoring). It stays drawn
 * whatever the page becomes, so an answer isn't lost with it (but Not found, once QuickBooks is turned off, replaces
 * both). An answer takes the focus once it is drawn, and stays until the next one, so the page doesn't move under a
 * double click on the press. A move that worked leaves only its answer and the way to Store items, a plain link, so no
 * refresh of this page can hold it up.
 */
export function MoveConfirm({ books, hides, seen, act, children }: {
  books: string; hides: number; seen: string | null; act: (seen: string) => Promise<Done>; children: ReactNode;
}) {
  const [pending, setPending] = useState(false);
  const [state, setState] = useState<Done | null>(null);
  const [list, setList] = useState({ seen, changed: false, ticked: false });
  if (list.seen !== seen) setList({ seen, changed: true, ticked: false }); // drawn again at once, before anyone sees it
  const ready = seen !== null && list.seen === seen && (!list.changed || list.ticked);
  const running = useRef(false);
  const answer = useRef<HTMLDivElement>(null);
  const box = useId();
  useEffect(() => { if (state) answer.current?.focus(); }, [state]);
  const press = async () => {
    if (running.current || !ready) return;
    running.current = true;
    setPending(true);
    // An answer that never came says nothing of whether it moved.
    const r = await safely(() => act(seen), { ok: false, errors: ["We couldn't confirm whether the store moved. Reload the page to see where it is now."] } as Done);
    running.current = false;
    setPending(false);
    setState(r);
  };
  const moved = state?.ok === true && !state.status;
  const label = hides > 0 ? `Move this store and hide ${hides} ${hides === 1 ? "item" : "items"}` : `Move this store to ${books}`;
  return (
    <>
      {!moved && children}
      {state && <ActionOutcome state={state} ref={answer} />}
      {moved && <div className="box-foot"><LinkButton size="lg" plain href="/staff/store/items">Open Store items</LinkButton></div>}
      {!moved && seen !== null && list.changed && (
        <Notice tone="warning" title="This list has changed" titleId="move-changed-h">
          Check every item in the new list above before you move the store.
          <Checkbox id={box} label="I've checked the new list" checked={list.ticked} onChange={(e) => setList({ ...list, ticked: e.target.checked })} />
          <div className="box-foot">
            <Button variant="text" onClick={() => document.getElementById(MOVE_TOP)?.focus()}>Go to the top of the list</Button>
          </div>
        </Notice>
      )}
      {!moved && (pending || seen !== null) && <div className="stack" style={{ visibility: pending || ready ? undefined : "hidden" }}>
        <p className="hint">The move can&apos;t be undone, and leaving this page doesn&apos;t cancel it once it starts.</p>
        <p><Button size="lg" className="store-move-press" busy={pending} onClick={press}>{pending ? "Moving…" : label}</Button></p>
      </div>}
    </>
  );
}
