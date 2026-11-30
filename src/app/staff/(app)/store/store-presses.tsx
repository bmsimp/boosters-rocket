"use client";
import { useId, useRef, useTransition, useState } from "react";
import { useRouter } from "next/navigation";
import { ACTION_FAILED, safely } from "@/app/components/action-error";
import { usePageAnswer } from "@/app/components/page-answer";
import { ActionOutcome, Button, ConfirmDialog, Sheet, TextInput, useBulkSelection } from "@/app/components/ui";
import { BulkAction, type BulkAnswer } from "@/app/components/ui/bulk-action";
import { PRESS_MAX } from "@/lib/bulk";
import { MAX_SIZES } from "@/lib/store/limits";
import { sizeNamesOf } from "@/lib/store/size-names";

type Done = { ok: true; message: string; status?: "waiting" | "attention" } | { ok: false; errors: string[] };
type Row = { id: string; name: string };

/** Show and Hide, the Store items table's bulk presses: each row is shown or hidden by its own press, and says so. */
export function ShowHideBulk({ rows, show, hide }: { rows: Row[]; show: (ids: string[]) => Promise<BulkAnswer>; hide: (ids: string[]) => Promise<BulkAnswer> }) {
  const names = (verb: string) => new Map(rows.map((r) => [r.id, { name: r.name, line: `${r.name}: ${verb}` }]));
  const n = (k: number) => `${k} ${k === 1 ? "item" : "items"}`;
  return (
    <>
      <BulkAction rows={names("families see it in the store")} cap={PRESS_MAX} label={(k) => `Show ${n(k)}`} confirmLabel={(k) => `Show ${n(k)} to families`}
        busyLabel="Showing…" done="Shown" description="Families see them in the store at once, after the items already shown." act={show} />
      <BulkAction rows={names("families no longer see it")} variant="outlined" cap={PRESS_MAX} label={(k) => `Hide ${n(k)}`} confirmLabel={(k) => `Hide ${n(k)} from families`}
        busyLabel="Hiding…" done="Hidden" description="Families stop seeing them in the store. What's already in a bag can't be checked out." act={hide} />
    </>
  );
}

/**
 * Group as sizes (the store spec, section 9.3), a Store items bulk press with the store in the club's books: the items
 * ticked that can be sizes (single items), named as one item, with a size name for each, both filled in from their
 * names' common start. One press groups them; the server checks every id again.
 */
export function GroupBulk({ rows, books, act }: {
  rows: (Row & { shown: boolean; photo: boolean })[]; books: string;
  act: (ids: string[], name: string, sizes: string[]) => Promise<Done>;
}) {
  const b = useBulkSelection();
  const router = useRouter();
  const ticked = (id: string) => (b.selection.allMatching ? !b.selection.except.has(id) : b.selection.ids.has(id));
  const chosen = rows.filter((r) => b.pageIds.includes(r.id) && ticked(r.id));
  const answer = useRef<HTMLDivElement>(null);
  const id = useId(); // BulkSelect draws its actions twice (the bar and the phone's sheet): each copy's fields have their own ids
  const tickedCount = b.pageIds.filter(ticked).length;
  const sayOnPage = usePageAnswer();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [sizes, setSizes] = useState<string[]>([]);
  const [shownRows, setShownRows] = useState<typeof rows>([]);
  const [state, setState] = useState<Done | null>(null);
  const [pending, start] = useTransition();
  const label = (n: number) => `Group ${n} ${n === 1 ? "item" : "items"} as sizes`;
  const openSheet = () => {
    const s = sizeNamesOf(chosen.map((r) => r.name));
    setShownRows(chosen); setName(s.name); setSizes(s.sizes); setState(null); setOpen(true);
  };
  const send = () => {
    if (pending) return;
    start(async () => {
      const r = await safely(() => act(shownRows.map((x) => x.id), name, sizes), { ok: false, errors: [ACTION_FAILED] } as Done);
      if (!r.ok) { setState(r); requestAnimationFrame(() => answer.current?.focus()); }
      if (r.ok) { sayOnPage?.(r); b.untick(shownRows.map((x) => x.id)); setOpen(false); router.refresh(); }
    });
  };
  // Offered only for two or more items ticked that can all be sizes; the open Sheet stays while its press runs.
  if (!open && tickedCount >= 2 && chosen.length !== tickedCount) return <span>Groups, and items with sizes kept here, can&apos;t be grouped as sizes.</span>;
  if (!open && chosen.length > MAX_SIZES) return <span>To group items as sizes, tick {MAX_SIZES} or fewer.</span>;
  if (!open && chosen.length < 2) return null;
  return (
    <>
      <Button variant="tonal" size="sm" onClick={openSheet}>{label(chosen.length)}</Button>
      <Sheet open={open} onClose={() => { if (!pending) setOpen(false); }} title={label(shownRows.length)}
        description={`Families see one item with a size for each. Each size stays its own item in ${books}, with its price and count.`}
        footer={<>
          <Button busy={pending} onClick={send}>{pending ? "Grouping…" : label(shownRows.length)}</Button>
          <Button variant="text" onClick={() => { if (!pending) setOpen(false); }}>Cancel</Button>
        </>}>
        <div className="stack">
          <TextInput id={`${id}-name`} label="Name in the store" maxLength={200} value={name} onChange={(e) => setName(e.target.value)} />
          {shownRows.map((r, i) => (
            <TextInput key={r.id} id={`${id}-size-${r.id}`} label={`Size for “${r.name}”`} maxLength={100} value={sizes[i] ?? ""}
              onChange={(e) => setSizes((all) => all.map((v, k) => (k === i ? e.target.value : v)))} />
          ))}
          {shownRows.some((r) => r.shown) && shownRows.some((r) => !r.shown) && <p className="hint">Families will see every size, including items hidden now.</p>}
          {shownRows.filter((r) => r.photo).length > 1 && <p className="hint">Families see the first photo. The others come back if you ungroup.</p>}
          {state && !state.ok && <ActionOutcome state={state} ref={answer} />}
        </div>
      </Sheet>
    </>
  );
}

