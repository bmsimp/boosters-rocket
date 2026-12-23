"use client";
import { useRouter } from "next/navigation";
import { ConfirmDialog } from "@/app/components/ui";
import { deleteScheduledAction } from "../../actions";

/** Deletes a scheduled message, asking first; then back to Messages, since its page is gone. Given only its id. */
export function DeleteScheduled({ id }: { id: string }) {
  const router = useRouter();
  return (
    <ConfirmDialog label="Delete this scheduled message" consequence="It won't post, and it can't be brought back." cancelLabel="Keep it"
      act={async () => {
        const r = await deleteScheduledAction(id);
        if (r.ok) router.push("/staff/messages");
        return r;
      }} />
  );
}
