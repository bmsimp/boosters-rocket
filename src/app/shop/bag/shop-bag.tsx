"use client";
import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { safely } from "@/app/components/action-error";
import { ActionOutcome, Button, Card, EmptyState, LinkButton, List, ListRow, ListTotal, Notice, Select, TextInput } from "@/app/components/ui";
import { formatMoney } from "@/lib/cents";
import { readBag, SHOP_FAILED, writeBag, type BagPick } from "../browser-bag";

type Refused = { ok: false; errors: string[] };
type Line = { optionId: string; itemName: string; optionName: string; quantity: number; priceCents: number; upTo: number; left: number | null };
type Bag = { open: false } | { open: true; lines: Line[]; dropped: number; totalCents: number; stamp: string; ready: boolean; totalLabel: string; button: string; line: string };
type About = { name: string; email: string; pickupName: string };
type Pick = { optionId: string; quantity: number };
const FIELDS = ["name", "email", "pickupName"] as const;
const failed: Refused = { ok: false, errors: [SHOP_FAILED] };
const asSent = (bag: readonly BagPick[]): Pick[] => bag.map(({ optionId, quantity }) => ({ optionId, quantity }));

/** A random id for one press, so one sent twice makes one order. Made by hand: crypto.randomUUID() is missing on a page without https. */
function newPress(): string {
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6]! & 0x0f) | 0x40; b[8] = (b[8]! & 0x3f) | 0x80;
  return [...b].map((x) => x.toString(16).padStart(2, "0")).join("").replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
}

/**
 * The browser's bag, priced by the server as soon as the page opens and after every change, and the buyer's three
 * fields with the one press that pays. The checkout sends the bag's stamp as it was drawn, so a price changed since is
 * refused with the new total. A press whose answer never came is sent again under the same id, and gets the first order's answer.
 * The bag empties once the payment page is handed over: the order's own page has the way back to it.
 */
