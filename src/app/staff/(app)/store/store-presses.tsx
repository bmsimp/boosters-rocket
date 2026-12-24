"use client";
import { useId, useRef, useTransition, useState } from "react";
import { useRouter } from "next/navigation";
import { ACTION_FAILED, safely } from "@/app/components/action-error";
import { usePageAnswer } from "@/app/components/page-answer";
import { ActionOutcome, Button, ConfirmDialog, Sheet, TextInput, useBulkSelection } from "@/app/components/ui";
import { BulkAction, type BulkAnswer } from "@/app/components/ui/bulk-action";
import { PRESS_MAX } from "@/lib/bulk";
import { MAX_SIZES } from "@/lib/store/limits";
import { SHIPS_WORDS, type ItemShips } from "@/lib/store/shipping-rules";
import { sizeNamesOf } from "@/lib/store/size-names";

type Done = { ok: true; message: string; status?: "waiting" | "attention" } | { ok: false; errors: string[] };
type Row = { id: string; name: string };

/** Show and Hide, the Store items table's bulk presses: each row is shown or hidden by its own press, and says so. `shopOpen`: the public shop is, so an item chosen for it goes in there too. */
export function ShowHideBulk({ rows, shopOpen, show, hide }: { rows: (Row & { publicShop: boolean })[]; shopOpen: boolean; show: (ids: string[]) => Promise<BulkAnswer>; hide: (ids: string[]) => Promise<BulkAnswer> }) {
  const names = (verb: string, inShop = "") => new Map(rows.map((r) => [r.id, { name: r.name, line: `${r.name}: ${verb}${shopOpen && r.publicShop ? inShop : ""}` }]));
  const alsoSold = shopOpen && rows.some((r) => r.publicShop);
  const n = (k: number) => `${k} ${k === 1 ? "item" : "items"}`;
  return (
    <>
      <BulkAction rows={names("families see it in the store", ", and anyone sees it in the public shop")} cap={PRESS_MAX} label={(k) => `Show ${n(k)}`} confirmLabel={(k) => `Show ${n(k)} to families`}
        busyLabel="Showing…" done="Shown" description={`Families see them in the store at once, after the items already shown.${alsoSold ? " Those chosen for the public shop go in there too." : ""}`} act={show} />
      <BulkAction rows={names("families no longer see it", ", and it leaves the public shop")} variant="outlined" cap={PRESS_MAX} label={(k) => `Hide ${n(k)}`} confirmLabel={(k) => `Hide ${n(k)} from families`}
        busyLabel="Hiding…" done="Hidden" description={`Families stop seeing them in the store${alsoSold ? ", and they leave the public shop" : ""}. What's already in a bag can't be checked out.`} act={hide} />
    </>
  );
}

/** Change shipping, a Store items bulk press while the club ships orders: one of the three, for every item ticked. None is chosen to start, so no heavy item loses its extra unmeant. */
export function ShippingBulk({ rows, act }: { rows: (Row & { ships: ItemShips })[]; act: (ids: string[], values: Record<string, string>) => Promise<BulkAnswer> }) {
  return (
    <BulkAction rows={new Map(rows.map((r) => [r.id, { name: r.name, line: `${r.name}, ${SHIPS_WORDS[r.ships]} today` }]))} cap={PRESS_MAX}
      label={() => "Change shipping"} confirmLabel={(k) => `Change shipping for ${k} ${k === 1 ? "item" : "items"}`} busyLabel="Changing…" done="Changed"
      description="Families can have an order shipped when everything in it can ship."
      fields={[{ name: "ships", label: "Shipping", kind: "choice", initial: "", maxLength: 5, options: [
        { value: "no", label: SHIPS_WORDS.no }, { value: "yes", label: SHIPS_WORDS.yes }, { value: "heavy", label: SHIPS_WORDS.heavy, hint: "Pays the heavy extra for each piece" }] }]} act={act} />
  );
}

/**
 * Sell in the public shop and Stop selling there (docs/superpowers/specs/2026-12-22-public-shop-design.md, section 3),
 * the Store items table's bulk presses while the store is in Square or Stripe. `open`: whether the shop is open now.
 */
export function PublicShopBulk({ rows, open, sell, stop }: {
  rows: (Row & { shown: boolean })[]; open: boolean; sell: (ids: string[]) => Promise<BulkAnswer>; stop: (ids: string[]) => Promise<BulkAnswer>;
}) {
  const n = (k: number) => `${k} ${k === 1 ? "item" : "items"}`;
  return (
    <>
      <BulkAction rows={new Map(rows.map((r) => [r.id, { name: r.name, line: r.shown ? r.name : `${r.name}: hidden from families, so not in the shop until you show it` }]))} cap={PRESS_MAX}
        label={() => "Sell in the public shop"} confirmLabel={(k) => `Sell ${n(k)} in the public shop`} busyLabel="Saving…" done="Sold there"
        description={open ? "Anyone with the shop's address can see them, with no sign-in." : "The public shop isn't open, so nobody sees them there yet."} act={sell} />
      <BulkAction rows={new Map(rows.map((r) => [r.id, { name: r.name, line: r.name }]))} variant="outlined" cap={PRESS_MAX}
        label={() => "Stop selling there"} confirmLabel={(k) => `Stop selling ${n(k)} in the public shop`} busyLabel="Saving…" done="Not sold there"
        description="They leave the public shop. Nothing changes for families." act={stop} />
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
      <Sheet open={open} busy={pending} onClose={() => { if (!pending) setOpen(false); }} title={label(shownRows.length)}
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

/**
 * Undo this payment, for an order marked paid by hand, behind its confirm, which names the order (`what`: its
 * items and total), as a family may have several. The order leaves Ready to pick up with its
 * row, so what the press says once it has worked is drawn under the page's head; a refusal stays in the dialog.
 */
export function UndoPaid({ familyName, what, act }: { familyName: string; what: string; act: () => Promise<Done> }) {
  const sayOnPage = usePageAnswer();
  return (
    <span className="row-actions store-row-stack">
      <ConfirmDialog label="Undo this payment" context={familyName} title={`Undo the payment for ${familyName}?`} variant="outlined" size="sm" cancelLabel="Keep it paid" busyLabel="Undoing…" answerHere={sayOnPage === null}
        consequence="The family sees the order as not paid yet. The mark stays in the audit log."
        act={async (): Promise<Done> => {
          const r = await safely(() => act(), { ok: false, errors: [ACTION_FAILED] } as Done);
          if (r.ok) sayOnPage?.(r);
          return r;
        }}><p>{what}</p></ConfirmDialog>
    </span>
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

/** Mark picked up, the Store orders table's bulk press. `buyers`: some of the orders were bought in the public shop, by no family. */
export function PickedUpBulk({ rows, buyers, act }: { rows: Row[]; buyers: boolean; act: (ids: string[]) => Promise<BulkAnswer> }) {
  const n = (k: number) => `${k} ${k === 1 ? "order" : "orders"}`;
  return (
    <BulkAction rows={new Map(rows.map((r) => [r.id, { name: r.name, line: `${r.name}: picked up now` }]))} cap={PRESS_MAX}
      label={(k) => `Mark ${n(k)} picked up`} confirmLabel={(k) => `Mark ${n(k)} picked up`} busyLabel="Marking…" done="Marked"
      description={buyers ? "Families and buyers see them as picked up." : "Families see them as picked up."} act={act} />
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
