"use client";
import Link from "next/link";
import { startTransition, useEffect, useRef, useState } from "react";
import { ACTION_FAILED, safely } from "@/app/components/action-error";
import { ActionOutcome, Button, Card, List, ListRow, TextInput } from "@/app/components/ui";
import { nothingFoundWords, piecesFound, piecesListed, piecesWords, type PieceOut } from "@/lib/lent/rules";
import type { JustTakenBack } from "@/lib/lent/take-back";
import { BackBy } from "../where-it-is";

type Done = { ok: true; message: string } | { ok: false; errors: string[] };
const failed: Done = { ok: false, errors: [ACTION_FAILED] };
const BOX = "take-back-find";
/** As many students as are worth reading before typing another letter. */
const SHOWN = 5;

/** A piece that is out, with when it is due back, its own press, and who has it unless its card is that student's. */
function PieceOutRow({ piece: p, named, busy, onTake }: { piece: PieceOut; named: boolean; busy: boolean; onTake: () => void }) {
  return (
    <ListRow title={`${p.item} ${p.number}`} meta={[!named && (p.family ? `${p.student}, ${p.family}` : p.student), !p.active && "No longer active", p.backBy && <>Back by <BackBy backBy={p.backBy} late={p.late} /></>]}
      action={<Button variant="tonal" size="sm" busy={busy} onClick={onTake}>Take back {p.number}<span className="visually-hidden"> from {p.student}, {p.item}</span></Button>} />
  );
}

/**
 * Take back's box, what it finds as it is typed, and Just taken back. A press names the loans it lists, so one made on an
 * old page touches no later loan. Once it is saved the box is empty and has the focus for the next piece; but when a
 * student found by name still has something else, the name stays, for that. Whatever fails keeps what was typed. There is
 * one answer on the page at a time: by the box for a press there, in Just taken back for an Undo.
 */
export function TakeBack({ out, justBack, start, takeBack, undo }: {
  out: PieceOut[]; justBack: JustTakenBack[]; start: string; takeBack: (loanIds: string[]) => Promise<Done>; undo: (loanId: string, moment: string) => Promise<Done>;
}) {
  const [typed, setTyped] = useState(start);
  const [answer, setAnswer] = useState<{ of: "take" | "undo"; done: Done; n: number } | null>(null);
  // The press being saved, from the press to its answer: not until the page's lists have been read again, which comes
  // after the box is emptied for the next piece. A press on a row that is still listed then is answered by the server.
  const [busy, setBusy] = useState("");
  const [focusOn, setFocusOn] = useState<{ box: boolean } | null>(null);
  const answerRef = useRef<HTMLDivElement>(null), foundRef = useRef<HTMLSpanElement>(null);
  // After the answer is drawn: the box for the next piece, or the answer itself.
  useEffect(() => { if (focusOn) (focusOn.box ? document.getElementById(BOX) : answerRef.current)?.focus(); }, [focusOn]);

  const { numbered, students } = piecesFound(out, typed), shown = students.slice(0, SHOWN), searching = typed.trim() !== "";
  const none = searching && numbered.length === 0 && students.length === 0;
  const note = none ? nothingFoundWords(typed) : students.length > SHOWN ? `${students.length - SHOWN} more ${students.length - SHOWN === 1 ? "student" : "students"}. Keep typing.` : "";
  const count = new Set([...numbered, ...shown.flatMap((s) => s.pieces)].map((p) => p.loanId)).size;
  const say = (of: "take" | "undo", done: Done) => setAnswer((old) => ({ of, done, n: (old?.n ?? 0) + 1 }));

  const press = (key: string, loanIds: string[], all: PieceOut[]) => {
    if (busy) return;
    setBusy(key);
    startTransition(async () => {
      const done = await safely(() => takeBack(loanIds), failed);
      const next = done.ok && all.every((p) => loanIds.includes(p.loanId));
      say("take", done);
      if (next) setTyped("");
      setBusy("");
      setFocusOn({ box: next });
    });
  };
  const pressUndo = (r: JustTakenBack) => {
    if (busy) return;
    setBusy(r.moment);
    startTransition(async () => { say("undo", await safely(() => undo(r.loanId, r.moment), failed)); setBusy(""); setFocusOn({ box: false }); });
  };
  const rows = (pieces: PieceOut[], card: string, whole: boolean) => pieces.map((p) => {
    const key = `${card} ${p.loanId}`;
    return <PieceOutRow key={p.loanId} piece={p} named={whole} busy={busy === key} onTake={() => press(key, [p.loanId], whole ? pieces : [p])} />;
  });
  return (
    <>
      <Card>
        {/* Enter goes to what was found, and takes nothing back by itself. */}
        <form className="stack" autoComplete="off" onSubmit={(e) => { e.preventDefault(); foundRef.current?.focus(); }}>
          {answer?.of === "take" && <ActionOutcome key={answer.n} state={answer.done} ref={answerRef} />}
          <TextInput id={BOX} label="Number or student" autoComplete="off" autoCapitalize="words" spellCheck={false} enterKeyHint="search" maxLength={100} readOnly={busy !== ""} value={typed} onChange={(e) => setTyped(e.target.value)} />
          {note && <p>{note}</p>}
        </form>
        <span role="status" className="visually-hidden">{note || (searching ? `${piecesWords(count)} found.` : "")}</span>
      </Card>
      {numbered.length > 0 && (
        <Card title={<span ref={foundRef} tabIndex={-1}>Number {numbered[0]!.number}</span>} titleId="found-number-h">
          <List label={`Number ${numbered[0]!.number}`}>{rows(numbered, "number", false)}</List>
        </Card>
      )}
      {shown.map((s, i) => (
        <Card key={s.id} title={<span ref={i === 0 && numbered.length === 0 ? foundRef : undefined} tabIndex={-1}>{s.family ? `${s.name}, ${s.family}` : s.name}</span>} titleId={`found-${s.id}`}
          headActions={s.pieces.length > 1 ? <Button size="lg" busy={busy === s.id} onClick={() => press(s.id, s.pieces.map((p) => p.loanId), s.pieces)}>
            Take back all {piecesWords(s.pieces.length)}<span className="visually-hidden"> from {s.name}</span></Button> : undefined}>
          <List label={s.name}>{rows(s.pieces, s.id, true)}</List>
        </Card>
      ))}
      <Card title="Just taken back" titleId="just-back-h">
        {answer?.of === "undo" && <ActionOutcome key={answer.n} state={answer.done} ref={answerRef} />}
        {justBack.length === 0 ? <p>Nothing yet.</p> : (
          <List label="Just taken back">
            {justBack.map((r) => <ListRow key={`${r.moment} ${r.loanId}`} meta={[r.student, r.undo ? null : "Changed since, so it can't be undone"]}
              title={<span className="lent-links">{r.pieces.map((p) => <Link key={p.id} href={`/staff/lent/pieces/${p.id}`}>{p.item} {p.number}</Link>)}</span>}
              action={r.undo ? <Button variant="tonal" size="sm" busy={busy === r.moment} onClick={() => pressUndo(r)}>Undo<span className="visually-hidden"> taking back {piecesListed(r.pieces)} from {r.student}</span></Button> : undefined} />)}
          </List>
        )}
      </Card>
    </>
  );
}
