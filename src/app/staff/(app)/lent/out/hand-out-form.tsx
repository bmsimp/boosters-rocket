"use client";
import { useEffect, useRef, useState, useTransition, type KeyboardEvent } from "react";
import { ACTION_FAILED, safely } from "@/app/components/action-error";
import { ActionOutcome, Button, Sheet, TextInput } from "@/app/components/ui";
import type { HandOutAnswer, HandOutPress, HandOutStudent } from "@/lib/lent/hand-out";
import { NUMBER_MAX, swapWords } from "@/lib/lent/rules";
import { firstName } from "@/lib/parents/first-name";
import { useAnswers } from "./answers";
import { StudentBox } from "./student-box";

type Item = { id: string; name: string; digits: boolean };
type Swap = { loanId: string; take: boolean };
type Refused = Extract<HandOutAnswer, { ok: false }>;
const failed: HandOutAnswer = { ok: false, errors: [ACTION_FAILED] };
const STUDENT = "hand-out-student";
const boxId = (itemId: string) => `hand-out-${itemId}`;

/**
 * Step 2 of Hand out: a student, one number box for each item, and one press that lends the whole set. It clears for the
 * next student once it is saved, with the focus back on Student; whatever is refused keeps what was typed and says what
 * to fix by its box. While a press is on its way its boxes can't be changed, so a swap is always for the number it names. It never moves on by itself: a student with one of the items already is asked about first.
 */
export function HandOutForm({ items, students, groupId, backBy, lend }: {
  items: Item[]; students: HandOutStudent[]; groupId: string | null; backBy: string | null; lend: (press: HandOutPress) => Promise<HandOutAnswer>;
}) {
  const [student, setStudent] = useState<HandOutStudent | null>(null);
  const [typed, setTyped] = useState("");
  const [numbers, setNumbers] = useState<Record<string, string>>({});
  const [wrong, setWrong] = useState<Refused | null>(null);
  const { lent: saved, sayLent, clearLent } = useAnswers();
  const [ask, setAsk] = useState<{ q: NonNullable<Refused["swap"]>; answered: Record<string, Swap> } | null>(null);
  const [pending, start] = useTransition();
  const [focusOn, setFocusOn] = useState<{ id: string } | null>(null);
  const alertRef = useRef<HTMLDivElement>(null);
  // A question takes the focus on its words, so an Enter meant for the last number box, or for the question before it in
  // the same dialog, can't answer it. The dialog's title is read as it opens; a later question says its own.
  const askRef = useRef<HTMLParagraphElement>(null);
  const again = ask !== null && Object.keys(ask.answered).length > 0, asked = ask?.q.loanId;
  useEffect(() => { if (asked) askRef.current?.focus(); }, [asked]);
  // After the answer is drawn: the next student's box, or the first thing to fix.
  useEffect(() => { if (focusOn) (focusOn.id === "" ? alertRef.current : document.getElementById(focusOn.id))?.focus(); }, [focusOn]);

  const refused = (r: Refused) => {
    clearLent();
    setWrong(r);
    const box = items.find((i) => r.boxes?.[i.id]);
    setFocusOn({ id: r.student ? STUDENT : box ? boxId(box.id) : "" });
  };
  const send = (answered: Record<string, Swap>) => {
    if (pending) return;
    if (!student) { setAsk(null); refused({ ok: false, errors: [], student: "Choose a student from the list." }); return; }
    if (!items.some((i) => numbers[i.id]?.trim())) { setAsk(null); refused({ ok: false, errors: [], boxes: { [items[0]!.id]: items.length === 1 ? "Type a number." : "Type at least one number." } }); return; }
    start(async () => {
      const r = await safely(() => lend({ studentId: student.id, groupId, backBy, boxes: items.map((i) => ({ itemId: i.id, number: numbers[i.id] ?? "", swap: answered[i.id] ?? null })) }), failed);
      if (!r.ok && r.swap) { setWrong(null); setAsk({ q: r.swap, answered }); return; }
      setAsk(null);
      if (!r.ok) { refused(r); return; }
      sayLent(r.message);
      setWrong(null); setStudent(null); setTyped(""); setNumbers({});
      setFocusOn({ id: STUDENT });
    });
  };
  const words = ask && swapWords(ask.q);
  const answer = (take: boolean) => { if (ask) send({ ...ask.answered, [ask.q.itemId]: { loanId: ask.q.loanId, take } }); };
  // Keep, with nothing else typed, has nothing to send: the number is cleared and the student stays.
  const keep = () => {
    if (!ask || ask.q.rest) { answer(false); return; }
    setNumbers((old) => ({ ...old, [ask.q.itemId]: "" }));
    setAsk(null);
  };
  // Enter moves along the boxes and lends from the last, so a set is typed without leaving the keyboard.
  const onEnter = (at: number) => (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== "Enter" || at === items.length - 1) return;
    e.preventDefault();
    document.getElementById(boxId(items[at + 1]!.id))?.focus();
  };
  return (
    <form className="stack hand-out" autoComplete="off" noValidate onSubmit={(e) => { e.preventDefault(); send({}); }}>
      {saved && <ActionOutcome key={saved.n} state={{ ok: true, message: saved.message }} />}
      <StudentBox id={STUDENT} students={students} typed={typed} chosen={student !== null} readOnly={pending} error={wrong?.student}
        onType={(v) => { setTyped(v); setStudent(null); if (wrong?.student) setWrong({ ...wrong, student: undefined }); }}
        onChoose={(s, moveOn) => { setStudent(s); setTyped(s.family ? `${s.name}, ${s.family}` : s.name); setWrong(null); if (moveOn) document.getElementById(boxId(items[0]!.id))?.focus(); }} />
      <div className="hand-out-numbers">
        {items.map((i, at) => (
          <TextInput key={i.id} id={boxId(i.id)} label={i.name} inputMode={i.digits ? "numeric" : undefined} enterKeyHint={at === items.length - 1 ? "go" : "next"} autoCapitalize="characters" spellCheck={false}
            maxLength={NUMBER_MAX} readOnly={pending} value={numbers[i.id] ?? ""} error={wrong?.boxes?.[i.id]} onKeyDown={onEnter(at)} onChange={(e) => {
              const v = e.target.value;
              setNumbers((old) => ({ ...old, [i.id]: v }));
              if (wrong?.boxes?.[i.id]) setWrong({ ...wrong, boxes: { ...wrong.boxes, [i.id]: "" } });
            }} />
        ))}
      </div>
      {wrong && wrong.errors.length > 0 && <ActionOutcome state={{ ok: false, errors: wrong.errors }} ref={alertRef} />}
      <p><Button type="submit" size="lg" busy={pending}>{pending ? "Lending…" : student ? `Lend to ${firstName(student.name) ?? student.name}` : "Lend to this student"}</Button></p>
      <Sheet open={ask !== null} busy={pending} kind="confirm" title={words?.title ?? ""} onClose={() => { if (!pending) setAsk(null); }} footer={words && (
        <>
          <Button variant="text" aria-disabled={pending || undefined} onClick={() => { if (!pending) keep(); }}>{words.keep}</Button>
          <Button busy={pending} onClick={() => { if (!pending) answer(true); }}>{pending ? "Lending…" : words.swap}</Button>
        </>
      )}>
        <p ref={askRef} tabIndex={-1}>{again && <span className="visually-hidden">{words?.title} </span>}{words?.body}</p>
      </Sheet>
    </form>
  );
}
