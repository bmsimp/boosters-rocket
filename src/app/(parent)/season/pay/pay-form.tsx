"use client";
import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ACTION_FAILED, safely } from "@/app/components/action-error";
import { formatMoney } from "@/lib/cents";
import { amountWrong, FEE_WORDS, lineWords, typedCents } from "@/lib/dues/rules";
import { ActionOutcome, Button, Card, Checkbox, List, ListRow, ListTotal, TextInput } from "../../../components/ui";
import { startDuesAction } from "./actions";

type PayLine = { key: string; title: string; forName: string | null; required: boolean; leftCents: number };
type Pick = { on: boolean; amount: string };
/** Every required line starts ticked with all that is left on it; an optional one starts unticked, so nobody pays it by not looking. */
const startOf = (lines: PayLine[]): Record<string, Pick> => Object.fromEntries(lines.map((l) => [l.key, { on: l.required, amount: formatMoney(l.leftCents) }]));

/**
 * What the family owes, each line with a tick and how much to pay on it now, the club's online fee as a line of its own
 * once anything is ticked, and one button that carries the total.
 * An amount is checked here by the rule the server checks it by again; the press sends the page's stamp, so anything
 * changed since is refused and the lines are drawn again as they are. It then goes to the service's page (a full load).
 */
export function PayForm({ service, stamp, feeCents, lines }: { service: string; stamp: string; feeCents: number; lines: PayLine[] }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [picks, setPicks] = useState(() => startOf(lines));
  const [seen, setSeen] = useState(stamp);
  const [wrong, setWrong] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<string[] | null>(null);
  const answer = useRef<HTMLDivElement>(null);
  // What is owed changed while the page was open: start again from what is left now.
  if (seen !== stamp) { setSeen(stamp); setPicks(startOf(lines)); setWrong({}); }
  const pickOf = (l: PayLine): Pick => picks[l.key] ?? { on: false, amount: "" };
  const ticked = lines.filter((l) => pickOf(l).on);
  const dues = ticked.reduce((n, l) => n + (typedCents(pickOf(l).amount) ?? 0), 0), fee = dues > 0 ? feeCents : 0, total = dues + fee;
  const set = (key: string, p: Partial<Pick>) => {
    setPicks((old) => ({ ...old, [key]: { ...old[key]!, ...p } }));
    setWrong((old) => Object.fromEntries(Object.entries(old).filter(([k]) => k !== key)));
  };
  const say = (e: string[]) => { setErrors(e); requestAnimationFrame(() => answer.current?.focus()); };
  const fieldId = (l: PayLine) => `pay-${l.key.replace("|", "-")}`;
  const pay = () => {
    if (pending) return;
    const found = Object.fromEntries(ticked.flatMap((l) => { const w = amountWrong(l.leftCents, typedCents(pickOf(l).amount)); return w ? [[l.key, w]] : []; }));
    setWrong(found);
    const first = ticked.find((l) => found[l.key]);
    if (first) { setErrors(null); document.getElementById(fieldId(first))?.focus(); return; }
    start(async () => {
      const r = await safely(() => startDuesAction(ticked.map((l) => ({ key: l.key, amount: pickOf(l).amount })), stamp), { ok: false as const, errors: [ACTION_FAILED] });
      if (!r.ok) { say(r.errors); router.refresh(); return; }
      window.location.assign(r.go);
    });
  };
  return (
    <form className="questions" noValidate onSubmit={(e) => { e.preventDefault(); pay(); }}>
      <Card className="pay-dues" title="What would you like to pay?" titleId="pay-h">
        <div className="stack" role="group" aria-labelledby="pay-h">
          {lines.map((l) => {
            const p = pickOf(l);
            return (
              <div key={l.key}>
                <Checkbox id={`${fieldId(l)}-on`} checked={p.on} onChange={(e) => set(l.key, { on: e.target.checked })}
                  label={<span>{lineWords(l.title, l.forName)}{!l.required && " (optional)"}, {formatMoney(l.leftCents)} left</span>} />
                {p.on && (
                  <TextInput id={fieldId(l)} label={<>Pay now{l.forName && ` for ${l.forName}`}<span className="visually-hidden">: {l.title}</span></>} inputMode="decimal" autoComplete="off" maxLength={20}
                    value={p.amount} error={wrong[l.key]} onChange={(e) => set(l.key, { amount: e.target.value })} />
                )}
              </div>
            );
          })}
        </div>
        {fee > 0 && <List label={FEE_WORDS}><ListRow title={FEE_WORDS} amount={formatMoney(fee)} /></List>}
        <ListTotal label="Total" amount={formatMoney(total)} />
        {errors && <ActionOutcome state={{ ok: false, errors }} ref={answer} />}
        <div className="stack">
          <Button type="submit" size="lg" busy={pending}>{pending ? "One moment…" : total > 0 ? `Pay ${formatMoney(total)} on ${service}` : `Pay on ${service}`}</Button>
          <p className="hint">You&apos;ll pay on {service}&apos;s secure page, then come back here.{feeCents > 0 && ` The ${formatMoney(feeCents)} fee is for paying online. Paying the club by check or cash has no fee.`}</p>
        </div>
      </Card>
    </form>
  );
}
