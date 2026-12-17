"use client";
import { createContext, useContext, useEffect, useId, useRef, useState, useTransition, type ReactNode } from "react";
import { ACTION_FAILED, safely } from "@/app/components/action-error";
import { ActionOutcome } from "@/app/components/notice";
import { Button } from "@/app/components/ui/button";
import { Checkbox, TextArea } from "@/app/components/ui/field";
import { DrawerLink } from "@/app/components/ui/sheet";
import type { ContactShown, DetailMark, LinkDetails } from "@/plugins/quickbooks/links/link-details";
import { sendContactAction, takeContactAction, takeContactEmailAction } from "./actions";

/**
 * Show details on Accounting links (the owner's one exception to "no fold-outs", approved 2026-11-27): a button in the
 * row (`aria-expanded`, `aria-controls`, its words turning to Hide details) that opens the row in place into two
 * columns, the family in the portal and its record in the books, each item marked Matched, Differs or Only in your
 * books in words with an icon. Nothing of it is in the page: the first open asks the server for that one family
 * (`load`, the bound Show details action, which audits the read), and the answer is kept while the page stays. It holds
 * no action but the way to the family's Review drawer and, since issue #191, beside each email, phone and mailing
 * address that differs, Send the app's to QuickBooks and Take QuickBooks' into the app, each answered in place, after
 * which the family's details are asked for again; the row's main press stays on the row.
 */
type Answer = { ok: true; details: LinkDetails } | { ok: false; errors: string[] };
type Shared = {
  open: ReadonlySet<string>; answers: ReadonlyMap<string, Answer>; pending: ReadonlySet<string>;
  toggle: (familyId: string) => void;
  /** Asks for one family's details again (after a contact press), keeping the answer shown meanwhile. */
  reload: (familyId: string) => void;
};
const Ctx = createContext<Shared>({ open: new Set(), answers: new Map(), pending: new Set(), toggle: () => {}, reload: () => {} });

/** The rows' shared state: which are open, and each family's answer once asked for. `load` is the bound Show details action. */
export function LinkDetailsProvider({ load, children }: { load: (familyId: string) => Promise<{ ok: true; message: string; details: LinkDetails } | { ok: false; errors: string[] }>; children: ReactNode }) {
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [answers, setAnswers] = useState<ReadonlyMap<string, Answer>>(new Map());
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  const [, start] = useTransition();
  const ask = (familyId: string, showPending: boolean) => {
    if (showPending) setPending((had) => new Set(had).add(familyId));
    start(async () => {
      const r = await safely(() => load(familyId), { ok: false as const, errors: [ACTION_FAILED] });
      setAnswers((had) => new Map(had).set(familyId, r.ok ? { ok: true, details: r.details } : { ok: false, errors: r.errors }));
      setPending((had) => { const next = new Set(had); next.delete(familyId); return next; });
    });
  };
  const toggle = (familyId: string) => {
    const opening = !open.has(familyId);
    setOpen((had) => { const next = new Set(had); if (opening) next.add(familyId); else next.delete(familyId); return next; });
    if (!opening || answers.get(familyId)?.ok || pending.has(familyId)) return;
    ask(familyId, true);
  };
  const reload = (familyId: string) => ask(familyId, false);
  return <Ctx.Provider value={{ open, answers, pending, toggle, reload }}>{children}</Ctx.Provider>;
}

const panelId = (familyId: string) => `links-more-${familyId}`;

const CHEVRON = <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M7 10l5 5 5-5" /></svg>;

/** The row's Show details button. Its accessible name names the family too. */
export function DetailsToggle({ familyId, family }: { familyId: string; family: string }) {
  const { open, toggle } = useContext(Ctx);
  const isOpen = open.has(familyId);
  return (
    <button type="button" className="btn btn-text btn-sm links-toggle" aria-expanded={isOpen} aria-controls={panelId(familyId)} onClick={() => toggle(familyId)}>
      {isOpen ? "Hide details" : "Show details"}<span className="visually-hidden">: {family}</span>{CHEVRON}
    </button>
  );
}

