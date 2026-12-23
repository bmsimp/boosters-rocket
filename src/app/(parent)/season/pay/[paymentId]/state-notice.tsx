"use client";
import { useEffect, useRef, type ReactNode } from "react";
import { Notice, type Tone } from "@/app/components/notice";

/**
 * Where the payment stands. When a press changed that (Check again, Cancel this payment), the buttons and their answer
 * are gone with the old state, so this takes the focus and is read: the parent hears that the money is in.
 */
export function StateNotice({ state, tone, title, children }: { state: string; tone: Tone; title: string; children: ReactNode }) {
  const here = useRef<HTMLDivElement>(null), was = useRef(state);
  useEffect(() => {
    if (was.current === state) return;
    was.current = state;
    here.current?.focus();
  }, [state]);
  return <Notice ref={here} tabIndex={-1} tone={tone} live="none" title={title} titleId="state-h">{children}</Notice>;
}
