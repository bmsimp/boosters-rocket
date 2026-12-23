"use client";
import { useId, useRef, useState, useTransition } from "react";
import { ACTION_FAILED, safely } from "@/app/components/action-error";
import { usePageAnswer } from "@/app/components/page-answer";
import { ShipToFields } from "@/app/components/ship-to-fields";
import { ActionOutcome, Button, ConfirmDialog, Select, TextInput } from "@/app/components/ui";
import { ADDRESS_FIELDS, CARRIER_CHOICES, checkAddress, checkSent, TRACKING_MAX, type AddressErrors, type ShipAddress } from "@/lib/store/shipping-rules";

// Sending store orders (docs/superpowers/specs/2026-12-22-store-shipping-design.md, section 3): the forms inside To
// ship's two Drawers, and Undo sent. Each checks what was typed by the rules the server checks it by again.
type Done = { ok: true; message: string } | { ok: false; errors: string[] };
type Sent = Done & { field?: "carrier" | "tracking" };
type Changed = Done & { fields?: AddressErrors };
const failed = { ok: false as const, errors: [ACTION_FAILED] };

/** Mark as sent: the carrier and, when there is one, the tracking number. Its row leaves To ship, so its answer is drawn under the page's head. */
export function MarkSentForm({ act }: { act: (input: { carrier: string; tracking: string }) => Promise<Sent> }) {
  const id = useId();
  const sayOnPage = usePageAnswer();
  const [carrier, setCarrier] = useState("usps");
  const [tracking, setTracking] = useState("");
  const [state, setState] = useState<Sent | null>(null);
  const [pending, start] = useTransition();
  const answer = useRef<HTMLDivElement>(null);
  const wrong = (field: "carrier" | "tracking") => (state && !state.ok && state.field === field ? state.errors[0] : undefined);
  const show = (r: Sent) => {
    setState(r);
    requestAnimationFrame(() => { if (r.field) document.getElementById(`${id}-${r.field}`)?.focus(); else answer.current?.focus(); });
  };
  const send = () => {
    if (pending) return;
    const checked = checkSent({ carrier, tracking });
    if (!checked.ok) return show({ ok: false, field: checked.field, errors: [checked.error] });
    start(async () => {
      const r = await safely<Sent>(() => act({ carrier, tracking }), failed);
      if (r.ok && sayOnPage) sayOnPage(r); else show(r);
    });
  };
  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); send(); }}>
      <Select id={`${id}-carrier`} label="Carrier" value={carrier} error={wrong("carrier")} onChange={(e) => setCarrier(e.target.value)}>
        {CARRIER_CHOICES.map(([value, words]) => <option key={value} value={value}>{words}</option>)}
      </Select>
      <TextInput id={`${id}-tracking`} label="Tracking number (optional)" autoComplete="off" spellCheck={false} maxLength={TRACKING_MAX} value={tracking} error={wrong("tracking")} onChange={(e) => setTracking(e.target.value)} />
      {state && !(!state.ok && state.field) && <ActionOutcome state={state} ref={answer} />}
      <p>This emails the family now.</p>
      <p><Button type="submit" size="lg" busy={pending}>{pending ? "Marking…" : "Mark as sent"}</Button></p>
    </form>
  );
}

/** Change the address of an order not sent yet, each part saying what it needs when it isn't whole. */
export function ChangeAddressForm({ initial, act }: { initial: ShipAddress; act: (address: ShipAddress) => Promise<Changed> }) {
  const id = useId();
  const [address, setAddress] = useState(initial);
  const [wrong, setWrong] = useState<AddressErrors>({});
  const [state, setState] = useState<Changed | null>(null);
  const [pending, start] = useTransition();
  const answer = useRef<HTMLDivElement>(null);
  const showWrong = (errors: AddressErrors) => {
    setState(null);
    setWrong(errors);
    const first = ADDRESS_FIELDS.find((f) => errors[f]);
    requestAnimationFrame(() => document.getElementById(`${id}-${first}`)?.focus());
  };
  const save = () => {
    if (pending) return;
    const checked = checkAddress(address);
    if (!checked.ok) return showWrong(checked.errors);
    setWrong({});
    start(async () => {
      const r = await safely<Changed>(() => act(checked.address), failed);
      if (!r.ok && r.fields) return showWrong(r.fields);
      if (r.ok) setAddress(checked.address);
      setState(r);
      requestAnimationFrame(() => answer.current?.focus());
    });
  };
  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); save(); }}>
      <ShipToFields id={id} forStaff address={address} errors={wrong} onChange={(field, v) => { setAddress((a) => ({ ...a, [field]: v })); setWrong((w) => ({ ...w, [field]: undefined })); }} />
      {state && <ActionOutcome state={state} ref={answer} />}
      <p><Button type="submit" size="lg" busy={pending}>{pending ? "Saving…" : "Save the address"}</Button></p>
    </form>
  );
}

/** Undo sent, behind its confirm, which names the order. `emailed`: whether the family's email went, or is about to. */
export function UndoSent({ familyName, what, emailed, act }: { familyName: string; what: string; emailed: boolean; act: () => Promise<Done> }) {
  const sayOnPage = usePageAnswer();
  return (
    <ConfirmDialog label="Undo sent" context={familyName} title={`Undo sent for ${familyName}?`} variant="outlined" size="sm" cancelLabel="Keep it sent" busyLabel="Undoing…" answerHere={sayOnPage === null}
      consequence={emailed ? "The email has already gone. The order goes back to To ship." : "The order goes back to To ship."}
      act={async (): Promise<Done> => {
        const r = await safely<Done>(() => act(), failed);
        if (r.ok) sayOnPage?.(r);
        return r;
      }}><p>{what}</p></ConfirmDialog>
  );
}
