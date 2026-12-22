// An item's photo for the portal's own store (docs/superpowers/specs/2026-11-29-store-plugin-design.md, slice C2): what
// it is, read from its bytes alone, and the copy the portal keeps, with what a camera writes into a photo taken out
// (where it was taken, when, on what phone, and any thumbnail of the original). A staff member's phone photo of a
// T-shirt on their kitchen table must not tell every family where that kitchen is. Pure: no database, no family.
import { strippedPicture } from "@/lib/pictures/picture";
import { STORE_PHOTO_MAX_BYTES, type StorePhotoType } from "./rules";

export type PhotoCheck = { ok: true; type: StorePhotoType; bytes: Uint8Array } | { ok: false; error: string };

/** Said of anything that isn't a JPEG or PNG the portal can read through. */
export const NOT_A_PHOTO = "That isn't a JPEG or PNG photo, so it can't be added. Take a photo, or save the picture as a JPEG or PNG.";

/**
 * Whether an upload may be kept as an item's photo, and the bytes to keep: at most STORE_PHOTO_MAX_BYTES, a JPEG or a
 * PNG by its bytes that reads through to its end, with its camera data taken out. `turn`: keep which way up a JPEG is,
 * for a photo copied from a store service (an upload was already redrawn upright by the form).
 */
export function checkPhoto(bytes: Uint8Array, o: { turn?: boolean } = {}): PhotoCheck {
  if (bytes.byteLength === 0) return { ok: false, error: "That photo is empty." };
  if (bytes.byteLength > STORE_PHOTO_MAX_BYTES) return { ok: false, error: "That photo is over 5 MB. Make it smaller, then add it again." };
  const kept = strippedPicture(bytes, o);
  return kept ? { ok: true, ...kept } : { ok: false, error: NOT_A_PHOTO };
}
