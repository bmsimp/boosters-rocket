// Dues payments in the staff menu (docs/superpowers/specs/2026-12-21-online-dues-payment-design.md, section 3): a core page
// that comes and goes, so it joins the menu as Fundraising does (src/lib/fundraising/menu.ts). STAFF_ONLY_IMPORTS.
import "server-only";
import { db } from "@/lib/db/client";
import { duesPayment } from "@/lib/db/schema";
import type { Permission } from "@/lib/permissions/registry";
import type { PluginMenuEntry } from "@/plugins/types";
import { storedDuesService } from "./stored";

/** Whether Dues payments is there: while a service is chosen, or once any family ever started a payment. */
export async function duesShown(): Promise<boolean> {
  return (await storedDuesService()) !== "none" || (await db.select({ id: duesPayment.id }).from(duesPayment).limit(1)).length > 0;
}

export async function duesMenu(): Promise<PluginMenuEntry[]> {
  if (!(await duesShown())) return [];
  return [{ group: "Money", href: "/staff/payments", label: "Dues payments", about: "What families paid online, and what needs a look.", needs: ["Finance.Dues.Read"] }];
}

/** Its permissions, left off the roles checklist while the page isn't there, as lending's are (a role keeps those it holds). */
export async function duesPermissionsHidden(): Promise<Permission[]> {
  return (await duesShown()) ? [] : ["Finance.Dues.Read", "Finance.Dues.ReadWrite"];
}
