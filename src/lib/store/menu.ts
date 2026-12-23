// The store's staff pages in the staff menu (docs/superpowers/specs/2026-11-29-store-plugin-design.md, section 3):
// Store orders, Discount codes (while the store takes them) and Store items, in the Money group, only while the club has a store. They are core pages, but drawn
// only with a store, so they join the menu the way a plugin's pages do (src/app/staff/(app)/staff-menu.ts).
import "server-only";
import type { PluginMenuEntry } from "@/plugins/types";
import { codesOffered } from "./codes";
import { storeWhere } from "./where";

export async function storeMenu(): Promise<PluginMenuEntry[]> {
  const w = await storeWhere();
  if (w.kind === "none") return [];
  return [
    { group: "Money", href: "/staff/store/orders", label: "Store orders", about: "What families bought, for whom, and what is still to hand out.", needs: ["Store.Orders.Read"] },
    ...((await codesOffered(w)) ? [{ group: "Money" as const, href: "/staff/store/codes", label: "Discount codes", about: "Codes that take money off a family's order.", needs: ["Store.Codes.ReadWrite" as const] }] : []),
    { group: "Money", href: "/staff/store/items", label: "Store items", about: w.kind === "portal" ? "Add the items families can buy, and choose which ones they see." : "Which items families see in the store, and in what order.", needs: ["Store.Items.ReadWrite"] },
  ];
}
