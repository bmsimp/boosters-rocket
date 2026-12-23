import "server-only";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { setting } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { integrationPlugins, pluginsOn } from "@/plugins";
import { PLUGINS_ON_KEY } from "@/plugins/types";
import { TURN_OFF_PERMISSION } from "./turn-off";
import { TURN_ON_PERMISSION } from "./turn-on";

/**
 * Turning a plugin of kind "integration" on and off (docs/superpowers/specs/2026-12-21-outside-calendars-design.md,
 * section 2), Admin only: on from Settings, Integrations, off from the plugin's own page. Any number are on at a time.
 * Only its key in `plugins.on` changes, under that row's lock and audited in the same transaction: everything the plugin
 * keeps stays, so on again finds it as it was, and nothing is ever half done that would hold the off up.
 */
type Op = { actor: Actor; ip: string | null };
type Answer = { ok: true; name: string } | { ok: false; errors: string[] };

async function turn(key: string, to: "on" | "off", o: Op): Promise<Answer> {
  const plugin = integrationPlugins().find((p) => p.key === key);
  if (!plugin) return { ok: false, errors: ["That didn't go through. Reload the page and try again."] };
  return db.transaction(async (tx) => {
    const [row] = await tx.select({ value: setting.value }).from(setting).where(eq(setting.key, PLUGINS_ON_KEY)).for("update");
    const isOn = (await pluginsOn(tx)).some((p) => p.key === key), before = Array.isArray(row?.value) ? (row.value as string[]) : [];
    if (isOn === (to === "on")) return { ok: false as const, errors: [`${plugin.name}: ${to} already. Reload the page.`] };
    const after = to === "on" ? [...before, key] : before.filter((k) => k !== key);
    if (row) await tx.update(setting).set({ value: after, updatedAt: new Date() }).where(eq(setting.key, PLUGINS_ON_KEY));
    else await tx.insert(setting).values({ key: PLUGINS_ON_KEY, value: after });
    await writeAudit({ actor: o.actor, action: to === "on" ? "plugins.integration.on" : "plugins.integration.off", permission: to === "on" ? TURN_ON_PERMISSION : TURN_OFF_PERMISSION,
      targetType: "setting", targetId: PLUGINS_ON_KEY, before: { on: before }, after: { on: after }, ip: o.ip }, tx);
    return { ok: true as const, name: plugin.name };
  });
}

export const turnOnIntegration = (key: string, o: Op): Promise<Answer> => turn(key, "on", o);
export const turnOffIntegration = (key: string, o: Op): Promise<Answer> => turn(key, "off", o);
