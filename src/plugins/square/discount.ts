// A discount code's money off, on Square (docs/superpowers/specs/2026-12-22-store-discount-codes-design.md, section 6):
// a discount of its own for each line the code takes something off, a fixed amount named with the code's word, which that
// line alone names. The cents of each are the core's (splitDiscount()), so Square splits nothing and works out only the
// tax, on what is left. The discount's whole shape is here, so what a sandbox order shows changes one place. Square is
// told the word and the cents: never the code's id or its rules. Pure.
import type { StoreCheckoutDiscount } from "@/plugins/types";
import { field, usdCents } from "./api";

const uidOf = (line: number) => `code-line-${line}`;

/** What the order carries for its discount, and what each line does: nothing at all with no code, so the request is as it was. */
export function squareDiscount(d: StoreCheckoutDiscount | null): { order: object; line: (line: number) => object } {
  const on = (d?.on ?? []).filter((o) => o.cents > 0);
  if (!d || on.length === 0) return { order: {}, line: () => ({}) };
  return {
    order: { discounts: on.map((o) => ({ uid: uidOf(o.line), name: d.words, type: "FIXED_AMOUNT", amount_money: { amount: o.cents, currency: "USD" }, scope: "LINE_ITEM" })) },
    line: (line) => (on.some((o) => o.line === line) ? { applied_discounts: [{ discount_uid: uidOf(line) }] } : {}),
  };
}

/** Whether what came off the order Square made is the code's cents: none, or 0, with no code. */
export function cameOffAsAsked(made: unknown, d: StoreCheckoutDiscount | null): boolean {
  const off = field(made, "total_discount_money");
  return (off === undefined || off === null ? 0 : usdCents(off)) === (d?.cents ?? 0);
}
