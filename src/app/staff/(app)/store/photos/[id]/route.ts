import { NextResponse } from "next/server";
import { env } from "@/env";
import { getStaffIdentity, hasStaffSession } from "@/lib/auth/identity";
import { effectivePermissions, can } from "@/lib/permissions/effective";
import { writeAudit } from "@/lib/audit/log";
import { clientIpFrom } from "@/lib/request";
import { STORE_PHOTO_MIME } from "@/lib/store/rules";
import { ITEMS_PERMISSION, staffPhoto } from "@/lib/store/catalog";

export const dynamic = "force-dynamic";

/**
 * An item's photo for staff (the store spec, slice C2): Store items' thumbnails and the item form's. A route handler has
 * no page guard, so the staff session and Store.Items.ReadWrite are checked here, first; anyone else is sent where the
 * pages send them and gets no bytes. A photo an item shows goes to anyone who may change items, a held one only to the
 * staff member whose form holds it; anything else answers the same 404. The type is the one read from the bytes when it
 * was kept, sent inline with a fixed name. Never cached. Not audited: an item's photo is the same for every family.
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const to = (p: string) => NextResponse.redirect(new URL(p, env.APP_URL), { headers: { "cache-control": "no-store" } });
  const who = await getStaffIdentity();
  if (!who) return to((await hasStaffSession()) ? "/refused" : "/staff/sign-in");
  if (!can(await effectivePermissions(who.staffUserId), ITEMS_PERMISSION)) {
    await writeAudit({ actor: { door: "staff", id: who.staffUserId, label: who.email }, action: "access.refused", permission: ITEMS_PERMISSION, ip: clientIpFrom(req.headers) });
    return to("/refused");
  }
  const { id } = await params;
  const found = await staffPhoto(id, who.staffUserId);
  if (!found) return new Response("Not found", { status: 404, headers: { "cache-control": "no-store", "content-type": "text/plain; charset=utf-8", "x-content-type-options": "nosniff" } });
  return new Response(new Uint8Array(found.bytes), { status: 200, headers: {
    "content-type": STORE_PHOTO_MIME[found.type],
    "content-disposition": `inline; filename="photo.${found.type === "jpeg" ? "jpg" : "png"}"`,
    "content-length": String(found.bytes.byteLength),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  } });
}
