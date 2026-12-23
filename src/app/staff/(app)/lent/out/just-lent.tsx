"use client";
import { useEffect, useRef, useState, useTransition } from "react";
import { ACTION_FAILED, safely } from "@/app/components/action-error";
import { ActionOutcome, Button, List, ListRow } from "@/app/components/ui";
import type { JustLent } from "@/lib/lent/hand-out";
import { itemMidWords } from "@/lib/lent/rules";
import { useAnswers } from "./answers";

type Done = { ok: true; message: string } | { ok: false; errors: string[] };

/** "Marching jacket 123 in place of 114, bib pants 204" */
const piecesOf = (r: JustLent) => r.pieces.map((p, i) => `${i === 0 ? p.item : itemMidWords(p.item)} ${p.number}${p.inPlaceOf ? ` in place of ${p.inPlaceOf}` : ""}`).join(", ");

/** The last few presses of this visit, each with Undo while all of it is still out. The answer is the card's: the row it was on is gone. */
export function JustLentList({ rows, undo }: { rows: JustLent[]; undo: (loanId: string) => Promise<Done> }) {
  const { undone: answer, sayUndone } = useAnswers();
  const [busy, setBusy] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { if (answer) ref.current?.focus(); }, [answer]);
  const press = (loanId: string) => {
    if (pending) return;
    setBusy(loanId);
    start(async () => {
      const done = await safely(() => undo(loanId), { ok: false as const, errors: [ACTION_FAILED] });
      sayUndone(done);
    });
  };
  return (
    <>
      {answer && <ActionOutcome key={answer.n} state={answer.done} ref={ref} />}
      {rows.length === 0 ? <p>Nothing yet.</p> : (
        <List label="Just lent">
          {rows.map((r) => <ListRow key={r.loanId} title={r.student} meta={[piecesOf(r), r.undo ? null : "Changed since, so it can't be undone"]} action={r.undo
            ? <Button variant="tonal" size="sm" busy={pending && busy === r.loanId} onClick={() => press(r.loanId)}>Undo<span className="visually-hidden"> what {r.student} was lent</span></Button> : undefined} />)}
        </List>
      )}
    </>
  );
}
