import { describe, it, expect, beforeEach } from "vitest";
import { mkdtempSync, readFileSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IDLE_MS, leftovers, norm, summary, sweep, throttled } from "../../.claude/hooks/sweep-worktrees.mjs";

/** The sweep of .claude/hooks/sweep-worktrees.mjs, with git, gh and Orca replaced: it may only remove finished work. */
const ROOT = "/repo";
const NOW = 1_800_000_000_000;
const LONG_AGO = NOW - IDLE_MS - 1;

type State = Record<string, unknown>;
type Pr = { number: number; state: string; labels: { name: string }[]; isCrossRepository: boolean };
const pr = (state: string, over: Partial<Pr> = {}): Pr => ({ number: 30, state, labels: [], isCrossRepository: false, ...over });
const agent = (over: State = {}) => ({ state: "done", stateStartedAt: LONG_AGO, updatedAt: LONG_AGO, ...over });

let world: {
  worktrees: State[]; states: State[]; prs: Record<string, Pr[]>; own: string; status: string; workers: State[][];
  mainStatus: string; mainBranch: string; fail: string; removed: string[]; calls: string[]; lists: number; onSecondList: () => void;
};

beforeEach(() => {
  world = {
    worktrees: [{ path: ROOT, branch: "refs/heads/main", isMainWorktree: true }], states: [], prs: {}, own: "0\n", status: "", workers: [[]],
    mainStatus: "", mainBranch: "main\n", fail: "", removed: [], calls: [], lists: 0, onSecondList: () => {},
  };
});

function chat(name: string, prs: Pr[], state: State = {}, branch = `refs/heads/${name}`) {
  const path = `/wt/${name}`;
  world.worktrees.push({ path, branch, isMainWorktree: false });
  world.states.push({
    path, displayName: name, automationCreated: true, workspaceStatus: "completed", isPinned: false, liveTerminalCount: 1,
    unverifiableTerminalCount: 0, lastOutputAt: LONG_AGO, agents: [agent()], ...state,
  });
  world.prs[name] = prs;
  return path;
}

function orca(args: string[]) {
  const what = args.slice(0, 2).join(" ");
  if (what === "worktree list") return { worktrees: world.worktrees };
  if (what === "worktree ps") {
    if (++world.lists === 2) world.onSecondList();
    return { worktrees: structuredClone(world.states) };
  }
  if (what === "orchestration worker-list") {
    const page = args.includes("--cursor") ? Number(args[args.indexOf("--cursor") + 1]) : 0;
    return { workers: world.workers[page], nextCursor: page + 1 < world.workers.length ? String(page + 1) : null };
  }
  if (what === "worktree rm") { world.removed.push(args[3]!.slice("path:".length)); return {}; }
  throw new Error(`unexpected orca ${args.join(" ")}`);
}

function run(cmd: string, args: string[], cwd?: string): string {
  const line = [cmd, ...args].join(" ");
  world.calls.push(line);
  if (world.fail && line.startsWith(world.fail)) throw new Error(`${world.fail} failed`);
  if (cmd === "orca") return JSON.stringify({ ok: true, result: orca(args) });
  if (cmd === "gh") return JSON.stringify(world.prs[args[args.indexOf("--head") + 1]!] ?? []);
  if (args[0] === "rev-parse") return `${ROOT}/.git\n`;
  if (args[0] === "rev-list") return world.own;
  if (args[0] === "status") return cwd && norm(cwd) === norm(ROOT) ? world.mainStatus : world.status;
  if (args[0] === "branch") return world.mainBranch;
  if (args[0] === "fetch" || args[0] === "merge") return "";
  throw new Error(`unexpected ${line}`);
}

const go = (options: { here?: string[]; dryRun?: boolean } = {}) =>
  sweep({ run, now: () => NOW, exists: () => true }, { here: [ROOT], ...options });

