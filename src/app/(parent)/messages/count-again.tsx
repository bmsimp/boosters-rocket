"use client";
import { useEffect } from "react";
import { useRouter } from "next/navigation";

/**
 * Drawn on a message this opening marked read. The frame keeps what it drew when the browser moves between pages, and on a
 * full load it counts beside the page, so More would go on counting this message: the page's data is read once more, and
 * the message, no longer new, draws this no longer.
 */
export function CountAgain() {
  const router = useRouter();
  useEffect(() => { router.refresh(); }, [router]);
  return null;
}
