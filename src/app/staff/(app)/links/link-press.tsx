"use client";
import { createContext, useContext, useRef, useState, useTransition, type ReactNode } from "react";
import { ACTION_FAILED, safely } from "@/app/components/action-error";
import { ActionOutcome } from "@/app/components/notice";
import { ChoiceGroup } from "@/app/components/choice-group";
import { RowMenu, type RowEntry } from "@/app/components/row-menu";
import { Button, type ButtonSize, type ButtonVariant } from "@/app/components/ui/button";
import { ConfirmDialog } from "@/app/components/ui/sheet";

// The accounting links screen's presses (stage 4's slice M3a): each a button bound to its server action, and what it
// answered. A press re-reads the page, and a family linked or left unlinked changes its row (its button may go), so
// the answers are kept above the list, not beside the button: the newest first, each press its own. Each press is given
// only its words and the bound action, which carries the ids, way of choosing, roster tag and stamp the page drew.
type Done = { ok: true; message: string } | { ok: false; errors: string[] };
const failed: Done = { ok: false, errors: [ACTION_FAILED] };

const Answers = createContext<{ outcomes: { n: number; state: Done }[]; add: (r: Done) => void }>({ outcomes: [], add: () => {} });

/** Holds the answers of every press inside it, for LinkAnswersShown to draw. */
export function LinkAnswers({ children }: { children: ReactNode }) {
  const [outcomes, setOutcomes] = useState<{ n: number; state: Done }[]>([]);
  const pressed = useRef(0);
  const add = (r: Done) => { const n = ++pressed.current; setOutcomes((had) => [{ n, state: r }, ...had]); };
  return <Answers.Provider value={{ outcomes, add }}>{children}</Answers.Provider>;
}

/** How a press of its own (the import's, slice M6) adds its answer to the ones above the list. */
export const useLinkAnswer = () => useContext(Answers).add;

/** The answers so far, newest first. */
export function LinkAnswersShown() {
  const { outcomes } = useContext(Answers);
  return <>{outcomes.map((o) => <ActionOutcome key={o.n} state={o.state} />)}</>;
}

/** One press: its words, its words while busy, whom it is about (read out, not drawn) and the bound action. */
export function LinkPress({ label, busy, about, act, variant = "outlined", size }: { label: string; busy: string; about: string; act: () => Promise<Done>; variant?: ButtonVariant; size?: ButtonSize }) {
  const { add } = useContext(Answers);
  const [pending, start] = useTransition();
  // A refusal is said with the family it is about (an answer that went through names it itself), so answers are told apart.
  const press = () => { if (!pending) start(async () => { const r = await safely(() => act(), failed); add(r.ok ? r : { ok: false, errors: r.errors.map((e) => `${about}: ${e}`) }); }); };
  return (
    <Button variant={variant} size={size} busy={pending} onClick={press}>
      {pending ? busy : label}<span className="visually-hidden">: {about}</span>
    </Button>
  );
}

/** A row's one button with a menu (RowMenu), its answers kept above the list as every other press's: a refusal is said with the family it is about. */
export function LinkMenu({ label, about, entries }: { label: string; about: string; entries: RowEntry[] }) {
  const { add } = useContext(Answers);
  return <RowMenu label={label} context={about} entries={entries} say={(r) => add(r.ok ? r : { ok: false, errors: r.errors.map((e) => `${about}: ${e}`) })} />;
}

/**
 * Unlink from the books (slice M3b), asking first: the family's links end and its guardians stop seeing its invoices,
 * said once in the dialog (`consequence`). Its answer is kept above the list with every other press's, as the row's
 * status changes with it.
 */
export function LinkUnlink({ about, consequence, act }: { about: string; consequence: string; act: () => Promise<Done> }) {
  const { add } = useContext(Answers);
  return (
    <ConfirmDialog label="Unlink from the books" context={about} answerHere={false} title={`Unlink ${about} from the books?`} busyLabel="Unlinking…"
      consequence={consequence}
      act={async () => { const r = await safely(() => act(), failed); if (r.ok) add(r); return r; }} />
  );
}

/**
 * Link this guardian (slice M3c): the Parent customers the row offers, as a choice (the one filled in checked, none
 * otherwise), and the press. Each option is given only its words and its own bound action, which carries the guardian
 * row's id, the customer's id, how it was chosen, the roster tag and the stamp the page drew.
 */
export function GuardianLinkPress({ name, who, about, options, suggested }: { name: string; who: string; about: string; suggested: string | null;
  options: { value: string; label: string; hint: string; act: () => Promise<Done> }[] }) {
  const { add } = useContext(Answers);
  const [chosen, setChosen] = useState(suggested ?? "");
  const [pending, start] = useTransition();
  const press = () => {
    if (pending) return;
    const o = options.find((x) => x.value === chosen);
    if (o === undefined) { add({ ok: false, errors: [`${about}: Choose which parent record is ${who}'s first. Nothing was linked.`] }); return; }
    start(async () => { const r = await safely(() => o.act(), failed); add(r.ok ? r : { ok: false, errors: r.errors.map((e) => `${about}: ${e}`) }); });
  };
  return (
    <div className="stack">
      <ChoiceGroup name={name} legend={`Which parent record is ${who}'s`} cols={1} value={chosen} onChange={setChosen}
        options={options.map((o) => ({ value: o.value, label: o.label, hint: o.hint }))} />
      <div className="row-actions">
        <Button variant="outlined" busy={pending} onClick={press}>
          {pending ? "Linking…" : `Link ${who} to this parent record`}<span className="visually-hidden">: {about}</span>
        </Button>
      </div>
    </div>
  );
}

/**
 * Give up, for a change kept in the portal (slice M5c): why (kept in the audit log, as Reconciliation's TextAction
 * asks) and the press, bound to Reconciliation's own action with the item's id. A give-up re-reads the page and the
 * kept change leaves its row, taking this press with it, so its answer is kept above the list with every other press's.
 */
export function LinkGiveUp({ about, act }: { about: string; act: (note: string) => Promise<Done> }) {
  const { add } = useContext(Answers);
  // A refusal is said in the dialog; a give-up that went through is kept above the list, as the row's change leaves it.
  return (
    <ConfirmDialog label="Give up on this change" context={about} answerHere={false} title={`Give up on this change: ${about}?`} variant="tonal" size="sm" busyLabel="Giving up…"
      consequence="The portal keeps its own value, and the books keep what they have."
      reason={{ label: "Why? (kept in the audit log)", maxLength: 500 }}
      act={async (note) => { const r = await safely(() => act(note ?? ""), failed); if (r.ok) add(r); return r; }} />
  );
}