describe("the worktree sweep removes", () => {
  it.each<[string, Pr[], State]>([
    ["a builder's chat whose pull request merged", [pr("MERGED")], {}],
    ["one still marked as waiting after its pull request merged", [pr("MERGED")], { workspaceStatus: "in-review" }],
    ["a finished chat that never had a pull request, as triage", [], {}],
    ["a merged worktree with nothing open in it", [pr("MERGED")], { automationCreated: undefined, liveTerminalCount: 0, agents: [] }],
  ])("%s", (_, prs, state) => {
    const path = chat("one", prs, state);
    const done = go();
    expect(world.removed).toEqual([path]);
    expect(summary(done)).toMatch(/^Worktree sweep: removed one \(.*\); main brought up to date\.$/);
  });

  it("one whose only leftovers a command makes again", () => {
    world.status = "!! .next/\n!! node_modules/\n!! next-env.d.ts\n!! tsconfig.tsbuildinfo\n!! test-results/\n";
    chat("one", [pr("MERGED")]);
    go();
    expect(world.removed).toHaveLength(1);
  });

  it("a merged one that still holds its review notes", () => {
    world.status = "!! node_modules/\n!! .reviews/\n!! .impeccable/\n";
    chat("one", [pr("MERGED")]);
    go();
    expect(world.removed).toHaveLength(1);
  });
});

describe("the worktree sweep keeps", () => {
  const RECENT = NOW - IDLE_MS + 1000;
  it.each<[string, Pr[], State]>([
    ["a question open", [pr("MERGED")], { agents: [agent({ state: "waiting" })] }],
    ["an agent working", [pr("MERGED")], { agents: [agent({ state: "working" })] }],
    ["one agent of two working", [pr("MERGED")], { agents: [agent(), agent({ state: "working" })], liveTerminalCount: 2 }],
    ["recent terminal output", [pr("MERGED")], { lastOutputAt: RECENT }],
    ["an agent done a moment ago", [pr("MERGED")], { agents: [agent({ updatedAt: RECENT })] }],
    ["no time known", [pr("MERGED")], { lastOutputAt: null, agents: [{ state: "done" }] }],
    ["a pinned chat", [pr("MERGED")], { isPinned: true }],
    ["a pinned worktree with nothing open", [pr("MERGED")], { isPinned: true, liveTerminalCount: 0, agents: [] }],
    ["a second terminal", [pr("MERGED")], { liveTerminalCount: 2 }],
    ["a terminal Orca can't check", [pr("MERGED")], { unverifiableTerminalCount: 1 }],
    ["fields Orca left out", [pr("MERGED")], { liveTerminalCount: undefined, isPinned: undefined, unverifiableTerminalCount: undefined }],
    ["a person's chat", [pr("MERGED")], { automationCreated: undefined }],
    ["an open pull request", [pr("OPEN")], {}],
    ["an open pull request beside a merged one", [pr("MERGED"), pr("OPEN")], {}],
    ["a closed pull request", [pr("CLOSED")], {}],
    ["a merged one still waiting on the owner", [pr("MERGED", { labels: [{ name: "needs-owner" }] })], {}],
    ["no pull request and not marked completed", [], { workspaceStatus: "in-review" }],
    ["only a fork's pull request from a branch of the same name", [pr("MERGED", { isCrossRepository: true })], { workspaceStatus: "in-progress" }],
    ["a person's worktree with no pull request", [], { automationCreated: undefined, liveTerminalCount: 0, agents: [] }],
  ])("%s", (_, prs, state) => {
    chat("one", prs, state);
    expect(go().removed).toEqual([]);
    expect(world.removed).toEqual([]);
  });

  it.each([
    ["commits main lacks", () => { world.own = "2\n"; }, "2 commits"],
    ["a changed file", () => { world.status = " M src/a.ts\n"; }, "uncommitted src/a.ts"],
    ["a new file", () => { world.status = "?? notes.md\n"; }, "uncommitted notes.md"],
    ["an env file", () => { world.status = "!! .env.local\n"; }, "it holds .env.local"],
  ])("%s, and says so", (_, change, words) => {
    chat("one", [pr("MERGED")]);
    change();
    expect(summary(go())).toContain(words);
    expect(world.removed).toEqual([]);
  });

  it("review notes in a finished chat with no pull request, and says so", () => {
    chat("one", [], { workspaceStatus: "completed" });
    world.status = "!! .reviews/\n";
    expect(summary(go())).toContain("it holds .reviews/");
    expect(world.removed).toEqual([]);
  });

  it("its own session's worktree, a running worker's, one on main or no branch, and one Orca doesn't report", () => {
    const own = chat("own", [pr("MERGED")]);
    const worker = chat("worker", [pr("MERGED")]);
    chat("on-main", [pr("MERGED")], {}, "refs/heads/main");
    chat("detached", [pr("MERGED")], {}, "");
    world.worktrees.push({ path: "/wt/unknown", branch: "refs/heads/unknown", isMainWorktree: false });
    world.prs.unknown = [pr("MERGED")];
    world.workers = [[{ state: "succeeded", workspace: `id::${own}` }], [{ state: "brand-new-state", workspace: `id::${worker}` }]];
    go({ here: [ROOT, `${own}/src`] });
    expect(world.removed).toEqual([]);
  });

  it("a chat someone went back to during the sweep", () => {
    chat("one", [pr("MERGED")]);
    world.onSecondList = () => { world.states[0]!.agents = [agent({ state: "working" })]; };
    expect(summary(go(), { all: true })).toContain("in use again");
    expect(world.removed).toEqual([]);
  });

  it("everything on a dry run, and everything when a tool fails", () => {
    chat("one", [pr("MERGED")]);
    expect(go({ dryRun: true }).removed).toHaveLength(1);
    for (const tool of ["gh", "git fetch", "git rev-list", "git status", "orca worktree ps", "orca orchestration"]) {
      world.fail = tool;
      expect(() => go(), tool).toThrow();
    }
    expect(world.removed).toEqual([]);
  });
});

