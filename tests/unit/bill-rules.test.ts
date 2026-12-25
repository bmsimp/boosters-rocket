import { describe, expect, it } from "vitest";
import { gettingOn } from "@/plugins/quickbooks/bills/rules";

describe("how the bills asked for together are getting on", () => {
  it("says the rest follow only of those that still can", () => {
    expect(gettingOn(42, 30, 0)).toBe("12 of 42 made. The rest follow in the next few minutes.");
    expect(gettingOn(3, 1, 1)).toBe("1 of 3 made, and 1 couldn't be. 1 more follows in the next few minutes.");
    expect(gettingOn(10, 4, 2)).toBe("4 of 10 made, and 2 couldn't be. 4 more follow in the next few minutes.");
  });
  it("says how long a long list takes, at the queue's pace", () => {
    expect(gettingOn(200, 190, 0)).toBe("10 of 200 made. The rest follow in about 19 minutes.");
  });
  it("says nothing before any has come to something, or once none is left", () => {
    expect(gettingOn(42, 42, 0)).toBeNull();
    expect(gettingOn(42, 0, 3)).toBeNull();
  });
});
