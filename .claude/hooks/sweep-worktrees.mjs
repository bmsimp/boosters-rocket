// Stop hook: closes the Orca chats and worktrees whose work is finished (docs/agents/sweep-worktrees.md says when).
// Nothing in a Claude session fires when a pull request merges, so the end of any turn sweeps, at most every 10 minutes.
// It never holds a turn back: any error is a note on stderr and the sweep stops there.
//   node .claude/hooks/sweep-worktrees.mjs --dry-run   says what it would remove, and removes nothing
//   node .claude/hooks/sweep-worktrees.mjs --now       sweeps without waiting for the 10 minutes (after a merge)
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const REPO = "bmsimp/boosters-rocket";
const MAIN = "main";
const THROTTLE_MS = 10 * 60_000;
export const IDLE_MS = 30 * 60_000;
// Ignored by git and made again by a command. Any other ignored file (.env) keeps its worktree.
const REGENERATED = /^(?:(?:.*\/)?node_modules|\.pnpm-store|\.next|out|build|coverage|\.e2e|test-results|playwright-report|next-env\.d\.ts|[^/]*\.tsbuildinfo)(?:\/|$)/;
// A builder's working notes: once its pull request has merged, what should last is in the PR body.
const NOTES = /^(?:\.reviews|\.impeccable)(?:\/|$)/;
// A worker in any other state, a new one included, counts as running.
const SETTLED = new Set(["succeeded", "failed", "canceled", "cancelled", "abandoned", "stopped", "blocked"]);

export function norm(p) {
  const full = path.resolve(p).replaceAll("\\", "/").replace(/\/+$/, "");
  return process.platform === "win32" ? full.toLowerCase() : full;
}
const inside = (p, root) => norm(p) === norm(root) || norm(p).startsWith(`${norm(root)}/`);

/** An automation's chat whose agent is done with no question open, idle for 30 minutes. A field Orca leaves out means no. */
export function idleChat(w, now) {
  const agents = w.agents ?? [];
  if (w.automationCreated !== true || w.isPinned !== false || agents.length === 0) return false;
  if (agents.some((a) => a.state !== "done")) return false;
  if (!(w.liveTerminalCount <= agents.length) || w.unverifiableTerminalCount !== 0) return false;
  const times = [w.lastOutputAt, ...agents.flatMap((a) => [a.stateStartedAt, a.updatedAt])].filter(Boolean);
  return times.length > 0 && now - Math.max(...times) >= IDLE_MS;
}

/** Why git says the worktree still holds something of its own, or null. With `merged`, review notes don't count. */
export function leftovers(status, { merged = false } = {}) {
  for (const line of status.split("\n").filter(Boolean)) {
    const name = line.slice(3).replace(/^"|"$/g, "");
    if (line.startsWith("!!") ? !REGENERATED.test(name) && !(merged && NOTES.test(name)) : true) return line.startsWith("!!") ? `it holds ${name}` : `uncommitted ${name}`;
  }
  return null;
}

/**
 * @param {{ run: (cmd: string, args: string[], cwd?: string) => string, now: () => number, exists: (p: string) => boolean }} tools
 * @param {{ here: string[], dryRun?: boolean }} options  here: the folders of the session that sweeps
 */
