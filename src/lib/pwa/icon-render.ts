import { createElement, type CSSProperties, type ReactNode } from "react";
import { ImageResponse } from "next/og";
import { PICTURE_MIME } from "@/lib/pictures/picture";
import { logoPicture } from "@/lib/settings/club-logo";
import { ICONS, iconArt, letterArt, type IconArt, type IconClub, type IconName } from "./icons";
import { textWidthEm } from "./icon-text";
import { logoBox } from "./logo-box";
import { isSquarePng, plainIconPng } from "./plain-icon";
import { isOneColor } from "./png-pixels";

/** `degraded` is true when something stands in for what should be there: the short name for a logo, the plain mark for letters. */
export type RenderedIcon = { png: Buffer; degraded: boolean };

/** The icon font's line (ascender plus descender) in ems. The whole line, not only the capitals, stays inside the mark's share. */
const LINE_EM = 1.3;

/** The font size, in pixels, at which `text` fills the mark's share of a `size` pixel icon without leaving it. */
export function monogramFontSize(text: string, size: number, mark: number): number {
  const room = size * mark;
  return Math.floor(Math.min(room / textWidthEm(text), room / LINE_EM));
}

/** The short name in the bundled font, centered on the club's color. */
const monogramPng = (art: Extract<IconArt, { kind: "monogram" }>, size: number, mark: number) =>
  drawn(size, { background: art.background, color: art.foreground, fontSize: monogramFontSize(art.text, size, mark), whiteSpace: "nowrap" }, art.text);

/** `child` in the middle of a square, as a PNG. */
async function drawn(size: number, style: CSSProperties, child: ReactNode): Promise<Buffer> {
  const image = new ImageResponse(
    createElement("div", { style: { width: "100%", height: "100%", display: "flex", alignItems: "center", justifyContent: "center", ...style } }, child),
    { width: size, height: size },
  );
  // ImageResponse answers before it has drawn anything, so a failure would leave as a 200 with a broken body.
  // Reading the bytes here makes it throw here instead.
  const png = Buffer.from(await image.arrayBuffer());
  if (!isSquarePng(png, size)) throw new Error(`the icon renderer did not return a ${size}px PNG`);
  return png;
}

/**
 * The whole logo in the middle of its opaque ground (logoBox()). It is handed to the renderer as a data address, so
 * nothing is fetched. The renderer leaves out, without a word, a picture it can't read; a picture that leaves the ground
 * one color is therefore drawn once more on another ground, where a white logo on white shows and a missing one doesn't.
 */
async function logoPng(art: Extract<IconArt, { kind: "logo" }>, icon: (typeof ICONS)[IconName]): Promise<Buffer> {
  const picture = await logoPicture();
  if (picture?.version !== art.logo) throw new Error("the logo changed while its icon was being drawn");
  const { size } = icon, box = logoBox(art, icon);
  const img = createElement("img", { src: `data:${PICTURE_MIME[picture.type]};base64,${picture.bytes.toString("base64")}`, width: box.width * size, height: box.height * size });
  const png = await drawn(size, { background: art.background }, img);
  if (isOneColor(png) && isOneColor(await drawn(size, { background: art.background === "#000000" ? "#ffffff" : "#000000" }, img))) throw new Error("the icon renderer left the logo out");
  return png;
}

async function draw(club: IconClub, name: IconName): Promise<RenderedIcon> {
  const art = iconArt(club), icon = ICONS[name];
  if (art.kind !== "logo") return drawLetters(art, icon.size, icon.mark);
  try {
    return { png: await logoPng(art, icon), degraded: false };
  } catch (e) {
    console.error(`[app icon] Could not draw the ${icon.size}px icon with the club's logo; serving its short name instead.`, e);
    return { ...(await drawLetters(letterArt(club), icon.size, icon.mark)), degraded: true };
  }
}

async function drawLetters(art: Exclude<IconArt, { kind: "logo" }>, size: number, mark: number): Promise<RenderedIcon> {
  if (art.kind === "plain") return { png: plainIconPng(size, art.background, art.foreground, mark), degraded: false };
  try {
    return { png: await monogramPng(art, size, mark), degraded: false };
  } catch (e) {
    console.error(`[app icon] Could not draw the ${size}px icon with the club's short name; serving the plain mark instead.`, e);
    return { png: plainIconPng(size, art.background, art.foreground, mark), degraded: true };
  }
}

/**
 * Drawn icons, kept in memory by size and what is on them: a club has one color, one short name and one logo, so this
 * holds a handful of small PNGs. A degraded icon is kept only briefly, so the real one comes back when the renderer does.
 */
const MAX_KEPT = 32;
const RETRY_DEGRADED_MS = 5 * 60_000;
const kept = new Map<string, { icon: Promise<RenderedIcon>; until: number }>();

export function renderIcon(name: IconName, club: IconClub, now = Date.now()): Promise<RenderedIcon> {
  const key = JSON.stringify([name, iconArt(club)]);
  const hit = kept.get(key);
  if (hit && now < hit.until) return hit.icon;
  const entry = { icon: draw(club, name), until: Infinity };
  kept.delete(key);
  kept.set(key, entry);
  if (kept.size > MAX_KEPT) kept.delete(kept.keys().next().value!);
  entry.icon.then((icon) => { if (icon.degraded) entry.until = now + RETRY_DEGRADED_MS; }, () => { kept.delete(key); });
  return entry.icon;
}

/** For tests: forget every drawn icon. */
export const forgetRenderedIcons = () => kept.clear();
