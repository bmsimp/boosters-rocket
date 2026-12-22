import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { pictureSize, pictureTypeOf, strippedPicture } from "@/lib/pictures/picture";
import { ICONS } from "@/lib/pwa/icon-sizes";
import { iconArt, iconVersion } from "@/lib/pwa/icons";
import { logoBox } from "@/lib/pwa/logo-box";
import { plainIconPng } from "@/lib/pwa/plain-icon";
import { isOneColor, pngPixels } from "@/lib/pwa/png-pixels";
import { LOGO_GROUND } from "@/lib/theme/palette";
import type { ClubLogo } from "@/lib/pictures/club-logo-rules";
import { jpegFromPhone, logoPng, pngSaying } from "../helpers/pictures";

const text = (s: string) => new Uint8Array(Buffer.from(s, "latin1"));

describe("what an uploaded picture is, from its bytes", () => {
  it("is a JPEG or a PNG, and nothing else", () => {
    expect(pictureTypeOf(logoPng(8, 8))).toBe("png");
    expect(pictureTypeOf(jpegFromPhone("x"))).toBe("jpeg");
    for (const other of ["<svg xmlns='http://www.w3.org/2000/svg'/>", "GIF89a....", "RIFF....WEBPVP8 ", "%PDF-1.7", ""]) expect(pictureTypeOf(text(other)), other).toBeNull();
  });

  it("has the size its header states, read without drawing it", () => {
    expect(pictureSize("png", logoPng(30, 7))).toEqual({ width: 30, height: 7 });
    expect(pictureSize("png", pngSaying(60_000, 50_000))).toEqual({ width: 60_000, height: 50_000 });
    expect(pictureSize("jpeg", jpegFromPhone("a".repeat(900)))).toEqual({ width: 24, height: 12 });
    expect(pictureSize("png", pngSaying(0, 5))).toBeNull();
    expect(pictureSize("png", logoPng(8, 8).subarray(0, 20))).toBeNull();
    expect(pictureSize("jpeg", new Uint8Array([0xff, 0xd8, 0xff, 0xda, 0, 2, 1, 2, 3, 0xff, 0xd9]))).toBeNull(); // its data with no frame header
    expect(pictureSize("jpeg", new Uint8Array([0xff, 0xd8, 0xff]))).toBeNull();
  });

  it("is kept without what a camera wrote, the picture itself as it was", () => {
    const sent = jpegFromPhone("GPS 41.8781 N 87.6298 W");
    const kept = strippedPicture(sent)!;
    expect(Buffer.from(sent).includes("GPS 41")).toBe(true);
    expect(Buffer.from(kept.bytes).includes("GPS")).toBe(false);
    expect(Buffer.from(kept.bytes).equals(Buffer.from(strippedPicture(jpegFromPhone("another place"))!.bytes))).toBe(true);
  });
});

describe("where the logo sits on an icon", () => {
  const shapes = [[100, 100], [1024, 40], [40, 1024], [1, 2048], [3, 2], [2048, 2048]] as const;
  it.each(Object.entries(ICONS))("%s: the whole logo, in its own shape, inside what is never cropped", (_name, icon) => {
    for (const [width, height] of shapes) {
      const box = logoBox({ width, height }, icon);
      expect(box.width / box.height).toBeCloseTo(width / height, 6);
      // Corners included: half the diagonal is within the safe circle's radius, 40% of the icon.
      if (icon.cropped) expect(Math.hypot(box.width, box.height) / 2, `${width}x${height}`).toBeLessThanOrEqual(0.4);
      else expect(Math.max(box.width, box.height)).toBeCloseTo(icon.mark, 6);
    }
  });
  it("only the favicon is never cropped", () => {
    expect(Object.entries(ICONS).filter(([, i]) => !i.cropped).map(([n]) => n)).toEqual(["favicon.png"]);
  });
});

describe("the icon's version with a logo", () => {
  const logo: ClubLogo = { version: "0123456789abcdef", type: "png", width: 30, height: 10, behind: "white" };
  const club = { shortName: "BR", color: "#5b2a86" };
  it("takes in the logo and what is behind it, and is today's with none", () => {
    expect(iconVersion({ ...club, logo: null })).toBe(iconVersion(club));
    const versions = [iconVersion(club), iconVersion({ ...club, logo }), iconVersion({ ...club, logo: { ...logo, behind: "color" } }), iconVersion({ ...club, logo: { ...logo, version: "fedcba9876543210" } })];
    expect(new Set(versions).size).toBe(4);
  });
  it("draws on white or on the club's exact color, as chosen", () => {
    expect(iconArt({ ...club, logo })).toEqual({ kind: "logo", logo: logo.version, width: 30, height: 10, background: "#ffffff" });
    expect(iconArt({ ...club, logo: { ...logo, behind: "color" } })).toMatchObject({ background: "#5b2a86" });
  });
  it("the stylesheet's white behind the tile is the icons' white", () => {
    expect(readFileSync("src/app/booster.css", "utf8")).toContain(`--logo-ground: ${LOGO_GROUND};`);
  });
});

describe("reading a drawn icon back", () => {
  it("tells a ground with nothing on it from one with something", () => {
    expect(isOneColor(plainIconPng(48, "#ffffff", "#ffffff", 0.6))).toBe(true);
    expect(isOneColor(plainIconPng(48, "#ffffff", "#000000", 0.6))).toBe(false);
    const { width, height, channels, pixels } = pngPixels(plainIconPng(48, "#5b2a86", "#ffffff", 0.6));
    expect([width, height, channels, pixels.subarray(0, 3).toString("hex")]).toEqual([48, 48, 3, "5b2a86"]);
  });
});

describe("a PNG's header", () => {
  it("is refused unless its first chunk is an IHDR of exactly 13 bytes, so its size is read from the right place", async () => {
    const { logoPng } = await import("../helpers/pictures");
    const good = Buffer.from(logoPng(8, 4));
    expect(strippedPicture(good)).not.toBeNull();
    const longer = Buffer.from(good);
    longer.writeUInt32BE(14, 8); // the IHDR's length, stated one byte long
    expect(strippedPicture(longer)).toBeNull();
  });
});

describe("the signing frame taking the focus", () => {
  it("is scrolled all into view, clear of the tab bar, right after it takes the focus", () => {
    const source = readFileSync("src/app/(parent)/forms/[id]/focus-next.ts", "utf8");
    expect(source).toMatch(/el\.current\?\.focus\(\);[^]{0,200}?el\.current\?\.scrollIntoView\(\{ block: [^}]*"IFRAME" \? "start" : "nearest" \}\);/);
    expect(readFileSync("src/app/(parent)/forms/[id]/signing.tsx", "utf8")).toContain('useFocusWhenNext("words", frame);');
  });
});
