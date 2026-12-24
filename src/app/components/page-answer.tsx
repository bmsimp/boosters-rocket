"use client";
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { ActionOutcome } from "./notice";

type Done = { ok: true; message: string; status?: "waiting" | "attention" } | { ok: false; errors: string[] };
const Say = createContext<((d: Done | null) => void) | null>(null);
/** How long the answer waits for an open dialog to close before it stops trying to take the focus. */
const FOCUS_WAIT_MS = 5_000;

/**
 * A page's answer, for a press that is gone once it has worked (a row's button, a bulk action, a row's Drawer): drawn
 * under the page's head, where it outlives what was pressed, and taking the focus as any answer does. While a dialog is
 * open the focus is the dialog's, so the answer takes it once that has closed. Put it around the page's own content,
 * after its `PageHeader`'s `head`; a press says its answer with usePageAnswer(). `first` is the answer of the press that
 * led here from another page (a record just added), drawn as the page opens until another takes its place. Saying null
 * takes an answer away, for a press that asks afresh and so makes the last one old.
 */
export function PageAnswer({ head, first, children }: { head: ReactNode; first?: Done; children: ReactNode }) {
  const [answer, setAnswer] = useState<{ done: Done; n: number } | null>(first ? { done: first, n: 0 } : null);
  const ref = useRef<HTMLDivElement>(null);
  const say = useCallback((done: Done | null) => setAnswer((old) => (done ? { done, n: (old?.n ?? 0) + 1 } : null)), []);
  useEffect(() => {
    if (!answer) return;
    const until = Date.now() + FOCUS_WAIT_MS;
    let timer: ReturnType<typeof setTimeout>;
    const take = () => {
      if (!document.querySelector("dialog:modal")) { ref.current?.focus(); return; }
      if (Date.now() < until) timer = setTimeout(take, 100);
    };
    timer = setTimeout(take, 0);
    return () => clearTimeout(timer);
  }, [answer]);
  return (
    <Say.Provider value={say}>
      {head}
      {answer && <ActionOutcome key={answer.n} state={answer.done} ref={ref} />}
      {children}
    </Say.Provider>
  );
}

/** Says a press's answer under the page's head; null on a page with no PageAnswer, where the press draws its own. */
export const usePageAnswer = () => useContext(Say);