/** Ungroup a group's sizes, behind a confirm that says what families will see; its answer is drawn under the page's head. */
export function Ungroup({ name, shown, empty, act }: { name: string; shown: boolean; empty: boolean; act: () => Promise<Done> }) {
  const router = useRouter();
  const sayOnPage = usePageAnswer();
  return (
    <ConfirmDialog label={empty ? "Remove this group" : "Ungroup these sizes"} context={name} title={empty ? `Remove ${name}?` : `Ungroup ${name}?`} variant={empty ? "danger" : "text"} size="sm"
      busyLabel={empty ? "Removing…" : "Ungrouping…"} answerHere={sayOnPage === null}
      consequence={empty ? "The group, its description and its photo are removed, and its items come back separately, hidden, if they can be sold again." : `The group's name, description and size names are removed, and ${shown ? "families see each size as its own item" : "each size is its own hidden item"}.`}
      act={async () => {
        const r = await safely(() => act(), { ok: false, errors: [ACTION_FAILED] } as Done);
        if (r.ok) { sayOnPage?.(r); router.refresh(); }
        return r;
      }} />
  );
}

/**
 * Move this store to the books, the press of its confirmation (items/move-drawer.tsx), which the Drawer goes with once
 * it has worked: that answer is drawn under the page's head, and any other by the press, beside the list it is about.
 */
export function MoveStore({ books, act }: { books: string; act: () => Promise<Done> }) {
  const router = useRouter();
  const sayOnPage = usePageAnswer();
  const [pending, start] = useTransition();
  const [state, setState] = useState<Done | null>(null);
  const answer = useRef<HTMLDivElement>(null);
  const press = () => {
    if (pending) return;
    start(async () => {
      const r = await safely(() => act(), { ok: false, errors: [ACTION_FAILED] } as Done);
      setState(r);
      if (r.ok && !r.status) sayOnPage?.(r); else requestAnimationFrame(() => answer.current?.focus());
      router.refresh();
    });
  };
  return (
    <>
      {state && <ActionOutcome state={state} ref={answer} />}
      <p><Button size="lg" busy={pending} onClick={press}>{pending ? "Moving…" : `Move this store to ${books}`}</Button></p>
    </>
  );
}

/** Mark picked up, the Store orders table's bulk press. */
export function PickedUpBulk({ rows, act }: { rows: Row[]; act: (ids: string[]) => Promise<BulkAnswer> }) {
  const n = (k: number) => `${k} ${k === 1 ? "order" : "orders"}`;
  return (
    <BulkAction rows={new Map(rows.map((r) => [r.id, { name: r.name, line: `${r.name}: picked up now` }]))} cap={PRESS_MAX}
      label={(k) => `Mark ${n(k)} picked up`} confirmLabel={(k) => `Mark ${n(k)} picked up`} busyLabel="Marking…" done="Marked"
      description="Families see them as picked up." act={act} />
  );
}

/**
 * A row's own press (Move up, Move down, Undo picked up): saves at once, then draws the page again, a refusal by it.
 * `onPage`: its answer, either way, is drawn under the page's head (PageAnswer), for one whose row changes with it.
 */
export function RowPress({ label, busyLabel, who, variant = "text", size = "sm", onPage = false, act }: {
  label: string; busyLabel: string; who: string; variant?: "text" | "outlined"; size?: "sm" | "lg"; onPage?: boolean; act: () => Promise<Done>;
}) {
  const router = useRouter();
  const sayOnPage = usePageAnswer();
  const [pending, start] = useTransition();
  const [state, setState] = useState<Done | null>(null);
  return (
    <span className="row-actions">
      <Button variant={variant} size={size} busy={pending} onClick={() => { if (!pending) start(async () => {
        const r = await safely(() => act(), { ok: false, errors: [ACTION_FAILED] } as Done);
        if (onPage && sayOnPage) sayOnPage(r); else setState(r.ok ? null : r);
        router.refresh();
      }); }}>
        {pending ? busyLabel : label}{who && <span className="visually-hidden">: {who}</span>}
      </Button>
      {state && <ActionOutcome state={state} />}
    </span>
  );
}
