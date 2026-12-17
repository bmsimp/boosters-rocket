import { revalidatePath } from "next/cache";
import { NextResponse } from "next/server";
import { env } from "@/env";
import { getStaffIdentity } from "@/lib/auth/identity";
import { effectivePermissions, can } from "@/lib/permissions/effective";
import { writeAudit } from "@/lib/audit/log";
import { clientIpFrom } from "@/lib/request";
import { readAtMost } from "@/lib/pictures/body";
import { saveLogo } from "@/lib/settings/club-logo";
import { isLogoBehind, LOGO_MAX_BYTES, PICTURE_TOO_BIG } from "@/lib/settings/club-logo-rules";

export const dynamic = "force-dynamic";

const PERMISSION = "Settings.Club.ReadWrite" as const;
const REFUSED = "That didn't go through. Please try again. If it keeps happening, sign out and back in.";
const NOT_FROM_PAGE = "That didn't go through. Reload the page and try again.";
const answer = (status: number, body: unknown) => NextResponse.json(body, { status, headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" } });
const fail = (status: number, error: string) => answer(status, { ok: false, errors: [error] });

/**
 * The club's logo, uploaded and saved in one press (issue 195): here and not in a server action so that no action's
 * body may be larger than Next.js's 1 MB default, as a store item's photo is (src/app/staff/(app)/store/photos/route.ts).
 * The body is the picture's bytes alone, and `?behind=` what goes behind it; nothing else is read from the request.
 *
 * A route handler has no guard wrapper, so, first: the staff session and Settings.Club.ReadWrite, refused with the same
 * words whatever the reason (a refused permission audited `access.refused`, as staffAction does); then the request must
 * come from the portal's own pages (its Origin). The size is refused before the body is read: a Content-Length is
 * required and must be at most 5 MB, and the bytes are counted as they arrive. The picture's checks and its audit row
 * are saveLogo()'s (src/lib/settings/club-logo.ts). JSON, never cached.
 */
export async function POST(req: Request): Promise<Response> {
  const who = await getStaffIdentity();
  if (!who) return fail(403, REFUSED);
  const ip = clientIpFrom(req.headers), actor = { door: "staff" as const, id: who.staffUserId, label: who.email };
  if (!can(await effectivePermissions(who.staffUserId), PERMISSION)) {
    await writeAudit({ actor, action: "access.refused", permission: PERMISSION, ip });
    return fail(403, REFUSED);
  }
  if (req.headers.get("origin") !== new URL(env.APP_URL).origin) return fail(403, REFUSED);
  const behind = new URL(req.url).searchParams.get("behind");
  if (!isLogoBehind(behind)) return fail(400, NOT_FROM_PAGE);
  const length = Number(req.headers.get("content-length") ?? NaN);
  if (!Number.isSafeInteger(length) || length < 0) return fail(411, NOT_FROM_PAGE);
  if (length > LOGO_MAX_BYTES) return fail(413, PICTURE_TOO_BIG);
  const bytes = await readAtMost(req, length);
  if (bytes === "over") return fail(413, PICTURE_TOO_BIG);
  if (bytes === "short") return fail(400, NOT_FROM_PAGE);
  const r = await saveLogo(bytes, behind, { actor, ip });
  if (r.ok) revalidatePath("/", "layout");
  return answer(r.ok ? 200 : 400, r);
}
