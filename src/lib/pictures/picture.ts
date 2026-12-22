// A JPEG or PNG someone uploads (a store item's photo, the club's logo): what it is, read from its bytes alone, the copy
// the portal keeps, with what a camera writes into a photo taken out (where it was taken, when, on what phone, and any
// thumbnail of the original), and its size from its header. Pure: no database, no family, and nothing here draws it.

export const PICTURE_TYPES = ["jpeg", "png"] as const;
export type PictureType = (typeof PICTURE_TYPES)[number];
export const PICTURE_MIME: Readonly<Record<PictureType, string>> = { jpeg: "image/jpeg", png: "image/png" };

const starts = (b: Uint8Array, sig: readonly number[]) => b.length >= sig.length && sig.every((x, i) => b[i] === x);
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;

/** JPEG or PNG by their opening bytes, or null for anything else (an SVG, a page, a program, a GIF, a HEIC). */
export function pictureTypeOf(b: Uint8Array): PictureType | null {
  if (starts(b, [0xff, 0xd8, 0xff])) return "jpeg";
  if (starts(b, PNG_SIGNATURE)) return "png";
  return null;
}

/**
 * The picture to keep, with its camera data taken out: null unless it is a JPEG or a PNG by its bytes that reads through
 * to its end. `turn`: a JPEG keeps which way up it is, for a picture nothing has redrawn upright first: phones store a
 * tall photo lying on its side and say so in its EXIF. That one number, 2 to 8, is written anew; nothing else of the EXIF is kept.
 */
export function strippedPicture(bytes: Uint8Array, o: { turn?: boolean } = {}): { type: PictureType; bytes: Uint8Array } | null {
  const type = pictureTypeOf(bytes);
  const kept = type === "jpeg" ? strippedJpeg(bytes, o.turn === true) : type === "png" ? strippedPng(bytes) : null;
  return type && kept ? { type, bytes: kept } : null;
}

/** The width and height its header states, before anything draws it: a PNG's IHDR, a JPEG's frame header. Null when it states none. */
export function pictureSize(type: PictureType, b: Uint8Array): { width: number; height: number } | null {
  const u16 = (at: number) => (b[at]! << 8) | b[at + 1]!;
  if (type === "png") {
    if (b.length < 24) return null;
    const u32 = (at: number) => ((u16(at) << 16) | u16(at + 2)) >>> 0;
    return sized(u32(16), u32(20));
  }
  let at = 2;
  while (at + 4 <= b.length && b[at] === 0xff) {
    const marker = b[at + 1]!;
    if (marker === 0xff) { at++; continue; } // a fill byte
    if (marker === 0xda || marker === 0xd9) return null; // the picture's own data, with no frame header before it
    // A frame header (SOF0 to SOF15) but not the tables and reserved marker that share its range (DHT, JPG, DAC).
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return at + 9 <= b.length ? sized(u16(at + 7), u16(at + 5)) : null;
    at += 2 + u16(at + 2);
  }
  return null;
}
const sized = (width: number, height: number) => (width > 0 && height > 0 ? { width, height } : null);

/**
 * A JPEG with only what drawing it needs, read marker by marker to its end: an application segment is kept only when it
 * is JFIF's (APP0), an ICC color profile (APP2 named `ICC_PROFILE`) or Adobe's color flag (APP14); EXIF and XMP
 * (APP1), IPTC (APP13), a phone's index of further pictures (MPF, in APP2), every other APPn and comments are dropped,
 * between the scans of a progressive JPEG too. A scan's own data is kept as it is, and nothing after the end marker
 * (the depth maps, gain maps and videos phones append, each with a camera record of its own). Null when the markers
 * can't be read or the picture never ends.
 */
function strippedJpeg(b: Uint8Array, keepTurn: boolean): Uint8Array | null {
  const out: Uint8Array[] = [b.subarray(0, 2)];
  let at = 2, scanned = false, turned = false;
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
    else if (keepTurn && !turned && !scanned && marker === 0xe1) {
      const turn = turnOf(segment);
      if (turn !== null) { out.push(turnSegment(turn)); turned = true; }
    }
    if (marker === 0xda) scanned = true;
    at += 2 + len;
  }
  return null;
}

const EXIF = [0x45, 0x78, 0x69, 0x66, 0, 0] as const; // "Exif", then two zeros
/** Which way up an EXIF segment says the picture is, 2 to 8 (its first directory's Orientation tag, 0x0112); null when it says upright, or nothing that can be read. */
function turnOf(segment: Uint8Array): number | null {
  if (!EXIF.every((x, i) => segment[4 + i] === x)) return null;
  const tiff = segment.subarray(10);
  if (tiff.length < 14) return null;
  const little = tiff[0] === 0x49 && tiff[1] === 0x49;
  if (!little && !(tiff[0] === 0x4d && tiff[1] === 0x4d)) return null;
  const v = new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength);
  const dir = v.getUint32(4, little);
  if (v.getUint16(2, little) !== 42 || dir + 2 > tiff.length) return null;
  const entries = v.getUint16(dir, little);
  for (let i = 0, at = dir + 2; i < entries && at + 12 <= tiff.length; i++, at += 12) {
    if (v.getUint16(at, little) !== 0x0112) continue;
    const turn = v.getUint16(at + 8, little);
    return v.getUint16(at + 2, little) === 3 && turn >= 2 && turn <= 8 ? turn : null;
  }
  return null;
}
/** An EXIF segment that says which way up the picture is, and nothing else. */
const turnSegment = (turn: number): Uint8Array =>
  new Uint8Array([0xff, 0xe1, 0, 34, ...EXIF, 0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, turn, 0, 0, 0, 0, 0, 0]);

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
    if (!/^[A-Za-z]{4}$/.test(type) || (first && (type !== "IHDR" || len !== 13))) return null;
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
