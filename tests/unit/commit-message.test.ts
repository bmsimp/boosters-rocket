import { describe, it, expect, afterAll } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

/**
 * scripts/check-commit-message.sh holds the commit convention (AGENTS.md, Git) for the commit-msg hook and CI's
 * commits job alike, so an agent that never read AGENTS.md still can't land "Added stuff" on main.
 */
const SCRIPT = path.resolve("scripts/check-commit-message.sh");
const dir = mkdtempSync(path.join(tmpdir(), "br-commit-msg-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const subject = (s: string) => spawnSync("sh", [SCRIPT, "--subject", s], { encoding: "utf8" });
const file = (body: string) => {
  const f = path.join(dir, "COMMIT_EDITMSG");
  writeFileSync(f, body);
  return spawnSync("sh", [SCRIPT, "--file", f], { encoding: "utf8" });
};

describe("scripts/check-commit-message.sh", () => {
  it.each([
    "fix(calendar): a long time wraps inside its Agenda row",
    "feat: the store has a bag",
    "docs(agents,roadmap): open work is on the board",
    "chore(deps): Bump jose from 6.2.17 to 6.2.18",
    "refactor(store)!: the catalog is read through one slot",
    "test(quickbooks/links): the import keeps its order",
    "Merge pull request #203 from bmsimp/chore/brand-exports-moved",
    'Revert "fix(store): the move\'s press is its own request"',
  ])("passes %s", (s) => {
    const r = subject(s);
    expect(r.status, r.stderr).toBe(0);
  });

  it.each([
    "Added the store",
    "Fix: the store",
    "fix:the store",
    "fix : the store",
    "fix(Store): the store",
    "fix(): the store",
    "wip: halfway",
    "feature(store): the bag",
    "fix(store):  two spaces",
    "",
    "fixup! fix(store): the bag",
  ])("refuses %j, saying how to write it", (s) => {
    const r = subject(s);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("type(scope): what is now true");
  });

  it("reads a message file's first line that isn't a comment, as git would keep it", () => {
    expect(file("# Please enter the commit message\n\nfeat(store): the bag\n\nWhy.\n").status).toBe(0);
    expect(file("Store bag\n\nfeat(store): the bag\n").status).toBe(1);
  });

  it("lets a fixup! or squash! commit through locally, for autosquash", () => {
    expect(file("fixup! feat(store): the bag\n").status).toBe(0);
    expect(file("squash! feat(store): the bag\n").status).toBe(0);
  });

  it("refuses a call it doesn't know", () => {
    expect(spawnSync("sh", [SCRIPT], { encoding: "utf8" }).status).toBe(2);
  });
});
