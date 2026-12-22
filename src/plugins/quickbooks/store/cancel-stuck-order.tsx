"use client";
import { ACTION_FAILED, safely } from "@/app/components/action-error";
import { usePageAnswer } from "@/app/components/page-answer";
import { ConfirmDialog } from "@/app/components/ui";

type Done = { ok: true; message: string } | { ok: false; errors: string[] };

/**
 * Cancel this order's press and confirm (./close-press.tsx). Its answer, a refusal too, is drawn under the page's head
 * and the dialog closed: either may take the order's row or this button away (cancelled, or its invoice found again).
 */
export function CancelStuckOrder({ familyName, act }: { familyName: string; act: () => Promise<Done> }) {
  const sayOnPage = usePageAnswer();
  return (
    <ConfirmDialog label="Cancel this order" context={familyName} variant="danger" size="sm" cancelLabel="Keep the order" busyLabel="Cancelling…" answerHere={sayOnPage === null}
      consequence="QuickBooks has no invoice for this order. Its items go back in the store, and the family sees it as cancelled."
      act={async (): Promise<Done> => {
        const r = await safely(() => act(), { ok: false, errors: [ACTION_FAILED] } as Done);
        if (sayOnPage === null) return r;
        sayOnPage(r);
        return { ok: true, message: "" }; // The answer is on the page: this only closes the dialog.
      }} />
  );
}
