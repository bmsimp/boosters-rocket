"use client";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { flushSync } from "react-dom";
import { ActionOutcome, Button, Checkbox, LinkButton, Notice, PageHeader } from "@/app/components/ui";
import { MOVE_CONFIRM, MOVE_TOP, MOVE_UNKNOWN, readingAlready, type MoveAnswer } from "../move-words";

/** The portal's own answer, or the one that says we can't tell: a proxy's page, or anything else, is never taken for one. */
async function answerOf(sent: Promise<Response>): Promise<MoveAnswer> {
  try {
    const a = (await (await sent).json()) as { ok?: unknown; message?: unknown; status?: unknown; errors?: unknown } | null;
    if (a?.ok === true && typeof a.message === "string") return { ok: true, message: a.message, ...(a.status === "waiting" || a.status === "attention" ? { status: a.status } : {}) };
    if (a?.ok === false && Array.isArray(a.errors) && a.errors.length > 0 && a.errors.every((e) => typeof e === "string")) return { ok: false, errors: a.errors };
  } catch { /* lost, stopped, or not ours */ }
  return MOVE_UNKNOWN;
}
const noSubscribe = () => () => {};
/** How long after a move that worked a click opens nothing: longer than any double click. */
const SECOND_CLICK_MS = 1000;

/** Whether an answer says that the store has moved, not that we can't tell or must wait. */
const hasMoved = (a: MoveAnswer | null): boolean => a?.ok === true && !a.status;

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
 * The press, with its list ticked, is when staff commit to the move. It makes its request itself, at once and once,
 * never through Next.js, which keeps a server action back while a link's page is still coming and could send it after
 * staff had taken back their tick. So the box can't be changed while a request runs. The browser may still hold the
 * request or send it late, also after staff have left: that is known and said by the press, and the server moves only
 * the very list that was ticked. Nothing here makes it again. Where the page is put away, shown again or replaced by
 * another, its request is dropped, only to stop waiting for it: that is no way to stop a move. A page shown again after
 * that says we can't tell whether the store moved, with no tick and no press. The page is drawn again (Next.js's
 * refresh, which carries no press) only after an answer, and not after a move that worked: with the books turned off
 * at that moment it would be Not found, and the answer lost.
 *
 * `moving`: the server says a confirmed press is under way, and draws no list. The page that made it says "Moving…";
 * any other says that the store may be moving, unless its own answer has just said that the books are being read. The
 * list going away and coming back for that alone is no change of it, but needs a new tick, as any list does.
 *
 * Ticking moves nothing, the focus neither. The press is below the box, never in its place, and its own place is kept
 * while it can't be seen: were the page to grow with the tick, the browser could scroll it then, for a change of its
 * layout that it had no room to follow before (scroll anchoring). An answer and the notice are drawn below the press, so
 * they don't push the box to where the press was. So no double click or held key on either reaches the other. While the
 * next press runs, the answer of the one before it is hidden with its place kept, so nothing moves. A move that worked
 * makes the page shorter, which can bring a link to where the press was: clicks open nothing for a second after it.
 *
 * It stays drawn whatever the page becomes, so an answer isn't lost with it (but another page in its place takes both:
 * Not found, once QuickBooks is turned off, a refusal, the error page, or a whole page loaded). An answer takes the
 * focus once it is drawn, and stays until the next press. It draws the page's head too, whose line on what will happen
 * goes once it has. A move that worked leaves only its answer and the way to Store
 * items, a plain link, so no refresh of this page can hold it up.
 */
