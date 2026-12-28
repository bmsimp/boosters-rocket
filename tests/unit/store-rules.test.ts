import { describe, it, expect } from "vitest";
import { bagStamp, discountOf, leftOf, offerUpTo, orderWords, priceFrom, sourceText, splitDiscount, taxOf, MAX_QUANTITY } from "@/lib/store/rules";
import { payWords } from "@/lib/store/where";
import type { Plugin } from "@/plugins/types";
import { cantBeFreeWords, codeSentence, typedOff } from "@/lib/store/code-words";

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
    // With a discount: $76.00 of lines less $5.00 is the order's total, and the tax is added to that, or in it.
    expect(taxOf({ totalCents: 7100, takenCents: 7668, taxCents: 568 })).toEqual({ takenCents: 7668, taxCents: 568, added: true });
    expect(taxOf({ totalCents: 7100, takenCents: 7100, taxCents: 541 })).toEqual({ takenCents: 7100, taxCents: 541, added: false });
    expect(taxOf({ totalCents: 7600, takenCents: 7600, taxCents: 0 })).toEqual({ takenCents: 7600, taxCents: 0, added: false });
    expect(taxOf({ totalCents: 7600, takenCents: 7600, taxCents: null })).toBeNull();
    expect(taxOf({ totalCents: 7600, takenCents: null, taxCents: null })).toBeNull();
  });
  it("words the checkout by where the family pays", () => {
    const square = { name: "Square" } as Plugin;
    expect(payWords({ kind: "provider", plugin: square }, 5800)).toEqual({ button: "Pay $58.00 on Square", line: "You'll pay on Square's secure page, then come back here." });
    // The page may add sales tax: no amount the family may not end up paying.
    expect(payWords({ kind: "provider", plugin: square }, 5800, true)).toEqual({ button: "Pay on Square", line: "You'll pay on Square's secure page, which adds any sales tax before you pay. Then you'll come back here." });
    // Two flags side by side: free alone, and free with taxed, both say there is nothing to pay.
    const nothing = { button: "Place your order", line: "There's nothing to pay." };
    expect(payWords({ kind: "provider", plugin: square }, 0, false, true)).toEqual(nothing);
    expect(payWords({ kind: "provider", plugin: square }, 0, true, true)).toEqual(nothing);
    expect(payWords({ kind: "accounting", plugin: square }, 5800).button).toBe("Pay $58.00 online");
    expect(payWords({ kind: "table" }, 5800).button).toBe("Order now, pay at the booster table");
  });
});

