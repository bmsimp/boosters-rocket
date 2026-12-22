import type { AnyProviderKey, ProviderSummary } from "@/lib/auth/providers";

const WARN_MS = 30 * 24 * 60 * 60 * 1000;
export type ExpiringSecret = { key: AnyProviderKey; expiresAt: Date | null; unreadable: boolean; pendingCertificate: boolean };

/** `pendingCertificate`: a replacement this server can use is already waiting, so the next step is to add it, not make one. */
export function expiringSecrets(summaries: ProviderSummary<AnyProviderKey>[], now = new Date()): ExpiringSecret[] {
  return summaries
    .filter((s) => !s.readable || (s.expiresAt !== null && s.expiresAt.getTime() - now.getTime() < WARN_MS))
    .map((s) => ({ key: s.key, expiresAt: s.expiresAt, unreadable: !s.readable, pendingCertificate: s.pendingCertificate !== null && s.pendingReadable }));
}

/** What to do about a Microsoft app's certificate, and where: Sign-in for staff's, or the parents' app by its name. */
export const certificateNextStep = (i: Pick<ExpiringSecret, "pendingCertificate">, where = "Sign-in") => (i.pendingCertificate
  ? `a replacement certificate is ready: add it to the app registration, then select Check and switch under ${where}.`
  : `Use Replace certificate under ${where}.`);

/**
 * How one sign-in app's credential stands, for the Settings page: the same 30 days as the staff home's warning.
 * `expired` (its date has passed: nobody can sign in with it), `expiring` (within 30 days), or `working`.
 */
export function credentialStanding(s: Pick<ProviderSummary<AnyProviderKey>, "readable" | "expiresAt">, now = new Date()): "unreadable" | "expired" | "expiring" | "working" {
  if (!s.readable) return "unreadable";
  if (s.expiresAt === null) return "working";
  const left = s.expiresAt.getTime() - now.getTime();
  return left <= 0 ? "expired" : left < WARN_MS ? "expiring" : "working";
}
