import { createHash, randomUUID } from "node:crypto";

/**
 * Intuit's `requestid` for a write (docs/agents/quickbooks-writes.md, "A request ID on every write"): the same ID only
 * for the same request. A write's caller keeps one key for the change it is making (`write_queue.request_key` for a
 * queued write, a variable for a write tried once), and the ID sent is that key and exactly what is sent, hashed: the
 * same key and the same request give the same ID (a 401's resend, a queue's retry of an unchanged request), and any
 * change to the request (a new SyncToken after a read, a changed name) gives a new one, so Intuit never answers a
 * request with an earlier, different request's result. The ID carries nothing about a family: it is a hash, in the form
 * of a UUID, 36 characters, under Intuit's limit of 50.
 */

/** A new key, for a change the portal starts making. */
export const newRequestKey = (): string => randomUUID();

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** Whether a request ID is one the portal makes: a lower-case UUID. The client sends no other (`QboWriteOptions.requestId`). */
export const isRequestId = (v: unknown): v is string => typeof v === "string" && UUID.test(v);

/** `v` as JSON with every object's keys in order, so a request read back from jsonb (which reorders keys) hashes as it was written. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map((x) => (x === undefined ? "null" : canonical(x))).join(",")}]`;
  if (typeof v === "object" && v !== null) {
    // Only plain objects: a Date, a Map or a Set would hash as {} whatever it held, so two requests could share an ID.
    if (Object.getPrototypeOf(v) !== Object.prototype && Object.getPrototypeOf(v) !== null) throw new TypeError("A request ID is made from plain values only.");
    const entries = Object.entries(v as Record<string, unknown>).filter(([, x]) => x !== undefined).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, x]) => `${JSON.stringify(k)}:${canonical(x)}`).join(",")}}`;
  }
  return JSON.stringify(v) ?? "null";
}

/**
 * The request ID of one write: `key`, the write's kind (`customer.rename`, `invoice.void`, ...) and the arguments its
 * client function is called with, everything its body and address are made from. Pure.
 */
export function requestIdOf(key: string, write: string, args: unknown): string {
  const hex = createHash("sha256").update(`${key}\n${write}\n${canonical(args)}`).digest("hex");
  // Laid out as a UUID of version 8 (one made by the application's own rule), variant 10.
  const variant = ((parseInt(hex[16]!, 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
