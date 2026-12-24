import { describe, expect, it } from "vitest";
import { comesOff, evenSplit, type OwingLine, typedCredit } from "@/lib/fundraising/rules";
import { leftOn, partStanding } from "@/lib/seasons/by-hand";

/** The sums of fundraising credit (docs/agents/fundraising.md): the pages and the server both use these. */
describe("the even split", () => {
  it("is whole cents, with what is over staying with the club", () => {
    expect(evenSplit(420_000, 42)).toBe(10_000);
    expect(evenSplit(10_000, 3)).toBe(3333);
    expect(evenSplit(2, 3)).toBe(0);
    expect(evenSplit(10_000, 0)).toBe(0);
  });
});

describe("what comes off each line", () => {
  const line = (id: string, familyId: string, owesCents: number, balanceCents: number, busy = false): OwingLine => ({ id, familyId, owesCents, balanceCents, busy });
  const off = (lines: OwingLine[], ...ticked: string[]) => [...comesOff(lines, new Set(ticked)).values()].map((l) => [l.balanceCents, l.offCents]);
  it("is the smaller of what is owed and the balance, and a family's balance is one sum shared by its lines in order", () => {
    expect(off([line("a", "f", 15000, 10000)], "a")).toEqual([[10000, 10000]]);
    expect(off([line("a", "f", 4000, 10000)], "a")).toEqual([[10000, 4000]]);
    expect(off([line("a", "f", 7000, 10000), line("b", "f", 7000, 10000), line("c", "g", 100, 50)], "a", "b", "c")).toEqual([[10000, 7000], [3000, 3000], [50, 50]]);
  });
  it("is nothing for a line that isn't ticked or is being paid online, which leaves the balance for the next", () => {
    expect(off([line("a", "f", 7000, 10000), line("b", "f", 7000, 10000)], "b")).toEqual([[10000, 0], [10000, 7000]]);
    expect(off([line("a", "f", 7000, 10000, true), line("b", "f", 7000, 10000)], "a", "b")).toEqual([[10000, 0], [10000, 7000]]);
  });
});

describe("a credit as it is typed", () => {
  it("is whole cents and never below zero; an empty box gives nothing", () => {
    for (const [text, cents] of [["", 0], ["  ", 0], ["0", 0], ["12", 1200], ["$1,234.50", 123450], ["0.01", 1]] as const) expect(typedCredit(text), text).toBe(cents);
    for (const text of ["-1", "1.005", "abc", "1,2", "1e3", "NaN", "$"]) expect(typedCredit(text), text).toBeNull();
  });
});

describe("what is left on a payment, and its words", () => {
  const r = { owedCents: 15000 }, own = (cents: number) => ({ cents, byOthers: 0 }), others = (cents: number) => ({ cents, byOthers: cents });
  it("is the amount less credit less what was paid online, never below zero", () => {
    expect(leftOn(15000, {})).toBe(15000);
    expect(leftOn(15000, { paid: own(4000), credit: own(10000) })).toBe(1000);
    expect(leftOn(15000, { paid: own(9000), credit: own(10000) })).toBe(0);
  });
  it("says the credit beside what is left, to a parent and to staff", () => {
    expect(partStanding(r, { credit: own(10000) }, "parent")).toEqual({ met: false, words: "$50.00 left of $150.00", creditCents: 10000 });
    expect(partStanding(r, { credit: own(10000) }, "staff")).toEqual({ met: false, words: "$100.00 fundraising credit, $50.00 left" });
    expect(partStanding(r, { paid: own(3000), credit: own(10000) }, "parent")).toEqual({ met: false, words: "$20.00 left of $150.00", creditCents: 10000 });
  });
  it("is Paid with fundraising credit only when credit alone covers it", () => {
    for (const reader of ["parent", "staff"] as const) {
      expect(partStanding(r, { credit: own(15000) }, reader)).toEqual({ met: true, words: "Paid with fundraising credit" });
      expect(partStanding(r, { paid: own(5000), credit: own(10000) }, reader)).toEqual({ met: true, words: "Paid" });
      expect(partStanding(r, { paid: own(5000), credit: own(15000) }, reader)).toEqual({ met: true, words: "Paid" });
    }
  });
  it("tells a parent whose student moved only what is owed now, never that credit or another family was there", () => {
    expect(partStanding(r, { credit: others(10000) }, "parent")).toEqual({ met: false, words: "$50.00 owed" });
    expect(partStanding(r, { credit: others(15000) }, "parent")).toEqual({ met: true, words: "Paid" });
    expect(partStanding(r, { credit: { cents: 12000, byOthers: 10000 } }, "parent")).toEqual({ met: false, words: "$30.00 owed", creditCents: 2000 });
    expect(partStanding(r, { credit: others(15000) }, "staff")).toEqual({ met: true, words: "Paid with fundraising credit" });
  });
});
