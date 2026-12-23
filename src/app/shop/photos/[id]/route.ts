import { publicPhoto } from "@/lib/store/public-shop";
import { STORE_PHOTO_MIME } from "@/lib/store/rules";

export const dynamic = "force-dynamic";

/** The one answer for any photo the shop doesn't show: the same words and status whatever the reason. */
const NOT_HERE = () => new Response("Not found", { status: 404, headers: { "cache-control": "no-store", "content-type": "text/plain; charset=utf-8", "x-content-type-options": "nosniff" } });

/**
 * An item's photo for the public shop (docs/superpowers/specs/2026-12-22-public-shop-design.md, section 4), with no
 * session: only the photo of an item the open shop shows now (publicPhoto()). A hidden or unchosen item's, one a staff
 * member's form still holds, an unknown id, anything that isn't a uuid, and every photo while the shop is closed get the
 * same 404. The type is the one read from the bytes when it was kept, inline with a fixed name. Never cached.
 */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await params;
  const found = await publicPhoto(id);
  if (!found) return NOT_HERE();
  return new Response(new Uint8Array(found.bytes), { status: 200, headers: {
    "content-type": STORE_PHOTO_MIME[found.type],
    "content-disposition": `inline; filename="photo.${found.type === "jpeg" ? "jpg" : "png"}"`,
    "content-length": String(found.bytes.byteLength),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "x-robots-tag": "noindex",
  } });
}
