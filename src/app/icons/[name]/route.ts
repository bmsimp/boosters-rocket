import { getClubSettings } from "@/lib/settings/club";
import { iconVersion, isIconName } from "@/lib/pwa/icons";
import { renderIcon } from "@/lib/pwa/icon-render";
import { PICTURE_MIME } from "@/lib/pictures/picture";
import { logoFacts, logoPicture } from "@/lib/settings/club-logo";
import { LOGO_NAME } from "@/lib/settings/club-logo-rules";

export const dynamic = "force-dynamic";

/**
 * The club's app icons, at /icons/icon-192.png, icon-512.png, apple-touch-icon.png and favicon.png (ICONS in
 * src/lib/pwa/icons.ts), and the club's logo itself, at /icons/logo, for the club bar (a 404 while there is none); any
 * other name is a 404. Public on purpose: a phone fetches the icons and the sign-in page shows the logo before anyone has
 * signed in, and they show only the club's logo, or its short name on its color. Nothing about a family is read here.
 *
 * Drawn on request from the club's settings and kept in memory. The manifest and the head tags ask with ?v=<version>;
 * that address can be kept forever, because the version changes when the icon does. Asked without it, or with an old
 * one, the answer is checked again each time.
 */
export async function GET(req: Request, { params }: { params: Promise<{ name: string }> }): Promise<Response> {
  const { name } = await params;
  if (name === LOGO_NAME) return logo(req);
  if (!isIconName(name)) return notFound();
  const club = await getClubSettings();
  const version = iconVersion(club);
  const icon = await renderIcon(name, club);
  if (icon.degraded) {
    // Something stands in for a logo or letters that could not be drawn: nobody should keep it.
    return new Response(new Uint8Array(icon.png), { headers: { "content-type": "image/png", "cache-control": "no-store" } });
  }
  return kept(req, version, "image/png", icon.png);
}

const notFound = () => new Response("Not found", { status: 404, headers: { "cache-control": "no-store" } });

/** The logo last read, so a public address answered again and again reads only the saved logo's version, not its bytes. */
let held: Awaited<ReturnType<typeof logoPicture>> = null;

/** The saved logo, with the type read from its bytes when it was kept. */
async function logo(req: Request): Promise<Response> {
  const facts = await logoFacts();
  if (!facts) return notFound();
  if (held?.version !== facts.version) held = await logoPicture();
  return held ? kept(req, held.version, PICTURE_MIME[held.type], held.bytes) : notFound();
}

/** A picture at its version: kept for good at the address that names it, and checked again at any other. */
function kept(req: Request, version: string, type: string, bytes: Buffer): Response {
  const etag = `"${version}"`;
  const current = new URL(req.url).searchParams.get("v") === version;
  const headers = {
    "content-type": type, etag, "x-content-type-options": "nosniff",
    "cache-control": current ? "public, max-age=31536000, immutable" : "no-cache",
  };
  if (req.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers });
  return new Response(new Uint8Array(bytes), { headers });
}
