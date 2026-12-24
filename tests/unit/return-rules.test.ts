import { describe, it, expect } from "vitest";
import { asksForSort, isReturnOf, ownLines, returnStanding, type OutCounts, type ReturnAsked, type SortLent } from "@/lib/lent/return-rules";

/**
 * "Bring back lent items" as pure rules (src/lib/lent/return-rules.ts): its words, what it asks for, and the one rule the
 * reminders and Calendar share for which pieces keep a line of their own.
 */
const out = (o: Partial<OutCounts>): OutCounts => ({ uniform: 0, instrument: 0, other: 0, ...o });

describe("how it stands", () => {
  it.each([
    ["everything", out({ uniform: 1 }), false, "1 thing to bring back"], ["everything", out({ uniform: 1, other: 1 }), false, "2 things to bring back"], ["everything", out({}), true, "Nothing to bring back"],
    ["uniform", out({ uniform: 1, other: 4 }), false, "1 uniform piece to bring back"], ["uniform", out({ uniform: 2 }), false, "2 uniform pieces to bring back"], ["uniform", undefined, true, "No uniform to bring back"],
    ["instrument", out({ instrument: 1 }), false, "1 instrument to bring back"], ["instrument", out({ instrument: 2 }), false, "2 instruments to bring back"], ["instrument", out({ uniform: 3 }), true, "No instrument to bring back"],
  ] as const)("%s with %o: met is %s, %s", (of, counts, met, words) => {
    expect(returnStanding(of, counts)).toEqual({ met, words });
  });

  it("a student with only a trombone has no uniform to bring back", () => {
    expect(returnStanding("uniform", out({ instrument: 1 }))).toEqual({ met: true, words: "No uniform to bring back" });
  });

  it("asks for the other things only when it asks for everything, and knows its three values", () => {
    expect((["everything", "uniform", "instrument"] as const).map((of) => asksForSort(of, "other"))).toEqual([true, false, false]);
    for (const v of ["everything", "uniform", "instrument"]) expect(isReturnOf(v)).toBe(true);
    for (const v of ["other", "", null, undefined, 3, ["uniform"]]) expect(isReturnOf(v)).toBe(false);
  });
});

describe("which pieces keep a line of their own", () => {
  const piece = (sort: SortLent, backBy: string | null = "2027-03-24", studentId = "maya") => ({ studentId, sort, backBy });
  const asked = (o: Partial<ReturnAsked> = {}): ReturnAsked => ({ studentId: "maya", returnOf: "uniform", dueOn: "2027-03-24", required: true, waived: false, ...o });
  const jacket = piece("uniform"), horn = piece("instrument");

  it("one it doesn't speak for: another student's, another sort, another day, or with no date on either", () => {
    for (const where of ["email", "calendar"] as const) {
      expect(ownLines([jacket, horn], [asked()], where)).toEqual([horn]);
      expect(ownLines([jacket], [asked({ studentId: "leo" })], where)).toEqual([jacket]);
      expect(ownLines([jacket], [asked({ dueOn: "2027-03-25" })], where)).toEqual([jacket]);
      const undated = piece("uniform", null);
      expect(ownLines([undated], [asked({ dueOn: null })], where)).toEqual([undated]);
      expect(ownLines([jacket], [], where)).toEqual([jacket]);
    }
  });

  it("waived, it still speaks; optional, it speaks on Calendar, and in the email only once waived", () => {
    for (const where of ["email", "calendar"] as const) expect(ownLines([jacket], [asked({ waived: true })], where)).toEqual([]);
    expect(ownLines([jacket], [asked({ required: false })], "calendar")).toEqual([]);
    expect(ownLines([jacket], [asked({ required: false })], "email")).toEqual([jacket]);
    expect(ownLines([jacket], [asked({ required: false, waived: true })], "email")).toEqual([]);
  });

  it("two due the same day take the piece once each to themselves, leaving it no line", () => {
    expect(ownLines([jacket, horn], [asked(), asked({ returnOf: "everything" })], "email")).toEqual([]);
  });
});
