import "server-only";
import type { Permission } from "@/lib/permissions/registry";
import { duesPermissionsHidden } from "@/lib/dues/menu";
import { lentPermissionsHidden } from "@/lib/lent/menu";
import { permissionsHiddenWhileOff } from "@/plugins";

/** The permissions the roles checklist leaves out now: a plugin's own while it is off, lending's while lending is off, and those of Dues payments while no family can pay online or ever did. A role keeps those it holds. */
export async function permissionsLeftOut(): Promise<Set<Permission>> {
  const [plugins, lending, dues] = await Promise.all([permissionsHiddenWhileOff(), lentPermissionsHidden(), duesPermissionsHidden()]);
  return new Set([...plugins, ...lending, ...dues]);
}
