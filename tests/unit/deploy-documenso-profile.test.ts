import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

/**
 * Documenso is optional in deploy/: the compose profile "documenso", off by default. A club that doesn't use forms
 * starts db, migrate, app, worker, backup and the proxy with no Documenso setting at all; one that does adds
 * COMPOSE_PROFILES=documenso to deploy/.env. Compose refuses a missing ${VAR:?} even in a service whose profile is
 * off, so Documenso's settings are required by deploy/documenso-check.sh, run by the profile's documenso-settings
 * service before Documenso starts.
 */
const read = (file: string) => readFileSync(path.resolve(file), "utf8");
const compose = read("deploy/compose.yml");

/** One service's block of the compose file: from its name to the next service or top-level key. */
function service(name: string): string {
  const at = compose.search(new RegExp(`^  ${name}:\\s*$`, "m"));
  expect(at, name).toBeGreaterThanOrEqual(0);
  const rest = compose.slice(at + 1);
  const next = rest.search(/^ {2}[a-z][a-z0-9_-]*:\s*$|^[a-z]/m);
  return compose.slice(at, next < 0 ? undefined : at + 1 + next);
}

const SETTINGS = ["DOCUMENSO_URL", "DOCUMENSO_DB_PASSWORD", "DOCUMENSO_NEXTAUTH_SECRET", "DOCUMENSO_ENCRYPTION_KEY",
  "DOCUMENSO_ENCRYPTION_SECONDARY_KEY", "DOCUMENSO_SIGNING_CERTIFICATE", "DOCUMENSO_SIGNING_PASSPHRASE", "DOCUMENSO_SMTP_HOST",
  "DOCUMENSO_SMTP_PORT", "DOCUMENSO_SMTP_FROM_ADDRESS", "DOCUMENSO_SMTP_FROM_NAME"];

describe("deploy/compose.yml's documenso profile", () => {
  it("puts Documenso and its check behind the profile, and nothing else", () => {
    expect(service("documenso")).toContain('profiles: ["documenso"]');
    expect(service("documenso-settings")).toContain('profiles: ["documenso"]');
    for (const name of ["db", "migrate", "app", "worker", "backup"]) expect(service(name), name).not.toContain("profiles:");
    expect(service("proxy")).toContain('profiles: ["proxy"]');
    expect(service("documenso")).toContain("documenso-settings: { condition: service_completed_successfully }");
    expect(service("documenso-settings")).toContain("./documenso-check.sh:/opt/booster-rocket/documenso-check.sh:ro");
  });

  it("requires no Documenso setting outside the profile", () => {
    expect(compose).not.toMatch(/\$\{DOCUMENSO_[A-Z_]+:\?/);
    for (const name of ["db", "migrate", "app", "worker", "backup", "proxy"]) {
      for (const m of service(name).matchAll(/\$\{(DOCUMENSO_[A-Z_]+)([^}]*)\}/g)) expect([":-", ":+documenso"], `${name}: ${m[0]}`).toContain(m[2]);
    }
  });

  it("tells the backup service of Documenso's database only when its password is set, and otherwise leaves the name unset", () => {
    const backup = service("backup");
    expect(backup).toContain("BR_DOCUMENSO_DB_NAME: ${DOCUMENSO_DB_PASSWORD:+documenso}");
    expect(backup).toContain('[ -n "$$BR_DOCUMENSO_DB_NAME" ] || unset BR_DOCUMENSO_DB_NAME; exec bash /opt/booster-rocket/scripts/backup-agent.sh "$$@"');
  });

  it("hands the check every setting it requires", () => {
    const block = service("documenso-settings");
    for (const name of SETTINGS) expect(block, name).toContain(`${name}: \${${name}:-}`);
  });

  it("makes db wait for Documenso's database only when there is one", () => {
    const db = service("db");
    expect(db).toContain("DOCUMENSO_DB_PASSWORD: ${DOCUMENSO_DB_PASSWORD:-}");
    expect(db).toContain('{ [ -z \\"$$DOCUMENSO_DB_PASSWORD\\" ] || pg_isready -h 127.0.0.1 -U postgres -d documenso; }');
  });

  it("makes Documenso's role and database on the first start only when its password is set", () => {
    const sql = read("deploy/initdb/10-databases.sql");
    const at = sql.indexOf("\\if :with_documenso"), end = sql.indexOf("\\endif");
    expect(at).toBeGreaterThan(0);
    expect(sql).toContain("\\set documenso_password ''\n\\getenv documenso_password DOCUMENSO_DB_PASSWORD");
    expect(sql).toContain("select length(:'documenso_password') > 0 as with_documenso \\gset");
    for (const line of ["create role documenso", "create database documenso", "revoke all on database documenso"]) {
      const i = sql.indexOf(line);
      expect(i, line).toBeGreaterThan(at);
      expect(i, line).toBeLessThan(end);
    }
    expect(sql.indexOf("create database booster")).toBeLessThan(at);
  });

  it("says in the env example that the Documenso settings are the profile's alone", () => {
    const example = read("deploy/.env.example");
    expect(example).toMatch(/^# COMPOSE_PROFILES=documenso$/m);
    const documenso = example.slice(example.indexOf("# Documenso\n"));
    expect(documenso).toContain('Only with the "documenso" profile');
  });
});

describe("deploy/documenso-check.sh", () => {
  const SCRIPT = path.resolve("deploy/documenso-check.sh");
  const run = (env: Record<string, string>) => {
    const clean: NodeJS.ProcessEnv = { ...process.env, ...env };
    for (const name of Object.keys(clean)) if (name.startsWith("DOCUMENSO_") && !(name in env)) delete clean[name];
    return spawnSync("sh", [SCRIPT], { encoding: "utf8", env: clean });
  };
  const all = Object.fromEntries(SETTINGS.map((name, i) => [name, `value-${i}-of-${name.toLowerCase()}`]));

  it("lets Documenso start when every setting is filled in", () => {
    const r = run(all);
    expect(r.status, r.stderr).toBe(0);
  });

  it("stops the start naming every empty line, and prints no value", () => {
    const r = run({ ...all, DOCUMENSO_SIGNING_PASSPHRASE: "", DOCUMENSO_SMTP_HOST: "" });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("these lines of deploy/.env are empty: DOCUMENSO_SIGNING_PASSPHRASE DOCUMENSO_SMTP_HOST\n");
    for (const value of Object.values(all)) expect(r.stdout + r.stderr).not.toContain(value);
  });

  it("names all of them when none is set", () => {
    const r = run({});
    expect(r.status).toBe(2);
    expect(r.stderr).toContain(`these lines of deploy/.env are empty: ${SETTINGS.join(" ")}\n`);
  });
});
