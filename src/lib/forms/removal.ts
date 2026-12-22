// What stands in the way of removing a form requirement (src/lib/seasons/setup.ts): a document was made for it, or a
// guardian signed it in the portal, even on a request started again since. A request nobody has opened holds nothing,
// and goes with the requirement, as the words of a form nobody has signed do.
import "server-only";
import { and, count, eq, exists, inArray, isNotNull, isNull, ne, or } from "drizzle-orm";
import type { Tx } from "@/lib/db/client";
import { formSignature, formVersion, signatureRequest } from "@/lib/db/schema";

/** How many forms of these requirements have a document made, signed or not, or a signature made in the portal: history a removal would destroy. */
export async function formsHolding(requirementIds: readonly string[], tx: Tx): Promise<number> {
  if (requirementIds.length === 0) return 0;
  const [n] = await tx.select({ n: count() }).from(signatureRequest)
    .where(and(inArray(signatureRequest.requirementId, [...requirementIds]), or(isNotNull(signatureRequest.envelopeId), ne(signatureRequest.state, "not_opened"),
      exists(tx.select({ id: formSignature.id }).from(formSignature).where(eq(formSignature.requestId, signatureRequest.id))))));
  return n?.n ?? 0;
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
