// Fundraising in the staff menu (docs/superpowers/specs/2026-12-22-fundraising-credit-design.md, section 2): a core page
// that comes and goes, so it joins the menu as Lent items does (src/lib/lent/menu.ts). STAFF_ONLY_IMPORTS.
import "server-only";
import type { PluginMenuEntry } from "@/plugins/types";
import { CREDIT_PERMISSION, fundraisingShown } from "./setting";

export async function fundraisingMenu(): Promise<PluginMenuEntry[]> {
  if (!(await fundraisingShown())) return [];
  return [{ group: "Money", href: "/staff/fundraising", label: "Fundraising", about: "What fundraisers raised, and each family's credit.", needs: [CREDIT_PERMISSION] }];
}
