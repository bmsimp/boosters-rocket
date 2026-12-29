"use client";
import { useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { MORE, MORE_PAGES, countShown, type MoreMenu as Menu } from "./parent-nav";
import { StatusDot } from "./ui/status-dot";
import { useMenu } from "./ui/menu";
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
 * phone. The owner's own exception to "no fold-outs": it holds places to go, never an action or an explanation. It opens,
 * moves and closes as every menu does (useMenu(), ui/menu.tsx), and any change of page closes it. Given only what it shows.
 */
export function MoreMenu({ menu }: { menu: Menu }) {
  const path = usePathname();
  const { open, setOpen, close, toggle, box, button, list, onKeyDown } = useMenu();
  // Where it was opened: on any other page it is closed, however the person got there.
  const [at, setAt] = useState(path);
  if (at !== path) { setAt(path); setOpen(false); }

  return (
    <div className="more" ref={box} onKeyDown={onKeyDown}>
      <button type="button" ref={button} id="more-button" className="more-button" aria-haspopup="menu" aria-expanded={open} aria-controls={open ? "more-menu" : undefined}
        aria-current={inMore(path) ? "page" : undefined} onClick={toggle}>
        {MORE.label}<MoreCount menu={menu} />
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M7 10l5 5 5-5" /></svg>
      </button>
      {open && (
        <div className="more-menu" ref={list} id="more-menu" role="menu" tabIndex={-1} aria-labelledby="more-button">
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
