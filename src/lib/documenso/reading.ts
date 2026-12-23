import "server-only";
import type { SigningReading } from "@/plugins/types";
import { signingFrameUrl, type Envelope } from "./client";

/** The words Documenso's frame sends when this guardian is done with it (verification, section 4.d). */
const FINISHED = ["document-completed", "document-rejected"] as const;

/** What a document says that isn't there, or isn't the request's own. */
export const gone = (status: "NOT_FOUND" | "NOT_OURS"): SigningReading =>
  ({ state: "gone", status, signedAt: new Map(), anySigned: false, completedAt: null, signingPlace: () => null });

/**
 * What a document's own record says. Pure: what Documenso's API says goes in, the portal's reading comes out.
 * Completion is Documenso's status COMPLETED and nothing else: not `completedAt` (a rejected document has one too) and
 * not every recipient having signed (the sealed copy is made afterwards, by a job that can fail and be run again).
 */
export function readDocument(envelope: Pick<Envelope, "status" | "recipients" | "completedAt" | "deletedAt" | "type">, origin: string): SigningReading {
  const signedAt = new Map(envelope.recipients.map((r) => [String(r.id), r.signingStatus === "SIGNED" ? (r.signedAt ?? null) : null] as const));
  const base = {
    status: envelope.status, signedAt, anySigned: envelope.recipients.some((r) => r.signingStatus === "SIGNED"), completedAt: envelope.completedAt,
    // The token goes only to its own recipient, still named and addressed as the portal made it.
    signingPlace: (signer: { recipientId: string; name: string; email: string }) => {
      const r = envelope.recipients.find((x) => String(x.id) === signer.recipientId);
      if (!r || r.role !== "SIGNER" || r.email.toLowerCase() !== signer.email.toLowerCase() || !r.token) return null;
      return { url: signingFrameUrl(origin, r.token, signer.name), origin, finished: FINISHED };
    },
  };
  if (envelope.type !== "DOCUMENT" || envelope.deletedAt !== null) return { ...base, state: "gone" };
  if (envelope.status === "COMPLETED") return { ...base, state: "complete" };
  if (envelope.status === "REJECTED" || envelope.recipients.some((r) => r.signingStatus === "REJECTED")) return { ...base, state: "declined" };
  if (envelope.status !== "PENDING") return { ...base, state: "gone" }; // DRAFT, CANCELLED, or a word a later Documenso adds
  const signers = envelope.recipients.filter((r) => r.role === "SIGNER");
  return { ...base, state: signers.length > 0 && signers.every((r) => r.signingStatus === "SIGNED") ? "signed" : "waiting" };
}
