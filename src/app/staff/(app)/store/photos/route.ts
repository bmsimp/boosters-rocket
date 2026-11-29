import { NextResponse } from "next/server";
import { env } from "@/env";
import { getStaffIdentity } from "@/lib/auth/identity";
import { effectivePermissions, can } from "@/lib/permissions/effective";
import { writeAudit } from "@/lib/audit/log";
import { clientIpFrom } from "@/lib/request";
import { STORE_PHOTO_MAX_BYTES } from "@/lib/store/rules";
import { ITEMS_PERMISSION, uploadPhoto } from "@/lib/store/catalog";

export const dynamic = "force-dynamic";

const REFUSED = "That didn't go through. Please try again. If it keeps happening, sign out and back in.";
const NOT_FROM_PAGE = "That didn't go through. Reload the page and try again.";
const answer = (status: number, body: unknown) => NextResponse.json(body, { status, headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" } });
const fail = (status: number, error: string) => answer(status, { ok: false, errors: [error] });
const TOO_BIG = "That photo is over 5 MB. Make it smaller, then add it again.";

/**
 * One photo an item's form adds (the store spec, slice C2), here and not in a server action so that no action's body
 * may be larger than Next.js's 1 MB default, as a message's files are (src/app/staff/(app)/messages/files/route.ts).
 * The body is the photo's bytes alone; nothing else is read from the request.
 *
 * A route handler has no guard wrapper, so, first: the staff session and Store.Items.ReadWrite, refused with the same
 * words whatever the reason (a refused permission audited `access.refused`, as staffAction does); then the request must
 * come from the portal's own pages (its Origin). The size is refused before the body is read: a Content-Length is
 * required and must be at most 5 MB, and the bytes are counted as they arrive, so a body longer than it said is dropped
 * unread. The photo's checks, its hold and its audit row are uploadPhoto()'s (src/lib/store/catalog.ts). JSON, never cached.
 */
export async function POST(req: Request): Promise<Response> {
  const who = await getStaffIdentity();
  if (!who) return fail(403, REFUSED);
  const ip = clientIpFrom(req.headers);
  if (!can(await effectivePermissions(who.staffUserId), ITEMS_PERMISSION)) {
    await writeAudit({ actor: { door: "staff", id: who.staffUserId, label: who.email }, action: "access.refused", permission: ITEMS_PERMISSION, ip });
    return fail(403, REFUSED);
  }
  if (req.headers.get("origin") !== new URL(env.APP_URL).origin) return fail(403, REFUSED);
  const length = Number(req.headers.get("content-length") ?? NaN);
  if (!Number.isSafeInteger(length) || length < 0) return fail(411, NOT_FROM_PAGE);
  if (length > STORE_PHOTO_MAX_BYTES) return fail(413, TOO_BIG);
  const bytes = await readAtMost(req, length);
  if (bytes === "over") return fail(413, TOO_BIG);
  if (bytes === "short") return fail(400, NOT_FROM_PAGE);
  const r = await uploadPhoto({ staffUserId: who.staffUserId, actor: { door: "staff", id: who.staffUserId, label: who.email }, ip, bytes });
  return answer(r.ok ? 200 : 400, r);
}

/** The body, read as it arrives and given up as soon as it passes `length`: "over" for more than it said, "short" for fewer. */
async function readAtMost(req: Request, length: number): Promise<Uint8Array | "over" | "short"> {
  if (!req.body) return length === 0 ? new Uint8Array() : "short";
  const reader = req.body.getReader();
  const out = new Uint8Array(length);
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (got + value.byteLength > length) { await reader.cancel().catch(() => undefined); return "over"; }
    out.set(value, got);
    got += value.byteLength;
  }
  return got === length ? out : "short";
}
