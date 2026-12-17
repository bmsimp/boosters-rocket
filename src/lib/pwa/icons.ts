import { createHash } from "node:crypto";
import { DEFAULT_COLOR } from "@/lib/settings/club";
import { inkOn, normalizeHex } from "@/lib/theme/contrast";
import { LOGO_GROUND } from "@/lib/theme/palette";
import type { ClubLogo } from "@/lib/settings/club-logo-rules";
import { ICONS } from "./icon-sizes";
import { iconText } from "./icon-text";

export { ICONS };
export type IconName = keyof typeof ICONS;
export const isIconName = (name: string): name is IconName => Object.hasOwn(ICONS, name);

export type IconClub = { shortName: string; color: string; logo?: ClubLogo | null };

/**
 * What the icon shows: the club's logo while there is one, on white or on the club's color as staff chose; else its short
 * name, or the plain mark when the icon font can't draw it. All are drawn in src/lib/pwa/icon-render.ts.
 */
export type IconArt = { kind: "monogram"; text: string; background: string; foreground: string }
  | { kind: "plain"; background: string; foreground: string }
  | { kind: "logo"; logo: string; width: number; height: number; background: string };

export function iconArt(club: IconClub): IconArt {
  if (club.logo) {
    const { version, width, height, behind } = club.logo;
    return { kind: "logo", logo: version, width, height, background: behind === "white" ? LOGO_GROUND : normalizeHex(club.color) ?? DEFAULT_COLOR };
  }
  return letterArt(club);
}

/** The icon with no logo, which also stands in for a logo that can't be drawn. */
export function letterArt(club: IconClub): Exclude<IconArt, { kind: "logo" }> {
  const background = normalizeHex(club.color) ?? DEFAULT_COLOR;
  const foreground = inkOn(background); // white or near-black, whichever reads on the club's exact color
  const text = iconText(club.shortName);
  return text ? { kind: "monogram", text, background, foreground } : { kind: "plain", background, foreground };
}

/** Raise this when the drawing itself changes, so installed apps and browsers fetch the new one. */
const DRAWING = 1;

/** A short name for what the icons look like now. It changes when the club's color, short name or logo does, or what is behind the logo. */
export function iconVersion(club: IconClub): string {
  return createHash("sha256").update(JSON.stringify([DRAWING, iconArt(club)])).digest("hex").slice(0, 12);
}

/**
 * An icon's address with the version on it, so whoever fetched it can keep it for good. No hostname: the portal's
 * address is the installer's choice.
 */
export const iconHref = (name: IconName, version: string) => `/icons/${name}?v=${version}`;
