"use client";
import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { safely } from "@/app/components/action-error";
import { ActionOutcome, Button, LinkButton, Notice } from "@/app/components/ui";
import { SHOP_FAILED } from "../../browser-bag";

type Checked = { ok: true; message: string; waiting?: true } | { ok: false; errors: string[] };

/** Check again, and the way back to the payment page, on an order waiting for payment. The page is drawn again with what came back; a refusal, or an order still not paid, is said in place. */
export function CheckAgain({ check, payUrl }: { check: () => Promise<Checked>; payUrl: string | null }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [answer, setAnswer] = useState<Checked | null>(null);
  const focus = useRef<HTMLDivElement>(null);
  const press = () => { if (!pending) start(async () => {
    const r = await safely(() => check(), { ok: false, errors: [SHOP_FAILED] } as Checked);
    const say = !r.ok || Boolean(r.waiting);
    setAnswer(say ? r : null);
    if (say) requestAnimationFrame(() => focus.current?.focus());
    router.refresh();
  }); };
  return (
    <>
      <div className="box-foot">
        <Button variant="tonal" busy={pending} onClick={press}>{pending ? "Checking…" : "Check again"}</Button>
        {payUrl && <LinkButton variant="text" plain href={payUrl}>Go back to the payment page</LinkButton>}
      </div>
      {answer && (answer.ok ? <Notice tone="info" ref={focus} tabIndex={-1}>{answer.message}</Notice> : <ActionOutcome state={answer} ref={focus} />)}
    </>
  );
}
