"use client";
import { useEffect, useRef, useState, useTransition } from "react";
import { ActionOutcome, Button, ConfirmDialog, type Confirmed } from "@/app/components/ui";
import { ACTION_FAILED, safely } from "@/app/components/action-error";
import { pinMessageAction, unpinMessageAction } from "./actions";

/**
 * Pin to the top, or Take down from the top, for anyone who may post. `other` is the message pinned now, when that is
 * another: the press then asks first, naming it, and the server replaces only the one named. The answer is drawn here
 * whichever button is there by then, and takes the focus.
 */
export function PinMessage({ messageId, pinned, other }: { messageId: string; pinned: boolean; other: { id: string; title: string } | null }) {
  const [answer, setAnswer] = useState<{ round: number; state: Confirmed } | null>(null);
  const [pending, start] = useTransition();
  const answerRef = useRef<HTMLDivElement>(null);
  useEffect(() => { if (answer) answerRef.current?.focus(); }, [answer]);
  const say = (state: Confirmed) => setAnswer((a) => ({ round: (a?.round ?? 0) + 1, state }));
  const press = (act: () => Promise<Confirmed>) => {
    if (pending) return;
    start(async () => say(await safely(act, { ok: false as const, errors: [ACTION_FAILED] })));
  };
  return (
    <div className="confirm">
      {pinned
        ? <Button variant="tonal" busy={pending} onClick={() => press(() => unpinMessageAction(messageId))}>Take down from the top</Button>
        : other
          ? <ConfirmDialog label="Pin to the top" variant="tonal" answerHere={false} consequence={<>This replaces &quot;{other.title}&quot; at the top.</>}
            act={async () => { const r = await pinMessageAction(messageId, other.id); if (r.ok) say(r); return r; }} />
          : <Button variant="tonal" busy={pending} onClick={() => press(() => pinMessageAction(messageId, null))}>Pin to the top</Button>}
      {answer && <ActionOutcome key={answer.round} state={answer.state} ref={answerRef} />}
    </div>
  );
}
