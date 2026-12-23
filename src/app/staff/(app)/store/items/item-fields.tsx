"use client";
import type { ReactNode } from "react";
import { ACTION_FAILED } from "@/app/components/action-error";
import { redrawn } from "@/app/components/redrawn-picture";
import { Button, Field, Notice, TextInput } from "@/app/components/ui";
import { formatMoney } from "@/lib/cents";
import type { SizeRow } from "./rows";

// The photo and the sizes of a store item, as every form of one draws them: Add an item, Change this item and Change
// store details (./item-form.tsx), and Create an item in QuickBooks (src/plugins/quickbooks/store/create-form.tsx).

type Done = { ok: true; message: string } | { ok: false; errors: string[] };
const failed = { ok: false as const, errors: [ACTION_FAILED] };

/** The longest side a photo is sent at, in pixels: sharp on a phone, a few hundred KB. */
const PHOTO_SIDE = 1600;
let made = 0;
export const blankSize = (price = ""): SizeRow => ({ key: `new-${++made}`, id: null, name: "", price, stock: "", stockWas: null, held: 0 });

/**
 * The item's photo. It goes up on its own (POST /staff/store/photos: an action's body is kept small), made smaller
 * first on the staff member's own device, which also leaves behind what the camera wrote into it; the server checks it
 * again and strips what is left. `photo` is its id, held for this staff member until the form is saved with it. `added`: what to say once it is up, where the form's button doesn't save the item.
 */
export function PhotoField({ id, photo, onPhoto, uploading, onUploading, say, added }: {
  id: string; photo: string | null; onPhoto: (photo: string | null) => void; uploading: boolean; onUploading: (now: boolean) => void; say: (d: Done) => void; added?: string;
}) {
  async function addPhoto(file: File | undefined) {
    if (!file) return;
    onUploading(true);
    try {
      // Anything the browser can't draw is sent as it is, for the server to accept or refuse.
      const body = (await redrawn(file, PHOTO_SIDE, file.type === "image/png" ? "png" : "jpeg")) ?? file;
      if (body.size > 5 * 1024 * 1024) { say({ ok: false, errors: ["That photo is over 5 MB. Make it smaller, then add it again."] }); return; }
      const res = await fetch("/staff/store/photos", { method: "POST", body, headers: { "content-type": "application/octet-stream" } });
      const r = (await res.json().catch(() => failed)) as { ok: true; message: string; photo: { id: string } } | { ok: false; errors: string[] };
      if (r.ok) { onPhoto(r.photo.id); say({ ok: true, message: added ?? r.message }); } else say(r);
    } catch {
      say(failed);
    } finally {
      onUploading(false);
    }
  }
  return (
    <>
      <Field id={`${id}-photo`} label="Photo (optional)" hint="A JPEG or PNG, or a photo from your phone.">
        {(aria) => <input type="file" accept="image/*" className="file-input" disabled={uploading} {...aria}
          onChange={async (e) => { const input = e.currentTarget; await addPhoto(input.files?.[0]); input.value = ""; }} />}
      </Field>
      {uploading && <Notice tone="info">Adding the photo…</Notice>}
      {photo && (
        <div className="store-edit-photo">
          {/* eslint-disable-next-line @next/next/no-img-element -- the portal's own route, which checks the session */}
          <img src={`/staff/store/photos/${photo}`} alt="The item's photo" />
          <Button variant="text" size="sm" onClick={() => onPhoto(null)}>Remove the photo</Button>
        </div>
      )}
    </>
  );
}

/** A value the books keep, shown as text where a field would be. */
function Fixed({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return <div className="field"><span className="field-label">{label}</span>{hint && <p className="field-hint">{hint}</p>}<span className="store-fixed num">{value}</span></div>;
}

/**
 * The item's sizes, each with its name, price and stock count. What the books keep is text, not a field: every name
 * (`fixedNames`), every price (`fixedPrices`, their label), and the count of a size they count (`countedIn`, their
 * name; null once the count is kept here). No `onRemove` or `onAdd`: the list can't be made shorter or longer now.
 */
export function SizesField({ id, legend = "Sizes", hint, sizes, onChange, onRemove, onAdd, fixedNames = false, fixedPrices = null, countedIn = null }: {
  id: string; legend?: string; hint: ReactNode; sizes: readonly SizeRow[]; onChange: (key: string, field: "name" | "price" | "stock", value: string) => void;
  onRemove?: (key: string) => void; onAdd?: () => void; fixedNames?: boolean; fixedPrices?: string | null; countedIn?: string | null;
}) {
  return (
    <fieldset className="store-edit-sizes">
      <legend>{legend}</legend>
      <p className="hint">{hint}</p>
      {sizes.map((s, i) => (
        <div key={s.key} className="store-edit-size">
          {fixedNames ? <Fixed label={`Size ${i + 1}`} value={s.name} />
            : <TextInput id={`${id}-${s.key}-name`} label={`Size ${i + 1}`} maxLength={100} value={s.name} onChange={(e) => onChange(s.key, "name", e.target.value)} />}
          {fixedPrices !== null ? <Fixed label={fixedPrices} value={`$${s.price}`} />
            : <TextInput id={`${id}-${s.key}-price`} label="Price" inputMode="decimal" maxLength={12} value={s.price} onChange={(e) => onChange(s.key, "price", e.target.value)}
              hint={s.nowCents === undefined ? undefined : `Now ${formatMoney(s.nowCents)}`} />}
          {s.atSource && countedIn !== null ? <Fixed label="Left to sell" value={String(Math.max(0, Number(s.stock) - s.held))} hint={`Counted in ${countedIn}`} />
            : <TextInput id={`${id}-${s.key}-stock`} label="In stock" inputMode="numeric" maxLength={6} value={s.stock} onChange={(e) => onChange(s.key, "stock", e.target.value)}
              hint={s.held > 0 ? `${s.held} in orders not paid yet` : undefined} />}
          {onRemove && (
            <Button variant="text" size="sm" className="store-edit-remove" onClick={() => onRemove(s.key)}>
              Remove<span className="visually-hidden"> {s.name || `size ${i + 1}`}</span>
            </Button>
          )}
        </div>
      ))}
      {onAdd && <p><Button variant="tonal" onClick={onAdd}>Add a size</Button></p>}
    </fieldset>
  );
}
