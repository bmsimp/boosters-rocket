// What a browser's passkey prompt answered, read as untrusted before the passkey library sees it. Written for the staff
// door on its own, as section 8 of the staff sign-in spec asks: the parents' readers are in src/lib/parents/, and a
// mistake in shared code would open both doors. Pure.

type Fields = Record<string, number>;
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
/** The most an answer may be, as JSON: a browser's assertion is under 2 KiB, a registration a few. */
const MOST_ASSERTION = 16 * 1024;
const MOST_REGISTRATION = 32 * 1024;
const TOP: Fields = { id: 1024, rawId: 1024, type: 32, authenticatorAttachment: 32 };
const ASSERTED: Fields = { clientDataJSON: 8192, authenticatorData: 4096, signature: 1024, userHandle: 1024 };
const REGISTERED: Fields = { clientDataJSON: 8192, attestationObject: 16384, authenticatorData: 8192, publicKey: 4096 };

/** Every field a known one and a string of at most its length, copied into a fresh object; null for anything else. */
function bounded(v: Record<string, unknown>, fields: Fields, required: string[], skip: string[] = []): Record<string, string> | null {
  const out: Record<string, string> = {};
  for (const [k, value] of Object.entries(v)) {
    if (skip.includes(k)) continue;
    if (!Object.hasOwn(fields, k) || typeof value !== "string" || value.length > fields[k]!) return null;
    out[k] = value;
  }
  return required.every((k) => k in out) ? out : null;
}

function top(raw: unknown, most: number): { fields: Record<string, string>; response: Record<string, unknown> } | null {
  if (!isRecord(raw) || !isRecord(raw.response)) return null;
  try { if (JSON.stringify(raw).length > most) return null; } catch { return null; }
  const fields = bounded(raw, TOP, ["id", "rawId", "type"], ["response"]);
  return fields && fields.type === "public-key" ? { fields, response: raw.response } : null;
}

export type StaffAssertion = { id: string; rawId: string; type: string; response: { clientDataJSON: string; authenticatorData: string; signature: string; userHandle?: string } };

/** A sign-in's answer, or null. */
export function readStaffAssertion(raw: unknown): StaffAssertion | null {
  const t = top(raw, MOST_ASSERTION);
  const response = t && bounded(t.response, ASSERTED, ["clientDataJSON", "authenticatorData", "signature"]);
  if (!t || !response || !/^[A-Za-z0-9_-]+={0,2}$/.test(response.authenticatorData!)) return null;
  return { ...t.fields, response } as StaffAssertion;
}

/** Whether the signed authenticator data says the person was present (0x01) and verified by face, fingerprint or PIN (0x04). */
export function presentAndVerified(authenticatorData: string): boolean {
  const bytes = Buffer.from(authenticatorData, "base64url");
  return bytes.length >= 37 && (bytes[32]! & 0x05) === 0x05;
}

export type StaffRegistration = { id: string; response: { transports?: string[] } & Record<string, unknown> } & Record<string, unknown>;

/** A new passkey's answer, or null. Two of its fields aren't strings: `transports`, a short list, and `publicKeyAlgorithm`, a whole number. */
export function readStaffRegistration(raw: unknown): StaffRegistration | null {
  const t = top(raw, MOST_REGISTRATION);
  if (!t) return null;
  const { transports, publicKeyAlgorithm, ...rest } = t.response;
  if (transports !== undefined && !(Array.isArray(transports) && transports.length <= 8 && transports.every((x) => typeof x === "string" && x.length <= 32))) return null;
  if (publicKeyAlgorithm !== undefined && !Number.isInteger(publicKeyAlgorithm)) return null;
  const response = bounded(rest, REGISTERED, ["clientDataJSON", "attestationObject"]);
  if (!response) return null;
  return { ...t.fields, id: t.fields.id!, response: { ...response, ...(transports ? { transports: [...transports] as string[] } : {}), ...(publicKeyAlgorithm !== undefined ? { publicKeyAlgorithm } : {}) } };
}
