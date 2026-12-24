"use client";
import { startTransition, useActionState, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { ACTION_FAILED, safely } from "@/app/components/action-error";
import { usePageAnswer } from "@/app/components/page-answer";
import { ActionOutcome, BulkSelect, Button, Card, ConfirmDialog, DataTable, EmptyState, Notice, Select, TextInput, useBulkSelection, type Column } from "@/app/components/ui";
import { isSelected } from "@/app/components/ui/selection";
import { formatMoney } from "@/lib/cents";
import { typedCents } from "@/lib/dues/rules";
import { FUNDRAISER_NAME_MAX, comesOff, counted, typedCredit, type OwingLine, type ShareKind } from "@/lib/fundraising/rules";

// The Fundraising pages' forms and presses (docs/superpowers/specs/2026-12-22-fundraising-credit-design.md, section 2).
// Each is given only what it shows, and the bound action, which carries the id and the stamp of what the page showed.
type Done = { ok: true; message: string; id?: string } | { ok: false; errors: string[] };
const failed: Done = { ok: false, errors: [ACTION_FAILED] };

export type FundraiserStart = { name: string; heldOn: string; raised: string };

/** A fundraiser: a new one opens its page, where credit is given from it; a change says what it did here. */
export function FundraiserForm({ id, initial, today, label, save }: { id: string; initial: FundraiserStart; today: string; label: string; save: (f: FundraiserStart) => Promise<Done> }) {
  const router = useRouter();
  const [f, setF] = useState(initial);
  const set = (k: keyof FundraiserStart) => (e: { target: { value: string } }) => setF((old) => ({ ...old, [k]: e.target.value }));
  const [state, run, pending] = useActionState(async () => {
    const r = await safely(() => save(f), failed);
    if (r.ok && r.id) router.push(`/staff/fundraising/${r.id}`);
    return r;
  }, null);
  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); if (!pending) startTransition(() => run()); }}>
      <TextInput id={`${id}-name`} label="Name" maxLength={FUNDRAISER_NAME_MAX} value={f.name} onChange={set("name")} autoComplete="off" />
      <TextInput id={`${id}-date`} label="Date" type="date" max={today} value={f.heldOn} onChange={set("heldOn")} />
      <TextInput id={`${id}-raised`} label="Total raised" inputMode="decimal" maxLength={20} value={f.raised} onChange={set("raised")} autoComplete="off" />
      {state && <ActionOutcome state={state} />}
      <p><Button type="submit" size="lg" busy={pending}>{pending ? "Saving…" : label}</Button></p>
    </form>
  );
}

export type Split = { count: number; families: number; evenCents: number; stamp: string };
const WHO: Record<ShareKind, { every: string; each: string }> = { student: { every: "Every student", each: "Share for each student" }, family: { every: "Every family", each: "Share for each family" } };

/** Who gets a share and how much: the even split to start with, which can be lowered. The dialog says what it comes to. */
export function GiveForm({ fundraiserId, name, raisedCents, splits, give }: { fundraiserId: string; name: string; raisedCents: number; splits: Record<ShareKind, Split>;
  give: (kind: ShareKind, share: string, stamp: string) => Promise<Done> }) {
  const router = useRouter();
  const [kind, setKind] = useState<ShareKind>(splits.student.evenCents > 0 ? "student" : "family");
  const [typed, setTyped] = useState<string | null>(null); // null while it is the even split
  const [wrong, setWrong] = useState<string | null>(null);
  const s = splits[kind], share = typed ?? formatMoney(s.evenCents), cents = typedCents(share);
  const problem = s.evenCents === 0 ? (s.count === 0 ? "There is nobody to give a share to." : "That is less than a cent each, so there is nothing to give.")
    : cents === null || cents === 0 ? "Enter the share in dollars and cents, such as 100.00."
    : cents > s.evenCents ? `An even split is ${formatMoney(s.evenCents)}. Enter that or less.` : null;
  const label = `Give ${s.count} ${s.count === 1 ? "share" : "shares"}`;
  const check = () => { setWrong(problem); document.getElementById("share")?.focus(); };
  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); if (problem) check(); }}>
      <Select id="who" label="Who gets a share?" value={kind} onChange={(e) => { setKind(e.target.value as ShareKind); setTyped(null); setWrong(null); }}>
        <option value="student">{WHO.student.every}</option>
        <option value="family">{WHO.family.every}</option>
      </Select>
      <TextInput id="share" label={WHO[kind].each} inputMode="decimal" maxLength={20} autoComplete="off" value={share} error={wrong ?? undefined}
        onChange={(e) => { setTyped(e.target.value); setWrong(null); }}
        hint={`${formatMoney(raisedCents)} raised, ${counted(s.count, kind)}. ${formatMoney(s.evenCents)} is an even split.`} />
      <div className="box-foot">
        {problem ? <Button type="submit" size="lg">{label}</Button> : (
          <ConfirmDialog label={label} title={`Give shares of ${name}?`} variant="filled" size="lg" busyLabel="Giving…" answerHere={false}
            consequence={`${counted(s.families, "family")} ${s.families === 1 ? "gets" : "get"} ${formatMoney(cents! * s.count)} of credit in all.`}
            act={async () => { const r = await give(kind, share, s.stamp); if (r.ok) router.push(`/staff/fundraising/${fundraiserId}?was=given`); else router.refresh(); return r; }} />
        )}
      </div>
    </form>
  );
}