describe("a discount code's arithmetic (the discount codes spec, section 4)", () => {
  const lines = [{ itemId: "hoodie", cents: 6400 }, { itemId: "ticket", cents: 1200 }];
  const amount = (amountCents: number, itemIds: string[] | null = null) => ({ kind: "amount" as const, amountCents, percent: null, itemIds });
  const percent = (n: number, itemIds: string[] | null = null) => ({ kind: "percent" as const, amountCents: null, percent: n, itemIds });
  it("takes an amount off once an order, never more than what it applies to costs", () => {
    expect(discountOf(amount(500), lines)).toBe(500);
    expect(discountOf(amount(5000, ["ticket"]), lines)).toBe(1200);
    expect(discountOf(amount(100000), lines)).toBe(7600);
  });
  it("takes a percentage of all it applies to together, rounded once to the nearest cent", () => {
    // 10% of $0.35 three times is $0.105, 11 cents: rounding each line would make 12.
    expect(discountOf(percent(10), [{ itemId: "a", cents: 35 }, { itemId: "b", cents: 35 }, { itemId: "c", cents: 35 }])).toBe(11);
    expect(discountOf(percent(10, ["hoodie"]), lines)).toBe(640);
    expect(discountOf(percent(100), lines)).toBe(7600);
  });
  it("doesn't work with none of its items there, nor on an empty bag, nor when it rounds to nothing", () => {
    expect(discountOf(amount(500, ["scarf"]), lines)).toBe(0);
    expect(discountOf(percent(50), [])).toBe(0);
    expect(discountOf(percent(1), [{ itemId: "a", cents: 49 }])).toBe(0);
  });
  it("makes an order left with under 50 cents free, and one left with 50 cents not", () => {
    expect(discountOf(amount(951), [{ itemId: "a", cents: 1000 }])).toBe(1000);
    expect(discountOf(amount(950), [{ itemId: "a", cents: 1000 }])).toBe(950);
  });
  it("splits its cents over the lines it is on to the cent, by what each costs, the cents left over to the largest remainders", () => {
    const on = (...cents: number[]) => cents.map((c) => ({ cents: c, on: true }));
    expect(splitDiscount(500, on(6400, 1200))).toEqual([421, 79]);
    // Equal lines and a cent over: the first in the bag has it, every time.
    expect(splitDiscount(100, on(1800, 1800, 1800))).toEqual([34, 33, 33]);
    expect(splitDiscount(2, on(1800, 1800, 2000))).toEqual([1, 0, 1]);
    expect(splitDiscount(500, [{ cents: 3800, on: true }, { cents: 600, on: false }, { cents: 3800, on: true }])).toEqual([250, null, 250]);
    // More than its own lines cost: the rest, under 50 cents, made the order free, so every line goes to nothing.
    expect(splitDiscount(1230, [{ cents: 1200, on: true }, { cents: 30, on: false }])).toEqual([1200, 30]);
    expect(() => splitDiscount(1231, [{ cents: 1200, on: true }, { cents: 30, on: false }])).toThrow();
  });
  it("splits any bag so the parts add up exactly and none is more than its line", () => {
    let seed = 7;
    const next = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
    for (let t = 0; t < 500; t++) {
      const lines = Array.from({ length: 1 + next(12) }, (_, i) => ({ cents: 1 + next(500_000), on: i === 0 || next(3) > 0 }));
      const most = lines.reduce((n, l) => n + (l.on ? l.cents : 0), 0), cents = 1 + next(most);
      const parts = splitDiscount(cents, lines);
      expect(parts.reduce<number>((n, c) => n + (c ?? 0), 0)).toBe(cents);
      parts.forEach((c, i) => { expect(c === null).toBe(!lines[i]!.on); expect(c ?? 0).toBeLessThanOrEqual(lines[i]!.cents); expect(c ?? 0).toBeGreaterThanOrEqual(0); });
    }
  });
  it("is in the bag's stamp, with its cents, and a bag with none keeps the stamp it had", () => {
    const bag = [{ id: "1", optionId: "o", quantity: 1, forKey: "family", priceCents: 500 }];
    const stamps = [bagStamp(bag), bagStamp(bag, { codeId: "c", cents: 100 }), bagStamp(bag, { codeId: "c", cents: 101 }), bagStamp(bag, { codeId: "d", cents: 100 })];
    expect(new Set(stamps).size).toBe(4);
    expect(bagStamp(bag, null)).toBe(stamps[0]);
  });
  it("says a free order has nothing to pay", () => {
    expect(payWords({ kind: "table" }, 0, false, true)).toEqual({ button: "Place your order", line: "There's nothing to pay." });
  });
});

describe("a discount code's words", () => {
  it("reads the money off as staff type it, and nothing outside its bounds", () => {
    for (const [raw, cents] of [["5", 500], ["$5.00", 500], [" 0.01 ", 1], ["1,000", 100000], ["1000.00", 100000]] as const) expect(typedOff("amount", raw), raw).toBe(cents);
    for (const raw of ["", "0", "-5", "1000.01", "5.001", "five", "1e3", "10%"]) expect(typedOff("amount", raw), raw).toBeNull();
    for (const [raw, n] of [["10", 10], ["100%", 100], ["1", 1]] as const) expect(typedOff("percent", raw), raw).toBe(n);
    for (const raw of ["", "0", "101", "12.5", "-1", "$5"]) expect(typedOff("percent", raw), raw).toBeNull();
  });
  it("says which sizes can't be free, each once, and counts more than two", () => {
    expect(cantBeFreeWords(["Band hoodie, Medium", "Band hoodie, Medium"])).toBe("Band hoodie, Medium can't be free. Remove the code to pay for it, or ask the club.");
    expect(cantBeFreeWords(["Band hoodie, Medium", "Cap, One size"])).toBe("Band hoodie, Medium and Cap, One size can't be free. Remove the code to pay for them, or ask the club.");
    expect(cantBeFreeWords(["A, S", "B, S", "C, S"])).toBe("3 sizes in your bag can't be free. Remove the code to pay for them, or ask the club.");
  });
  it("says what a code will do", () => {
    const say = (kind: "amount" | "percent", off: string, items: string[] | null, onceEach = true) => codeSentence({ kind, off, items, onceEach });
    expect(say("amount", "5", ["Band hoodie"])).toBe("Takes $5.00 off an order with a Band hoodie. Each family can use it once.");
    expect(say("percent", "10", null, false)).toBe("Takes 10% off the whole bag. Each family can use it more than once.");
    expect(say("percent", "10", ["Band hoodie", "Cap"])).toBe("Takes 10% off every Band hoodie and Cap in an order. Each family can use it once.");
    expect(say("amount", "5", ["A", "B", "C", "D"])).toBe("Takes $5.00 off an order with any of the 4 items ticked. Each family can use it once.");
    expect(say("percent", "10", ["A", "B", "C", "D"])).toBe("Takes 10% off the 4 items ticked. Each family can use it once.");
    expect(say("amount", "", null)).toBeNull();
    expect(say("amount", "5", [])).toBeNull();
  });
});
