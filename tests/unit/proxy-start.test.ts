import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

/**
 * The built-in proxy (deploy/compose.yml, profile "proxy") starts through deploy/proxy-start.sh, which refuses an
 * address Caddy would read a path from. "https://portal.example.org/" as a site address matches the exact path "/"
 * alone, so every other page of the portal would come back empty, with nothing in any log. Documenso's address is
 * served only when DOCUMENSO_URL is set (the "documenso" profile, for forms): the script writes the one file the
 * Caddyfile imports for it, Documenso's site or nothing.
 */
const SCRIPT = path.resolve("deploy/proxy-start.sh");
let dir: string, log: string, sites: string;
beforeAll(() => {
  dir = mkdtempSync(path.join(tmpdir(), "br-proxy-start-"));
  log = path.join(dir, "caddy.log");
  sites = path.join(dir, "sites");
  // Caddy is stood in for: it records how it was started.
  writeFileSync(path.join(dir, "caddy"), `#!/bin/sh\necho "caddy $*" >> ${JSON.stringify(log.replace(/\\/g, "/"))}\n`);
  chmodSync(path.join(dir, "caddy"), 0o755);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const start = (APP_URL: string, DOCUMENSO_URL: string | undefined) => {
  rmSync(log, { force: true });
  rmSync(sites, { recursive: true, force: true });
  const env: NodeJS.ProcessEnv = { ...process.env, PATH: `${dir}${path.delimiter}${process.env.PATH ?? ""}`, APP_URL, PROXY_SITES_DIR: sites.replace(/\\/g, "/") };
  delete env.DOCUMENSO_URL;
  if (DOCUMENSO_URL !== undefined) env.DOCUMENSO_URL = DOCUMENSO_URL;
  const r = spawnSync("sh", [SCRIPT], { encoding: "utf8", env });
  let ran = "", site: string | null = null;
  try { ran = readFileSync(log, "utf8"); } catch { /* not started */ }
  try { site = readFileSync(path.join(sites, "documenso.caddy"), "utf8"); } catch { /* not written */ }
  return { ...r, ran, site };
};

describe("deploy/proxy-start.sh", () => {
  it.each([["https://portal.example.org", "https://sign.example.org"], ["http://portal.example.org:8080", "https://sign.example.org:8443"]])(
    "starts Caddy with its Caddyfile for %s and %s", (app, documenso) => {
      const r = start(app, documenso);
      expect(r.status, r.stderr).toBe(0);
      expect(r.ran).toBe("caddy run --config /etc/caddy/Caddyfile --adapter caddyfile\n");
      expect(r.site).toBe(`${documenso} {\n\timport to_upstream documenso:3000\n}\n`);
    });

  it.each([["empty", ""], ["unset", undefined]])("serves the portal alone when DOCUMENSO_URL is %s (no forms)", (_, documenso) => {
    const r = start("https://portal.example.org", documenso);
    expect(r.status, r.stderr).toBe(0);
    expect(r.ran).toBe("caddy run --config /etc/caddy/Caddyfile --adapter caddyfile\n");
    expect(r.site).toBe("");
  });

  it.each([
    ["APP_URL", "https://portal.example.org/", "https://sign.example.org"],
    ["APP_URL", "https://portal.example.org/portal", "https://sign.example.org"],
    ["APP_URL", "portal.example.org", "https://sign.example.org"],
    ["APP_URL", "", "https://sign.example.org"],
    ["DOCUMENSO_URL", "https://portal.example.org", "https://sign.example.org/"],
    ["DOCUMENSO_URL", "https://portal.example.org", "https://sign.example.org/?x=1"],
    ["DOCUMENSO_URL", "https://portal.example.org", "https://user@sign.example.org"],
    ["DOCUMENSO_URL", "https://portal.example.org", "sign.example.org"],
    ["DOCUMENSO_URL", "https://portal.example.org", "https://sign.example.org{"],
  ])("refuses %s in %j / %j and never starts Caddy", (which, app, documenso) => {
    const r = start(app, documenso);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain(`${which} in deploy/.env must be the address and nothing after it`);
    expect(r.ran).toBe("");
  });

  it("is how the compose file starts the proxy", () => {
    const compose = readFileSync(path.resolve("deploy/compose.yml"), "utf8");
    const proxy = compose.slice(compose.indexOf("\n  proxy:"));
    expect(proxy).toContain('command: ["sh", "/etc/caddy/proxy-start.sh"]');
    expect(proxy).toContain("./proxy-start.sh:/etc/caddy/proxy-start.sh:ro");
    // It starts without Documenso, and waits for it only when the "documenso" profile runs it.
    expect(proxy).toContain("documenso: { condition: service_started, required: false }");
    expect(proxy).toContain("DOCUMENSO_URL: ${DOCUMENSO_URL:-}");
  });

  it("is the one way the Caddyfile serves Documenso", () => {
    const caddyfile = readFileSync(path.resolve("deploy/Caddyfile"), "utf8");
    expect(caddyfile).toMatch(/^import \/etc\/caddy\/sites\/documenso\.caddy$/m);
    expect(caddyfile).not.toContain("{$DOCUMENSO_URL} {");
    expect(caddyfile).not.toContain("documenso:3000\n");
    expect(readFileSync(SCRIPT, "utf8")).toContain('sites="${PROXY_SITES_DIR:-/etc/caddy/sites}"');
  });
});