const MARK_WORDS: Record<DetailMark, string> = { matched: "Matched", differs: "Differs", only_books: "Only in your books" };
const MARK_ICON: Record<DetailMark, ReactNode> = {
  matched: <svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="7" fill="currentColor" /><path d="M4.8 8.3l2.1 2.1 4.3-4.5" fill="none" stroke="var(--mark-ink)" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>,
  differs: <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 6h10M3 10h10M10 3.5l-4 9" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>,
  only_books: <svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeWidth="2" strokeDasharray="2.4 2.3" /></svg>,
};
function Mark({ mark }: { mark: DetailMark | null }) {
  if (mark === null) return null;
  return <span className={`links-mark links-mark-${mark}`}>{MARK_ICON[mark]}{MARK_WORDS[mark]}</span>;
}

/**
 * The row's expansion: drawn hidden until its row is opened, then the two records side by side, one line of what
 * the row's main press would link, and the button to the family's Review drawer (where the screen has one for it).
 */
export function DetailsPanel({ familyId, family, review, nouns }: { familyId: string; family: string; review: boolean; nouns: { one: string; many: string } }) {
  const { open, answers, pending } = useContext(Ctx);
  const isOpen = open.has(familyId);
  const answer = answers.get(familyId);
  return (
    <div id={panelId(familyId)} className="links-more" hidden={!isOpen} role="region" aria-label={`Details: ${family}`}>
      {isOpen && (answer === undefined || pending.has(familyId) ? <p className="hint" aria-live="polite">Loading the details…</p>
        : !answer.ok ? <ActionOutcome state={answer} />
        : <Compared d={answer.details} nouns={nouns} familyId={familyId} />)}
      {isOpen && (
        <div className="links-more-foot">
          <span>{answer?.ok ? answer.details.confirms : null}</span>
          {review && <DrawerLink param="review" value={familyId} variant="text">Review {family}</DrawerLink>}
        </div>
      )}
    </div>
  );
}

function Compared({ d, nouns, familyId }: { d: LinkDetails; nouns: { one: string; many: string }; familyId: string }) {
  const of = (guardianId: string | null) => d.contacts.filter((c) => c.guardianId === guardianId);
  return (
    <div className="links-cmp">
      <section aria-label="In the portal">
        <h4>In the portal</h4>
        <p className="links-cmp-name">{d.family}</p>
        <dl>
          <dt>Guardians</dt>
          <dd>{d.portal.guardians.length === 0 ? "None yet" : d.portal.guardians.map((g, i) => (
            <div key={i}><b>{g.name}</b> · {g.email}<Mark mark={g.emailMark} />{g.blocked ? " · can't sign in" : ""}
              {d.portal.whose === "person" && <> · {g.phone ?? "no phone"}<Mark mark={g.phoneMark} /> · {g.address ?? "no mailing address"}<Mark mark={g.addressMark} /></>}
              <ContactLines contacts={of(g.id)} familyId={familyId} />
            </div>
          ))}</dd>
          {d.portal.own !== null && <>
            <dt>Phone</dt><dd>{d.portal.own.phone ?? "None"}<Mark mark={d.portal.own.phoneMark} /></dd>
            <dt>Mailing address</dt><dd>{d.portal.own.address ?? "None"}<Mark mark={d.portal.own.addressMark} /></dd>
          </>}
          {of(null).length > 0 && <dd><ContactLines contacts={of(null)} familyId={familyId} /></dd>}
          <dt>Students</dt>
          <dd>{d.portal.students.length === 0 ? "None active" : d.portal.students.map((s, i) => <div key={i}>{s.name}<Mark mark={s.mark} /></div>)}</dd>
        </dl>
      </section>
      <section aria-label="In your books">
        <h4>In your books</h4>
        {d.books === null ? <p>{d.possible.length > 0 ? `${d.possible.length} ${d.possible.length === 1 ? nouns.one : nouns.many} in your books hold a guardian's email: ${d.possible.join(", ")}.` : `No ${nouns.one} in your books is linked or suggested.`}</p> : (
          <>
            <p className="links-cmp-name">{d.books.name}</p>
            <dl>
              <dt>Email</dt><dd>{d.books.email ?? "None"}<Mark mark={d.books.emailMark} /></dd>
              <dt>Phone</dt><dd>{d.books.phone ?? "None"}<Mark mark={d.books.phoneMark} /></dd>
              <dt>Mailing address</dt><dd>{d.books.address ?? "None"}<Mark mark={d.books.addressMark} /></dd>
              <dt>Under it</dt>
              <dd>{d.books.under.length === 0 ? "Nothing" : d.books.under.map((c, i) => (
                <div key={i}>{c.name}{c.kind || !c.active ? ` · ${[c.kind, c.active ? null : "inactive"].filter(Boolean).join(", ")}` : ""}<Mark mark={c.mark} /></div>
              ))}</dd>
            </dl>
          </>
        )}
      </section>
    </div>
  );
}

