import { describe, expect, it } from "vitest";
import { oneFamily, oneFamilyFirst, theFamily } from "@/lib/messages/family-words";

describe("how a page names the one family a message is for", () => {
  it.each([["Rivera", "the Rivera family"], ["Rivera Family", "the Rivera Family"], ["The Rivera family", "the Rivera family"], [" The Riveras ", "the Riveras family"], ["Familyton", "the Familyton family"], ["Theroux", "the Theroux family"]])(
    "%j is %j", (name, words) => expect(theFamily(name)).toBe(words));
  it("has words for a family with no name", () => {
    for (const none of [null, "", "  "]) {
      expect(theFamily(none)).toBeNull();
      expect(oneFamily(none)).toBe("one family");
      expect(oneFamilyFirst(none)).toBe("One family");
    }
    expect(oneFamilyFirst("Rivera")).toBe("The Rivera family");
  });
});
