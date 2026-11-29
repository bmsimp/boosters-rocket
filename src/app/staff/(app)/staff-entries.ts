import { pluginMenu } from "@/plugins";
import { storeMenu } from "@/lib/store/menu";
import type { PluginEntries } from "./staff-menu";

/**
 * The menu entries beyond the core's own groups: the plugins' that are on (their `staff.menu` slot), then the store's
 * pages while the club has a store (src/lib/store/menu.ts). The layout and the group hubs read the same list.
 */
export async function staffEntries(): Promise<PluginEntries> {
  const [plugin, store] = await Promise.all([pluginMenu(), storeMenu()]);
  return [...plugin, ...store];
}
