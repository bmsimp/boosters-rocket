import { deflateSync } from "node:zlib";

/**
 * A real PNG drawn byte by byte, for the store's photos in tests and the e2e seed: a navy T-shirt on a pale ground,
 * `width` by `height` (4 by 3 unless said). Optional `text` adds a tEXt chunk (what a camera or an editor writes, which
 * the portal must strip). No image library: the rows are deflated by node:zlib and each chunk carries its CRC-32.
 */
export function shirtPng(o: { width?: number; height?: number; text?: string } = {}): Uint8Array {
  const w = o.width ?? 480, h = o.height ?? 360;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  const ground = [232, 236, 244], shirt = [30, 42, 92], stripe = [240, 196, 64];
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    for (let x = 0; x < w; x++) {
      const u = x / w, v = y / h;
      const body = u > 0.33 && u < 0.67 && v > 0.22 && v < 0.88;
      const sleeves = v > 0.22 && v < 0.45 && ((u > 0.2 && u <= 0.33 && v - 0.22 < (u - 0.2) * 1.6 + 0.1) || (u >= 0.67 && u < 0.8 && v - 0.22 < (0.8 - u) * 1.6 + 0.1));
      const neck = (u - 0.5) ** 2 * 1.8 + (v - 0.22) ** 2 < 0.004;
      const band = body && v > 0.5 && v < 0.56;
      const c = band ? stripe : (body || sleeves) && !neck ? shirt : ground;
      raw.set(c, y * (w * 3 + 1) + 1 + x * 3);
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2; // 8 bits, RGB
  const chunks = [chunk("IHDR", ihdr), ...(o.text ? [chunk("tEXt", Buffer.from(`Comment\0${o.text}`, "latin1"))] : []), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))];
  return new Uint8Array(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), ...chunks]));
}

/**
 * A JPEG's structure as the portal reads it (not a picture a browser draws): its start, JFIF's APP0, an EXIF APP1 holding
 * `exif` (a camera's location, say), a comment, a quantization table, the start of the scan, a few bytes and its end.
 */
export function jpegWithExif(exif: string): Uint8Array {
  const seg = (marker: number, body: Buffer) => { const len = Buffer.alloc(2); len.writeUInt16BE(body.length + 2); return Buffer.concat([Buffer.from([0xff, marker]), len, body]); };
  return new Uint8Array(Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    seg(0xe0, Buffer.from("JFIF\0\x01\x01\0\0\x01\0\x01\0\0", "latin1")),
    seg(0xe1, Buffer.from(`Exif\0\0${exif}`, "latin1")),
    seg(0xfe, Buffer.from(`made by ${exif}`, "latin1")),
    seg(0xdb, Buffer.alloc(65, 1)),
    seg(0xda, Buffer.from([1, 1, 0, 0, 63, 0])),
    Buffer.from([0x12, 0x34, 0x56, 0xff, 0x00, 0x78]),
    Buffer.from([0xff, 0xd9]),
  ]));
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
function crc32(b: Buffer): number {
  let c = 0xffffffff;
  for (const x of b) c = CRC_TABLE[(c ^ x) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
