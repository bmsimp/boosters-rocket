"use client";
import { useId, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ACTION_FAILED, safely } from "@/app/components/action-error";
import { redrawn } from "@/app/components/redrawn-picture";
import { ActionOutcome, Button, Field, Notice, Select, TextArea, TextInput } from "@/app/components/ui";
import { formatMoney } from "@/lib/cents";
import { sizeRow, type ItemStart, type ProductStart, type Saved, type SizeRow } from "./rows";

// Add an item and Change this item, for the portal's own store (the store spec, slice C2), inside their Drawer on Store
// items: the name, the description, a photo, and the sizes with a price and a stock count each. The photo goes up on
// its own (POST /staff/store/photos: an action's body is kept small), made smaller first on the staff member's own
// device, which also leaves behind what the camera wrote into it; the server checks it again and strips what is left.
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

/** The longest side a photo is sent at, in pixels: sharp on a phone, a few hundred KB. */
const PHOTO_SIDE = 1600;
const photoHref = (id: string) => `/staff/store/photos/${id}`;
let made = 0;
const blankSize = (price = ""): SizeRow => ({ key: `new-${++made}`, id: null, name: "", price, stock: "", stockWas: null, held: 0 });

/** A value the books keep, shown as text where a field would be. */
function Fixed({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return <div className="field"><span className="field-label">{label}</span>{hint && <p className="field-hint">{hint}</p>}<span className="store-fixed num">{value}</span></div>;
}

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
  const change = (key: string, field: "name" | "price" | "stock") => (e: { target: { value: string } }) =>
    setSizes((all) => all.map((s) => (s.key === key ? { ...s, [field]: e.target.value } : s)));

  async function addPhoto(file: File | undefined) {
    if (!file) return;
    setUploading(true);
    try {
      // Anything the browser can't draw is sent as it is, for the server to accept or refuse.
      const body = (await redrawn(file, PHOTO_SIDE, file.type === "image/png" ? "png" : "jpeg")) ?? file;
      if (body.size > 5 * 1024 * 1024) { say({ ok: false, errors: ["That photo is over 5 MB. Make it smaller, then add it again."] }); return; }
      const res = await fetch("/staff/store/photos", { method: "POST", body, headers: { "content-type": "application/octet-stream" } });
      const r = (await res.json().catch(() => failed)) as { ok: true; message: string; photo: { id: string } } | { ok: false; errors: string[] };
      if (r.ok) { setPhoto(r.photo.id); say({ ok: true, message: r.message }); } else say(r);
    } catch {
      say(failed);
    } finally {
      setUploading(false);
    }
  }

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
      <Field id={`${id}-photo`} label="Photo (optional)" hint="A JPEG or PNG, or a photo from your phone.">
        {(aria) => <input type="file" accept="image/*" className="file-input" disabled={uploading} {...aria}
          onChange={async (e) => { const input = e.currentTarget; await addPhoto(input.files?.[0]); input.value = ""; }} />}
      </Field>
      {uploading && <Notice tone="info">Adding the photo…</Notice>}
      {photo && (
        <div className="store-edit-photo">
          {/* eslint-disable-next-line @next/next/no-img-element -- the portal's own route, which checks the session */}
          <img src={photoHref(photo)} alt="The item's photo" />
          <Button variant="text" size="sm" onClick={() => setPhoto(null)}>Remove the photo</Button>
        </div>
      )}
      <fieldset className="store-edit-sizes">
        <legend>Sizes</legend>
        <p className="hint">{[
          details && sizesAre === "group" && `Each size is its own item in ${details.booksName}, with its price there.`,
          booksOne && "Add sizes to sell it in more than one size.",
          canFollow && `Leave a price blank to use ${details.booksOf} price (${details.booksPrice}).`,
          lastPrice && `A blank price stays the same until ${details.booksName} has one.`,
          canCount && "Leave stock blank to not count it.",
        ].filter(Boolean).join(" ")}</p>
        {sizes.map((s, i) => (
          <div key={s.key} className="store-edit-size">
            {booksOne ? <Fixed label={`Size ${i + 1}`} value={s.name} />
              : <TextInput id={`${id}-${s.key}-name`} label={`Size ${i + 1}`} maxLength={100} value={s.name} onChange={change(s.key, "name")} />}
            {details && (sizesAre === "group" || booksOne) ? <Fixed label={`${details.booksOf} price`} value={`$${s.price}`} />
              : <TextInput id={`${id}-${s.key}-price`} label="Price" inputMode="decimal" maxLength={12} value={s.price} onChange={change(s.key, "price")}
                hint={s.nowCents === undefined ? undefined : `Now ${formatMoney(s.nowCents)}`} />}
            {s.atSource && !startsHere ? <Fixed label="Left to sell" value={String(Math.max(0, Number(s.stock) - s.held))} hint={`Counted in ${details?.booksName ?? "the books"}`} />
              : <TextInput id={`${id}-${s.key}-stock`} label="In stock" inputMode="numeric" maxLength={6} value={s.stock} onChange={change(s.key, "stock")}
              hint={s.held > 0 ? `${s.held} in orders not paid yet` : undefined} />}
            {sizes.length > 1 && sizesAre !== "group" && (
              <Button variant="text" size="sm" className="store-edit-remove" onClick={() => removeSize(s.key)}>
                Remove<span className="visually-hidden"> {s.name || `size ${i + 1}`}</span>
              </Button>
            )}
          </div>
        ))}
        {sizes.length < 30 && sizesAre !== "group" && <p><Button variant="tonal" onClick={() => setSizes((all) => [...all, blankSize(all[0]?.price ?? "")])}>Add a size</Button></p>}
      </fieldset>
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
