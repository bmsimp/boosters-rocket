"use client";
import { useEffect, type RefObject } from "react";

/**
 * Where the focus goes when a press takes its own button away: the signing frame or the form's words once the guardian
 * agrees, the answer once they sign. Set by the press, and taken by the part that is then drawn; a part drawn on
 * opening the page takes nothing.
 */
type Place = "words" | "answer";
let next: Place | null = null;
export const focusNext = (place: Place | null): void => { next = place; };

/** The signing frame and the words are both what a guardian reads after agreeing: "words" is either. */
export function useFocusWhenNext(place: Place, el: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    if (next !== place) return;
    next = null;
    el.current?.focus();
    // In view, clear of the tab bar (its scroll-padding): a browser's own scroll to the focus may stop short.
    el.current?.scrollIntoView({ block: place === "words" && el.current.tagName !== "IFRAME" ? "start" : "nearest" });
  }, [place, el]);
}
