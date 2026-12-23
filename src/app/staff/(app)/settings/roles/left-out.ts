import "server-only";
import type { Permission } from "@/lib/permissions/registry";
import { lentPermissionsHidden } from "@/lib/lent/menu";
import { permissionsHiddenWhileOff } from "@/plugins";

/** The permissions the roles checklist leaves out now: a plugin's own while it is off, and lending's while lending is off. A role keeps those it holds. */
export async function permissionsLeftOut(): Promise<Set<Permission>> {
  const [plugins, lending] = await Promise.all([permissionsHiddenWhileOff(), lentPermissionsHidden()]);
  return new Set([...plugins, ...lending]);
}
