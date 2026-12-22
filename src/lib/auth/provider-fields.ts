/** Staff sign-in's providers. "Provider" alone means these: setup and the staff door never count a parent one. */
export const PROVIDER_KEYS = ["staff-microsoft", "staff-google"] as const;
export type ProviderKey = (typeof PROVIDER_KEYS)[number];
export const isProviderKey = (s: string): s is ProviderKey => (PROVIDER_KEYS as readonly string[]).includes(s);

/** The club's apps for parents' own Google and Microsoft accounts, never the staff ones (the design of 2026-12-21, section 4). */
export const PARENT_PROVIDER_KEYS = ["parent-google", "parent-microsoft"] as const;
export type ParentProviderKey = (typeof PARENT_PROVIDER_KEYS)[number];
export const isParentProviderKey = (s: string): s is ParentProviderKey => (PARENT_PROVIDER_KEYS as readonly string[]).includes(s);

/** Every key a row of `auth_provider` may have. */
export type AnyProviderKey = ProviderKey | ParentProviderKey;

/** `replaced`: a Microsoft save switched to a replacement certificate, so the old one can come off the app registration. */
export type SaveOutcome = { ok: true; replaced?: true } | { ok: false; errors: string[] };

/** The non-secret fields each provider's form has, in display order. */
export const PROVIDER_FIELDS: Record<ProviderKey, readonly ("tenantId" | "clientId")[]> = {
  "staff-microsoft": ["tenantId", "clientId"],
  "staff-google": ["clientId"],
};

/** The sign-ins that use an app-generated certificate instead of a client secret. */
export const CERTIFICATE_PROVIDERS: readonly AnyProviderKey[] = ["staff-microsoft", "parent-microsoft"];
export const usesCertificate = (key: AnyProviderKey) => CERTIFICATE_PROVIDERS.includes(key);
