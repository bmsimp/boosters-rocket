"use client";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { MORE, MORE_PAGES, countShown, type MoreMenu as Menu } from "./parent-nav";
import { StatusDot } from "./ui/status-dot";
import { isCurrent } from "./is-current";

/** More is current on its own page and on every page it leads to. */
export const inMore = (path: string): boolean => [MORE, ...MORE_PAGES].some((p) => isCurrent(path, p.href));

/** The count beside or over the word More, drawn for the eye, and what it counts in words for a screen reader. */
export function MoreCount({ menu }: { menu: Pick<Menu, "count" | "words"> }) {
  if (menu.count === 0) return null;
  return <><span className="nav-count num" aria-hidden="true">{countShown(menu.count)}</span><span className="visually-hidden">: {menu.words}</span></>;
}

/**
 * More in the parent's top nav, from 840px (issue #511): M3's menu under its button, with the entries the More page lists on a
 * phone. The owner's own exception to "no fold-outs": it holds places to go, never an action or an explanation. It opens
 * on a press with the focus on its first entry (the last with the up arrow); the arrow keys, Home and End move in it, Escape
 * closes it and gives the focus back, and Tab, a press outside, a choice and any change of page close it. Given only
 * what it shows.
 */
export function MoreMenu({ menu }: { menu: Menu }) {
  const path = usePathname();
  // Where it was opened: on any other page it is closed, however the person got there.
  const [openAt, setOpenAt] = useState<string | null>(null);
  if (openAt !== null && openAt !== path) setOpenAt(null);
  const open = openAt === path;
  const box = useRef<HTMLDivElement>(null), button = useRef<HTMLButtonElement>(null), fromEnd = useRef(false);
  const items = () => [...(box.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
  const close = () => { setOpenAt(null); button.current?.focus(); };

  useEffect(() => {
    if (!open) return;
    const all = box.current?.querySelectorAll<HTMLElement>('[role="menuitem"]');
    if (all?.length) all[fromEnd.current ? all.length - 1 : 0]!.focus();
    const away = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpenAt(null); };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [open]);

  const show = (last = false) => { fromEnd.current = last; setOpenAt(path); };
  const onKeyDown = (e: KeyboardEvent) => {
    if (!open) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); show(e.key === "ArrowUp"); }
      return;
    }
    if (e.key === "Escape") { e.preventDefault(); close(); return; }
    // The focus goes back to the button first, so Tab goes on from there: to the account, or back along the bar.
    if (e.key === "Tab") { close(); return; }
    // A link takes no Space of its own, and a menu's entry is expected to.
    if (e.key === " " && document.activeElement?.getAttribute("role") === "menuitem") { e.preventDefault(); (document.activeElement as HTMLElement).click(); return; }
    const all = items(), at = all.indexOf(document.activeElement as HTMLElement);
    const to = e.key === "ArrowDown" ? (at + 1) % all.length : e.key === "ArrowUp" ? (at <= 0 ? all.length : at) - 1
      : e.key === "Home" ? 0 : e.key === "End" ? all.length - 1 : null;
    if (to === null) return;
    e.preventDefault();
    all[to]?.focus();
  };

  return (
    <div className="more" ref={box} onKeyDown={onKeyDown}>
      <button type="button" ref={button} id="more-button" className="more-button" aria-haspopup="menu" aria-expanded={open} aria-controls={open ? "more-menu" : undefined}
        aria-current={inMore(path) ? "page" : undefined} onClick={() => (open ? close() : show())}>
        {MORE.label}<MoreCount menu={menu} />
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M7 10l5 5 5-5" /></svg>
      </button>
      {open && (
        <div className="more-menu" id="more-menu" role="menu" tabIndex={-1} aria-labelledby="more-button">
          {menu.entries.map((e) => (
            <Link key={e.href} role="menuitem" tabIndex={-1} href={e.href} aria-current={isCurrent(path, e.href) ? "page" : undefined} onClick={close}>
              {e.label}{e.says && <> <StatusDot tone="due" words={e.says} /></>}
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