type FamilyBox = { id: string; name: string; students: string };

/**
 * A credit for each family (By family): what the boxes come to and what stays with the club are kept in reach at the
 * foot as they are typed. An empty box gives nothing. What was typed is held here by the family, so a refusal keeps it:
 * one that says the figures changed draws them again (`redraw`), and names any family that left the list with an amount
 * typed; any other leaves the page as it is, since drawing it again could take the form away.
 */
export function CreditsForm({ fundraiserId, name, leftCents, families, stamp, give }: { fundraiserId: string; name: string; leftCents: number; families: FamilyBox[]; stamp: string;
  give: (typed: { familyId: string; amount: string }[], stamp: string) => Promise<Done & { redraw?: boolean }> }) {
  const router = useRouter();
  const [typed, setTyped] = useState<Record<string, { name: string; amount: string }>>({});
  const [given, setGiven] = useState(false); // on the way to the fundraiser's page
  const [checked, setChecked] = useState(false); // a press found something wrong: say it at the boxes until it is put right
  const [refused, setRefused] = useState<Done | null>(null);
  const boxes = families.map((f) => ({ ...f, amount: typed[f.id]?.amount ?? "", cents: typedCredit(typed[f.id]?.amount ?? "") }));
  const gone = given ? [] : Object.entries(typed).filter(([id, t]) => t.amount.trim() !== "" && !families.some((f) => f.id === id)).map(([, t]) => t.name);
  const giving = boxes.filter((b) => b.cents !== null && b.cents > 0), total = giving.reduce((n, b) => n + b.cents!, 0);
  const wrong = boxes.filter((b) => b.cents === null), over = total > leftCents;
  const problem = wrong.length > 0 ? "Check the credits marked above." : over ? `These credits come to ${formatMoney(total)}. Only ${formatMoney(leftCents)} is left to give.`
    : giving.length === 0 ? "Enter a credit for at least one family." : null;
  const said = refused || checked ? problem : null;
  const label = giving.length === 0 ? "Give credits" : `Give ${giving.length} ${giving.length === 1 ? "credit" : "credits"}`;
  const boxId = (id: string) => `credit-${id}`;
  const check = () => { setRefused(null); setChecked(true); const at = wrong[0] ?? giving[0] ?? boxes[0]; if (at) document.getElementById(boxId(at.id))?.focus(); };
  const change = ({ id, name: called }: FamilyBox) => (e: { target: { value: string } }) => { const v = e.target.value; setTyped((old) => ({ ...old, [id]: { name: called, amount: v } })); setRefused(null); if (wrong.length === 0) setChecked(false); };
  return (
    <form className="credits-form" onSubmit={(e) => { e.preventDefault(); if (problem) check(); }}>
      {families.length === 0 && !given ? <EmptyState title="Every family has a credit from this fundraiser." /> : <Card description="An empty box gives that family nothing.">
        <DataTable caption="A credit for each family" captionHidden rows={boxes} rowKey={(b) => b.id} columns={[
          { key: "family", header: "Family", rowHeader: true, cell: (b) => <>{b.name}{b.students && <span className="when">{b.students}</span>}</> },
          { key: "credit", header: "Credit", cell: (b) => (
            <TextInput id={boxId(b.id)} className="credit-box" label={<span className="visually-hidden">Credit, {b.name}{b.students && `, ${b.students}`}</span>} inputMode="decimal" maxLength={20} autoComplete="off"
              value={b.amount} onChange={change(b)} error={checked && b.cents === null ? "Enter dollars and cents, such as 100.00." : undefined} />) },
        ]} />
      </Card>}
      {(families.length > 0 || refused || given) && <div className="credits-foot">
        {said && <ActionOutcome state={refused ?? { ok: false, errors: [said] }} />}
        {gone.length > 0 && <Notice tone="warning">No longer listed, so left out: {gone.join(", ")}.</Notice>}
        {families.length > 0 && !(said && over && !refused) && <p>These credits come to <b className="num">{formatMoney(total)}</b>. {over ? <><b className="num">{formatMoney(total - leftCents)}</b> more than is left.</> : <><b className="num">{formatMoney(leftCents - total)}</b> stays with the club.</>}</p>}
        {families.length === 0 ? null : problem ? <Button type="submit" size="lg">{label}</Button> : (
          <ConfirmDialog label={label} title={`Give credits from ${name}?`} variant="filled" size="lg" busyLabel="Giving…" answerHere={false}
            consequence={`${counted(giving.length, "family")} ${giving.length === 1 ? "gets" : "get"} ${formatMoney(total)} of credit in all.`}
            act={async () => {
              const r = await give(giving.map((b) => ({ familyId: b.id, amount: b.amount })), stamp);
              if (r.ok) { setGiven(true); router.push(`/staff/fundraising/${fundraiserId}?was=given`); } else { setRefused(r); if (r.redraw) router.refresh(); }
              return r;
            }} />
        )}
      </div>}
    </form>
  );
}

