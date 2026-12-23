import { NextResponse } from "next/server";
import { env } from "@/env";
import { getStaffIdentity, hasStaffSession } from "@/lib/auth/identity";
import { effectivePermissions, can } from "@/lib/permissions/effective";
import { writeAudit } from "@/lib/audit/log";
import { clientIpFrom } from "@/lib/request";
import { csvLine } from "@/lib/audit/csv";
import { ADDRESSES_CSV_HEADER, addressesCsv } from "@/lib/store/sending";

export const dynamic = "force-dynamic";

/**
 * Download addresses on Store orders' To ship (docs/superpowers/specs/2026-12-22-store-shipping-design.md, section 3):
 * where each paid order not sent yet goes, as a CSV a label service takes, a line an order. A route handler has no page
 * guard, so the staff session and Store.Orders.Read are checked here, first; anyone else is redirected with no rows. It
 * holds many families' addresses, so each download is audited (`store.orders.addresses_downloaded`, a count) before a
 * line is sent. Never cached, with a fixed file name.
 */
export async function GET(req: Request): Promise<Response> {
  const to = (p: string) => NextResponse.redirect(new URL(p, env.APP_URL), { headers: { "cache-control": "no-store" } });
  const who = await getStaffIdentity();
  if (!who) return to((await hasStaffSession()) ? "/refused" : "/staff/sign-in");
  const actor = { door: "staff" as const, id: who.staffUserId, label: who.email }, ip = clientIpFrom(req.headers);
  const permission = "Store.Orders.Read" as const;
  if (!can(await effectivePermissions(who.staffUserId), permission)) {
    await writeAudit({ actor, action: "access.refused", permission, ip });
    return to("/refused");
  }
  const lines = await addressesCsv();
  await writeAudit({ actor, action: "store.orders.addresses_downloaded", permission, targetType: "store_order", ip, after: { orders: lines.length } });
  // The mark at the start tells a spreadsheet the file is UTF-8, so names with accents open as they were written.
  return new Response(`\uFEFF${csvLine(ADDRESSES_CSV_HEADER)}${lines.join("")}`, { status: 200, headers: {
    "content-type": "text/csv; charset=utf-8",
    "content-disposition": 'attachment; filename="store-addresses.csv"',
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  } });
}
