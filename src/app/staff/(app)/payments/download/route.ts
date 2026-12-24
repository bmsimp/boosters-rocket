import { NextResponse } from "next/server";
import { env } from "@/env";
import { getStaffIdentity, hasStaffSession } from "@/lib/auth/identity";
import { effectivePermissions, can } from "@/lib/permissions/effective";
import { writeAudit } from "@/lib/audit/log";
import { csvLine } from "@/lib/audit/csv";
import { duesShown } from "@/lib/dues/menu";
import { DUES_CSV_HEADER, duesCsv } from "@/lib/dues/staff";
import { clientIpFrom } from "@/lib/request";
import { isUuid } from "@/lib/seasons/ids";

export const dynamic = "force-dynamic";

/**
 * Download payments on Dues payments (docs/superpowers/specs/2026-12-21-online-dues-payment-design.md, section 3): the
 * season shown (`?season=`, the current one when it names none), as a CSV for the treasurer, a line for each payment. A
 * route handler has no page guard, so the staff session and Finance.Dues.Read are checked here, first; anyone else is
 * redirected with no rows. It holds every family's payments, so each download is audited (`dues.payments.read`) before a
 * line is sent. Never the service's page or reference. Never cached, with a fixed file name.
 */
export async function GET(req: Request): Promise<Response> {
  const to = (p: string) => NextResponse.redirect(new URL(p, env.APP_URL), { headers: { "cache-control": "no-store" } });
  const who = await getStaffIdentity();
  if (!who) return to((await hasStaffSession()) ? "/refused" : "/staff/sign-in");
  const actor = { door: "staff" as const, id: who.staffUserId, label: who.email }, ip = clientIpFrom(req.headers);
  const permission = "Finance.Dues.Read" as const;
  if (!can(await effectivePermissions(who.staffUserId), permission)) {
    await writeAudit({ actor, action: "access.refused", permission, ip });
    return to("/refused");
  }
  const asked = new URL(req.url).searchParams.get("season");
  const csv = (await duesShown()) && (asked === null || isUuid(asked)) ? await duesCsv(asked) : null;
  if (!csv) return new Response("Not found", { status: 404, headers: { "cache-control": "no-store" } });
  await writeAudit({ actor, action: "dues.payments.read", permission, targetType: "dues_payment", ip, after: { season: csv.season?.name ?? null, payments: csv.lines.length, downloaded: true } });
  // The mark at the start tells a spreadsheet the file is UTF-8, so names with accents open as they were written.
  return new Response(`\uFEFF${csvLine(DUES_CSV_HEADER)}${csv.lines.join("")}`, { status: 200, headers: {
    "content-type": "text/csv; charset=utf-8",
    "content-disposition": `attachment; filename="dues-payments-${new Date().toISOString().slice(0, 10)}.csv"`,
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  } });
}
