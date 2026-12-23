"use client";
import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ACTION_FAILED, safely } from "@/app/components/action-error";
import type { Checked } from "@/lib/dues/mine";
import { ActionOutcome, Button, LinkButton } from "../../../../components/ui";
import { cancelDuesAction, checkDuesAction } from "../actions";

/** What a parent can do with a payment still open: ask the service again, go back to its page, or cancel it. Each press draws the page again with what came back. */
export function PaymentButtons({ paymentId, payUrl, service }: { paymentId: string; payUrl: string | null; service: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [doing, setDoing] = useState<"check" | "cancel" | null>(null);
  const [answer, setAnswer] = useState<Checked | null>(null);
  const focus = useRef<HTMLDivElement>(null);
  const press = (what: "check" | "cancel", act: () => Promise<Checked>) => {
    if (pending) return;
    setDoing(what);
    start(async () => {
      const r = await safely(act, { ok: false as const, errors: [ACTION_FAILED] });
      setAnswer(r);
      requestAnimationFrame(() => focus.current?.focus());
      router.refresh();
    });
  };
  return (
    <div className="stack">
      <ActionOutcome state={answer} ref={focus} />
      <Button size="lg" busy={pending && doing === "check"} aria-disabled={pending || undefined} onClick={() => press("check", () => checkDuesAction(paymentId))}>{pending && doing === "check" ? "Checking…" : "Check again"}</Button>
      {payUrl && <LinkButton variant="outlined" plain href={payUrl}>Go back to {service}</LinkButton>}
      <Button variant="text" busy={pending && doing === "cancel"} aria-disabled={pending || undefined} onClick={() => press("cancel", () => cancelDuesAction(paymentId))}>{pending && doing === "cancel" ? "Canceling…" : "Cancel this payment"}</Button>
    </div>
  );
}
