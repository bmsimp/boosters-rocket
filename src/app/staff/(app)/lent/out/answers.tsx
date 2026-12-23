"use client";
import { createContext, useContext, useMemo, useState, type ReactNode } from "react";

type Undone = { done: { ok: true; message: string } | { ok: false; errors: string[] }; n: number };
type Lent = { message: string; n: number };
type Answers = { lent: Lent | null; undone: Undone | null; sayLent: (message: string) => void; clearLent: () => void; sayUndone: (done: Undone["done"]) => void };
const Shared = createContext<Answers | null>(null);

/** The form's last answer and Just lent's, held together: what is lent clears what was said undone, and an Undo what was said lent. */
export function HandOutAnswers({ children }: { children: ReactNode }) {
  const [lent, setLent] = useState<Lent | null>(null), [undone, setUndone] = useState<Undone | null>(null);
  const value = useMemo<Answers>(() => ({ lent, undone,
    sayLent: (message) => { setLent((old) => ({ message, n: (old?.n ?? 0) + 1 })); setUndone(null); },
    clearLent: () => setLent(null),
    sayUndone: (done) => { setUndone((old) => ({ done, n: (old?.n ?? 0) + 1 })); if (done.ok) setLent(null); },
  }), [lent, undone]);
  return <Shared value={value}>{children}</Shared>;
}
export function useAnswers(): Answers {
  const v = useContext(Shared);
  if (!v) throw new Error("useAnswers() is for the parts of HandOutAnswers");
  return v;
}
