import { describe, expect, it } from "vitest";
import { reachOf, type GroupOffer } from "@/app/staff/(app)/group-ticks";

/** The count under a form's groups (an event's families, a requirement's students or families). */
describe("how many the groups ticked reach", () => {
  const g = (id: string, reaches: number[]): GroupOffer => ({ id, name: id, students: reaches.length, reaches, active: true });
  const groups = [g("brass", [0, 2]), g("seniors", [2, 3]), g("empty", [])];
  it("counts someone in two of them once, and nobody for none ticked or an empty one", () => {
    expect(reachOf(groups, ["brass", "seniors"])).toBe(3);
    expect(reachOf(groups, ["brass"])).toBe(2);
    expect(reachOf(groups, ["empty"])).toBe(0);
    expect(reachOf(groups, [])).toBe(0);
  });
});
