"use client";
import { useEffect, useId, useRef, useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { ACTION_FAILED, safely } from "./action-error";
import { ActionOutcome } from "./notice";
import { usePageAnswer } from "./page-answer";
import { Menu, type MenuEntry } from "./ui/menu";
import { ConfirmDialog, type Confirmed } from "./ui/sheet";

type Done = { ok: true; message: string; status?: "waiting" | "attention" } | { ok: false; errors: string[] };
/** What a ConfirmDialog asks before an entry's press (sheet.tsx). */
type Asks = { title: string; consequence: ReactNode; confirmLabel?: string; cancelLabel?: string; busyLabel?: string; note?: ReactNode; check?: string; reason?: { label: string; maxLength: number; hint?: string } };

/** One entry of a row's menu, in words and data alone, so a server component can list them. */
export type RowEntry = { key: string; label: string; danger?: boolean; off?: boolean } & (
  /** Opens the Drawer drawn at this address, among the menu's children (`trigger={false}`, `returnFocusId` the menu's id). */
  | { drawer: { param: string; value: string } }
  /** Goes to a page. */
  | { href: string }
  /**
   * Runs a bound server action, asking first when it has something to `ask`. `onPage`: its answer is drawn under the
   * page's head (PageAnswer), for a press that takes its row away; a refusal stays in the dialog that asked, unless
   * `"either"`, for one whose refusal may take the row away too. `quiet`: what it did shows in the table (Move up), so
   * it is said to a screen reader alone.
   */
  | { act: (reason: string) => Promise<Done>; ask?: Asks; busy?: string; onPage?: boolean | "either"; quiet?: boolean }
  /** Never available on this row. */
  | { off: true }
);

/**
 * A table row's one button with a menu (docs/agents/ui.md, "A row's actions"): for a row with three or more actions, or
 * whose actions differ from row to row. The same words, entries and order on every row, with what isn't available gray.
 * A press at once (Move up) keeps the focus on the row's button, wherever the row goes, and says what it did to a screen
 * reader when it is `quiet`; any other answer, and every refusal, is drawn under the button. `children` are the Drawers its entries open.
 * `say` draws an `onPage` answer somewhere else than under the page's head, for a client component that keeps its own.
 */
export function RowMenu({ label, context, entries, id, say, children }: { label: string; context: ReactNode; entries: RowEntry[]; id?: string; say?: (r: Done) => void; children?: ReactNode }) {
  const own = useId(), buttonId = id ?? `${own}-row`;
  const router = useRouter();
  const page = usePageAnswer(), sayOnPage = say ?? page;
  const [pending, start] = useTransition();
  const [doing, setDoing] = useState<string | null>(null);
  const [asking, setAsking] = useState<string | null>(null);
  const [state, setState] = useState<{ done: Done; drawn: boolean } | null>(null);
  const pressed = useRef(false);
  // A row that moved may have dropped the focus with it: it goes back to the row's button.
  useEffect(() => {
    if (pending || !pressed.current) return;
    pressed.current = false;
    if (document.activeElement === null || document.activeElement === document.body) document.getElementById(buttonId)?.focus();
  }, [pending, buttonId]);

  // An answer drawn here takes the focus, once the dialog that asked has closed.
  const answer = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!state?.drawn) return;
    let timer: ReturnType<typeof setTimeout>, tries = 50;
    const take = () => { if (!document.querySelector("dialog:modal")) answer.current?.focus(); else if (tries-- > 0) timer = setTimeout(take, 100); };
    timer = setTimeout(take, 0);
    return () => clearTimeout(timer);
  }, [state]);

  const run = (act: () => Promise<Done>, onPage: boolean, quiet: boolean, busy: string) => {
    if (pending) return;
    pressed.current = true;
    setDoing(busy); setState(null);
    start(async () => {
      const r = await safely(act, { ok: false, errors: [ACTION_FAILED] } as Done);
      if (onPage && sayOnPage) sayOnPage(r); else setState({ done: r, drawn: !r.ok || !quiet });
      router.refresh();
    });
  };
  const menu = entries.map((e): MenuEntry => {
    const row = { key: e.key, label: e.label, danger: e.danger, off: e.off };
    if ("drawer" in e) return { ...row, drawer: e.drawer };
    if ("href" in e) return { ...row, href: e.href };
    if (!("act" in e)) return { ...row, off: true, onPick: () => {} };
    return { ...row, onPick: () => (e.ask ? setAsking(e.key) : run(e.act as () => Promise<Done>, Boolean(e.onPage), Boolean(e.quiet), e.busy ?? "Working…")) };
  });
  return (
    <div className="row-menu">
      <Menu id={buttonId} label={pending ? doing : label} context={context} entries={menu} busy={pending} />
      <span role="status" className="visually-hidden">{state?.done.ok && !state.drawn ? state.done.message : ""}</span>
      {state?.drawn && <ActionOutcome state={state.done} ref={answer} />}
      {entries.map((e) => "act" in e && e.ask && !e.off && (
        <ConfirmDialog key={e.key} from={{ open: asking === e.key, onClose: () => setAsking(null) }} label={e.label} title={e.ask.title} consequence={e.ask.consequence}
          confirmLabel={e.ask.confirmLabel} cancelLabel={e.ask.cancelLabel} busyLabel={e.ask.busyLabel} reason={e.ask.reason} check={e.ask.check} variant={e.danger ? "danger" : "outlined"}
          answerHere={false} act={async (reason?: string): Promise<Confirmed> => {
            const r = await safely(() => (e.ask?.reason ? e.act(reason ?? "") : (e.act as () => Promise<Done>)()), { ok: false, errors: [ACTION_FAILED] } as Done);
            const onPage = e.onPage ? sayOnPage : null;
            if (onPage && (r.ok || e.onPage === "either")) onPage(r); else if (r.ok) setState({ done: r, drawn: true });
            router.refresh();
            return onPage && e.onPage === "either" ? { ok: true, message: "" } : r;
          }}>{e.ask.note}</ConfirmDialog>
      ))}
      {children}
    </div>
  );
}
