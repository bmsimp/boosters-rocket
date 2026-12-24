// The documents left for the worker to withdraw in their signing service (form_withdrawal), each with why: a
// transaction can't call the service, or the service didn't answer. Parent code, as every module of this folder.
import "server-only";
import type { Tx } from "@/lib/db/client";
import { formWithdrawal, type SignedIn, type WithdrawalReason } from "@/lib/db/schema";

/**
 * What the service is told when it cancels a document, for each reason. It may show the words to whoever has the
 * document open, so they name no one and never say that a guardian was removed or blocked.
 */
export const WITHDRAWAL_WORDS: Record<WithdrawalReason, string> = {
  student_moved: "Started again for another family",
  signer_gone: "Started again for the family's guardians as they are now",
  signed_in_portal: "The club now has this form signed in the portal",
  not_asked_for: "The club no longer asks for this form",
  never_finished: "Never finished being made",
};

/** The one way into the queue, in the caller's transaction. A document already waiting keeps its first reason. */
export async function leaveToWithdraw(tx: Tx, left: { signedIn: SignedIn; documentId: string; anySigned: boolean; reason: WithdrawalReason }): Promise<void> {
  await tx.insert(formWithdrawal).values(left).onConflictDoNothing();
}
