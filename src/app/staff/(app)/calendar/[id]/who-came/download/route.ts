import { NextResponse } from "next/server";
import { env } from "@/env";
import { getStaffIdentity, hasStaffSession } from "@/lib/auth/identity";
import { effectivePermissions, can } from "@/lib/permissions/effective";
import { writeAudit } from "@/lib/audit/log";
import { clientIpFrom } from "@/lib/request";
import { csvLine } from "@/lib/audit/csv";
import { ATTENDANCE_CSV_HEADER, attendanceDownload } from "@/lib/calendar/attendance";

export const dynamic = "force-dynamic";

/**
 * Download who came to one event (docs/superpowers/specs/2026-12-22-cant-make-it-design.md, section 4): each student's
 * name, family, and whether they came or said they can't make it, never a reason. A route handler has no page guard, so
 * the staff session and Calendar.Attendance.ReadWrite are checked here, first; anyone else is redirected with no rows, and an event
 * with no such list is Not found. Each download is audited (`calendar.attendance.download`) before a line is sent. Never
 * cached, with a fixed file name: an event's title never goes into a header.
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const to = (p: string) => NextResponse.redirect(new URL(p, env.APP_URL), { headers: { "cache-control": "no-store" } });
  const who = await getStaffIdentity();
  if (!who) return to((await hasStaffSession()) ? "/refused" : "/staff/sign-in");
  const actor = { door: "staff" as const, id: who.staffUserId, label: who.email }, ip = clientIpFrom(req.headers);
  const permission = "Calendar.Attendance.ReadWrite" as const;
  if (!can(await effectivePermissions(who.staffUserId), permission)) {
    await writeAudit({ actor, action: "access.refused", permission, ip });
    return to("/refused");
  }
  const list = await attendanceDownload((await params).id);
  if (!list) return new Response("Not found", { status: 404, headers: { "cache-control": "no-store" } });
  await writeAudit({ actor, action: "calendar.attendance.download", permission, targetType: "club_event", targetId: list.id, ip, after: { students: list.lines.length } });
  // The mark at the start tells a spreadsheet the file is UTF-8, so names with accents open as they were written.
  return new Response(`\uFEFF${csvLine(ATTENDANCE_CSV_HEADER)}${list.lines.join("")}`, { status: 200, headers: {
    "content-type": "text/csv; charset=utf-8",
    "content-disposition": 'attachment; filename="who-came.csv"',
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  } });
}
