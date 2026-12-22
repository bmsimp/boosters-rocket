import { describe, it, expect } from "vitest";
import { leftOf, offerUpTo, orderWords, priceFrom, sourceText, taxOf, MAX_QUANTITY } from "@/lib/store/rules";
import { payWords } from "@/lib/store/where";
import type { Plugin } from "@/plugins/types";

describe("the store's rules", () => {
  it("says what is left of a size, never below 0, and offers no more than that", () => {
    expect(leftOf({ stock: null, held: 4 })).toBeNull();
    expect(leftOf({ stock: 5, held: 2 })).toBe(3);
    expect(leftOf({ stock: 1, held: 3 })).toBe(0);
    expect(offerUpTo({ stock: null, held: 0 })).toBe(MAX_QUANTITY);
    expect(offerUpTo({ stock: 7, held: 4 })).toBe(3);
  });
  it("reads each order state in words, a paid one by whether it was picked up", () => {
    expect(orderWords("paid", false).words).toBe("Ready to pick up");
    expect(orderWords("paid", true).words).toBe("Picked up");
    expect(orderWords("table", false).words).toBe("Pay at the booster table");
    expect(orderWords("waiting", false).words).toBe("Waiting for payment");
  });
  it("names an item's price from its lowest", () => {
    const money = (c: number) => `$${(c / 100).toFixed(2)}`;
    expect(priceFrom([1800, 2000], money)).toBe("From $18.00");
    expect(priceFrom([800, 800], money)).toBe("$8.00");
    expect(priceFrom([], money)).toBe("");
  });
  it("keeps a source's text tidy and short, as text", () => {
    expect(sourceText("  Hoodie\u0007  \t  blue ", 200)).toBe("Hoodie blue");
    expect(sourceText("A\u0000B\u001F", 10)).toBe("AB");
    expect(sourceText("<script>x</script>", 200)).toBe("<script>x</script>");
    expect(sourceText("abcdef", 3)).toBe("abc");
    expect(sourceText(42, 10)).toBe("");
  });
  it("reads an order's sales tax as added, included, none or not known", () => {
    expect(taxOf({ totalCents: 7600, takenCents: 8166, taxCents: 566 })).toEqual({ takenCents: 8166, taxCents: 566, added: true });
    expect(taxOf({ totalCents: 7600, takenCents: 7600, taxCents: 530 })).toEqual({ takenCents: 7600, taxCents: 530, added: false });
    expect(taxOf({ totalCents: 7600, takenCents: 7600, taxCents: 0 })).toEqual({ takenCents: 7600, taxCents: 0, added: false });
    expect(taxOf({ totalCents: 7600, takenCents: 7600, taxCents: null })).toBeNull();
    expect(taxOf({ totalCents: 7600, takenCents: null, taxCents: null })).toBeNull();
  });
  it("words the checkout by where the family pays", () => {
    const square = { name: "Square" } as Plugin;
    expect(payWords({ kind: "provider", plugin: square }, 5800)).toEqual({ button: "Pay $58.00 on Square", line: "You'll pay on Square's secure page, then come back here." });
    // The page may add sales tax: no amount the family may not end up paying.
    expect(payWords({ kind: "provider", plugin: square }, 5800, true)).toEqual({ button: "Pay on Square", line: "You'll pay on Square's secure page, which adds any sales tax before you pay. Then you'll come back here." });
    expect(payWords({ kind: "accounting", plugin: square }, 5800).button).toBe("Pay $58.00 online");
    expect(payWords({ kind: "table" }, 5800).button).toBe("Order now, pay at the booster table");
  });
});
