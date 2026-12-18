// The rules of the club's logo that a page, the browser and the server share: no database and no picture here.
import type { PictureType } from "@/lib/pictures/picture";

/** What staff may put behind the logo: white, or the club's color. */
export const LOGO_BEHIND = ["white", "color"] as const;
export type LogoBehind = (typeof LOGO_BEHIND)[number];
export const isLogoBehind = (v: unknown): v is LogoBehind => LOGO_BEHIND.some((b) => b === v);

/** What a page knows of the logo: never its bytes. */
export type ClubLogo = { version: string; type: PictureType; width: number; height: number; behind: LogoBehind };

export const LOGO_MAX_BYTES = 5 * 1024 * 1024;
/** The longest side the browser sends a logo at, and the longest the server takes, in pixels. */
export const LOGO_SIDE = 1024, LOGO_MAX_SIDE = 2048;

export const CHOOSE_A_PICTURE = "Choose a picture first.";
export const NOT_A_PICTURE = "That isn't a PNG or JPEG picture. Save it as one, then try again.";
export const PICTURE_TOO_BIG = "That picture is over 5 MB. Make it smaller, then try again.";
export const LOGO_SAVED = "Saved. Every page now shows your logo. Phones that already have the app may keep the old icon until it's added again.";
export const LOGO_REMOVED = "Removed. Every page shows your short name again.";

/** Where pages load the logo from (src/app/icons/[name]/route.ts): public, and kept for good by its version. No hostname. */
export const LOGO_NAME = "logo";
export const logoHref = (logo: Pick<ClubLogo, "version">) => `/icons/${LOGO_NAME}?v=${logo.version}`;
