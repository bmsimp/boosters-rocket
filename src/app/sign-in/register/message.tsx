"use client";
import { useEffect, useRef, type ReactNode } from "react";

/** One of the register pages' messages: its heading and its sentence. `answer`: it answers a press, so its heading takes the focus the button had. `action`: a button under it. */
export function RegisterMessage({ title, answer = false, action, children }: { title: string; answer?: boolean; action?: ReactNode; children: ReactNode }) {
  const head = useRef<HTMLHeadingElement>(null);
  useEffect(() => { if (answer) head.current?.focus(); }, [answer]);
  return <><h1 className="page-title" ref={head} tabIndex={-1}>{title}</h1><div className="stack"><p>{children}</p>{action}</div></>;
}
