import { describe, expect, it } from "vitest";
import { gettingOn } from "@/plugins/quickbooks/bills/rules";

const on = (left: number, refused = 0, stuck = 0) => ({ left, refused, stuck });

describe("how the bills asked for together are getting on", () => {
  it("says the rest follow only of those that still can", () => {
    expect(gettingOn(42, on(30))).toBe("12 of 42 made. The rest follow in the next few minutes.");
    expect(gettingOn(3, on(1, 1))).toBe("1 of 3 made, and 1 couldn't be. 1 more follows in the next few minutes.");
    expect(gettingOn(10, on(4, 2))).toBe("4 of 10 made, and 2 couldn't be. 4 more follow in the next few minutes.");
  });
  it("never says a stuck one couldn't be made: its invoice may be there", () => {
    expect(gettingOn(3, on(1, 0, 1))).toBe("1 of 3 made, and 1 is stuck. 1 more follows in the next few minutes.");
    expect(gettingOn(9, on(2, 1, 2))).toBe("4 of 9 made, 1 couldn't be, and 2 are stuck. 2 more follow in the next few minutes.");
  });
  it("says how long a long list takes, at the queue's pace", () => {
    expect(gettingOn(200, on(190))).toBe("10 of 200 made. The rest follow in about 19 minutes.");
  });
  it("says nothing before any has come to something, or once none is left", () => {
    expect(gettingOn(42, on(42))).toBeNull();
    expect(gettingOn(42, on(0, 3))).toBeNull();
  });
});
