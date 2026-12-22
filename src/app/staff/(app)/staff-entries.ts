import { pluginMenu } from "@/plugins";
import { storeMenu } from "@/lib/store/menu";
import { healthMenu } from "./student-health-home";
import type { PluginEntries } from "./staff-menu";

/**
 * The menu entries beyond the core's own groups: the plugins' that are on (their `staff.menu` slot), then the store's
 * pages while the club has a store (src/lib/store/menu.ts), then Students' health details for a person an Admin named to
 * read them, which no permission gives. The layout and the group hubs read the same list.
 */
export async function staffEntries(staffUserId: string): Promise<PluginEntries> {
  const [plugin, store, health] = await Promise.all([pluginMenu(), storeMenu(), healthMenu(staffUserId)]);
  return [...plugin, ...store, ...health];
}
