/**
 * The browser side of staff passkeys (the staff sign-in spec): the passkey library's own ceremonies
 * (staffAuthClient, @better-auth/passkey/client), which ask for the options and run the browser's prompt, each with its
 * one verify request kept from the library's own path, which is off. No imports, so the client components and a unit
 * test read the same code; written for the staff door alone, as the rest of its sign-in is.
 */

/** The portal's own check of a staff passkey. */
export const STAFF_PASSKEY_CHECK = "/api/auth/staff/portal-passkey/check";

/** `fetchOptions` for a sign-in: the verify request goes to the portal's check, on this page's origin, unchanged otherwise. */
export function toStaffCheck(origin: string) {
  return { onRequest: <C extends { url: URL | string }>(context: C): C => ({ ...context, url: new URL(STAFF_PASSKEY_CHECK, origin) }) };
}

/** `fetchOptions` for a new passkey: the browser's answer is given to `act`, the link's server action, and nothing is fetched. */
export function toSetUpAction<R>(act: (response: unknown) => Promise<R>) {
  return {
    customFetchImpl: async (_url: unknown, init?: { body?: unknown }): Promise<Response> => {
      const sent = JSON.parse(String(init?.body ?? "null")) as { response?: unknown } | null;
      return Response.json(await act(sent?.response ?? null));
    },
  };
}

/** Whether this browser can use a passkey (`get`) or add one (`create`). */
export function passkeysWork(w: { PublicKeyCredential?: unknown; navigator?: { credentials?: { get?: unknown; create?: unknown } } }, how: "get" | "create"): boolean {
  return typeof w.PublicKeyCredential === "function" && typeof w.navigator?.credentials?.[how] === "function";
}

export type Ceremony<T> = { kind: "answer"; body: T } | { kind: "cancelled" } | { kind: "failed"; status: number | null };
/** What a ceremony came to: the portal's answer (always with `ok`), the person or the browser stopping it, or no answer to read. */
export function readCeremony<T>(r: { data?: unknown; error?: { code?: unknown; status?: unknown } | null } | null | undefined): Ceremony<T> {
  if (r?.error) {
    const { code, status } = r.error;
    if (typeof code === "string" && (code === "AUTH_CANCELLED" || code.startsWith("ERROR_"))) return { kind: "cancelled" };
    return { kind: "failed", status: typeof status === "number" ? status : null };
  }
  const body = r?.data;
  return typeof body === "object" && body !== null && "ok" in body ? { kind: "answer", body: body as T } : { kind: "failed", status: null };
}
