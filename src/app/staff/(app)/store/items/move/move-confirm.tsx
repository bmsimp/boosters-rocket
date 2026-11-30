"use client";
import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { safely } from "@/app/components/action-error";
import { ActionOutcome, Button, Checkbox, LinkButton, Notice } from "@/app/components/ui";
import { MOVE_TOP } from "../move-words";

type Done = { ok: true; message: string; status?: "waiting" | "attention" } | { ok: false; errors: string[] };
const noSubscribe = () => () => {};

/**
 * The press of the page that moves the portal's store into the books (./page.tsx), under what the server drew of it
 * (`children`). It confirms the list staff have looked at (`seen`, its digest; null when there is nothing to press).
 *
 * Every list needs its own tick, the first one too: `ticked` is the digest staff ticked, and starts as none, so a page
 * that is new, loaded again, gone back to or has lost its state has no press. The press is there, and works, only while
 * the digest ticked is the one on the page. The tick goes with any change of the list (so one back to an earlier list
 * needs a new one), with every answer, and when the browser keeps the page for Back or shows it again. `tick` is the
 * same digest for the press itself to read: it goes the moment an answer arrives, before anything is drawn again. The
 * server draws the box disabled, and a new one takes its place once the page works: the browser may have ticked the
 * server's one (a tick before then, or one it brought back), and React keeps that. "This list has changed" only helps:
 * nothing depends on it, and a change the page never saw isn't told.
 *
 * Ticking moves nothing, the focus neither. The press is below the box, never in its place, and its own place is kept
 * while it can't be seen: were the page to grow with the tick, the browser could scroll it then, for a change of its
 * layout that it had no room to follow before (scroll anchoring). An answer and the notice are drawn below the press, so
 * they don't push the box to where the press was. So no double click or held key on either reaches the other.
 *
 * It stays drawn whatever the page becomes, so an answer isn't lost with it (but Not found, once QuickBooks is turned
 * off, replaces both). An answer takes the focus once it is drawn, and stays until the next one. A move that worked
 * leaves only its answer and the way to Store items, a plain link, so no refresh of this page can hold it up.
 */
export function MoveConfirm({ books, hides, seen, act, children }: {
  books: string; hides: number; seen: string | null; act: (seen: string) => Promise<Done>; children: ReactNode;
}) {
  const [pending, setPending] = useState(false);
  const [state, setState] = useState<Done | null>(null);
  const [ticked, setTicked] = useState<string | null>(null);
  const tick = useRef<string | null>(null);
  const setTick = useCallback((digest: string | null) => { tick.current = digest; setTicked(digest); }, []);
  const ready = seen !== null && ticked === seen;
  const [list, setList] = useState({ seen, changed: false }); // for the notice alone
  if (list.seen !== seen) setList({ seen, changed: true });
  const works = useSyncExternalStore(noSubscribe, () => true, () => false);
  const running = useRef(false);
  const answer = useRef<HTMLDivElement>(null);
  const box = useId();
  useEffect(() => { if (state) answer.current?.focus(); }, [state]);
  useEffect(() => () => setTick(null), [seen, setTick]); // after a change of the list, which has no press meanwhile
  useEffect(() => {
    const kept = (e: PageTransitionEvent) => { if (e.type === "pagehide" || e.persisted) flushSync(() => setTick(null)); };
    window.addEventListener("pagehide", kept);
    window.addEventListener("pageshow", kept);
    return () => { window.removeEventListener("pagehide", kept); window.removeEventListener("pageshow", kept); };
  }, [setTick]);
  const press = async () => {
    if (running.current || seen === null || tick.current !== seen) return;
    running.current = true;
    setPending(true);
    // An answer that never came says nothing of whether it moved.
    const r = await safely(() => act(seen), { ok: false, errors: ["We couldn't confirm whether the store moved. Reload the page to see where it is now."] } as Done);
    setTick(null); // each try needs its own
    running.current = false;
    setPending(false);
    setState(r);
  };
  const moved = state?.ok === true && !state.status;
  const label = hides > 0 ? `Move this store and hide ${hides} ${hides === 1 ? "item" : "items"}` : `Move this store to ${books}`;
  return (
    <>
      {!moved && children}
      {!moved && seen !== null && <div className="stack">
        <p className="hint" id={`${box}-how`}>Tick the box to show the button that moves the store.</p>
        <Checkbox key={works ? "works" : "server"} id={box} label="I've checked everything this move will change" autoComplete="off" aria-describedby={`${box}-how`}
          disabled={!works} checked={ready} onChange={(e) => setTick(e.target.checked ? seen : null)} />
      </div>}
      {!moved && (pending || seen !== null) && <div className="stack" style={{ visibility: pending || ready ? undefined : "hidden" }}>
        <p className="hint">The move can&apos;t be undone, and leaving this page doesn&apos;t cancel it once it starts.</p>
        <p><Button size="lg" className="store-move-press" busy={pending} onClick={press}>{pending ? "Moving…" : label}</Button></p>
      </div>}
      {state && <ActionOutcome state={state} ref={answer} />}
      {moved && <div className="box-foot"><LinkButton size="lg" plain href="/staff/store/items">Open Store items</LinkButton></div>}
      {!moved && seen !== null && list.changed && (
        <Notice tone="warning" title="This list has changed" titleId="move-changed-h">
          Check everything above again before you move the store.
          <div className="box-foot">
            <Button variant="text" onClick={() => document.getElementById(MOVE_TOP)?.focus()}>Go to the top of the list</Button>
          </div>
        </Notice>
      )}
    </>
  );
}
