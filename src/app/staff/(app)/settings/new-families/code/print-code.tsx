"use client";
import { Button } from "@/app/components/ui";

export function PrintCode() {
  return <Button size="lg" onClick={() => window.print()}>Print this code</Button>;
}
