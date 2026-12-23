import { NextResponse } from "next/server";
import { env } from "@/env";
import { getStaffIdentity } from "@/lib/auth/identity";
import { effectivePermissions, can } from "@/lib/permissions/effective";
import { writeAudit } from "@/lib/audit/log";
import { clientIpFrom } from "@/lib/request";
import { readAtMost } from "@/lib/pictures/body";
import { keptName, tooBigWords } from "@/lib/files/check";
import { CLUB_FILE_MAX_BYTES } from "@/lib/files/club-rules";
import { addClubFile, FILES_PERMISSION, replaceClubFile } from "@/lib/files/club-staff";
import { isUuid } from "@/lib/seasons/ids";

export const dynamic = "force-dynamic";

const REFUSED = "That didn't go through. Please try again. If it keeps happening, sign out and back in.";
const NOT_FROM_PAGE = "That didn't go through. Reload the page and try again.";
const answer = (status: number, body: unknown) => NextResponse.json(body, { status, headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" } });
const fail = (status: number, error: string) => answer(status, { ok: false, errors: [error] });

/**
 * A club file staff add, or a new copy of one (the club files spec, section 4), here and not in a server action so that
 * no action's body may be larger than Next.js's 1 MB default, as a message's files are
 * (src/app/staff/(app)/messages/files/route.ts). The body is the file's bytes alone; the query string carries `file`
 * (the file's own name, for the sentence that says what is wrong with it) and, to add one, `name` (what families will
 * see), `audience` (`everyone` or `groups`) and a `group` for each group ticked, or, for a new copy, `replace` (the
 * file's id) and `revision` (as the page had it). An add that doesn't say who the file is for is refused, never taken as
 * everyone, and a new copy never says: it is for whom the file was.
 *
 * A route handler has no guard wrapper, so, first: the staff session and Files.Club.ReadWrite, refused with the same
 * words whatever the reason (a refused permission audited `access.refused`, as staffAction does); then the request must
 * come from the portal's own pages (its Origin). The size is refused before the body is read: a Content-Length is
 * required and must be at most 10 MB, and the bytes are counted as they arrive, so a body longer than it said is dropped
 * unread. The file's checks, its save and its audit row are one transaction's (src/lib/files/club-staff.ts), so nothing
 * is ever held half-added. JSON, never cached.
 */
export async function POST(req: Request): Promise<Response> {
  const who = await getStaffIdentity();
  if (!who) return fail(403, REFUSED);
  const ip = clientIpFrom(req.headers);
  const actor = { door: "staff" as const, id: who.staffUserId, label: who.email };
  if (!can(await effectivePermissions(who.staffUserId), FILES_PERMISSION)) {
    await writeAudit({ actor, action: "access.refused", permission: FILES_PERMISSION, ip });
    return fail(403, REFUSED);
  }
  if (req.headers.get("origin") !== new URL(env.APP_URL).origin) return fail(403, REFUSED);

  const q = new URL(req.url).searchParams;
  const file = q.get("file"), name = q.get("name"), replace = q.get("replace"), revision = Number(q.get("revision") ?? NaN);
  if (file === null || file.length > 1000 || (name === null) === (replace === null)) return fail(400, NOT_FROM_PAGE);
  if (name !== null && name.length > 1000) return fail(400, NOT_FROM_PAGE);
  const audience = q.get("audience"), groups = q.getAll("group");
  if ((name === null) !== (audience === null) || q.getAll("audience").length > 1) return fail(400, NOT_FROM_PAGE);
  if (groups.length > 1000 || !groups.every(isUuid) || (groups.length > 0 && audience !== "groups")) return fail(400, NOT_FROM_PAGE);
  if (replace !== null && (!isUuid(replace) || !Number.isSafeInteger(revision))) return fail(400, NOT_FROM_PAGE);

  const length = Number(req.headers.get("content-length") ?? NaN);
  if (!Number.isSafeInteger(length) || length < 0) return fail(411, NOT_FROM_PAGE);
  if (length > CLUB_FILE_MAX_BYTES) return fail(413, tooBigWords(keptName(file), CLUB_FILE_MAX_BYTES));
  const bytes = await readAtMost(req, length);
  if (bytes === "over" || bytes === "short") return fail(400, NOT_FROM_PAGE);

  const by = { staffUserId: who.staffUserId, actor, ip, fileName: file, bytes };
  const r = replace !== null ? await replaceClubFile({ ...by, id: replace, revision }) : await addClubFile({ ...by, name: name!, audience: audience!, groupIds: groups });
  return answer(r.ok ? 200 : 400, r);
}
