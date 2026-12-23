import { formatMoney } from "@/lib/cents";
import type { taxOf } from "@/lib/store/rules";

/**
 * An order's Total in a staff table: what the store service took, or the order's own total while that isn't known; under
 * it the discount code and what it took off, where the page shows codes, then what shipping cost, on To ship, and the sales tax in what was taken.
 */
export function OrderTotal({ totalCents, tax, discount = null, shipCents = null }: { totalCents: number; tax: ReturnType<typeof taxOf>; discount?: { words: string; cents: number } | null; shipCents?: number | null }) {
  return (
    <>
      {formatMoney(tax ? tax.takenCents : totalCents)}
      {discount && <span className="when">{discount.words}, −{formatMoney(discount.cents)}</span>}
      {shipCents !== null && <span className="when">{formatMoney(shipCents)} shipping</span>}
      {tax && tax.taxCents > 0 && <span className="when">{formatMoney(tax.taxCents)} sales tax</span>}
    </>
  );
}
