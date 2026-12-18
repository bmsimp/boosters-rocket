import { crc32, deflateSync } from "node:zlib";

// Pictures for the club's logo in tests, drawn byte by byte: no image library.

/** A see-through PNG, `width` by `height`, its middle (from a quarter to three quarters of each side) and its four corners in `ink`. */
export function logoPng(width: number, height: number, ink: readonly [number, number, number] = [200, 30, 30]): Uint8Array {
  const row = width * 4 + 1, raw = Buffer.alloc(row * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const middle = x >= width / 4 && x < (width * 3) / 4 && y >= height / 4 && y < (height * 3) / 4;
    const corner = (x < width / 8 || x >= (width * 7) / 8) && (y < height / 8 || y >= (height * 7) / 8);
    if (middle || corner) raw.set([...ink, 255], y * row + 1 + x * 4);
  }
  return pngOf(width, height, raw);
}

/** A PNG whose header says it is this size, whatever it holds. */
export const pngSaying = (width: number, height: number) => pngOf(width, height, Buffer.alloc(5));

function pngOf(width: number, height: number, raw: Buffer): Uint8Array {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 6, 0, 0, 0], 8); // 8 bits a channel, RGBA
  return new Uint8Array(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", header), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]));
}

function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]), out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body) >>> 0, body.length + 4);
  return out;
}

/** A real JPEG, 24 by 12: its left half navy, its right half red. */
const JPEG = "/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/2wBDAQMEBAUEBQkFBQkUDQsNFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBT/wAARCAAMABgDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD80q9Y+A//ADHP+2H/ALUryevWPgP/AMxz/th/7Ur9t48/5J3E/wDbn/pyJ9LwF/yUeF/7f/8ATcj1iiiiv5FP6+P/2Q==";

/** That JPEG as a phone writes it: an EXIF record holding `exif` (where it was taken, say) and a comment, right after its start. */
export function jpegFromPhone(exif: string): Uint8Array {
  const b = Buffer.from(JPEG, "base64");
  const seg = (marker: number, text: string) => { const body = Buffer.from(text, "latin1"), head = Buffer.from([0xff, marker, 0, 0]); head.writeUInt16BE(body.length + 2, 2); return Buffer.concat([head, body]); };
  return new Uint8Array(Buffer.concat([b.subarray(0, 2), seg(0xe1, `Exif\0\0${exif}`), seg(0xfe, exif), b.subarray(2)]));
}
