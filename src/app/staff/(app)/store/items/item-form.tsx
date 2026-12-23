"use client";
import { useId, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ACTION_FAILED, safely } from "@/app/components/action-error";
import { ActionOutcome, Button, Select, TextArea, TextInput } from "@/app/components/ui";
import { MAX_SIZES } from "@/lib/store/limits";
import { blankSize, PhotoField, SizesField } from "./item-fields";
import { sizeRow, type ItemStart, type ProductStart, type Saved, type SizeRow } from "./rows";

// Add an item and Change this item, for the portal's own store (the store spec, slice C2), inside their Drawer on Store
// items: the name, the description, a photo, and the sizes with a price and a stock count each (./item-fields.tsx).
// The form is given only what it shows; the server checks every field again.
//
// Change store details (the store spec, section 9.3) is the same form for an item from the club's books (`details`):
// no name (it is the books'), the store's own description, the photo, and the sizes: the books' one size, sizes kept here, or a
// group's sizes, whose prices are the books' and whose list changes only by grouping again. A size kept here with its
// price left blank follows the books' price: its field is blank, with what it costs now above it. A size the books count
// shows its count, which can't be typed here.

type Done = { ok: true; message: string } | { ok: false; errors: string[] };
const failed = { ok: false as const, errors: [ACTION_FAILED] };

type Save = (input: { name: string; description: string; photo: string | null; sizes: { id: string | null; name: string; price: string; stock: string; stockWas: string | null }[]; product?: string | null }) => Promise<Saved>;

/** `fresh`: Add an item, whose fields empty once it is added, ready for the next. */
export function ItemForm({ start, details, product, label, busyLabel, fresh = false, save }: {
  start: ItemStart; details?: { sizesAre: "source" | "here" | "group"; booksName: string; booksOf: string; /** The books' price a blank one follows, as text; null when they have none. */ booksPrice: string | null }; product?: ProductStart; label: string; busyLabel: string; fresh?: boolean; save: Save;
}) {
  const id = useId();
  const router = useRouter();
  const [name, setName] = useState(start.name);
  const [description, setDescription] = useState(start.description);
  const [photo, setPhoto] = useState<string | null>(start.photoId);
  const [sizes, setSizes] = useState<SizeRow[]>(start.sizes.length ? start.sizes : [{ ...blankSize(), key: "new-0", name: "One size" }]);
  const [productValue, setProductValue] = useState<string>(product?.value ?? "");
  const [uploading, setUploading] = useState(false);
  // The books' one size becomes sizes kept here at the save that adds one, before the page is drawn again.
  const [keptHere, setKeptHere] = useState(false);
  const sizesAre = keptHere && details?.sizesAre === "source" ? "here" : details?.sizesAre;
  const [outcome, setOutcome] = useState<Done | null>(null);
  const [pending, startSaving] = useTransition();
  const answer = useRef<HTMLDivElement>(null);
  // The books' one size, as it is: its name and price are the books'. A second size keeps them all here from the save on.
  const booksOne = sizesAre === "source" && sizes.length === 1 && sizes[0]!.id !== null;
  const startsHere = sizesAre === "source" && !booksOne;
  const canFollow = details !== undefined && details.booksPrice !== null && (sizesAre === "here" || startsHere);
  // A size follows the books' price, but they have none now: it keeps its last one.
  const lastPrice = details !== undefined && details.booksPrice === null && sizes.some((s) => s.nowCents !== undefined);
  const canCount = sizes.some((s) => !s.atSource || startsHere);
  // Back to the books' one size: it is as the books have it again, whatever was typed meanwhile.
  const removeSize = (key: string) => setSizes((all) => {
    const left = all.filter((x) => x.key !== key);
    const only = left.length === 1 ? start.sizes.find((x) => x.id !== null && x.id === left[0]!.id) : undefined;
    return sizesAre === "source" && only ? [only] : left;
  });
  const say = (d: Done) => { setOutcome(d); requestAnimationFrame(() => answer.current?.focus()); };
  const change = (key: string, field: "name" | "price" | "stock", value: string) => setSizes((all) => all.map((s) => (s.key === key ? { ...s, [field]: value } : s)));

  function submit() {
    if (pending || uploading) return;
    startSaving(async () => {
      const r = await safely(() => save({ name, description, photo, sizes: sizes.map((s) => ({ id: s.id, name: s.name, price: s.price, stock: s.stock, stockWas: s.stockWas })),
        ...(product ? { product: productValue === "" ? null : productValue } : {}) }), failed);
      say(r.ok ? { ok: true, message: r.message } : r);
      if (!r.ok) return;
      if (startsHere) setKeptHere(true);
      if (fresh) { setName(""); setDescription(""); setPhoto(null); setSizes([{ ...blankSize(), name: "One size" }]); setProductValue(""); }
      else setSizes(r.sizes.map((x) => ({ ...sizeRow(x), atSource: !startsHere && (sizes.find((s) => s.id === x.id)?.atSource ?? false) })));
      router.refresh();
    });
  }

  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); submit(); }}>
      {!details && <TextInput id={`${id}-name`} label="Name" required maxLength={200} value={name} onChange={(e) => setName(e.target.value)} />}
      <TextArea id={`${id}-desc`} label="Description (optional)" hint={details ? `Leave it blank to show families ${details.booksOf} description.` : undefined} rows={3} maxLength={4000} value={description} onChange={(e) => setDescription(e.target.value)} />
      <PhotoField id={id} photo={photo} onPhoto={setPhoto} uploading={uploading} onUploading={setUploading} say={say} />
      <SizesField id={id} sizes={sizes} onChange={change} fixedNames={booksOne} fixedPrices={details && (sizesAre === "group" || booksOne) ? `${details.booksOf} price` : null}
        countedIn={startsHere ? null : details?.booksName ?? "the books"}
        onRemove={sizes.length > 1 && sizesAre !== "group" ? removeSize : undefined}
        onAdd={sizes.length < MAX_SIZES && sizesAre !== "group" ? () => setSizes((all) => [...all, blankSize(all[0]?.price ?? "")]) : undefined}
        hint={[
          details && sizesAre === "group" && `Each size is its own item in ${details.booksName}, with its price there.`,
          booksOne && "Add sizes to sell it in more than one size.",
          canFollow && `Leave a price blank to use ${details.booksOf} price (${details.booksPrice}).`,
          lastPrice && `A blank price stays the same until ${details.booksName} has one.`,
          canCount && "Leave stock blank to not count it.",
        ].filter(Boolean).join(" ")} />
      {product && (
        <Select id={`${id}-product`} label={product.label} hint={product.hint} value={productValue} onChange={(e) => setProductValue(e.target.value)}>
          <option value="">None: paid at the booster table</option>
          {product.choices.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
        </Select>
      )}
      {startsHere && <p className="hint">Once saved, stock and filled-in prices for these sizes are kept here and no longer follow {details!.booksName}.</p>}
      {outcome && <ActionOutcome state={outcome} ref={answer} />}
      <p><Button type="submit" size="lg" busy={pending || uploading}>{pending ? busyLabel : label}</Button></p>
    </form>
  );
}
