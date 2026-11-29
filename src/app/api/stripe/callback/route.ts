import { NextResponse } from "next/server";
import { env } from "@/env";
import { getStaffIdentity, hasStaffSession } from "@/lib/auth/identity";
import { effectivePermissions, can } from "@/lib/permissions/effective";
import { writeAudit } from "@/lib/audit/log";
import { clientIpFrom } from "@/lib/request";
import { syncCatalog } from "@/lib/store/sync";
import { installedPlugin, pluginOn } from "@/plugins";
import { finishRelayConnect } from "@/plugins/stripe/connection";

export const dynamic = "force-dynamic";

const STORE_SETTINGS = "/staff/settings/store";

/**
 * Boosters Rocket Connect sends the Admin back here once Stripe's own sign-in is done (or cancelled), with a one-time
 * redemption code and the portal's state (src/plugins/stripe/RELAY.md). Nothing is stored unless the state matches
 * the one this Admin started, unexpired (finishRelayConnect()). A bare 404 while Stripe isn't the club's store. Every
 * answer is a redirect to Store settings, which says how it went; nothing of the address is echoed.
 */
export async function GET(req: Request): Promise<Response> {
  const to = (p: string) => { const r = NextResponse.redirect(new URL(p, env.APP_URL)); r.headers.set("cache-control", "no-store"); return r; };
  if (!(await pluginOn("stripe"))) return new NextResponse(null, { status: 404, headers: { "cache-control": "no-store" } });
  const id = await getStaffIdentity();
  if (!id) return to((await hasStaffSession()) ? "/refused" : "/staff/sign-in");
  const actor = { door: "staff" as const, id: id.staffUserId, label: id.email }, ip = clientIpFrom(req.headers);
  const permission = "Settings.Store.ReadWrite" as const;
  if (!can(await effectivePermissions(id.staffUserId), permission)) {
    await writeAudit({ actor, action: "access.refused", permission, ip });
    return to("/refused");
  }
  const q = new URL(req.url).searchParams;
  const r = await finishRelayConnect({ code: q.get("code"), state: q.get("state"), error: q.get("error") }, { actor, ip, permission, staffUserId: id.staffUserId });
  if (r.ok) {
    // The first read, so its products are in Store items at once (hidden until shown). If it fails, the worker reads again.
    const plugin = installedPlugin("stripe");
    if (plugin) await syncCatalog(plugin, actor).catch(() => null);
  }
  return to(STORE_SETTINGS);
}
