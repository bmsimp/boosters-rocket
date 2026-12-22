import "server-only";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { setting } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { INSTALLED, pluginsOn } from "@/plugins";
import { DETAILS_WHOSE_KEY, whoseDetailsNow } from "@/lib/parents/my-family";
import { PLUGINS_ON_KEY } from "@/plugins/types";

/**
 * Turns an installed accounting plugin on (docs/superpowers/specs/2026-11-28-accounting-plugin-design.md, section 5, "On
 * again" and "On for the first time"): its key joins `plugins.on`, audited (`plugins.accounting.on`) in the same
 * transaction, and the Admin is then sent to its setup to connect. Refused while an accounting system is on already (one
 * at a time), or for a key that isn't an installed accounting plugin. Whose contact details parents see (the person's or
 * the family's) is kept as it stands, for books with no shape to say it (whoseDetailsNow()). It touches no core record,
 * and the payments choice stays stored for when it is off again. Turning one off is slice P9's.
 */
export const TURN_ON_PERMISSION = "Settings.Integrations.ReadWrite" as const;

export async function turnOnAccounting(key: string, o: { actor: Actor; ip: string | null }): Promise<{ ok: true } | { ok: false; errors: string[] }> {
  const plugin = INSTALLED.find((p) => p.key === key && p.kind === "accounting");
  if (!plugin) return { ok: false, errors: ["That didn't go through. Reload the page and try again."] };
  return db.transaction(async (tx) => {
    // The setting's row is locked while it is read, so two presses at once are taken in turn.
    const [row] = await tx.select({ value: setting.value }).from(setting).where(eq(setting.key, PLUGINS_ON_KEY)).for("update");
    const on = await pluginsOn(tx);
    const already = on.find((p) => p.kind === "accounting");
    if (already) return { ok: false as const, errors: [already.key === key ? `${plugin.name} is on already.` : `${already.name} is on. One accounting system is on at a time.`] };
    const whose = await whoseDetailsNow(tx);
    await tx.insert(setting).values({ key: DETAILS_WHOSE_KEY, value: whose })
      .onConflictDoUpdate({ target: setting.key, set: { value: whose, updatedAt: new Date() } });
    const before = on.map((p) => p.key), after = [...before, key];
    if (row) await tx.update(setting).set({ value: after, updatedAt: new Date() }).where(eq(setting.key, PLUGINS_ON_KEY));
    else await tx.insert(setting).values({ key: PLUGINS_ON_KEY, value: after });
    await writeAudit({ actor: o.actor, action: "plugins.accounting.on", permission: TURN_ON_PERMISSION, targetType: "setting", targetId: PLUGINS_ON_KEY,
      before: { on: before }, after: { on: after }, ip: o.ip }, tx);
    return { ok: true as const };
  });
}
