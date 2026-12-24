import { pluginMenu } from "@/plugins";
import { storeMenu } from "@/lib/store/menu";
import { lentMenu } from "@/lib/lent/menu";
import { duesMenu } from "@/lib/dues/menu";
import { fundraisingMenu } from "@/lib/fundraising/menu";
import { healthMenu } from "./student-health-home";
import type { PluginEntries } from "./staff-menu";

/**
 * The menu entries beyond the core's own groups: the plugins' that are on (their `staff.menu` slot), then the store's
 * pages while the club has a store (src/lib/store/menu.ts), Lent items while lending is on (src/lib/lent/menu.ts), Dues payments while families pay online or have
 * (src/lib/dues/menu.ts), Fundraising while the club gives credit or has (src/lib/fundraising/menu.ts), then
 * Students' health details for a person an Admin named to read them, which no permission gives. The layout and the group
 * hubs read the same list.
 */
export async function staffEntries(staffUserId: string): Promise<PluginEntries> {
  const [plugin, store, lent, dues, fundraising, health] = await Promise.all([pluginMenu(), storeMenu(), lentMenu(), duesMenu(), fundraisingMenu(), healthMenu(staffUserId)]);
  return [...plugin, ...store, ...lent, ...dues, ...fundraising, ...health];
}
