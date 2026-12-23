import { db } from "@/lib/db/client";
import { setting } from "@/lib/db/schema";
import { PUBLIC_SHOP_KEY } from "@/lib/store/rules";
import { PLUGINS_ON_KEY } from "@/plugins/index";
import { seedStoreWhere } from "./store";

const store = (key: string, value: unknown) => db.insert(setting).values({ key, value }).onConflictDoUpdate({ target: setting.key, set: { value } });

/** The club's store is there: "portal", "none", or a plugin's key, which is turned on (every other plugin off). */
export async function storeIsAt(where: string): Promise<void> {
  await store(PLUGINS_ON_KEY, where === "portal" || where === "none" ? [] : [where]);
  await seedStoreWhere(where);
}

/** The public shop's setting, open unless said: the press that opens it is slice S3 of its spec. */
export const openPublicShop = async (o: { open?: boolean } = {}): Promise<void> => {
  await store(PUBLIC_SHOP_KEY, { open: o.open ?? true, pickUp: "At the booster table, any home game" });
};
