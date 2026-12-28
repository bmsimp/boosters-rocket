"use client";
import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import Link from "next/link";
import { buttonClass, type ButtonVariant } from "./button";
import { cx } from "./cx";
import { DrawerLink } from "./sheet";

/** The least a menu is given to stand in, and scrolls inside: three rows. */
const LEAST = 160;
/** Room between a menu and the window's edge, or the tab bar over it. */
const CLEAR = 8;

/**
 * What every menu does (M3's menu; ARIA's menu button): it opens on a press with the focus on its first entry (the last
 * with the up arrow), the arrow keys, Home and End move in it, Escape closes it and gives the focus back to its button,
 * and Tab, a press outside and a choice close it. It opens over the page, above its button where there is no room under
 * it. `list` holds the entries, each `role="menuitem"`, drawn `hidden` while it is closed.
 */
export function useMenu() {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null), button = useRef<HTMLButtonElement>(null), list = useRef<HTMLDivElement>(null), fromEnd = useRef(false);
  const close = () => { setOpen(false); button.current?.focus(); };
  const show = (last = false) => { fromEnd.current = last; setOpen(true); };

  useLayoutEffect(() => {
    const at = list.current, from = button.current?.getBoundingClientRect();
    if (!open || !at || !from) return;
    const bar = document.querySelector<HTMLElement>("nav.tabs")?.getBoundingClientRect();
    const under = (bar && bar.height > 0 ? bar.top : window.innerHeight) - from.bottom - CLEAR, over = from.top - CLEAR;
    at.style.maxHeight = "";
    const up = at.offsetHeight > under && over > under;
    at.toggleAttribute("data-up", up);
    at.style.maxHeight = `${Math.max(LEAST, up ? over : under)}px`;
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const all = list.current?.querySelectorAll<HTMLElement>('[role="menuitem"]');
    if (all?.length) all[fromEnd.current ? all.length - 1 : 0]!.focus();
    const away = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [open]);

  const onKeyDown = (e: KeyboardEvent) => {
    if (!open) {
      if (e.target === button.current && (e.key === "ArrowDown" || e.key === "ArrowUp")) { e.preventDefault(); show(e.key === "ArrowUp"); }
      return;
    }
    if (e.key === "Escape") { e.preventDefault(); close(); return; }
    // The focus goes back to the button first, so Tab goes on from there.
    if (e.key === "Tab") { close(); return; }
    // A link takes no Space of its own, and a menu's entry is expected to.
    if (e.key === " " && document.activeElement?.getAttribute("role") === "menuitem") { e.preventDefault(); (document.activeElement as HTMLElement).click(); return; }
    const all = [...(list.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])], at = all.indexOf(document.activeElement as HTMLElement);
    const to = e.key === "ArrowDown" ? (at + 1) % all.length : e.key === "ArrowUp" ? (at <= 0 ? all.length : at) - 1
      : e.key === "Home" ? 0 : e.key === "End" ? all.length - 1 : null;
    if (to === null) return;
    e.preventDefault();
    all[to]?.focus();
  };
  return { open, setOpen, close, toggle: () => (open ? close() : show()), box, button, list, onKeyDown };
}

/** The arrow at the end of a menu's button. */
export const MENU_ARROW = <svg className="menu-arrow" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M7 10l5 5 5-5" /></svg>;
const TICK = <svg className="menu-tick" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>;

/** One row of a menu: words, and where it goes, the Drawer it opens or what it does. */
export type MenuEntry = {
  key: string; label: string;
  /** At the row's end: how many a choice shows. */
  count?: number;
  /** Not available for this one: gray, still in the menu and read out as unavailable, and a press does nothing. */
  off?: boolean;
  /** Removes or ends something: last, set apart and in the late color. */
  danger?: boolean;
} & (
  /** `current`: the choice shown now, ticked. */
  | { href: string; current?: boolean }
  | { drawer: { param: string; value: string } }
  | { onPick: () => void }
);

/**
 * One button that opens a menu (docs/agents/ui.md): M3's menu, a 48px row for each entry, over the page without moving
 * it. Two uses. A table's row with several actions, or with actions that differ from row to row: the same words on every
 * row ("Change this file", `context` naming the file for a screen reader), the entries always in one order, and what
 * isn't available `off`, never left out. And `ShowMenu`, a choice of four or more. Its words say what is in it: never
 * "More" or "Actions". The entries are drawn with the page, hidden, so a test of the page's markup reads them.
 * `id` is the button's, for a Drawer's `returnFocusId`.
 */
export function Menu({ label, context, entries, variant = "tonal", id, className, busy = false }: {
  label: ReactNode; context?: ReactNode; entries: MenuEntry[]; variant?: ButtonVariant; id?: string; className?: string;
  /** One of its entries is being done: the button says so and the menu stays shut. */
  busy?: boolean;
}) {
  const { open, close, toggle, box, button, list, onKeyDown } = useMenu(), own = useId(), buttonId = id ?? `${own}-button`, listId = `${own}-menu`;
  const firstDanger = entries.findIndex((e) => e.danger);
  const inside = (e: MenuEntry) => <>
    <span className="menu-words">{"current" in e && e.current && TICK}{e.label}</span>
    {e.count !== undefined && <> <span className="menu-count num">{e.count}</span></>}
  </>;
  const row = (e: MenuEntry) => {
    const all = { role: "menuitem", tabIndex: -1, className: cx("menu-item", e.danger && "menu-danger") } as const;
    if (e.off) return <button type="button" {...all} aria-disabled="true">{inside(e)}</button>;
    if ("href" in e) return <Link {...all} href={e.href} aria-current={e.current ? "page" : undefined} onClick={close}>{inside(e)}</Link>;
    if ("drawer" in e) return <DrawerLink {...e.drawer} entry={all} onOpen={close}>{inside(e)}</DrawerLink>;
    return <button type="button" {...all} onClick={() => { close(); e.onPick(); }}>{inside(e)}</button>;
  };
  return (
    <div className={cx("menu", className)} ref={box} onKeyDown={onKeyDown}>
      <button type="button" ref={button} id={buttonId} className={buttonClass(variant, "md", "menu-button")} aria-haspopup="menu" aria-expanded={open} aria-controls={listId}
        aria-disabled={busy || undefined} onClick={() => { if (!busy) toggle(); }}>
        <span className="menu-label">{label}{context && <span className="visually-hidden">: {context}</span>}</span>{MENU_ARROW}
      </button>
      <div className="menu-list" ref={list} id={listId} role="menu" tabIndex={-1} aria-labelledby={buttonId} hidden={!open}>
        {entries.map((e, i) => <Fragment key={e.key}>{i > 0 && i === firstDanger && <div role="separator" className="menu-rule" />}{row(e)}</Fragment>)}
      </div>
    </div>
  );
}

/** A choice of which records a list shows, each at its own address, so Back and a shared address work. */
export type ShowOption = { key: string; label: string; href: string; count?: number };

/**
 * Four or more choices of what a list shows (Store orders; a lent item's pieces): one button that always says the
 * current one, "Show: To ship", and its menu of equal rows, each with its count, the current one ticked. The button is
 * as wide as the page on a phone and one set width above it. Two or three short choices are `ShowChoice`.
 */
export function ShowMenu({ options, current }: { options: ShowOption[]; current: string }) {
  return <Menu className="menu-show" label={<><span className="menu-what">Show:</span> {options.find((o) => o.key === current)?.label}</>}
    entries={options.map((o) => ({ ...o, current: o.key === current }))} />;
}
