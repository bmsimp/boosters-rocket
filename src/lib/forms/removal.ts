// What stands in the way of removing a form requirement, or the season it is in (src/lib/seasons/setup.ts): a document
// was made for it, or a guardian signed it in the portal, even on a request started again since. A request nobody has
// opened holds nothing, and goes with the requirement, as the words of a form nobody has signed do.
import "server-only";
import { and, count, desc, eq, exists, gt, inArray, isNotNull, isNull, ne, or } from "drizzle-orm";
import type { Tx } from "@/lib/db/client";
import { formSignature, formVersion, signatureConsent, signatureRequest, signedFormEvidence } from "@/lib/db/schema";
import { CLAIM_MS } from "./requests";

/** How many forms of these requirements have a document made, signed or not, or a signature made in the portal: history a removal would destroy. */
export async function formsHolding(requirementIds: readonly string[], tx: Tx): Promise<number> {
  if (requirementIds.length === 0) return 0;
  const [n] = await tx.select({ n: count() }).from(signatureRequest)
    .where(and(inArray(signatureRequest.requirementId, [...requirementIds]), or(isNotNull(signatureRequest.envelopeId), ne(signatureRequest.state, "not_opened"),
      exists(tx.select({ id: formSignature.id }).from(formSignature).where(eq(formSignature.requestId, signatureRequest.id))))));
  return n?.n ?? 0;
}

/**
 * Whether a season with these requirements must be kept for its forms: a document was made for one or a guardian
 * signed one in the portal (formsHolding()), one is being made right now (a parent's open holds the request, claim()), a guardian agreed to sign one (a form started again has no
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

/** The newest saved words of these forms, by the requirement's id, as an audit row names them: the version and its hash, as `forms.words.save` recorded them. */
export async function wordsHeld(requirementIds: readonly string[], tx: Tx): Promise<Map<string, { version: number; versionId: string; sha256: string }>> {
  if (requirementIds.length === 0) return new Map();
  const rows = await tx.selectDistinctOn([formVersion.requirementId], { requirementId: formVersion.requirementId, version: formVersion.n, versionId: formVersion.id, sha256: formVersion.sha256 })
    .from(formVersion).where(inArray(formVersion.requirementId, [...requirementIds])).orderBy(formVersion.requirementId, desc(formVersion.n));
  return new Map(rows.map(({ requirementId, ...v }) => [requirementId, v]));
}

/** Deletes the requests of these requirements that nothing was ever made for, and their unsigned words, so the requirements themselves can go. Asked after formsHolding() found nothing. */
export async function dropUnopenedForms(requirementIds: readonly string[], tx: Tx): Promise<void> {
  if (requirementIds.length === 0) return;
  await tx.delete(signatureRequest).where(and(inArray(signatureRequest.requirementId, [...requirementIds]), isNull(signatureRequest.envelopeId), eq(signatureRequest.state, "not_opened")));
  await tx.delete(formVersion).where(inArray(formVersion.requirementId, [...requirementIds]));
}

/** The refusal staff read, for a step or a requirement by name. */
export const formsHoldingWords = (name: string, held: number): string =>
  `${name} can't be removed: ${held === 1 ? "a form has" : `${held} forms have`} been made for families to sign. Make it optional so it no longer holds the step open, or keep it.`;
