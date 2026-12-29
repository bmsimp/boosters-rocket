"use client";
import { useRef, useState, useTransition } from "react";
import { ACTION_FAILED, safely } from "@/app/components/action-error";
import { CopyField } from "@/app/components/sign-in-settings/copy-field";
import { ActionOutcome, Button, ConfirmDialog, LinkButton, Notice, TextArea } from "@/app/components/ui";

type Done = { ok: true; message: string } | { ok: false; errors: string[] };

/**
 * The Public shop card on Store settings (docs/superpowers/specs/2026-12-22-public-shop-design.md, section 3): closed,
 * How to pick up and Open the shop, which asks first; open, the address to copy, How to pick up with its own Save, and
 * Close the shop. `missing`: what stops it from opening, said in place of How to pick up and Open the shop, so nobody
 * types words there and loses them on the way to put it right.
 */
export function PublicShopCard({ open, pickUp, items, missing, service, address, openShop, save, closeShop }: {
  open: boolean; pickUp: string; items: number; missing: "connection" | "items" | null; service: string; address: string;
  openShop: (pickUp: string) => Promise<Done>; save: (pickUp: string) => Promise<Done>; closeShop: () => Promise<Done>;
}) {
  const [words, setWords] = useState(pickUp);
  const [state, setState] = useState<Done | null>(null);
  const [pending, start] = useTransition();
  const answer = useRef<HTMLDivElement>(null);
  const say = (r: Done) => { setState(r); requestAnimationFrame(() => answer.current?.focus()); };
  const run = (act: () => Promise<Done>) => { if (!pending) start(async () => say(await safely(act, { ok: false, errors: [ACTION_FAILED] } as Done))); };
  // A confirm shows its own refusal; what went through is said here, as the card changes with it.
  const asked = async (act: () => Promise<Done>): Promise<Done> => { setState(null); const r = await act(); if (r.ok) say(r); return r; };
  const sold = `${items} ${items === 1 ? "item is" : "items are"} sold there.`;
  const lacks = missing === "connection" ? <Notice tone="warning" live="none">{open ? `${service} isn't connected, so nobody can pay. Connect it above.` : `Connect ${service} above first, so buyers can pay.`}</Notice>
    : missing === "items" ? <Notice tone="info" live="none">No item is sold there yet.<div className="box-foot"><LinkButton variant="tonal" href="/staff/store/items">Choose items</LinkButton></div></Notice> : null;
  return (
    <div className="stack">
      <p>{open ? `Open at ${address.replace(/^https?:\/\//, "")}.${items > 0 ? ` ${sold}` : ""}` : "Only signed-in families can buy."}</p>
      {lacks}
      {open && <CopyField label="The shop's address" value={address} button="Copy the address" />}
      {(open || missing === null) && <TextArea id="pick-up" label="How to pick up" hint="Buyers read this on their order and in their receipt. For example: At the booster table, any home game." rows={3} maxLength={500} value={words} onChange={(e) => setWords(e.target.value)} />}
      {!open && missing === null && (words.trim() === "" ? <p><Button onClick={() => { say({ ok: false, errors: ["Say how buyers pick up their orders first."] }); }}>Open the shop</Button></p>
        : <ConfirmDialog label="Open the shop" title="Open the public shop?" variant="filled" cancelLabel="Keep it closed" busyLabel="Opening…" answerHere={false}
            consequence="Anyone with the address can buy the items you chose for it." act={() => asked(() => openShop(words))} />)}
      {open && (
        <div className="box-foot">
          <Button variant="tonal" busy={pending} onClick={() => run(() => save(words))}>{pending ? "Saving…" : "Save how to pick up"}</Button>
          <ConfirmDialog label="Close the shop" title="Close the public shop?" variant="outlined" cancelLabel="Keep it open" busyLabel="Closing…" answerHere={false}
            consequence="Nobody can place a new order there. Orders already placed carry on." act={() => asked(closeShop)} />
        </div>
      )}
      {state && <ActionOutcome state={state} ref={answer} />}
    </div>
  );
}
