"use client";
import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ACTION_FAILED, safely } from "@/app/components/action-error";
import { formatMoney } from "@/lib/cents";
import { NO_CODE } from "@/lib/store/code-words";
import { checkAddress, NO_ADDRESS, type AddressErrors, type ShipAddress } from "@/lib/store/shipping-rules";
import { ShipToFields } from "@/app/components/ship-to-fields";
import { ActionOutcome, Button, ChoiceGroup, List, ListRow, ListTotal, Notice, Select, TextInput } from "../../../components/ui";
import { offWords } from "../store-parts";

type Done = { ok: true; message: string } | { ok: false; errors: string[] };
type Problem = { kind: "unavailable" } | { kind: "online_only" } | { kind: "short"; left: number } | null;
type Line = { id: string; itemName: string; optionName: string; forName: string; quantity: number; priceCents: number; upTo: number; problem: Problem };
/** What the bag is offered: a choice to ship it, at a cost and with a stamp and words of its own, or why it can only be picked up. */
type Shipping = { kind: "pickup_only"; words: string } | { kind: "offered"; cents: number; stamp: string; totalLabel: string; button: string; line: string } | null;
const failed = { ok: false as const, errors: [ACTION_FAILED] };

/**
 * The bag's lines and its checkout. Changing a quantity or pressing Remove saves at once and draws the page again; the
 * checkout sends the bag's stamp as the page drew it, so a line or price changed since is refused, then goes where the
 * server says: the payment page (a full load, on the store's own site) or the order's own page. Every press is
 * aria-disabled while busy, never disabled. With shipping offered, Pick it up or Ship it sits above the total; Ship it
 * opens the address, checked here by the rules the server checks it by again.
 */
export function BagLines({ lines, totalCents, stamp, ready, totalLabel, button, line, code, takesCode, stopped, cantBeFree, shipping, putCode, removeCode, setQuantity, startShipTo, checkout }: {
  lines: Line[]; totalCents: number; stamp: string; ready: boolean; totalLabel: string; button: string; line: string;
  /** The discount code that works for this bag: its line and what it takes off. */
  code: { line: string; cents: number } | null;
  /** The field for a code is drawn, with the word of one kept with the bag that doesn't work now. */
  takesCode: boolean; stopped: string | null;
  /** Why a bag with nothing left to pay can't be ordered to pick up, said before the button is pressed. */
  cantBeFree: string | null;
  shipping: Shipping;
  putCode: (typed: string) => Promise<Done>; removeCode: () => Promise<Done>;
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
  // A refused code is answered by its field; everything else over the main button.
  const [aboutCode, setAboutCode] = useState(false);
  const say = (r: Done, code = false) => { setAnswer(r); setAboutCode(code && !r.ok); requestAnimationFrame(() => focus.current?.focus()); };
  const change = (id: string, q: number) => { if (!pending) start(async () => { const r = await safely(() => setQuantity(id, q), failed); if (!r.ok) say(r); else setAnswer(null); router.refresh(); }); };
  // What was typed in the code field; null while nobody has, when a code that stopped working is shown in it.
  const [typedCode, setTypedCode] = useState<string | null>(null);
  const saveCode = (act: () => Promise<Done>) => { if (!pending) start(async () => { const r = await safely(act, failed); say(r, true); if (r.ok) { setTypedCode(null); router.refresh(); } }); };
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
  // Shipping that costs something leaves something to pay, so the store service hears of the order after all.
  const notFree = ship && ship.cents > 0 ? null : cantBeFree;
  const canPay = ready && notFree === null;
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
        {code && (
          <ListRow title={code.line} amount={offWords(code.cents)}
            action={<Button variant="text" size="sm" busy={pending} onClick={() => saveCode(removeCode)}>Remove the code</Button>} />
        )}
      </List>
      {takesCode && (
        <form className="stack bag-code" onSubmit={(e) => { e.preventDefault(); saveCode(() => putCode(typedCode ?? stopped ?? "")); }}>
          <TextInput id="bag-code" label="Discount code" maxLength={40} autoCapitalize="characters" autoComplete="off" spellCheck={false}
            error={stopped !== null && typedCode === null ? NO_CODE : undefined} value={typedCode ?? stopped ?? ""} onChange={(e) => setTypedCode(e.target.value)} />
          <p><Button type="submit" variant="tonal" busy={pending}>Use this code</Button></p>
          {answer && aboutCode && <ActionOutcome state={answer} ref={focus} />}
        </form>
      )}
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
          <ListRow title="Items" amount={formatMoney(totalCents + (code?.cents ?? 0))} />
          {code && <ListRow title={code.line} amount={offWords(code.cents)} />}
          <ListRow title="Shipping" amount={formatMoney(ship.cents)} />
        </List>
      )}
      <ListTotal label={ship ? ship.totalLabel : totalLabel} amount={formatMoney(totalCents + (ship?.cents ?? 0))} />
      {blocked.length > 0 && (
        <Notice tone="warning" live="none">
          {blocked.length === 1 ? "One line can't be checked out as it is." : `${blocked.length} lines can't be checked out as they are.`} Remove {blocked.length === 1 ? "it" : "them"}
          {blocked.some((l) => l.problem?.kind === "short") ? ", or lower the quantity where fewer are left," : ""} to check out{blocked.some((l) => l.problem?.kind === "online_only") ? ", or ask the club" : ""}.
        </Notice>
      )}
      {notFree !== null && <Notice tone="warning" live="none">{notFree}</Notice>}
      {answer && !(aboutCode && takesCode) && <ActionOutcome state={answer} ref={focus} />}
      <div className="stack">
        <p><Button size="lg" busy={pending} aria-disabled={!canPay || undefined} onClick={() => (canPay ? pay() : undefined)}>{pending ? "One moment…" : ship ? ship.button : button}</Button></p>
        {notFree === null && (ship ? ship.line : line) && <p className="hint">{ship ? ship.line : line}</p>}
      </div>
    </>
  );
}
