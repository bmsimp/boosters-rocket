"use client";
import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ACTION_FAILED, safely } from "@/app/components/action-error";
import { formatMoney } from "@/lib/cents";
import { checkAddress, NO_ADDRESS, type AddressErrors, type ShipAddress } from "@/lib/store/shipping-rules";
import { ActionOutcome, Button, ChoiceGroup, List, ListRow, ListTotal, Notice, Select } from "../../../components/ui";

import { ShipToFields } from "./ship-to-fields";

type Done = { ok: true; message: string } | { ok: false; errors: string[] };
type Problem = { kind: "unavailable" } | { kind: "online_only" } | { kind: "short"; left: number } | null;
type Line = { id: string; itemName: string; optionName: string; forName: string; quantity: number; priceCents: number; upTo: number; problem: Problem };
/** What the bag is offered: a choice to ship it, at a cost and with a stamp and button of its own, or why it can only be picked up. */
type Shipping = { kind: "pickup_only"; words: string } | { kind: "offered"; cents: number; stamp: string; button: string } | null;
const failed = { ok: false as const, errors: [ACTION_FAILED] };

/**
 * The bag's lines and its checkout. Changing a quantity or pressing Remove saves at once and draws the page again; the
 * checkout sends the bag's stamp as the page drew it, so a line or price changed since is refused, then goes where the
 * server says: the payment page (a full load, on the store's own site) or the order's own page. Every press is
 * aria-disabled while busy, never disabled. With shipping offered, Pick it up or Ship it sits above the total; Ship it
 * opens the address, checked here by the rules the server checks it by again.
 */
export function BagLines({ lines, totalCents, stamp, ready, button, line, shipping, setQuantity, startShipTo, checkout }: {
  lines: Line[]; totalCents: number; stamp: string; ready: boolean; button: string; line: string; shipping: Shipping;
  setQuantity: (lineId: string, quantity: number) => Promise<Done>;
  startShipTo: () => Promise<ShipAddress>;
  checkout: (seenStamp: string, shipTo: ShipAddress | null) => Promise<{ ok: true; go: string } | { ok: false; errors: string[] }>;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [answer, setAnswer] = useState<Done | null>(null);
  const [how, setHow] = useState("pickup");
  const [typed, setTyped] = useState<ShipAddress | null>(null);
  const [wrong, setWrong] = useState<AddressErrors>({});
  const ship = shipping?.kind === "offered" && how === "ship" ? shipping : null;
  const address = ship ? typed : null;
  const focus = useRef<HTMLDivElement>(null);
  const say = (r: Done) => { setAnswer(r); requestAnimationFrame(() => focus.current?.focus()); };
  const change = (id: string, q: number) => { if (!pending) start(async () => { const r = await safely(() => setQuantity(id, q), failed); if (!r.ok) say(r); else setAnswer(null); router.refresh(); }); };
  const choose = (v: string) => {
    if (pending) return;
    setHow(v);
    setAnswer(null);
    // The address isn't on the page until it is asked for; one that can't be read starts empty.
    if (v === "ship" && !typed) start(async () => { const a = await safely(startShipTo, NO_ADDRESS); setTyped((t) => t ?? a); });
  };
  const pay = () => {
    if (pending || (ship && !address)) return;
    const checked = address ? checkAddress(address) : null;
    if (checked && !checked.ok) {
      setAnswer(null);
      setWrong(checked.errors);
      const first = (["name", "line1", "line2", "city", "state", "zip"] as const).find((f) => checked.errors[f]);
      requestAnimationFrame(() => document.getElementById(`ship-${first}`)?.focus());
      return;
    }
    setWrong({});
    start(async () => {
      const r = await safely(() => checkout(ship ? ship.stamp : stamp, checked?.address ?? null), failed);
      if (!r.ok) { say(r); router.refresh(); return; }
      if (/^https?:\/\//.test(r.go)) window.location.assign(r.go); else router.push(r.go);
    });
  };
  const blocked = lines.filter((l) => l.problem !== null);
  return (
    <>
      <List label="In your bag" className="store-bag">
        {lines.map((l) => (
          <ListRow key={l.id} title={`${l.itemName}, ${l.optionName}`}
            meta={[`For ${l.forName === "The family" ? "the family" : l.forName}`, l.problem?.kind === "unavailable" ? "Not available now" : l.problem?.kind === "online_only" ? "Can't be paid for at the booster table" : l.problem?.kind === "short" ? `Only ${l.problem.left} left` : formatMoney(l.priceCents * l.quantity)]}
            status={l.problem ? { tone: "due", words: l.problem.kind !== "short" ? "Not available" : "Not enough left" } : undefined}
            action={
              <span className="row-actions">
                {l.problem?.kind !== "unavailable" && l.problem?.kind !== "online_only" && (
                  <Select id={`bag-${l.id}`} className="store-bag-qty" label={<span className="visually-hidden">How many {l.itemName}, {l.optionName}, for {l.forName}</span>}
                    value={String(l.quantity)} onChange={(e) => change(l.id, Number(e.target.value))}>
                    {Array.from({ length: Math.max(l.quantity, l.upTo) }, (_, n) => n + 1).map((n) => <option key={n} value={n}>{n}</option>)}
                  </Select>
                )}
                <Button variant="text" size="sm" busy={pending} onClick={() => change(l.id, 0)}>Remove<span className="visually-hidden">: {l.itemName}, {l.optionName}, for {l.forName}</span></Button>
              </span>
            } />
        ))}
      </List>
      {shipping?.kind === "pickup_only" && <div className="stack"><p>{shipping.words}</p></div>}
      {shipping?.kind === "offered" && (
        <div className="stack">
          <ChoiceGroup name="how" legend="How do you want it?" value={how} onChange={choose} options={[
            { value: "pickup", label: "Pick it up", hint: "Free, at the booster table" }, { value: "ship", label: "Ship it", hint: formatMoney(shipping.cents) }]} />
          {address && <ShipToFields address={address} errors={wrong} onChange={(field, v) => { setTyped({ ...address, [field]: v }); setWrong((w) => ({ ...w, [field]: undefined })); }} />}
        </div>
      )}
      {ship && (
        <List label="What the total is made of">
          <ListRow title="Items" amount={formatMoney(totalCents)} />
          <ListRow title="Shipping" amount={formatMoney(ship.cents)} />
        </List>
      )}
      <ListTotal label="Total" amount={formatMoney(totalCents + (ship?.cents ?? 0))} />
      {blocked.length > 0 && (
        <Notice tone="warning" live="none">
          {blocked.length === 1 ? "One line can't be checked out as it is." : `${blocked.length} lines can't be checked out as they are.`} Remove {blocked.length === 1 ? "it" : "them"}
          {blocked.some((l) => l.problem?.kind === "short") ? ", or lower the quantity where fewer are left," : ""} to check out{blocked.some((l) => l.problem?.kind === "online_only") ? ", or ask the club" : ""}.
        </Notice>
      )}
      {answer && <ActionOutcome state={answer} ref={focus} />}
      <div className="stack">
        <p><Button size="lg" busy={pending} aria-disabled={!ready || undefined} onClick={() => (ready ? pay() : undefined)}>{pending ? "One moment…" : ship ? ship.button : button}</Button></p>
        {line && <p className="hint">{line}</p>}
      </div>
    </>
  );
}
