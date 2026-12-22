import { formatMoney } from "@/lib/cents";
import type { taxOf } from "@/lib/store/rules";

/** An order's Total in a staff table: what the store service took, with the sales tax in it under that; the order's own total while that isn't known. */
export function OrderTotal({ totalCents, tax }: { totalCents: number; tax: ReturnType<typeof taxOf> }) {
  if (!tax) return formatMoney(totalCents);
  return <>{formatMoney(tax.takenCents)}{tax.taxCents > 0 && <span className="when">{formatMoney(tax.taxCents)} sales tax</span>}</>;
}