/** One press on a row, asked first. The row changes or goes, so its answer is the page's. */
export function RowPress({ label, name, title, consequence, confirmLabel, cancelLabel, busyLabel, variant, act }: { label: string; name: string; title: string; consequence: string; confirmLabel?: string; cancelLabel?: string; busyLabel: string;
  variant: "tonal" | "danger"; act: () => Promise<Done> }) {
  const say = usePageAnswer();
  return <ConfirmDialog label={label} context={name} title={title} consequence={consequence} confirmLabel={confirmLabel} cancelLabel={cancelLabel} busyLabel={busyLabel} variant={variant} size="sm" answerHere={false}
    act={async () => { const r = await act(); if (r.ok) say?.(r); return r; }} />;
}

/** `familyName`: a student's, so two of the same name can be told apart. */
export type UseLineShown = OwingLine & { name: string; familyName?: string };

type UseProps = { title: string; noun: ShareKind; lines: UseLineShown[]; stamp: string; use: (ids: string[], stamp: string) => Promise<Done> };

/**
 * Who credit comes off a payment for: everyone ticked to start with, and what comes off each worked out as the ticks
 * change, by the rule the server works it out by again. One being paid online now can't be ticked. Whoever is still
 * listed after a press, or listed since, isn't ticked again.
 */
export function UseForm(props: UseProps) {
  const { title, noun, lines } = props, can = lines.filter((l) => !l.busy).map((l) => l.id);
  return (
    <Card title={title} titleId="use-h">
      <BulkSelect pageIds={can} initial={can} noun={noun === "family" ? { one: "family", many: "families" } : { one: "student", many: "students" }} actions={<UseCredit {...props} />}>
        <UseTable {...props} />
      </BulkSelect>
    </Card>
  );
}

/** What is ticked now, and what comes off each line for it. */
function useTicked(lines: UseLineShown[]) {
  const { selection } = useBulkSelection();
  const ticked = lines.filter((l) => !l.busy && isSelected(selection, l.id)).map((l) => l.id);
  return { ticked, takes: comesOff(lines, new Set(ticked)) };
}

function UseTable({ title, noun, lines }: UseProps) {
  const { ticked, takes } = useTicked(lines), { selection, untick } = useBulkSelection();
  // Someone who left the list, or began to pay online, while the page was open isn't counted among the ticked.
  useEffect(() => {
    const can = new Set(lines.filter((l) => !l.busy).map((l) => l.id)), gone = [...selection.ids].filter((id) => !can.has(id));
    if (gone.length > 0) untick(gone);
  });
  const columns: Column<UseLineShown>[] = [
    { key: "who", header: noun === "family" ? "Family" : "Student", rowHeader: true, cell: (l) => <>{l.name}{l.familyName && <span className="when">{l.familyName}</span>}</> },
    { key: "owes", header: "Owes now", numeric: true, cell: (l) => formatMoney(l.owesCents) },
    { key: "balance", header: "Balance", numeric: true, cell: (l) => formatMoney(takes.get(l.id)!.balanceCents) },
    { key: "off", header: "Comes off", numeric: true, cell: (l) => (l.busy ? "Being paid online now" : formatMoney(takes.get(l.id)!.offCents)) },
  ];
  return (
    <>
      <DataTable caption={`Who owes on ${title} and has credit`} captionHidden rows={lines} rowKey={(l) => l.id} columns={columns}
        select={{ label: (l) => (l.familyName ? `${l.name}, ${l.familyName}` : l.name), when: (l) => !l.busy }} />
      {ticked.length === 0 && <div className="box-foot"><p className="hint">{lines.every((l) => l.busy) ? "Credit can be used once these payments are paid or canceled." : "Tick who to use credit for."}</p></div>}
    </>
  );
}

function UseCredit({ title, noun, lines, stamp, use }: UseProps) {
  const say = usePageAnswer(), router = useRouter(), { clear } = useBulkSelection(); // clear() also closes the phone's sheet, which would open again at the next tick
  const { ticked, takes } = useTicked(lines);
  const amounts = [...takes.values()].map((t) => t.offCents).filter((c) => c > 0), total = amounts.reduce((n, c) => n + c, 0);
  return <ConfirmDialog label={`Use ${formatMoney(total)} of credit`} title={`Use ${formatMoney(total)} of credit?`} confirmLabel="Use this credit" variant="filled" size="sm" busyLabel="Using…" answerHere={false}
    consequence={`${formatMoney(total)} of credit will come off ${title} for ${counted(amounts.length, noun)}.`}
    act={async () => { const r = await use(ticked, stamp); if (r.ok) { clear(); say?.(r); } else router.refresh(); return r; }} />;
}
