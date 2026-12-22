import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { compareVersions, parseVersion, stableMoves } from "../../scripts/stable-release.mjs";

/**
 * The release workflow (v1 spec §14): every release passes CI before `stable` moves. The image is built and pushed only
 * after a job has found CI's own run, finished green, on the release's commit.
 */
const read = (file: string) => readFileSync(path.resolve(__dirname, "../..", file), "utf8");
const release = read(".github/workflows/release.yml");
/** One job's block of the workflow: from its name to the next job's. */
const job = (name: string) => {
  const at = release.indexOf(`\n  ${name}:\n`);
  if (at < 0) throw new Error(`no job "${name}"`);
  const next = release.slice(at + 1).search(/\n {2}[a-z-]+:\n/);
  return release.slice(at, next < 0 ? undefined : at + 1 + next);
};

describe("a release publishes only a commit CI has passed on", () => {
  it("has a first job that asks GitHub for a green run of ci.yml on the release's own commit, and stops when there is none", () => {
    const gate = job("ci-passed");
    expect(gate).toContain("actions/workflows/ci.yml/runs?head_sha=${GITHUB_SHA}&status=success");
    expect(gate).toMatch(/if \[ "\$passed" -lt 1 \]; then[\s\S]*exit 1/);
    expect(gate).toMatch(/permissions:\n\s+actions: read/);
  });

  it("builds and pushes the image, stable among its tags, only after that job", () => {
    const image = job("image");
    expect(image).toMatch(/\n {4}needs: ci-passed\n/);
    expect(image).toContain("tags+=(stable)");
    expect(image).toMatch(/packages: write/);
    // Writing packages is the image job's alone.
    expect(release.slice(0, release.indexOf("\njobs:"))).not.toContain("packages: write");
  });

  it("can find CI's run for a commit on main: CI runs there by hand, as the release's own steps say", () => {
    // CI runs on pull requests and by hand only (no run on a push to main), so a release asks for one on main first.
    expect(read(".github/workflows/ci.yml")).toMatch(/\non:\n {2}pull_request:\n {2}workflow_dispatch:\n(?! )/);
    for (const doc of [".github/workflows/release.yml", "docs/runbooks/before-the-first-family.md", "ci/runner/README.md"]) {
      expect(read(doc), doc).toContain("gh workflow run ci.yml --ref main");
    }
  });
});