const FIELD_WORDS: Record<ContactShown["field"], string> = { email: "email", phone: "phone", address: "mailing address" };
/** The approved sentence by an email's Take when it would go by link (issue #191). */
const BY_LINK = "This mails a link to the address in QuickBooks. The sign-in changes only once it is confirmed.";

function ContactLines({ contacts, familyId }: { contacts: ContactShown[]; familyId: string }) {
  if (contacts.length === 0) return null;
  return <ul className="links-contacts">{contacts.map((c) => <ContactLine key={`${c.guardianId ?? "family"}:${c.field}`} c={c} familyId={familyId} />)}</ul>;
}

/**
 * One contact difference: the books' value beside the portal's, and the presses offered, each answered in place
 * (taking the focus), after which the family's details are asked for again. An email's Take by link carries the
 * call-back box and the reason, as on the person's page; the server checks every field, so the button is never held back.
 */
function ContactLine({ c, familyId }: { c: ContactShown; familyId: string }) {
  const { reload } = useContext(Ctx);
  const id = useId();
  const [state, setState] = useState<{ ok: true; message: string } | { ok: false; errors: string[] } | null>(null);
  const [pending, start] = useTransition();
  const [calledBack, setCalledBack] = useState(false);
  const [reason, setReason] = useState("");
  const said = useRef<HTMLDivElement>(null);
  useEffect(() => { if (state) said.current?.focus(); }, [state]);
  const about = `${c.who}'s ${FIELD_WORDS[c.field]}`;
  const guardian = c.guardianId ?? "";
  const run = (act: () => Promise<{ ok: true; message: string } | { ok: false; errors: string[] }>) => {
    if (pending) return;
    start(async () => {
      const r = await safely(act, { ok: false as const, errors: [ACTION_FAILED] });
      setState(r);
      if (r.ok) reload(familyId);
    });
  };
  const send = c.send === null ? null : () => run(() => sendContactAction(familyId, guardian, c.field, c.send!.stamp));
  const take = c.take === null ? null : c.field === "email"
    ? () => run(() => takeContactEmailAction(familyId, guardian, c.take!.stamp, c.take!.mode, reason, calledBack))
    : () => run(() => takeContactAction(familyId, guardian, c.field, c.take!.stamp));
  return (
    <li>
      <span>In your books: {c.books === "" ? "None" : c.books}</span>
      {c.take?.mode === "by_link" && (
        <div className="stack">
          <p className="hint">{BY_LINK}</p>
          <fieldset className="checks"><legend className="visually-hidden">Before you change it</legend>
            <Checkbox id={`${id}-called`} required checked={calledBack} onChange={(e) => setCalledBack(e.target.checked)}
              label=" I called them back on a number the club already holds, and they asked for this" />
          </fieldset>
          <TextArea id={`${id}-reason`} label="Why? (staff only)" rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
        </div>
      )}
      {state ? <ActionOutcome state={state} ref={said} /> : null}
      {(send !== null || take !== null) && <div className="row-actions">
        {send !== null && <Button variant="outlined" size="sm" busy={pending} onClick={send}>Send the app&apos;s to QuickBooks<span className="visually-hidden">: {about}</span></Button>}
        {take !== null && <Button variant="outlined" size="sm" busy={pending} onClick={take}>Take QuickBooks&apos; into the app<span className="visually-hidden">: {about}</span></Button>}
      </div>}
    </li>
  );
}
