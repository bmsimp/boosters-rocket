"use client";
import { Button } from "@/app/components/ui";

/** Opens the browser's own print, which can also save the page as a file. */
export function PrintButton() {
  return <Button variant="outlined" onClick={() => window.print()}>Print the signed form</Button>;
}
