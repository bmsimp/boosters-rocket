import { parentLayoutCtx } from "@/lib/guards";
import { STORE_PHOTO_MIME } from "@/lib/store/rules";
import { shownPhoto } from "@/lib/store/my-store";
import { storeWhere } from "@/lib/store/where";

export const dynamic = "force-dynamic";

/** The one answer for anything a parent may not have: the same words and status whatever the reason. */
const NOT_HERE = () => new Response("Not found", { status: 404, headers: { "cache-control": "no-store", "content-type": "text/plain; charset=utf-8", "x-content-type-options": "nosniff" } });

/**
 * An item's photo for a parent (the store spec, slice C2). A route handler has no page guard, so the parent session is
 * checked here, first (parentLayoutCtx(): a signed-in parent with a family chosen); without one, a staff session among
 * them, the answer is the same 404 as for a photo that isn't there, with no bytes. Only the photo of an item shown now
 * in the club's store is sent (shownPhoto()); a photo a staff member's form still holds, a hidden item's, an unknown id
 * and anything that isn't a uuid all get that 404. The type is the one read from the bytes when it was kept, inline with
 * a fixed name. Never cached. Not audited: an item's photo is the same for every family.
 */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const ctx = await parentLayoutCtx();
  if (!ctx) return NOT_HERE();
  const { id } = await params;
  const found = await shownPhoto(await storeWhere(), id);
  if (!found) return NOT_HERE();
  return new Response(new Uint8Array(found.bytes), { status: 200, headers: {
    "content-type": STORE_PHOTO_MIME[found.type],
    "content-disposition": `inline; filename="photo.${found.type === "jpeg" ? "jpg" : "png"}"`,
    "content-length": String(found.bytes.byteLength),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  } });
}
