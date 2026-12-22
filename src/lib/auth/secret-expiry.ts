// How long each sign-in app's credential has left, and the words staff read about it: the staff home's warning, the
// Health page's Staff sign-in line, the Settings pages and the emails to Admins all judge it here. Pure.
import type { AnyProviderKey, ProviderSummary } from "./providers";
import { usesCertificate } from "./provider-fields";

const WARN_MS = 30 * 24 * 60 * 60 * 1000;
export type ExpiringSecret = { key: AnyProviderKey; expiresAt: Date | null; unreadable: boolean; pendingCertificate: boolean };

/** `pendingCertificate`: a replacement this server can use is already waiting, so the next step is to add it, not make one. */
export function expiringSecrets(summaries: ProviderSummary<AnyProviderKey>[], now = new Date()): ExpiringSecret[] {
  return summaries
    .filter((s) => !s.readable || (s.expiresAt !== null && s.expiresAt.getTime() - now.getTime() < WARN_MS))
    .map((s) => ({ key: s.key, expiresAt: s.expiresAt, unreadable: !s.readable, pendingCertificate: s.pendingCertificate !== null && s.pendingReadable }));
}

const REPLACE = "Use Replace certificate under Sign-in.";
const REPLACEMENT_READY = "replacement certificate is ready: add it to the app registration, then select Check and switch under Sign-in.";

/**
 * What is wrong with one credential, in the words of the staff home and the Health page, around its date (null when
 * none is said). `mailStops`: the portal sends its email with the staff app's certificate (Microsoft 365), so the
 * words say the email stops with it, or has stopped. A parents' app has a button of its own on the staff home, which says
 * what to do: its words only say what is wrong.
 */
export function expiryWords(i: ExpiringSecret, o: { mailStops: boolean; now?: Date }): { before: string; date: Date | null; after: string } {
  if (!usesCertificate(i.key)) {
    return i.unreadable ? { before: "the saved secret can't be read with this server's encryption key. Enter it again.", date: null, after: "" }
      : { before: "the client secret expires ", date: i.expiresAt, after: ". Create a new one and save it." };
  }
  const staff = i.key === "staff-microsoft";
  const next = !staff ? "." : i.pendingCertificate ? `, and a ${REPLACEMENT_READY}` : `. ${REPLACE}`;
  if (i.unreadable) return { before: `the certificate's key can't be read with this server's encryption key${next}`, date: null, after: "" };
  const then = i.pendingCertificate ? `A ${REPLACEMENT_READY}` : REPLACE;
  if (staff && i.expiresAt !== null && i.expiresAt.getTime() <= (o.now ?? new Date()).getTime()) {
    return { before: "the certificate expired ", date: i.expiresAt, after: `, so staff can't sign in with it${o.mailStops ? ", and the portal's email has stopped" : ""}. ${then}` };
  }
  return { before: "the certificate expires ", date: i.expiresAt, after: staff && o.mailStops ? `, and the portal's email stops with it. ${then}` : next };
}

/** An expiry as a calendar date in words, the same day for everyone (its UTC date, as CalendarDate shows it): "November 9, 2028". */
export const expiryDay = (at: Date): string => at.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
/** The same without its year, for a subject: "November 9". */
export const expiryDayShort = (at: Date): string => at.toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" });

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