describe("the install documents name the image the workflow publishes", () => {
  /** The repository's name on GitHub, which the workflow gives the image. The Docker names and paths here stay booster-rocket. */
  const NAME = "boosters-rocket";
  const under = (dir: string) => readdirSync(path.resolve(__dirname, "../..", dir), { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile())
    .map((f) => path.relative(path.resolve(__dirname, "../.."), path.join(f.parentPath, f.name)).replaceAll("\\", "/"));
  /** Everything a club installs from; docs/superpowers keeps the specs and plans as they were written. A club's own deploy/.env isn't ours to read. */
  const files = ["README.md", ...under("deploy"), ...under("docs")].filter((f) => !f.startsWith("docs/superpowers/") && f !== "deploy/.env");
  /** The name in each image address of the registry: ghcr.io/<owner>/NAME. */
  const imagesIn = (text: string) => [...text.matchAll(/ghcr\.io\/[^/\s]+\/([\w.-]+)/g)].map((m) => m[1]);

  it("takes the image's name from the repository's", () => {
    expect(release).toContain('image="${REGISTRY}/${GITHUB_REPOSITORY,,}"');
  });

  it("gives every image address that name", () => {
    const named = files.flatMap((file) => imagesIn(read(file)).map((name) => ({ file, name })));
    expect(named.filter((n) => n.name !== NAME)).toEqual([]);
    expect(new Set(named.map((n) => n.file))).toEqual(new Set(["deploy/.env.example", "deploy/compose.yml", "docs/runbooks/first-install.md"]));
  });

  it("looks for the package under that name after the first release", () => {
    expect(read("docs/runbooks/before-the-first-family.md")).toContain(`**Packages** shows \`${NAME}\``);
  });

  it("says which servers the published image runs on, and that an ARM one builds its own", () => {
    // The workflow builds on one x86-64 runner and names no other platform.
    expect(release).not.toMatch(/--platform|buildx/);
    const install = read("docs/runbooks/first-install.md").replace(/\s+/g, " ");
    expect(install).toContain("The published image is for x86-64 servers only");
    expect(install).toContain("an ARM server (it prints `aarch64`) builds its own");
  });

  it("quotes the words an unnamed image stops with", () => {
    for (const file of ["deploy/compose.yml", "docs/runbooks/first-install.md"]) expect(read(file), file).toContain("SET-BOOSTER_ROCKET_IMAGE-IN-ENV");
  });
});

/** One step's block of the image job: from its name to the next step's. */
const step = (name: string) => {
  const image = job("image");
  const at = image.indexOf(`      - name: ${name}\n`);
  if (at < 0) throw new Error(`no step "${name}"`);
  const next = image.indexOf("\n      - ", at + 1);
  return image.slice(at, next < 0 ? undefined : next);
};

describe("each release is handled once", () => {
  it("builds a pre-release on published, handles a full release on released, and skips a full release's published", () => {
    expect(release).toMatch(/\n {4}types: \[published, released\]\n/);
    expect(job("ci-passed")).toMatch(/\n {4}if: github\.event\.action == 'released' \|\| github\.event\.release\.prerelease\n/);
    // The image job has no condition of its own: it is skipped with the job it needs, and never runs past a refusal.
    expect(job("image")).not.toMatch(/\n {4}if:/);
  });

  it("keeps every waiting run, so the skipped one never cancels a release that waits", () => {
    expect(release).toMatch(/\nconcurrency:\n {2}group: release\n {2}cancel-in-progress: false\n(?: {2}#.*\n)* {2}queue: max\n/);
  });
});

describe("a pre-release changed to a full release", () => {
  it("uses the image already published for its version, only when it was built from the release's own commit", () => {
    const existing = step("Look for the image already published for this version");
    expect(existing).toContain("if: github.event.action == 'released'");
    expect(existing).toContain('docker pull "$IMAGE:$VERSION"');
    expect(existing).toMatch(/if \[ "\$revision" = "\$GITHUB_SHA" \]; then\n\s+reuse=true/);
    expect(existing.match(/reuse=true/g)).toHaveLength(1);
    expect(step("Build the production image")).toContain('--label "org.opencontainers.image.revision=${GITHUB_SHA}"');
  });

  it("isn't built or checked a second time then, and is both otherwise", () => {
    for (const name of ["Build the production image", "Smoke-test the image", "No env-file secrets in the image"]) {
      expect(step(name), name).toContain("\n        if: steps.existing.outputs.reuse != 'true'\n");
    }
  });
});

describe("stable moves only to the highest full release", () => {
  it("is pushed only when the comparison says so, which reads full releases alone and never runs for a pre-release", () => {
    const decide = step("Decide whether stable moves");
    expect(decide).toContain("if: github.event.action == 'released'");
    expect(decide).toContain("select((.draft or .prerelease) | not)");
    expect(decide).toContain("--paginate");
    expect(decide).toContain('node scripts/stable-release.mjs "$TAG_NAME"');
    const push = step("Push to the GitHub Container Registry");
    expect(push).toContain('if [ "$STABLE_MOVES" = "true" ]; then tags+=(stable); fi');
    expect(release.match(/tags\+=\(stable\)/g)).toHaveLength(1);
    // The version and commit tags don't wait on it.
    expect(push).toContain('if [ "$REUSE" != "true" ]; then tags+=("$COMMIT" "$VERSION"); fi');
  });

  it("orders versions as Semantic Versioning does", () => {
    const ascending = ["0.1.0", "1.0.0-alpha", "1.0.0-alpha.1", "1.0.0-alpha.beta", "1.0.0-beta", "1.0.0-beta.2", "1.0.0-beta.11", "1.0.0-rc.1", "v1.0.0", "1.0.1", "1.9.0", "v1.10.0", "2.0.0"];
    ascending.forEach((a, i) => ascending.forEach((b, j) => {
      expect(Math.sign(compareVersions(parseVersion(a)!, parseVersion(b)!)), `${a} against ${b}`).toBe(Math.sign(i - j));
    }));
  });

  it.each([
    ["the first full release", "v1.0.0", ["v1.0.0"], true],
    ["1.10.0 after 1.9.0", "v1.10.0", ["v1.10.0", "v1.9.0"], true],
    ["1.9.0 after 1.10.0", "v1.9.0", ["v1.9.0", "v1.10.0"], false],
    ["1.0.1 after 1.1.0", "v1.0.1", ["v1.0.1", "v1.1.0", "v1.0.0"], false],
    ["the same version under another tag", "1.0.0", ["1.0.0", "v1.0.0"], false],
    ["its own tag not listed yet", "v1.1.0", ["v1.0.0"], true],
    ["a release whose tag is no version", "v1.0.0", ["v1.0.0", "nightly"], true],
  ])("%s", (_, tag, full, moves) => {
    expect(stableMoves(tag, full).moves).toBe(moves);
  });

  it("answers the workflow in one word, and the log with the reason", () => {
    const run = (tag: string, input: string) => spawnSync(process.execPath, [path.resolve(__dirname, "../../scripts/stable-release.mjs"), tag], { input, encoding: "utf8" });
    const stays = run("v1.0.1", "v1.0.1\nv1.1.0\n");
    expect(stays.stdout).toBe("false\n");
    expect(stays.stderr).toBe("stable stays where it is: v1.0.1 is lower than v1.1.0, another full release.\n");
    expect(run("v1.1.0", "\n").stdout).toBe("true\n");
    const refused = run("latest", "v1.0.0\n");
    expect(refused.status).not.toBe(0);
    expect(refused.stdout).toBe("");
  });
});
