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
 * A JPEG with only what drawing it needs, read marker by marker to its end: an application segment is kept only when it
 * is JFIF's (APP0), an ICC color profile (APP2 named `ICC_PROFILE`) or Adobe's color flag (APP14); EXIF and XMP
 * (APP1), IPTC (APP13), a phone's index of further pictures (MPF, in APP2), every other APPn and comments are dropped,
 * between the scans of a progressive JPEG too. A scan's own data is kept as it is, and nothing after the end marker
 * (the depth maps, gain maps and videos phones append, each with a camera record of its own). Null when the markers
 * can't be read or the picture never ends.
 */
function strippedJpeg(b: Uint8Array): Uint8Array | null {
  const out: Uint8Array[] = [b.subarray(0, 2)];
  let at = 2, scanned = false;
  while (at + 2 <= b.length) {
    if (b[at] !== 0xff) {
      if (!scanned) return null;
      // A scan's data: up to the next marker that isn't a stuffed 0xFF00 or a restart marker.
      let end = at;
      while (end + 1 < b.length && !(b[end] === 0xff && b[end + 1] !== 0x00 && !(b[end + 1]! >= 0xd0 && b[end + 1]! <= 0xd7))) end++;
      if (end + 1 >= b.length) return null;
      out.push(b.subarray(at, end));
      at = end;
      continue;
    }
    const marker = b[at + 1]!;
    if (marker === 0xff) { at++; continue; } // a fill byte
    if (marker === 0xd9) { if (!scanned) return null; out.push(b.subarray(at, at + 2)); return join(out); } // the end: nothing after it is kept
    if (marker >= 0xd0 && marker <= 0xd7) { if (!scanned) return null; out.push(b.subarray(at, at + 2)); at += 2; continue; }
    if (marker === 0xd8 || marker === 0x01 || marker === 0x00) return null;
    if (at + 4 > b.length) return null;
    const len = (b[at + 2]! << 8) | b[at + 3]!;
    if (len < 2 || at + 2 + len > b.length) return null;
    const segment = b.subarray(at, at + 2 + len);
    if (keptSegment(marker, segment)) out.push(segment);
    if (marker === 0xda) scanned = true;
    at += 2 + len;
  }
  return null;
}

const ICC = "ICC_PROFILE\u0000";
/** Whether a JPEG segment is kept: everything that draws the picture, and of the application segments only APP0, an ICC profile and APP14. */
function keptSegment(marker: number, segment: Uint8Array): boolean {
  if (marker === 0xfe) return false; // a comment
  if (marker < 0xe0 || marker > 0xef) return true;
  if (marker === 0xe0 || marker === 0xee) return true;
  return marker === 0xe2 && segment.length >= 4 + ICC.length && [...ICC].every((c, i) => segment[4 + i] === c.charCodeAt(0));
}

/**
 * The PNG chunks kept: those that draw the picture and its colors, and those of an animated PNG. Anything else, text
 * of any kind, EXIF, the time it was made, a content credential naming who made it, a program's own chunk, is dropped.
 */
const PNG_KEPT = new Set(["IHDR", "PLTE", "IDAT", "IEND", "tRNS", "cHRM", "gAMA", "iCCP", "sRGB", "sBIT", "pHYs", "acTL", "fcTL", "fdAT"]);

/** A PNG read chunk by chunk to its end, keeping only the chunks of PNG_KEPT. Null when its chunks can't be read. */
function strippedPng(b: Uint8Array): Uint8Array | null {
  const out: Uint8Array[] = [b.subarray(0, 8)];
  let at = 8, first = true;
  while (at + 12 <= b.length) {
    const len = ((b[at]! << 24) | (b[at + 1]! << 16) | (b[at + 2]! << 8) | b[at + 3]!) >>> 0;
    if (len > b.length - at - 12) return null;
    const type = String.fromCharCode(b[at + 4]!, b[at + 5]!, b[at + 6]!, b[at + 7]!);
    if (!/^[A-Za-z]{4}$/.test(type) || (first && type !== "IHDR")) return null;
    first = false;
    if (PNG_KEPT.has(type)) out.push(b.subarray(at, at + 12 + len));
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
