"use client";
import { useTransition } from "react";
import { Button, ConfirmDialog, type Confirmed } from "@/app/components/ui";
import { usePageAnswer } from "@/app/components/page-answer";
import { ACTION_FAILED, safely } from "@/app/components/action-error";
import { pinMessageAction, unpinMessageAction } from "./actions";

/**
 * Pin to the top, or Take down from the top, for anyone who may post. `other` is the message pinned now, when that is
 * another: the press then asks first, naming it, and the server replaces only the one named. The answer is drawn under
 * the page's head (PageAnswer), so the head's buttons stay together and it outlives the one pressed.
 */
export function PinMessage({ messageId, pinned, other }: { messageId: string; pinned: boolean; other: { id: string; title: string } | null }) {
  const say = usePageAnswer();
  const [pending, start] = useTransition();
  const press = (act: () => Promise<Confirmed>) => {
    if (pending) return;
    start(async () => { const r = await safely(act, { ok: false as const, errors: [ACTION_FAILED] }); say?.(r); });
  };
  if (pinned) return <Button variant="tonal" busy={pending} onClick={() => press(() => unpinMessageAction(messageId))}>Take down from the top</Button>;
  if (!other) return <Button variant="tonal" busy={pending} onClick={() => press(() => pinMessageAction(messageId, null))}>Pin to the top</Button>;
  return (
    <ConfirmDialog label="Pin to the top" variant="tonal" answerHere={false} consequence={<>This replaces &quot;{other.title}&quot; at the top.</>}
      act={async () => { const r = await pinMessageAction(messageId, other.id); if (r.ok) say?.(r); return r; }} />
  );
}
