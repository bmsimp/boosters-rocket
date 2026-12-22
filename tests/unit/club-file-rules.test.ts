import { describe, it, expect } from "vitest";
import { CLUB_FILE_NAME_MAX, startingName, tidyName, usingWords } from "@/lib/files/club-rules";
import { ADMIN_ONLY, GRANTABLE } from "@/lib/permissions/registry";
import { PERMISSION_AREAS } from "@/lib/permissions/words";

/** Club files' pure rules (docs/superpowers/specs/2026-12-22-club-files-design.md, sections 3 and 4). */
describe("club files' rules", () => {
  it("starts the name as the file's own without its ending", () => {
    expect(startingName("Band handbook 2027-28.pdf")).toBe("Band handbook 2027-28");
    expect(startingName("Dr. Lee's list.docx")).toBe("Dr. Lee's list");
    expect(startingName("handbook")).toBe("handbook");
    expect(startingName(".pdf")).toBe("");
    expect([...startingName(`${"é".repeat(200)}.pdf`)]).toHaveLength(CLUB_FILE_NAME_MAX);
  });

  it("keeps a name to one line, with no control characters and no space at its ends", () => {
    expect(tidyName("  Uniform\n care\u0000 ")).toBe("Uniform care");
    expect(tidyName(" \t\n ")).toBe("");
  });

  it("says how much of the 100 MB is used", () => {
    expect(usingWords(34 * 1024 * 1024)).toBe("Using 34 MB of 100 MB.");
    expect(usingWords(4.6 * 1024 * 1024)).toBe("Using 4.6 MB of 100 MB.");
    expect(usingWords(88 * 1024)).toBe("Using 88 KB of 100 MB.");
  });

  it("has a permission a custom role may hold, in an area of its own", () => {
    expect(GRANTABLE).toContain("Files.Club.ReadWrite");
    expect(ADMIN_ONLY).not.toContain("Files.Club.ReadWrite");
    expect(PERMISSION_AREAS.find((a) => a.permissions.includes("Files.Club.ReadWrite"))?.area).toBe("Files");
  });
});
