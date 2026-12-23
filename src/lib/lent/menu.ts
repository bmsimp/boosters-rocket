// Lent items in the staff menu (docs/superpowers/specs/2026-12-22-lent-items-design.md, section 7): a core page drawn
// only while lending is on, so it joins the menu as the store's pages do (src/lib/store/menu.ts).
import "server-only";
import type { Permission } from "@/lib/permissions/registry";
import type { PluginMenuEntry } from "@/plugins/types";
import { partInUse } from "@/lib/settings/parts";

export async function lentMenu(): Promise<PluginMenuEntry[]> {
  if (!(await partInUse("lending"))) return [];
  return [{ group: "Season", href: "/staff/lent", label: "Lent items", about: "The uniforms and instruments the club lends, and what is still out.", needs: ["Lent.Items.Read"], after: "/staff/volunteer/credit" }];
}

/** Lending's permissions, left off the roles checklist while lending is off, as a plugin's own are (a role keeps those it holds). */
export async function lentPermissionsHidden(): Promise<Permission[]> {
  return (await partInUse("lending")) ? [] : ["Lent.Items.Read", "Lent.Items.ReadWrite"];
}
