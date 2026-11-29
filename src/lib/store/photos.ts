// An item's photo for the portal's own store (docs/superpowers/specs/2026-11-29-store-plugin-design.md, slice C2): what
// it is, read from its bytes alone, and the copy the portal keeps, with what a camera writes into a photo taken out
// (where it was taken, when, on what phone, and any thumbnail of the original). A staff member's phone photo of a
// T-shirt on their kitchen table must not tell every family where that kitchen is. Pure: no database, no family.
import { STORE_PHOTO_MAX_BYTES, type StorePhotoType } from "./rules";

const starts = (b: Uint8Array, sig: readonly number[]) => b.length >= sig.length && sig.every((x, i) => b[i] === x);
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;

/** JPEG or PNG by their opening bytes, or null for anything else (an SVG, a page, a program, a GIF, a HEIC). */
export function photoTypeOf(b: Uint8Array): StorePhotoType | null {
  if (starts(b, [0xff, 0xd8, 0xff])) return "jpeg";
  if (starts(b, PNG_SIGNATURE)) return "png";
  return null;
}

export type PhotoCheck = { ok: true; type: StorePhotoType; bytes: Uint8Array } | { ok: false; error: string };

/** Said of anything that isn't a JPEG or PNG the portal can read through. */
export const NOT_A_PHOTO = "That isn't a JPEG or PNG photo, so it can't be added. Take a photo, or save the picture as a JPEG or PNG.";

/**
 * Whether an upload may be kept as an item's photo, and the bytes to keep: at most STORE_PHOTO_MAX_BYTES, a JPEG or a
 * PNG by its bytes that reads through to its end, with its camera data taken out.
 */
export function checkPhoto(bytes: Uint8Array): PhotoCheck {
  if (bytes.byteLength === 0) return { ok: false, error: "That photo is empty." };
  if (bytes.byteLength > STORE_PHOTO_MAX_BYTES) return { ok: false, error: "That photo is over 5 MB. Make it smaller, then add it again." };
  const type = photoTypeOf(bytes);
  const kept = type === "jpeg" ? strippedJpeg(bytes) : type === "png" ? strippedPng(bytes) : null;
  if (!type || !kept) return { ok: false, error: NOT_A_PHOTO };
  return { ok: true, type, bytes: kept };
}

/**
 * A JPEG with only what drawing it needs: the segments before the picture data are read one by one, and an
 * application segment is kept only when it is JFIF's (APP0), a color profile (APP2) or Adobe's color flag (APP14);
 * EXIF and XMP (APP1), IPTC (APP13), every other APPn and comments are dropped. From the start of the scan on, the
 * bytes are kept as they are. Null when the segments can't be read.
 */
function strippedJpeg(b: Uint8Array): Uint8Array | null {
  const out: Uint8Array[] = [b.subarray(0, 2)];
  let at = 2;
  while (at + 4 <= b.length) {
    if (b[at] !== 0xff) return null;
    const marker = b[at + 1]!;
    if (marker === 0xff) { at++; continue; } // a fill byte
    if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) return null; // no picture data before these
    const len = (b[at + 2]! << 8) | b[at + 3]!;
    if (len < 2 || at + 2 + len > b.length) return null;
    const segment = b.subarray(at, at + 2 + len);
    if (marker === 0xda) { out.push(b.subarray(at)); return endsJpeg(b) ? join(out) : null; } // start of scan: the rest is the picture
    const app = marker >= 0xe0 && marker <= 0xef;
    const keep = !(app || marker === 0xfe) || marker === 0xe0 || marker === 0xe2 || marker === 0xee;
    if (keep) out.push(segment);
    at += 2 + len;
  }
  return null;
}

/** A JPEG ends with its end marker, perhaps followed by padding: anything a phone appends after it is not drawn. */
const endsJpeg = (b: Uint8Array) => {
  for (let i = b.length - 2; i >= Math.max(2, b.length - 4096); i--) if (b[i] === 0xff && b[i + 1] === 0xd9) return true;
  return false;
};

/** The PNG chunks that say where, when or by whom, dropped: text of any kind, EXIF, and the time it was made. */
const PNG_DROPPED = new Set(["tEXt", "zTXt", "iTXt", "eXIf", "tIME"]);

/** A PNG read chunk by chunk to its end, without its text, EXIF and time chunks. Null when its chunks can't be read. */
function strippedPng(b: Uint8Array): Uint8Array | null {
  const out: Uint8Array[] = [b.subarray(0, 8)];
  let at = 8, first = true;
  while (at + 12 <= b.length) {
    const len = ((b[at]! << 24) | (b[at + 1]! << 16) | (b[at + 2]! << 8) | b[at + 3]!) >>> 0;
    if (len > b.length - at - 12) return null;
    const type = String.fromCharCode(b[at + 4]!, b[at + 5]!, b[at + 6]!, b[at + 7]!);
    if (!/^[A-Za-z]{4}$/.test(type) || (first && type !== "IHDR")) return null;
    first = false;
    const chunk = b.subarray(at, at + 12 + len);
    if (!PNG_DROPPED.has(type)) out.push(chunk);
    at += 12 + len;
    if (type === "IEND") return join(out);
  }
  return null;
}

function join(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.byteLength; }
  return out;
}