export function sweep({ run, now, exists }, { here, dryRun = false }) {
  const git = (cwd, ...args) => run("git", args, cwd);
  const orca = (...args) => {
    const answer = JSON.parse(run("orca", [...args, "--json"]));
    if (!answer.ok) throw new Error(`orca ${args.slice(0, 2).join(" ")} failed`);
    return answer.result;
  };
  const list = () => orca("worktree", "ps", "--limit", "500").worktrees;
  const root = mainCheckout(git, here[0]);
  const removed = [], kept = [], notes = [];

  const running = new Set();
  for (let cursor, page = 0; page < 20; page++) {
    const workers = orca("orchestration", "worker-list", "--environment", "local", "--limit", "100", ...(cursor ? ["--cursor", cursor] : []));
    for (const w of workers.workers ?? []) {
      if (!SETTLED.has(w.state) && w.workspace) running.add(norm(w.workspace.split("::").at(-1)));
    }
    cursor = workers.nextCursor;
    if (!cursor) break;
  }

  const states = new Map(list().filter((w) => w.path).map((w) => [norm(w.path), w]));
  const worktrees = orca("worktree", "list", "--repo", `path:${root}`).worktrees.filter((w) =>
    !w.isMainWorktree && !w.isBare && norm(w.path) !== norm(root) && !here.some((p) => inside(p, w.path)));
  if (worktrees.length) git(root, "fetch", "--quiet", "origin", MAIN);

  for (const { path: where, branch: ref } of worktrees) {
    const name = states.get(norm(where))?.displayName || path.basename(where);
    const keep = (why, tell = false) => kept.push({ name, why, tell });
    const state = states.get(norm(where));
    const branch = (ref ?? "").replace(/^refs\/heads\//, "");
    if (!state) { keep("Orca doesn't say what runs in it"); continue; }
    if (!branch || branch === MAIN) { keep(branch ? `on ${MAIN}` : "on no branch"); continue; }
    if (running.has(norm(where))) { keep("a worker is running"); continue; }
    if (!exists(where)) { keep("missing on disk"); continue; }
    const chat = idleChat(state, now());
    const empty = state.liveTerminalCount === 0 && state.unverifiableTerminalCount === 0 && !state.isPinned
      && (state.agents ?? []).every((a) => a.state === "done");
    if (!chat && !empty) { keep("in use, or idle for under 30 minutes"); continue; }

    const prs = JSON.parse(run("gh", ["pr", "list", "-R", REPO, "--head", branch, "--state", "all", "--json", "number,state,labels,isCrossRepository"]))
      .filter((p) => !p.isCrossRepository);
    const stop = prs.find((p) => p.state === "OPEN" || p.labels.some((l) => l.name === "needs-owner"));
    if (stop) { keep(stop.state === "OPEN" ? `PR #${stop.number} is open` : `PR #${stop.number} waits on the owner`); continue; }
    const merged = prs.find((p) => p.state === "MERGED");
    if (!merged && prs.length) { keep(`PR #${prs[0].number} was closed without merging`); continue; }
    if (!merged && !(chat && state.workspaceStatus === "completed")) { keep("no pull request, and not marked completed"); continue; }
    // main takes merge commits only, so a merged branch has no commit that main lacks.
    const own = Number(git(where, "rev-list", "--count", "HEAD", "--not", `origin/${MAIN}`).trim());
    if (own !== 0) { keep(`${own} commits that aren't on ${MAIN}`, Boolean(merged)); continue; }
    const left = leftovers(git(where, "status", "--porcelain", "--ignored", "--untracked-files=normal"), { merged: Boolean(merged) });
    if (left) { keep(left, true); continue; }

    const label = `${name} (${merged ? `PR #${merged.number} merged` : "finished, no pull request"})`;
    if (dryRun) { removed.push(label); continue; }
    // Someone may have gone back to it since the list was read.
    const again = list().find((w) => w.path && norm(w.path) === norm(where));
    const still = again && (chat ? idleChat(again, now()) : again.liveTerminalCount === 0 && (again.agents ?? []).every((a) => a.state === "done"));
    if (!still) { keep("in use again"); continue; }
    orca("worktree", "rm", "--worktree", `path:${where}`, "--force", "--delete-branch");
    removed.push(label);
  }

  if (removed.length && !dryRun) {
    const on = git(root, "branch", "--show-current").trim();
    const changed = git(root, "status", "--porcelain", "--untracked-files=no").trim();
    if (on === MAIN && !changed) {
      git(root, "merge", "--ff-only", "--quiet", `origin/${MAIN}`);
      notes.push(`${MAIN} brought up to date`);
    } else notes.push(`the main checkout ${on === MAIN ? "has changes" : `is on ${on || "no branch"}`}, so it was not updated`);
  }
  return { removed, kept, notes };
}

const mainCheckout = (git, cwd) => path.dirname(git(cwd, "rev-parse", "--path-format=absolute", "--git-common-dir").trim());

/** One line; without `all`, only what was removed and what someone may want to look at. */
export function summary({ removed, kept, notes }, { all = false, dryRun = false } = {}) {
  const shown = kept.filter((k) => all || k.tell).map((k) => `${k.name} (${k.why})`);
  const parts = [removed.length && `${dryRun ? "would remove" : "removed"} ${removed.join(", ")}`, shown.length && `kept ${shown.join(", ")}`, ...notes].filter(Boolean);
  return parts.length ? `Worktree sweep: ${parts.join("; ")}.` : null;
}

/** True when a sweep ran in the last 10 minutes; otherwise takes this turn's slot. */
export function throttled(stamp, now) {
  if (existsSync(stamp) && now - statSync(stamp).mtimeMs < THROTTLE_MS) return true;
  writeFileSync(stamp, "");
  return false;
}

const real = {
  now: Date.now,
  exists: existsSync,
  run: (cmd, args, cwd) => execFileSync(cmd === "orca" ? process.env.ORCA_CLI_COMMAND || "orca" : cmd, args,
    { cwd, encoding: "utf8", timeout: args[1] === "rm" ? 120_000 : 30_000, maxBuffer: 64 * 1024 * 1024, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] }),
};

async function main() {
  const dryRun = process.argv.includes("--dry-run");
  if (dryRun || process.argv.includes("--now")) {
    console.log(summary(sweep(real, { here: [process.cwd()], dryRun }), { all: true, dryRun }) ?? "Worktree sweep: nothing to do.");
    return;
  }
  let input = "";
  for await (const chunk of process.stdin) input += chunk;
  const here = [JSON.parse(input).cwd ?? process.cwd(), process.env.CLAUDE_PROJECT_DIR].filter(Boolean);
  const root = mainCheckout((cwd, ...args) => real.run("git", args, cwd), here[0]);
  if (throttled(path.join(tmpdir(), `boosters-rocket-sweep-${createHash("sha1").update(norm(root)).digest("hex").slice(0, 12)}`), Date.now())) return;
  const done = sweep(real, { here });
  console.error(summary(done, { all: true }) ?? "Worktree sweep: nothing to do.");
  const brief = summary(done);
  if (brief) console.log(JSON.stringify({ systemMessage: brief }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const byHand = process.argv.length > 2;
  await main().catch((e) => {
    console.error(`Worktree sweep stopped: ${String(e.message).split("\n")[0]}`);
    process.exitCode = byHand ? 1 : 0;
  });
}
