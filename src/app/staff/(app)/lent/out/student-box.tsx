"use client";
import { useState, type KeyboardEvent } from "react";
import { Field } from "@/app/components/ui";
import type { HandOutStudent } from "@/lib/lent/hand-out";
import { studentsMatching } from "@/lib/lent/rules";

/** As many as fit above a phone's keyboard. */
const SHOWN = 5;

/**
 * The student, found by typing part of a name: an editable combobox whose list opens under it as they type. A tap, or
 * Enter on the marked one (the first, until the arrows move it), chooses them and moves on to the first number. Leaving
 * the box with one student left in the list chooses that one. Coming back to it with none chosen, or the down arrow,
 * opens the list again.
 */
export function StudentBox({ id, students, typed, chosen, readOnly, error, onType, onChoose }: {
  id: string; students: HandOutStudent[]; typed: string; chosen: boolean; readOnly: boolean; error?: string; onType: (v: string) => void; onChoose: (s: HandOutStudent, moveOn: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState(0);
  const found = open ? studentsMatching(students, typed) : [], shown = found.slice(0, SHOWN);
  const marked = Math.min(at, shown.length - 1), listId = `${id}-list`, searching = open && typed.trim() !== "";
  const note = !searching ? "" : found.length === 0 ? "No student by that name." : found.length > SHOWN ? `${found.length - SHOWN} more. Keep typing.` : "";
  const choose = (s: HandOutStudent, moveOn: boolean) => { setOpen(false); setAt(0); onChoose(s, moveOn); };
  const reopen = () => { if (!chosen && !readOnly) setOpen(true); };
  const onKeyDown = (e: KeyboardEvent) => {
    if (readOnly) return;
    if (e.key === "Enter") {
      if (!searching) return; // chosen already: the form's own Enter
      e.preventDefault();
      if (shown[marked]) choose(shown[marked], true);
    } else if (e.key === "Escape" && open) { e.preventDefault(); setOpen(false); }
    else if (e.key === "ArrowDown" && !open) { e.preventDefault(); setAt(0); setOpen(true); }
    else if ((e.key === "ArrowDown" || e.key === "ArrowUp") && shown.length > 0) {
      e.preventDefault();
      setAt((marked + (e.key === "ArrowDown" ? 1 : shown.length - 1)) % shown.length);
    }
  };
  return (
    <div className="combo">
      <Field id={id} label="Student" error={error}>{(aria) => (
        <input type="text" role="combobox" aria-expanded={shown.length > 0} aria-controls={listId} aria-autocomplete="list" aria-activedescendant={shown[marked] ? `${listId}-${marked}` : undefined}
          placeholder="Type part of a name" autoComplete="off" autoCapitalize="words" spellCheck={false} enterKeyHint="next" maxLength={100} readOnly={readOnly} value={typed} {...aria} onFocus={reopen} onClick={reopen}
          onChange={(e) => { setOpen(true); setAt(0); onType(e.target.value); }} onKeyDown={onKeyDown}
          onBlur={() => { if (found.length === 1) choose(found[0]!, false); else setOpen(false); }} />
      )}</Field>
      {/* A press on the list must not take the focus from the box first: the box's own leaving would close it. */}
      <div className="combo-pop" hidden={!searching} onMouseDown={(e) => e.preventDefault()}>
        <ul id={listId} role="listbox" aria-label="Students" hidden={shown.length === 0}>
          {shown.map((s, i) => (
            <li key={s.id} id={`${listId}-${i}`} role="option" aria-selected={i === marked} onClick={() => choose(s, true)}>{s.name}{s.family && <span className="combo-more">{s.family}</span>}</li>
          ))}
        </ul>
        <p className="combo-note">{note}</p>
      </div>
      {/* Said from outside the list's box: one that was hidden a moment ago isn't read out. */}
      <span role="status" className="visually-hidden">{note}</span>
    </div>
  );
}
