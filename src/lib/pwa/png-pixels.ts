import { inflateSync } from "node:zlib";

/**
 * True when every pixel of a PNG the icon renderer made is the same color: nothing was drawn on its ground. Reads only
 * what that renderer writes (8 bits a channel, RGB or RGBA, no interlace) and throws for anything else.
 */
export function isOneColor(png: Buffer): boolean {
  const { pixels, channels } = pngPixels(png);
  for (let i = channels; i < pixels.length; i++) if (pixels[i] !== pixels[i % channels]) return false;
  return true;
}

/** The pixels of such a PNG, row after row with no filter bytes, `channels` bytes each. */
export function pngPixels(png: Buffer): { width: number; height: number; channels: number; pixels: Buffer } {
  const width = png.readUInt32BE(16), height = png.readUInt32BE(20), [depth, color, , , interlace] = png.subarray(24, 29);
  const channels = color === 6 ? 4 : color === 2 ? 3 : 0;
  if (depth !== 8 || !channels || interlace) throw new Error("not a PNG the icon renderer makes");
  const data: Buffer[] = [];
  for (let at = 8; at + 12 <= png.length;) {
    const len = png.readUInt32BE(at);
    if (png.toString("latin1", at + 4, at + 8) === "IDAT") data.push(png.subarray(at + 8, at + 8 + len));
    at += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(data)), row = width * channels, pixels = Buffer.alloc(row * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (row + 1)]!;
    for (let x = 0; x < row; x++) {
      const left = x < channels ? 0 : pixels[y * row + x - channels]!, up = y === 0 ? 0 : pixels[(y - 1) * row + x]!;
      const corner = x < channels || y === 0 ? 0 : pixels[(y - 1) * row + x - channels]!;
      const guess = filter === 0 ? 0 : filter === 1 ? left : filter === 2 ? up : filter === 3 ? (left + up) >> 1 : paeth(left, up, corner);
      pixels[y * row + x] = raw[y * (row + 1) + 1 + x]! + guess;
    }
  }
  return { width, height, channels, pixels };
}

function paeth(a: number, b: number, c: number): number {
  const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}