export function MoveConfirm({ books, hides, seen, moving, lede, children }: { books: string; hides: number; seen: string | null; moving: boolean; lede: string | undefined; children: ReactNode }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [state, setState] = useState<MoveAnswer | null>(null);
  const [ticked, setTicked] = useState<string | null>(null);
  const tick = useRef<string | null>(null);
  const setTick = useCallback((digest: string | null) => { tick.current = digest; setTicked(digest); }, []);
  const ready = seen !== null && ticked === seen;
  // For the notice alone: the list last drawn while no press was under way, and none before the first of those.
  const [list, setList] = useState<{ seen: string | null | undefined; changed: boolean }>({ seen: moving ? undefined : seen, changed: false });
  if (!moving && list.seen !== seen) setList({ seen, changed: list.changed || list.seen !== undefined });
  const works = useSyncExternalStore(noSubscribe, () => true, () => false);
  const running = useRef<AbortController | null>(null);
  const answer = useRef<HTMLDivElement>(null);
  const box = useId();
  useEffect(() => { if (state) answer.current?.focus(); }, [state]);
  useEffect(() => () => setTick(null), [seen, setTick]); // after a change of the list, which has no press meanwhile
  useEffect(() => {
    /** The page is put away, or shown again: no tick stays, and a request that ran has an answer we can't know. */
    const left = (e: PageTransitionEvent) => {
      if (e.type !== "pagehide" && !e.persisted) return;
      const was = running.current;
      running.current = null;
      was?.abort();
      flushSync(() => {
        setTick(null);
        if (was) { setPending(false); setState(MOVE_UNKNOWN); }
      });
    };
    window.addEventListener("pagehide", left);
    window.addEventListener("pageshow", left);
    return () => { window.removeEventListener("pagehide", left); window.removeEventListener("pageshow", left); };
  }, [setTick]);
  useEffect(() => () => { running.current?.abort(); running.current = null; }, []); // another page has taken this one's place
  const press = () => {
    if (running.current || seen === null || tick.current !== seen) return;
    const own = running.current = new AbortController();
    const sent = fetch(MOVE_CONFIRM, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ seen }),
      credentials: "same-origin", cache: "no-store", redirect: "error", signal: own.signal,
    });
    setPending(true);
    void answerOf(sent).then((a) => {
      if (running.current !== own) return; // the page was put away meanwhile: a late answer brings nothing back
      setTick(null); // each try needs its own
      running.current = null;
      setPending(false);
      setState({ ...a }); // one of its own, even with the last one's words, so it takes the focus
      if (!hasMoved(a)) router.refresh();
    });
  };
  const moved = hasMoved(state);
  useLayoutEffect(() => { // before the shorter page can be clicked
    if (!moved) return;
    const until = performance.now() + SECOND_CLICK_MS;
    const second = (e: Event) => { if (e.timeStamp < until) { e.preventDefault(); e.stopImmediatePropagation(); } };
    window.addEventListener("mousedown", second, true); // which would take the focus from the answer
    window.addEventListener("click", second, true);
    return () => { window.removeEventListener("mousedown", second, true); window.removeEventListener("click", second, true); };
  }, [moved]);
  const saysReading = state?.ok === true && state.message === readingAlready(books);
  const label = hides > 0 ? `Move this store and hide ${hides} ${hides === 1 ? "item" : "items"}` : `Move this store to ${books}`;
  return (
    <>
      <div>{/* so the page head keeps no room of its own for the way back, a plain link above it */}
        <p className="back-to-settings"><a href="/staff/store/items">Back to Store items</a></p>
        <PageHeader title={`Move this store to ${books}`} lede={moved ? undefined : lede} />
      </div>
      {!moved && children}
      {!moved && moving && !pending && !saysReading && <Notice tone="info">This store may be moving right now. Reload the page in a minute to check, though it can take a few minutes.</Notice>}
      {!moved && seen !== null && <div className="stack">
        <p className="hint" id={`${box}-how`}>Tick the box to show the button that moves the store.</p>
        <Checkbox className={pending ? "move-locked" : undefined} key={works ? "works" : "server"} id={box} label="I've checked everything this move will change" autoComplete="off" aria-describedby={`${box}-how`}
          disabled={!works} aria-disabled={pending || undefined} checked={ready} onChange={(e) => { if (!running.current) setTick(e.target.checked ? seen : null); }} />
      </div>}
      {!moved && (pending || seen !== null) && <div className="stack" style={{ visibility: pending || ready ? undefined : "hidden" }}>
        <p className="hint">The move can&apos;t be undone, and once you press the button, the store may move even if you leave this page. To check, come back and reload the page.</p>
        <p><Button size="lg" className="store-move-press" busy={pending} onClick={press}>{pending ? "Moving…" : label}</Button></p>
      </div>}
      {state && <ActionOutcome state={state} ref={answer} className={pending ? "place-kept" : undefined} />}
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
