import { describe, it, expect } from "vitest";
import { bringBackWords, callNames, piecesOf } from "@/lib/lent/family-words";

/** What a family is told of the pieces its students have (src/lib/lent/family-words.ts), as pure words and order. */
describe("a student's name on the family's own pages", () => {
  it("is the first name, and the whole name where two of the family's share one", () => {
    expect([...callNames([{ id: "1", name: "Maya Ortiz" }, { id: "2", name: "Leo Ortiz" }]).values()]).toEqual(["Maya", "Leo"]);
    expect([...callNames([{ id: "1", name: "Maya Ortiz" }, { id: "2", name: "maya Reyes" }, { id: "3", name: "Leo Ortiz" }]).values()]).toEqual(["Maya Ortiz", "maya Reyes", "Leo"]);
  });
});

describe("a family's pieces", () => {
  it("go by student as the family lists them, then item, then number as people count, and leave out anyone else's", () => {
    const p = (studentId: string, item: string, number: string) => ({ studentId, item, number });
    const got = piecesOf([{ id: "1", name: "Maya Ortiz" }, { id: "2", name: "Leo Ortiz" }], [p("2", "Plume", "1"), p("1", "Trombone", "T-7"), p("1", "Jacket", "114"), p("9", "Jacket", "3"), p("1", "Jacket", "9")]);
    expect(got.map((x) => `${x.call} ${x.item} ${x.number}`)).toEqual(["Maya Jacket 9", "Maya Jacket 114", "Maya Trombone T-7", "Leo Plume 1"]);
  });
  it("are counted on the calendar", () => {
    expect([bringBackWords("Maya", 1), bringBackWords("Maya", 3)]).toEqual(["Maya: 1 thing to bring back", "Maya: 3 things to bring back"]);
  });
});
