import { describe, it, expect } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { isMerge, isReserved, parseMerge, reasonsToAsk, reservedRules } from "../../.claude/hooks/merge-gate.mjs";
import { stopAnswer } from "../../.claude/hooks/ask-when-waiting.mjs";

/**
 * The hooks of .claude/settings.json: the merge gate that holds docs/agents/merge-policy.md, and the one that keeps a
 * chat waiting on the owner from looking finished.
 */
const SHA = "a".repeat(40);
const rules = reservedRules(readFileSync("docs/agents/merge-policy.md", "utf8"));
const green = ["test", "image", "commits"].map((name) => ({ name, conclusion: "SUCCESS" }));
const pr = {
  state: "OPEN", isDraft: false, baseRefName: "main", headRefOid: SHA, isCrossRepository: false, author: { login: "bmsimp" },
  labels: [] as { name: string }[], body: "## Merge danger\nTwo-way door.", changedFiles: 1,
  files: [{ path: "src/app/booster.css" }], statusCheckRollup: green,
};
const ask = (over: Partial<typeof pr> = {}, behindBy = 0) => reasonsToAsk({ sha: SHA, pr: { ...pr, ...over }, behindBy, rules });
const touching = (...paths: string[]) => ask({ files: paths.map((path) => ({ path })), changedFiles: paths.length });

describe("the merge gate", () => {
  it("lets a pull request that meets the policy through", () => {
    expect(ask()).toEqual([]);
    expect(touching("src/app/booster.css", "scripts/seed-e2e.ts", "docs/agents/ui.md", "tests/e2e/settings.spec.ts")).toEqual([]);
  });

  it.each([
    ["a draft", { isDraft: true }],
    ["one already merged", { state: "MERGED" }],
    ["another base", { baseRefName: "other" }],
    ["another commit", { headRefOid: "b".repeat(40) }],
    ["a fork's", { isCrossRepository: true }],
    ["Dependabot's", { author: { login: "app/dependabot" } }],
    ["one waiting on the owner", { labels: [{ name: "needs-owner" }] }],
    ["one that doesn't say two-way door", { body: "One-way." }],
    ["a check that hasn't started", { statusCheckRollup: green.slice(1) }],
    ["a red check", { statusCheckRollup: [...green.slice(1), { name: "test", conclusion: "FAILURE" }] }],
    ["a running check", { statusCheckRollup: [...green.slice(1), { name: "test", conclusion: "" }] }],
    ["more files than GitHub listed", { changedFiles: 101 }],
  ])("asks for %s", (_, over) => {
    expect(ask(over)).toHaveLength(1);
  });

  it("asks when main has moved on", () => {
    expect(ask({}, 2)).toEqual(["its branch doesn't contain the current main"]);
  });

  it.each([
    "AGENTS.md", ".claude/settings.json", "docs/agents/merge-policy.md", "package.json", "drizzle/0070_x.sql", "src/lib/auth/resolve.ts",
    "src/app/(parent)/family/sign-in/page.tsx", "src/app/icons/[name]/route.ts", "src/plugins/quickbooks/writes/queue.ts", "scripts/poc/deploy.sh",
  ])("asks for a change to %s", (file) => {
    expect(touching("src/app/booster.css", file)).toEqual([`it changes ${file}`]);
  });

  it("every reserved path is there, so a rename can't quietly free one", () => {
    const gone = rules.map((r) => r.replace(/^!/, "")).filter((r) => !r.startsWith("**/") && !existsSync(r));
    expect(gone).toEqual([]);
    expect(isReserved(rules, "src/lib/authors.ts")).toBe(false);
  });

  it("reads only the policy's own command", () => {
    const good = `gh pr merge 12 -R bmsimp/boosters-rocket --merge --match-head-commit ${SHA}`;
    expect(parseMerge(good)).toEqual({ number: "12", sha: SHA });
    for (const other of [`${good} --admin`, `${good} && echo done`, `cd x; ${good}`, "gh pr merge 12 --merge", good.replace("--merge ", "--squash ")]) {
      expect(isMerge(other), other).toBe(true);
      expect(parseMerge(other), other).toBeNull();
    }
    expect(isMerge("gh api -X PUT repos/bmsimp/boosters-rocket/pulls/12/merge")).toBe(true);
    for (const free of ["gh pr view 12", "git merge origin/main", "gh pr list --state merged"]) expect(isMerge(free), free).toBe(false);
  });

  it("as a hook, says nothing about other commands and asks for a merge it can't read", () => {
    const run = (command: string) => spawnSync(process.execPath, [".claude/hooks/merge-gate.mjs"], { input: JSON.stringify({ tool_input: { command } }), encoding: "utf8" });
    expect(run("git status").stdout).toBe("");
    expect(JSON.parse(run("gh pr merge 12 --squash").stdout).hookSpecificOutput.permissionDecision).toBe("ask");
  });
});

describe("a chat waiting on the owner", () => {
  it("must ask before its turn ends, once", () => {
    expect(stopAnswer({ last_assistant_message: "**WAITING ON YOU:** keep it?" })?.decision).toBe("block");
    expect(stopAnswer({ last_assistant_message: "WAITING ON YOU: keep it?", stop_hook_active: true })).toBeNull();
    expect(stopAnswer({ last_assistant_message: "DONE: merged." })).toBeNull();
    expect(stopAnswer({})).toBeNull();
  });
});

describe(".claude/settings.json", () => {
  it("runs both hooks, with no rule left that asks for every merge", () => {
    const settings = readFileSync(".claude/settings.json", "utf8");
    const { hooks, permissions } = JSON.parse(settings);
    expect(JSON.stringify(hooks.PreToolUse)).toContain("merge-gate.mjs");
    expect(JSON.stringify(hooks.Stop)).toContain("ask-when-waiting.mjs");
    expect(permissions.ask.filter((r: string) => r.includes("gh pr merge"))).toEqual([]);
  });
});