export function ShopBag({ price, checkout }: {
  price: (bag: Pick[]) => Promise<{ ok: true; bag: Bag } | Refused>;
  checkout: (bag: Pick[], stamp: string, about: About, press: string) => Promise<{ ok: true; go: string } | (Refused & { fields?: Partial<About>; again?: true })>;
}) {
  const [bag, setBag] = useState<Bag | null>(null);
  const [answer, setAnswer] = useState<Refused | null>(null);
  const [gone, setGone] = useState(0);
  const [about, setAbout] = useState<About>({ name: "", email: "", pickupName: "" });
  const [wrong, setWrong] = useState<Partial<About>>({});
  const [leaving, setLeaving] = useState(false);
  const [pending, start] = useTransition();
  const press = useRef<string | null>(null);
  const focus = useRef<HTMLDivElement>(null), lacking = useRef<HTMLDivElement>(null);
  const say = (r: Refused) => { setAnswer(r); requestAnimationFrame(() => focus.current?.focus()); };

  const look = useCallback(async (quiet: boolean) => {
    const kept = readBag();
    const r = await safely(() => price(asSent(kept)), failed, quiet ? { press: false } : undefined);
    if (!r.ok) { if (quiet) setAnswer(r); else say(r); return; } // after a press, said where the focus goes
    setBag(r.bag);
    // What the shop doesn't sell leaves the browser's bag too, and is said once.
    if (r.bag.open && r.bag.dropped > 0) {
      const { lines, dropped } = r.bag;
      writeBag(kept.filter((p) => lines.some((l) => l.optionId === p.optionId)));
      setGone(dropped);
    }
  }, [price]);
  useEffect(() => { start(() => look(true)); }, [look]);
  // Back from the payment page can show this page as it was left, waiting: it looks in the bag again, for a new order.
  useEffect(() => {
    const shown = (e: PageTransitionEvent) => { if (!e.persisted) return; press.current = null; setLeaving(false); setAnswer(null); start(() => look(true)); };
    window.addEventListener("pageshow", shown);
    return () => window.removeEventListener("pageshow", shown);
  }, [look]);

  const change = (optionId: string, quantity: number) => {
    if (pending || leaving) return;
    writeBag(readBag().flatMap((p) => (p.optionId !== optionId ? [p] : quantity === 0 ? [] : [{ ...p, quantity }])));
    press.current = null; setAnswer(null); setGone(0);
    start(() => look(false));
  };
  const type = (field: keyof About, v: string) => { press.current = null; setAbout((a) => ({ ...a, [field]: v })); setWrong((w) => ({ ...w, [field]: undefined })); };
  const pay = () => {
    if (pending || leaving || !bag?.open) return;
    if (!bag.ready) { lacking.current?.focus(); return; }
    const { stamp, lines } = bag;
    setAnswer(null); setWrong({});
    press.current ??= newPress();
    const id = press.current;
    start(async () => {
      const r = await safely(() => checkout(lines.map(({ optionId, quantity }) => ({ optionId, quantity })), stamp, about, id), failed);
      if (r.ok) { setLeaving(true); writeBag([]); window.location.assign(r.go); return; }
      if (r === failed) { say(r); return; } // no answer came: the same press may have made its order
      if ("again" in r && r.again) { say(r); return; }
      press.current = null;
      if ("fields" in r && r.fields) {
        setWrong(r.fields);
        const first = FIELDS.find((f) => r.fields![f]);
        requestAnimationFrame(() => document.getElementById(`buyer-${first}`)?.focus());
        return;
      }
      await look(false);
      say(r);
    });
  };

  if (!bag) {
    return (
      <Card>
        {answer ? <div className="stack"><ActionOutcome state={answer} ref={focus} /><p><Button variant="tonal" busy={pending} onClick={() => { if (!pending) start(async () => { setAnswer(null); await look(false); }); }}>Try again</Button></p></div>
          : <p role="status">Looking in your bag…</p>}
      </Card>
    );
  }
  if (!bag.open) return <Card><EmptyState title="The shop isn't open right now.">What&apos;s in your bag stays here while this tab is open.</EmptyState></Card>;
  const takenOut = gone > 0 && <Notice tone="info">{gone === 1 ? "One thing in your bag isn't sold here now, so we took it out." : `${gone} things in your bag aren't sold here now, so we took them out.`}</Notice>;
  if (bag.lines.length === 0) {
    return <>{takenOut}<Card><EmptyState title="Your bag is empty." action={<LinkButton href="/shop">Go to the shop</LinkButton>}>Add something from the shop, then check out here.</EmptyState></Card></>;
  }
  const short = bag.lines.filter((l) => l.left !== null);
  return (
    <>
      {takenOut}
      <Card title="In your bag" titleId="bag-h">
        <List label="In your bag" className="store-bag">
          {bag.lines.map((l) => (
            <ListRow key={l.optionId} title={`${l.itemName}, ${l.optionName}`} meta={[l.left === 0 ? "Sold out" : l.left !== null ? `Only ${l.left} left` : `${l.quantity} at ${formatMoney(l.priceCents)}`]}
              status={l.left !== null ? { tone: "due", words: "Not enough left" } : undefined}
              action={
                <span className="row-actions">
                  {l.left !== 0 && (
                    <Select id={`bag-${l.optionId}`} className="store-bag-qty" label={<span className="visually-hidden">How many {l.itemName}, {l.optionName}</span>} value={String(l.quantity)} onChange={(e) => change(l.optionId, Number(e.target.value))}>
                      {Array.from({ length: Math.max(l.quantity, l.upTo) }, (_, n) => n + 1).map((n) => <option key={n} value={n}>{n}</option>)}
                    </Select>
                  )}
                  <Button variant="text" size="sm" busy={pending || leaving} onClick={() => change(l.optionId, 0)}>Remove<span className="visually-hidden">: {l.itemName}, {l.optionName}</span></Button>
                </span>
              } />
          ))}
        </List>
        <ListTotal label={bag.totalLabel} amount={formatMoney(bag.totalCents)} />
      </Card>
      <Card title="About you" titleId="about-h">
        <form className="stack" noValidate onSubmit={(e) => { e.preventDefault(); pay(); }}>
          <TextInput id="buyer-name" label="Your name" hint="We'll ask for it at pickup." autoComplete="name" maxLength={100} error={wrong.name} value={about.name} onChange={(e) => type("name", e.target.value)} />
          <TextInput id="buyer-email" label="Email" hint="For your receipt." type="email" autoComplete="email" maxLength={254} error={wrong.email} value={about.email} onChange={(e) => type("email", e.target.value)} />
          <TextInput id="buyer-pickupName" label="Picking up for you (optional)" hint="The name of anyone else who may collect it." autoComplete="off" maxLength={100} error={wrong.pickupName} value={about.pickupName} onChange={(e) => type("pickupName", e.target.value)} />
          {short.length > 0 && <Notice tone="warning" live="none" ref={lacking} tabIndex={-1}>There aren&apos;t enough left of {short.length === 1 ? "one item. Remove it" : `${short.length} items. Remove them`}, or choose fewer, to pay.</Notice>}
          {answer && <ActionOutcome state={answer} ref={focus} />}
          <p><Button type="submit" size="lg" busy={pending || leaving} aria-disabled={!bag.ready || undefined}>{pending || leaving ? "One moment…" : bag.button}</Button></p>
          <p className="hint">{bag.line} Your name and email are used for this order only.</p>
        </form>
      </Card>
    </>
  );
}
