// The signing service the club has on, as the forms code asks for it (docs/superpowers/specs/2026-12-21-signing-design.md,
// section 5). The core knows a service only by its key, its name and the slot `signing.service`. Imports no staff-only
// module: parent pages read through here whether a form can be signed (tests/integration/page-guards.test.ts).
import "server-only";
import { installedPlugin, signingProvider } from "@/plugins";
import type { SigningFailure, SigningService } from "@/plugins/types";
import type { Tx } from "@/lib/db/client";
import type { Actor } from "@/lib/audit/log";

/** A service that is on and connected. `key` is what a request, a form and its evidence keep as `signed_in`. */
export type Signing = { key: string; name: string; service: SigningService };
export type FormsFailure = SigningFailure;

/** The signing service that is on, when families can sign with it now; null with none on, or one not connected (or whose key can't be opened). */
export async function signingReady(): Promise<Signing | null> {
  const p = await signingProvider(), service = p?.slots["signing.service"];
  return p && service && (await service.ready()) ? { key: p.key, name: p.name, service } : null;
}

/** Whether this service is still on, held so until the transaction ends: a document is recorded only while it is. */
export const stillOn = async (tx: Tx, key: string): Promise<boolean> => (await signingProvider(tx, { hold: true }))?.key === key;

/** A service's name for staff, on or not: a kept form keeps where it was signed. */
export const serviceName = (key: string | null): string => (key === null ? null : installedPlugin(key)?.name) ?? "the signing service";

/** Who the audit log names when a service's own record moved a request on. */
export const serviceActor = (key: string): Actor => ({ door: "system", id: null, label: key });
