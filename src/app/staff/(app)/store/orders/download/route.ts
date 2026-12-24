import { NextResponse } from "next/server";
import { env } from "@/env";
import { getStaffIdentity, hasStaffSession } from "@/lib/auth/identity";
import { effectivePermissions, can } from "@/lib/permissions/effective";
import { writeAudit } from "@/lib/audit/log";
import { clientIpFrom } from "@/lib/request";
import { csvLine } from "@/lib/audit/csv";
import { SOLD_TO, type OrdersShown } from "@/lib/store/staff";
import { ORDERS_CSV_HEADER, ordersCsv } from "@/lib/store/table";

export const dynamic = "force-dynamic";

const SHOWS: readonly OrdersShown[] = ["ready", "ship", "waiting", "picked", "all"];

/**
 * Download orders on Store orders (the store spec, section 3): the orders of the view shown (`?show=`, Ready to pick up
 * when it names none; `?to=`, whom they were sold to, everyone when it names no one), as a CSV for the pickup table, a
 * line for each piece and whom it is for, with the email of a buyer from the public shop. A route handler has no
 * page guard, so the staff session and Store.Orders.Read are checked here, first; anyone else is redirected with no
 * rows. It holds every family's orders and every buyer's, so each download is audited (`store.orders.downloaded`, with the view and its
 * count) before a line is sent. It never holds an address (Download addresses, ../addresses/route.ts, does). Never
 * cached, with a fixed file name.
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
  const asked = new URL(req.url).searchParams;
  const show = SHOWS.find((s) => s === asked.get("show")) ?? "ready", soldTo = SOLD_TO.find((s) => s === asked.get("to")) ?? "everyone";
  const csv = await ordersCsv(show, soldTo);
  await writeAudit({ actor, action: "store.orders.downloaded", permission, targetType: "store_order", ip, after: { show, soldTo, orders: csv.orders, lines: csv.lines.length } });
  // The mark at the start tells a spreadsheet the file is UTF-8, so names with accents open as they were written.
  const body = `﻿${csvLine(ORDERS_CSV_HEADER)}${csv.lines.join("")}`;
  return new Response(body, { status: 200, headers: {
    "content-type": "text/csv; charset=utf-8",
    "content-disposition": `attachment; filename="store-orders-${new Date().toISOString().slice(0, 10)}.csv"`,
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  } });
}
