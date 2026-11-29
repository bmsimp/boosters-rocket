// "Check again" on one of a family's own orders waiting for payment (docs/superpowers/specs/2026-11-29-store-plugin-design.md,
// section 2): the order is looked for among the session family's own, then read back from the plugin it is paid
// through and written by ./apply.ts. Limited per person, since each press asks the club's store service. Parent code
// (PARENT_CODE_ELSEWHERE in tests/integration/page-guards.test.ts); the read-back of every family's orders is
// ./read-back.ts, staff only.
import "server-only";
import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { storeOrder } from "@/lib/db/schema";
import { writeAudit } from "@/lib/audit/log";
import type { AppFamilyId } from "@/lib/families/ids";
import { parentActor } from "@/lib/parents/sessions";
import { takeRateLimit } from "@/lib/parents/rate-limit";
import { installedPlugin } from "@/plugins/index";
import { applyOne } from "./apply";

export type Checked = { ok: true; message: string } | { ok: false; errors: string[] };
const TOO_MANY: Checked = { ok: false, errors: ["You've checked a lot just now. Try again in a few minutes."] };

/** Reads one of the family's own waiting orders again. The family and person are the session's. */
export async function checkMyOrder(who: { familyId: AppFamilyId; parentId: string; email: string; ip: string | null }, orderId: string, now = new Date()): Promise<Checked> {
  const [o] = await db.select({ id: storeOrder.id, ref: storeOrder.providerRef, plugin: storeOrder.payPlugin }).from(storeOrder)
    .where(and(eq(storeOrder.id, orderId), eq(storeOrder.familyId, who.familyId), eq(storeOrder.state, "waiting")));
  if (!o?.ref || !o.plugin) return { ok: true, message: "Checked." };
  const take = await takeRateLimit("store_check_parent", who.parentId, now);
  if (take !== "taken") {
    if (take === "first_refusal") await writeAudit({ actor: parentActor({ id: who.parentId, email: who.email }), action: "store.check.limited", ip: who.ip });
    return TOO_MANY;
  }
  let said;
  try { said = (await installedPlugin(o.plugin)?.slots["store.orders"]?.states([o.ref]))?.get(o.ref); } catch {
    return { ok: false, errors: ["We couldn't check just now. Try again in a few minutes."] };
  }
  if (said && said.state !== "open") await applyOne(o.id, said, now);
  return { ok: true, message: "Checked." };
}
