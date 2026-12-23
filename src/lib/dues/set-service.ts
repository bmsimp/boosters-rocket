// Staff only: which payment service families pay their dues on, `dues.service`
// (docs/superpowers/specs/2026-12-21-online-dues-payment-design.md, section 4). Written here alone, with `plugins.on`
// beside it in one transaction. No screen calls it yet: the question on Integrations is slice D2's (STAFF_ONLY_IMPORTS in
// tests/integration/page-guards.test.ts).
import "server-only";
import { eq } from "drizzle-orm";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { db } from "@/lib/db/client";
import { setting } from "@/lib/db/schema";
import { storedWhere } from "@/lib/store/where";
import { installedPlugin } from "@/plugins/index";
import { PLUGINS_ON_KEY } from "@/plugins/types";
import { DUES_SERVICE_KEY } from "./rules";
import { storedDuesService } from "./stored";
import { duesUnderWay, holdNewDues, underWayWords } from "./under-way";

type Done = { ok: true; message: string } | { ok: false; errors: string[] };

/**
 * Chooses the service: "none", or the key of an installed store plugin that fills both dues slots, which is turned on
 * beside whatever else is on. The service chosen before stays on while the club's store is there. Refused, changing
 * nothing, while any payment is open or clearing: only its own service can say how it ends.
 */
export async function setDuesService(service: string, op: { actor: Actor; ip: string | null; permission: string }): Promise<Done> {
  const plugin = service === "none" ? null : installedPlugin(service);
  if (service !== "none" && !(plugin?.kind === "store" && plugin.slots["dues.checkout"] && plugin.slots["dues.payments"])) return { ok: false, errors: ["Families can't pay their dues on that service."] };
  return db.transaction(async (tx) => {
    await holdNewDues(tx);
    const before = await storedDuesService(tx);
    if (before === service) return { ok: true as const, message: "Nothing changed." };
    const refused = underWayWords(await duesUnderWay(null, tx), installedPlugin(before)?.name ?? "the service used now", "You can change this");
    if (refused) return { ok: false as const, errors: [refused] };
    const [row] = await tx.select({ value: setting.value }).from(setting).where(eq(setting.key, PLUGINS_ON_KEY));
    const store = await storedWhere(tx);
    const on = (Array.isArray(row?.value) ? (row.value as unknown[]) : []).filter((k): k is string => typeof k === "string" && (k !== before || k === store));
    if (plugin && !on.includes(plugin.key)) on.push(plugin.key);
    for (const [key, value] of [[PLUGINS_ON_KEY, on], [DUES_SERVICE_KEY, { service }]] as const) {
      await tx.insert(setting).values({ key, value }).onConflictDoUpdate({ target: setting.key, set: { value, updatedAt: new Date() } });
    }
    await writeAudit({ actor: op.actor, action: "dues.service.changed", permission: op.permission, targetType: "setting", targetId: DUES_SERVICE_KEY, before: { service: before }, after: { service }, ip: op.ip }, tx);
    return { ok: true as const, message: plugin ? `Families can pay their dues on ${plugin.name}.` : "Families can't pay their dues online." };
  });
}
