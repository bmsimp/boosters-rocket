// What stands in the way of removing a form requirement, or the season it is in (src/lib/seasons/setup.ts): a document
// was made for it. A request nobody has opened holds nothing, and goes with the requirement.
import "server-only";
import { and, count, eq, gt, inArray, isNotNull, isNull, ne, or } from "drizzle-orm";
import type { Tx } from "@/lib/db/client";
import { signatureConsent, signatureRequest, signedFormEvidence } from "@/lib/db/schema";
import { CLAIM_MS } from "./requests";

/** How many forms of these requirements have a document made, signed or not: history a removal would destroy. */
export async function formsHolding(requirementIds: readonly string[], tx: Tx): Promise<number> {
  if (requirementIds.length === 0) return 0;
  const [n] = await tx.select({ n: count() }).from(signatureRequest)
    .where(and(inArray(signatureRequest.requirementId, [...requirementIds]), or(isNotNull(signatureRequest.envelopeId), ne(signatureRequest.state, "not_opened"))));
  return n?.n ?? 0;
}

/**
 * Whether a season with these requirements must be kept for its forms: a document was made for one, one is being made
 * right now (a parent's open holds the request, claim()), a guardian agreed to sign one (a form started again has no
 * document, and keeps who agreed), or a signed form's evidence names one of them.
 */
export async function seasonFormsHeld(requirementIds: readonly string[], tx: Tx): Promise<boolean> {
  if (requirementIds.length === 0) return false;
  const ids = [...requirementIds];
  if ((await formsHolding(ids, tx)) > 0) return true;
  const [making] = await tx.select({ id: signatureRequest.id }).from(signatureRequest)
    .where(and(inArray(signatureRequest.requirementId, ids), gt(signatureRequest.preparingAt, new Date(Date.now() - CLAIM_MS)))).limit(1);
  if (making) return true;
  const [agreed] = await tx.select({ id: signatureConsent.id }).from(signatureConsent).innerJoin(signatureRequest, eq(signatureRequest.id, signatureConsent.requestId))
    .where(inArray(signatureRequest.requirementId, ids)).limit(1);
  if (agreed) return true;
  const [kept] = await tx.select({ id: signedFormEvidence.id }).from(signedFormEvidence).where(inArray(signedFormEvidence.requirementId, ids)).limit(1);
  return kept !== undefined;
}

/** Holds these requirements' requests until the transaction ends, so no parent's open can start making a document for one. */
export async function lockRequests(requirementIds: readonly string[], tx: Tx): Promise<void> {
  if (requirementIds.length === 0) return;
  await tx.select({ id: signatureRequest.id }).from(signatureRequest).where(inArray(signatureRequest.requirementId, [...requirementIds])).orderBy(signatureRequest.id).for("update");
}

/** Deletes the requests of these requirements that nothing was ever made for, so the requirements themselves can go. */
export async function dropUnopenedForms(requirementIds: readonly string[], tx: Tx): Promise<void> {
  if (requirementIds.length === 0) return;
  await tx.delete(signatureRequest).where(and(inArray(signatureRequest.requirementId, [...requirementIds]), isNull(signatureRequest.envelopeId), eq(signatureRequest.state, "not_opened")));
}

/** The refusal staff read, for a step or a requirement by name. */
export const formsHoldingWords = (name: string, held: number): string =>
  `${name} can't be removed: ${held === 1 ? "a form has" : `${held} forms have`} been made for families to sign. Make it optional so it no longer holds the step open, or keep it.`;
