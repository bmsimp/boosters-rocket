"use client";
import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { safely } from "@/app/components/action-error";
import { Button } from "../../../../components/ui";

/** Check again, on an order waiting for payment: asks once more, then draws the page again with what came back. */
export function CheckAgain({ check }: { check: () => Promise<unknown> }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <Button variant="tonal" busy={pending} onClick={() => { if (!pending) start(async () => { await safely(() => check(), null); router.refresh(); }); }}>
      {pending ? "Checking…" : "Check again"}
    </Button>
  );
}
