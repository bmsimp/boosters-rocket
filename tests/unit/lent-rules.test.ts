import { describe, it, expect } from "vitest";
import { ADD_MAX, byNumber, countsWords, itemMidWords, numbersFrom, nothingFoundWords, numbersWords, pastDateWords, piecesFound, piecesListed, stillLentWords, stillNoneWords, studentsMatching, swapWords, type LentCounts, type PieceOut } from "@/lib/lent/rules";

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

describe("Hand out's words", () => {
  it("say an item's name small inside a sentence, but for one its club wrote with more capitals", () => {
    expect(["Marching jacket", "Bib pants", "French horn", "Bb clarinet", "Marching Jacket", "Shako 2024", "shako", "Écharpe"].map(itemMidWords))
      .toEqual(["marching jacket", "bib pants", "French horn", "Bb clarinet", "Marching Jacket", "Shako 2024", "shako", "écharpe"]);
    expect(piecesListed([{ item: "Marching jacket", number: "114" }, { item: "Bib pants", number: "208" }, { item: "Shako", number: "31" }], true)).toBe("Marching jacket 114, bib pants 208 and shako 31");
  });
  it("count who still has none", () => {
    expect([14, 1, 0].map((n) => stillNoneWords("Marching jacket", n))).toEqual(["14 students still have no marching jacket.", "1 student still has no marching jacket.", "Every student has their marching jacket."]);
  });
  it("ask about a swap in the spec's words", () => {
    const q = { item: "Marching jacket", from: "114", to: "123", who: "Maya" };
    expect(swapWords({ ...q, rest: true })).toEqual({ title: "Swap marching jacket 114 for 123?", body: "Number 114 is taken back, and Maya gets 123.", swap: "Swap for 123", keep: "Keep 114 and lend the rest" });
    expect(swapWords({ ...q, rest: false }).keep).toBe("Keep 114");
  });
  it("say what someone about to be inactive still has", () => {
    expect(stillLentWords("Maya", 2, ["Marching jacket"])).toBe("Maya still has 2 lent pieces (marching jacket), which stay on the list until you take them back.");
  });
});

describe("finding a student by part of a name", () => {
  const all = [{ name: "Maya Chen" }, { name: "Chen Mayfield" }, { name: "José Núñez" }, { name: "Mary-Jane O'Neil" }, { name: "Sam Lee", family: "Lee Family" }, { name: "Sam Lee", family: "Lee-Okafor" }];
  const names = (typed: string) => studentsMatching(all, typed).map((s) => s.name);
  it("starts any word of it, in any case and with no accents, those whose first name it starts first", () => {
    expect(names("may")).toEqual(["Maya Chen", "Chen Mayfield"]);
    expect(names("CHEN")).toEqual(["Chen Mayfield", "Maya Chen"]);
    expect(names("jose nu")).toEqual(["José Núñez"]);
    expect(names("jane")).toEqual(["Mary-Jane O'Neil"]);
    expect(names("mary-ja")).toEqual(["Mary-Jane O'Neil"]);
    expect(names("chen, maya")).toEqual(["Maya Chen"]);
    expect(names("aya")).toEqual([]);
    expect(names("  ")).toEqual([]);
  });
  it("finds a name with a mark in it typed without one, and nobody by a mark alone", () => {
    expect(names("oneil")).toEqual(["Mary-Jane O'Neil"]);
    expect(names("maryjane")).toEqual(["Mary-Jane O'Neil"]);
    expect(names("o'neil")).toEqual(["Mary-Jane O'Neil"]);
    expect(names("-")).toEqual([]);
  });
  it("takes the family's name too, for two of one name", () => {
    expect(studentsMatching(all, "sam okafor")).toEqual([all[5]]);
  });
});

describe("what Take back's box finds", () => {
  const piece = (loanId: string, item: string, number: string, studentId: string, student: string, family?: string): PieceOut => ({ loanId, item, number, studentId, student, family, active: true, backBy: null, late: false });
  const out = [piece("1", "Bib pants", "114", "m", "Maya Chen"), piece("2", "Marching jacket", "114", "s", "Sam Rivera"), piece("3", "Shako", "T-7", "m", "Maya Chen"), piece("4", "Shako", "11", "x", "Alex Ma", "Ma Family"), piece("5", "Shako", "12", "y", "Alex Ma", "Reyes Family")];
  const found = (typed: string) => { const f = piecesFound(out, typed); return [f.numbered.map((p) => p.loanId).join(), f.students.map((s) => `${s.id}:${s.pieces.length}`).join()]; };

  it("is the pieces with the whole number, any case, or each student with that part of a name and all they have", () => {
    expect(found("114")).toEqual(["1,2", ""]);
    expect(found("11")).toEqual(["4", ""]);
    expect(found(" t-7 ")).toEqual(["3", ""]);
    expect(found("may")).toEqual(["", "m:2"]);
    expect(found("alex")).toEqual(["", "x:1,y:1"]);
    expect(found("alex rey")).toEqual(["", "y:1"]);
    expect(found("  ")).toEqual(["", ""]);
  });

  it("says so in words when nothing is out, and counts what is late for the staff home", () => {
    expect(nothingFoundWords(" 999 ")).toBe("Nothing with number 999 is out.");
    expect(nothingFoundWords("zed")).toBe("No student by that name has anything out.");
    expect([1, 6].map(pastDateWords)).toEqual(["1 lent piece is past its back-by date.", "6 lent pieces are past their back-by date."]);
  });
});
