// A seller's tokens as Square's OAuth answer gives them (and the relay passes them on as Square gave them): read and
// checked, never trusted for their shape. Pure.

export type SquareTokens = { accessToken: string; refreshToken: string; accessExpiresAt: Date };

const TOKEN = /^[A-Za-z0-9_.\-+/=]{16,2048}$/;
const get = (v: unknown, k: string): unknown => (typeof v === "object" && v !== null ? (v as Record<string, unknown>)[k] : undefined);

/**
 * The tokens of an answer, or null when any is missing or isn't a token: `access_token`, `refresh_token` and
 * `expires_at` (Square's ISO time, at most 31 days ahead, as its access tokens last 30).
 */
export function tokensFrom(body: unknown, now = Date.now()): SquareTokens | null {
  const access = get(body, "access_token"), refresh = get(body, "refresh_token"), expires = get(body, "expires_at");
  if (typeof access !== "string" || !TOKEN.test(access) || typeof refresh !== "string" || !TOKEN.test(refresh) || typeof expires !== "string") return null;
  const at = Date.parse(expires);
  if (!Number.isFinite(at) || at <= now || at > now + 31 * 86_400_000) return null;
  return { accessToken: access, refreshToken: refresh, accessExpiresAt: new Date(at) };
}
