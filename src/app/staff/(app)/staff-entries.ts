import { pluginMenu } from "@/plugins";
import { storeMenu } from "@/lib/store/menu";
import { lentMenu } from "@/lib/lent/menu";
import type { PluginEntries } from "./staff-menu";

/**
 * The menu entries beyond the core's own groups: the plugins' that are on (their `staff.menu` slot), then the store's
 * pages while the club has a store (src/lib/store/menu.ts) and Lent items while lending is on (src/lib/lent/menu.ts). The layout and the group hubs read the same list.
 */
export async function staffEntries(): Promise<PluginEntries> {
  const [plugin, store, lent] = await Promise.all([pluginMenu(), storeMenu(), lentMenu()]);
  return [...plugin, ...store, ...lent];
}
