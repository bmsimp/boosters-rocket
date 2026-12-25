import { NextResponse } from "next/server";
import { env } from "@/env";
import { getStaffIdentity, hasStaffSession } from "@/lib/auth/identity";
import { effectivePermissions, can } from "@/lib/permissions/effective";
import { writeAudit } from "@/lib/audit/log";
import { clientIpFrom } from "@/lib/request";
import { serviceUse } from "@/lib/dues/service-use";
import { completeSquareConnect } from "@/plugins/square/connection";
import { pluginOn } from "@/plugins";

export const dynamic = "force-dynamic";

/** The query's one value of `k`, as a string of at most `max` characters; null for none, two, or one too long. */
const one = (q: URLSearchParams, k: string, max: number): string | null => {
  const all = q.getAll(k);
  return all.length === 1 && all[0]!.length <= max ? all[0]! : null;
};

/**
 * Square sends the Admin back here after they approve or refuse the club's own Square app, and Boosters Rocket Connect
 * does after the shared Boosters Rocket Square app (docs/superpowers/specs/2026-11-29-store-plugin-design.md, section 3).
 * Not there while Square is off. The staff session and its permission are checked first; then completeSquareConnect()
 * spends the state and exchanges the code, server to server, before anything is answered. Nothing is stored unless the
 * state matches. The answer is only ever a redirect, to Store settings
 * when it worked and the store is in Square, and to Square settings otherwise, sent no-store; no token is in any address.
 */
export async function GET(req: Request): Promise<Response> {
  const to = (p: string) => {
    const res = NextResponse.redirect(new URL(p, env.APP_URL));
    res.headers.set("cache-control", "no-store");
    return res;
  };
  if (!(await pluginOn("square"))) return new NextResponse(null, { status: 404, headers: { "cache-control": "no-store" } });
  const id = await getStaffIdentity();
  if (!id) return to((await hasStaffSession()) ? "/refused" : "/staff/sign-in");
  const actor = { door: "staff" as const, id: id.staffUserId, label: id.email }, ip = clientIpFrom(req.headers);
  const permission = "Settings.Store.ReadWrite" as const;
  if (!can(await effectivePermissions(id.staffUserId), permission)) {
    await writeAudit({ actor, action: "access.refused", permission, ip });
    return to("/refused");
  }
  const q = new URL(req.url).searchParams;
  const error = q.getAll("error").length > 0 ? "denied" : null;
  const r = await completeSquareConnect({ code: one(q, "code", 500), state: one(q, "state", 200), error }, { staffUserId: id.staffUserId, actor, ip, permission });
  if (!r.ok) return to(`/staff/settings/square?error=${r.reason}`);
  return to((await serviceUse("square")) === "dues" ? "/staff/settings/square" : "/staff/settings/store");
}