describe("after a sweep", () => {
  it.each([["has changes", () => { world.mainStatus = " M a\n"; }], ["is on other", () => { world.mainBranch = "other\n"; }]])(
    "a main checkout that %s is left alone", (words, change) => {
      chat("one", [pr("MERGED")]);
      change();
      expect(summary(go())).toContain(words);
      expect(world.calls.some((c) => c.startsWith("git merge"))).toBe(false);
    });

  it("routine keeps are not shown", () => {
    chat("one", [pr("OPEN")]);
    const done = go();
    expect(summary(done)).toBeNull();
    expect(summary(done, { all: true })).toContain("PR #30 is open");
  });

  it("another waits 10 minutes", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-"));
    try {
      const stamp = join(dir, "stamp");
      expect(throttled(stamp, Date.now())).toBe(false);
      expect(throttled(stamp, Date.now())).toBe(true);
      utimesSync(stamp, new Date(), new Date(Date.now() - 11 * 60_000));
      expect(throttled(stamp, Date.now())).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

it("knows what git prints", () => {
  expect(leftovers("")).toBeNull();
  expect(leftovers("!! .reviews/\n")).toBe("it holds .reviews/");
  expect(leftovers("!! .reviews/\n!! .impeccable/x.md\n", { merged: true })).toBeNull();
  expect(leftovers("!! .reviews-old/\n", { merged: true })).toBe("it holds .reviews-old/");
  expect(leftovers("!! node_modules_old/\n")).toBe("it holds node_modules_old/");
  expect(leftovers('?? "a b.md"\n')).toBe("uncommitted a b.md");
});

it("is a Stop hook of this repository", () => {
  const stop = JSON.parse(readFileSync(".claude/settings.json", "utf8")).hooks.Stop[0].hooks;
  expect(stop.map((h: { args: string[] }) => h.args[0]!.split("/").at(-1))).toEqual(["ask-when-waiting.mjs", "sweep-worktrees.mjs"]);
});
