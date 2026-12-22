import { describe, it, expect } from "vitest";
import { ADD_MAX, byNumber, countsWords, numbersFrom, numbersWords, type LentCounts } from "@/lib/lent/rules";

const counts = (over: Partial<LentCounts>): LentCounts => ({ pieces: 0, lent: 0, late: 0, ready: 0, setAside: 0, lost: 0, retired: 0, ...over });

describe("the numbers Add pieces asks for", () => {
  it("is one piece with To number empty, letters and all, its spaces made one", () => {
    expect(numbersFrom("  T-7 ", "")).toEqual({ ok: true, numbers: ["T-7"] });
    expect(numbersFrom("Old   3", "  ")).toEqual({ ok: true, numbers: ["Old 3"] });
  });

  it("is every number from one to the other: 101 to 180 is 80, and the zeros in front are kept", () => {
    const r = numbersFrom("101", "180");
    expect(r.ok && [r.numbers.length, r.numbers[0], r.numbers.at(-1)]).toEqual([80, "101", "180"]);
    expect(numbersFrom("008", "10")).toEqual({ ok: true, numbers: ["008", "009", "010"] });
    expect(numbersFrom("7", "7")).toEqual({ ok: true, numbers: ["7"] });
  });

  it("is 200 at the most, and refuses anything else in words", () => {
    const most = numbersFrom("1", String(ADD_MAX));
    expect(most.ok && most.numbers).toHaveLength(200);
    expect(numbersFrom("1", "201")).toEqual({ ok: false, error: "That's 201 pieces. Add up to 200 at a time." });
    expect(numbersFrom("1", "999999999999999")).toMatchObject({ ok: false });
    expect(numbersFrom("", "5")).toEqual({ ok: false, error: "Enter the first number." });
    expect(numbersFrom("5", "4")).toEqual({ ok: false, error: "To number has to be the same as From number, or higher." });
    for (const [a, b] of [["A1", "A9"], ["1", "9.5"], ["-1", "3"], ["1", "1e2"]] as const) expect(numbersFrom(a, b), `${a} to ${b}`).toEqual({ ok: false, error: "To add several at once, use whole numbers, such as 101 to 180." });
    expect(numbersFrom("x".repeat(21), "")).toMatchObject({ ok: false });
  });
});

describe("the lent items' words", () => {
  it("counts an item's pieces, leaving the zeros out", () => {
    expect(countsWords(counts({}))).toBe("No pieces yet.");
    expect(countsWords(counts({ pieces: 80, lent: 46, late: 2, ready: 33, lost: 1 }))).toBe("80 pieces: 46 lent, 33 ready to lend, 1 lost.");
    expect(countsWords(counts({ pieces: 1, setAside: 1, retired: 2 }))).toBe("1 piece: 1 set aside. 2 more retired.");
    expect(countsWords(counts({ retired: 3 }))).toBe("3 retired.");
  });

  it("lists numbers as people read them, and sorts them as people count", () => {
    expect(numbersWords(["1"])).toBe("1");
    expect(numbersWords(["1", "2"])).toBe("1 and 2");
    expect(numbersWords(["1", "2", "3", "4", "5", "6", "7"])).toBe("1, 2, 3, 4, 5 and 2 more");
    expect(["T-7", "101", "9", "10"].map((number) => ({ number })).sort(byNumber).map((x) => x.number)).toEqual(["9", "10", "101", "T-7"]);
  });
});
