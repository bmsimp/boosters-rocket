/**
 * The portal's registration with Boosters Rocket Connect, read from qbo_relay (./registration.ts makes it): not
 * registered yet (no key), waiting for the id (a key and no id), or ready to connect (both). Pure, so the QuickBooks
 * plugin's connection view and the core's pages read it alike.
 */
export type RegistrationStage = "not_registered" | "waiting" | "ready";
export function registrationStageOf(r: { portalId: string | null } | null | undefined): RegistrationStage {
  return !r ? "not_registered" : r.portalId ? "ready" : "waiting";
}
