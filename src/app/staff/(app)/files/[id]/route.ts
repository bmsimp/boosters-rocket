import { NextResponse } from "next/server";
import { env } from "@/env";
import { getStaffIdentity, hasStaffSession } from "@/lib/auth/identity";
import { effectivePermissions, can } from "@/lib/permissions/effective";
import { writeAudit } from "@/lib/audit/log";
import { clientIpFrom } from "@/lib/request";
import { fileAnswer, noSuchFile } from "@/lib/files/answer";
import { FILES_PERMISSION, staffClubFile } from "@/lib/files/club-staff";

export const dynamic = "force-dynamic";

/**
 * A club file opened by staff, to check what they posted (the club files spec, section 6). A route handler has no page
 * guard, so the staff session and Files.Club.ReadWrite are checked here, first; anyone else is sent where the pages send
 * them and gets no bytes. They open every file, whoever it is for. An unknown id answers 404. Not audited: a club file
 * holds no one family's data.
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const to = (p: string) => NextResponse.redirect(new URL(p, env.APP_URL), { headers: { "cache-control": "no-store" } });
  const who = await getStaffIdentity();
  if (!who) return to((await hasStaffSession()) ? "/refused" : "/staff/sign-in");
  if (!can(await effectivePermissions(who.staffUserId), FILES_PERMISSION)) {
    await writeAudit({ actor: { door: "staff", id: who.staffUserId, label: who.email }, action: "access.refused", permission: FILES_PERMISSION, ip: clientIpFrom(req.headers) });
    return to("/refused");
  }
  const found = await staffClubFile((await params).id);
  return found ? fileAnswer(found) : noSuchFile();
}
