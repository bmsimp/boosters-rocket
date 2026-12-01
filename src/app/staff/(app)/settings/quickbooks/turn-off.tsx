"use client";
import { useState } from "react";
import { ChoiceGroup, ConfirmDialog, LinkButton, Notice, type Confirmed } from "@/app/components/ui";
import { PAYMENTS_OPTIONS } from "../integrations/payments-choice";
import { DISCONNECT_WORDS } from "./forms";

type Done = { ok: true; message: string; next?: string } | { ok: false; errors: string[] };
type Blocker = { key: string; words: string; fix: { href: string; label: string } };
type Choice = "byHand" | "none";

/** The dialog's words (mock, screen 3). */
export const TURN_OFF_WORDS = {
  label: "Turn off QuickBooks Online",
  title: "Turn off QuickBooks Online?",
  stops: "Families stop seeing invoices and Pay, and the portal stops sending changes to QuickBooks. Families, students, forms and volunteering stay as they are.",
  stopsWithStore: "Families stop seeing invoices, Pay and the store, and the portal stops sending changes to QuickBooks. Families, students, forms and volunteering stay as they are.",
  kept: "QuickBooks is disconnected. Its links are kept, so turning it on again with the same company picks up where it left off.",
  keptNoMove: "QuickBooks is disconnected. Its links are kept if you turn it on again with the same company, but this store's items can't move to it after that.",
  paymentsHint: "How the club keeps track of what families pay, without an accounting system.",
  carried: "With payments by hand, families QuickBooks shows as paid are marked paid.",
  keep: "Keep it on",
  notYet: "Not yet",
} as const;

/**
 * "Turn off QuickBooks Online" (stage 5's slice P9), for an Admin, on QuickBooks' own page. Decided before: while
 * anything is half done the button isn't drawn, and the page says what is waiting and where to settle it. Otherwise a
 * ConfirmDialog with what stops, what is kept, and the payments choice (by hand first, as setup offers it), with
 * Disconnect's box through Boosters Rocket. Once off, the page is gone, so the person is taken to Integrations.
 * Given only the words of what is half done, how QuickBooks is connected, and the bound action.
 */
export function TurnOff({ blockers, relay, hasStore, canMove, drawnFor, act }: {
  /** The club's store is in QuickBooks, so it goes too (the store spec, section 9.2). */
  hasStore: boolean;
  /** Staff may still move the portal's store into QuickBooks, which turning it off ends (section 9.7). */
  canMove: boolean;
  blockers: Blocker[]; relay: boolean; drawnFor: "relay" | "own_app" | "none";
  act: (payments: Choice, ack: "yes" | "no", drawnFor: "relay" | "own_app" | "none") => Promise<Done>;
}) {
  const [payments, setPayments] = useState<Choice>("byHand");
  if (blockers.length > 0) {
    return (
      <Notice tone="warning" title={TURN_OFF_WORDS.notYet} titleId="qbo-off-blocked-h" live="none">
        <ul className="notice-list">{blockers.map((b) => (
          <li key={b.key}><p>{b.words}</p><p><LinkButton plain variant="tonal" href={b.fix.href}>{b.fix.label}</LinkButton></p></li>
        ))}</ul>
      </Notice>
    );
  }
  const press = async (): Promise<Confirmed> => {
    // Through Boosters Rocket the press is usable only once the box is ticked, so a press is the acknowledgement.
    const r = await act(payments, relay ? "yes" : "no", drawnFor);
    if (!r.ok) return r;
    // This page is gone once QuickBooks is off: a whole load of Integrations, which says so.
    if (r.next) window.location.assign(r.next);
    return { ok: true, message: r.message };
  };
  return (
    <ConfirmDialog label={TURN_OFF_WORDS.label} title={TURN_OFF_WORDS.title} consequence={hasStore ? TURN_OFF_WORDS.stopsWithStore : TURN_OFF_WORDS.stops} cancelLabel={TURN_OFF_WORDS.keep}
      busyLabel="Turning off…" check={relay ? DISCONNECT_WORDS.relayAck : undefined} act={press}>
      <p>{canMove ? TURN_OFF_WORDS.keptNoMove : TURN_OFF_WORDS.kept}</p>
      <ChoiceGroup name="off-payments" legend="Payments" hint={TURN_OFF_WORDS.paymentsHint} value={payments}
        onChange={(v) => setPayments(v === "none" ? "none" : "byHand")} options={PAYMENTS_OPTIONS} cols={1} />
      <p className="hint">{TURN_OFF_WORDS.carried}</p>
      {/* Turning off disconnects: with the club's own app, Disconnect's own sentence (through Boosters Rocket, its box says it). */}
      {drawnFor === "own_app" && <p>{DISCONNECT_WORDS.ownApp}</p>}
    </ConfirmDialog>
  );
}
