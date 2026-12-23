import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

/**
 * CI's test jobs run side by side (issue #428), and `test`, the one check main's protection requires for them, is green
 * only when every one of them passed: GitHub counts a skipped check as passed, so it must run and fail instead.
 */
const ci = readFileSync(path.resolve(__dirname, "../../.github/workflows/ci.yml"), "utf8").replaceAll("\r\n", "\n");
const jobs = new Map(ci.slice(ci.indexOf("\njobs:\n") + 7).split(/^(?= {2}[a-z][\w-]*:\n)/m).map((block) => [/^ {2}([\w-]+):/.exec(block)![1]!, block]));
const job = (name: string) => jobs.get(name) ?? "";

describe("CI's jobs", () => {
  it("run the checks and unit and integration tests in one, and the browser tests in one for each width", () => {
    expect([...jobs.keys()]).toEqual(["commits", "checks", "browser", "test", "image"]);
    for (const run of ["pnpm lint", "shellcheck ", "Invoke-ScriptAnalyzer", "pnpm typecheck", "pnpm test\n"]) expect(job("checks"), run).toContain(run);
    expect(job("browser")).toContain("matrix: { width: [phone, desktop] }");
    const steps = ["pnpm build\n", "node scripts/check-client-bundle.mjs", "playwright install", "pnpm db:migrate", "scripts/seed-e2e.ts", "pnpm e2e --project=${{ matrix.width }}\n"].map((s) => job("browser").indexOf(s));
    expect(steps).not.toContain(-1);
    expect(steps).toEqual([...steps].sort((a, b) => a - b));
  });

  it("start the test jobs together, one width's failure never stopping the other, each with its own Postgres and time limit", () => {
    for (const name of ["checks", "browser"]) {
      expect(job(name), name).not.toMatch(/^ {4}(needs|if):/m);
      expect(job(name), name).toMatch(/^ {4}services:\n {6}postgres:/m);
    }
    expect(job("browser")).toContain("fail-fast: false");
    for (const [name, block] of jobs) expect(block, name).toMatch(/^ {4}timeout-minutes: \d+$/m);
  });

  it("run where CI_RUNNER_LABELS says, and Dependabot's always on a hosted runner", () => {
    for (const name of ["checks", "browser", "test", "image"]) {
      expect(job(name), name).toContain(`runs-on: \${{ (github.actor == 'dependabot[bot]' || github.event.pull_request.user.login == 'dependabot[bot]') && fromJSON('["ubuntu-latest"]') || fromJSON(vars.CI_RUNNER_LABELS || '["ubuntu-latest"]') }}\n`);
    }
  });
});

describe("the check named test", () => {
  const gate = job("test");
  const needs = /^ {4}needs: \[(.+)\]$/m.exec(gate)?.[1]!.split(", ") ?? [];

  it("waits for every other test job and runs whatever became of them", () => {
    expect(needs).toEqual([...jobs.keys()].filter((name) => !["commits", "test", "image"].includes(name)));
    expect(gate).toMatch(/^ {4}if: always\(\)$/m);
    expect(gate).not.toContain("continue-on-error");
    for (const name of needs) expect(gate).toContain(`${name.toUpperCase()}: \${{ needs.${name}.result }}\n`);
  });

  it("passes only when each of them passed", () => {
    const script = gate.slice(gate.indexOf("run: |\n") + 7);
    // As GitHub runs a step that names no shell: bash -e.
    const passes = (results: Record<string, string>) => spawnSync("bash", ["-e", "-c", script], { env: { ...process.env, ...results }, encoding: "utf8" }).status === 0;
    const all = Object.fromEntries(needs.map((name) => [name.toUpperCase(), "success"]));
    expect(passes(all)).toBe(true);
    for (const name of Object.keys(all)) for (const result of ["failure", "cancelled", "skipped", ""]) expect(passes({ ...all, [name]: result }), `${name} ${result}`).toBe(false);
  });
});
