import { expect } from "vitest";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";

/** A club's installation for a test: deploy/compose.yml itself, run with docker compose, on volumes of its own. */
const root = path.resolve(__dirname, "../..");
const IMAGE = /^\s+image:\s*(postgres:\S+)/m.exec(readFileSync(path.join(root, "deploy/compose.yml"), "utf8"))![1]!;
const PORTAL_DUMP = /^booster-rocket-\d{8}T\d{6}Z\.dump$/, DOC_DUMP = /^documenso-\d{8}T\d{6}Z\.dump$/;
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The Postgres image the file names, pulled when it isn't here. */
export function pullPostgres() {
  const there = spawnSync("docker", ["image", "inspect", IMAGE]).status === 0 || spawnSync("docker", ["pull", "-q", IMAGE], { timeout: 280_000 }).status === 0;
  expect(there, `docker can't run ${IMAGE}`).toBe(true);
}

/** One installation: a compose project of its own, with its env file and backups folder in a temporary folder. */
export function installation(documensoPassword: string, o: { initdbArgs?: string } = {}) {
  const project = `br-club-${process.pid}-${randomBytes(3).toString("hex")}`;
  const work = mkdtempSync(path.join(tmpdir(), "br-club-"));
  const backups = mkdtempSync(path.join(tmpdir(), "br-club-backups-"));
  // Compose reads the shell's variables before the env file's: only the env file may answer here.
  const names = [...readFileSync(path.join(root, "deploy/compose.yml"), "utf8").matchAll(/\$\{([A-Z_]+)/g)].map((m) => m[1]!);
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !names.includes(k) && !k.startsWith("COMPOSE_"))) as NodeJS.ProcessEnv;
  const settings: Record<string, string> = {
    POSTGRES_SUPERUSER_PASSWORD: "admin-not-secret", PORTAL_DB_PASSWORD: "portal-not-secret", DOCUMENSO_DB_PASSWORD: documensoPassword,
    CLUB_TIME_ZONE: "UTC", APP_URL: "http://localhost:3000", BETTER_AUTH_SECRET: "not-secret", SETTINGS_ENCRYPTION_KEY: "not-secret",
    CLIENT_IP_HEADER: "none", BACKUP_DIR: backups, BACKUP_AT: "off",
  };
  // Only so the test can run the portal's migrations: the compose file gives the database no port on this machine. The
  // server is made as that file makes it, unless the test asks for an old one (initdbArgs).
  writeFileSync(path.join(work, "for-migrations.yml"), 'services:\n  db:\n    ports: ["127.0.0.1::5432"]\n'
    + (o.initdbArgs ? `    environment:\n      POSTGRES_INITDB_ARGS: "${o.initdbArgs}"\n` : ""));
  const save = (change: Record<string, string> = {}) => {
    Object.assign(settings, change);
    writeFileSync(path.join(work, ".env"), Object.entries(settings).map(([k, v]) => `${k}=${v}\n`).join(""));
  };
  save();
  const compose = (...args: string[]) => spawnSync("docker", ["compose", "-p", project, "--env-file", path.join(work, ".env"),
    "-f", path.join(root, "deploy/compose.yml"), "-f", path.join(work, "for-migrations.yml"), ...args], { encoding: "utf8", timeout: 240_000, env });
  const sql = (query: string, database = "booster") => {
    const r = compose("exec", "-T", "db", "psql", "-U", "postgres", "-d", database, "-v", "ON_ERROR_STOP=1", "-Atqc", query);
    expect(r.status, r.stderr).toBe(0);
    return r.stdout.trim();
  };
  return {
    save, compose, sql,
    backups,
    up() {
      const up = compose("up", "-d", "--wait", "db");
      expect(up.status, up.stderr).toBe(0);
    },
    /** A database's own login, from this machine: the portal's, or Documenso's. */
    url(database: "booster" | "documenso" = "booster") {
      const password = database === "booster" ? settings.PORTAL_DB_PASSWORD : settings.DOCUMENSO_DB_PASSWORD;
      return `postgresql://${database}:${password}@${compose("port", "db", "5432").stdout.trim()}/${database}`;
    },
    migrate(...args: string[]) {
      return spawnSync("node", ["scripts/migrate.mjs", ...args], { cwd: root, encoding: "utf8", env: { ...env, DATABASE_URL: this.url() } });
    },
    start() {
      this.up();
      const m = this.migrate();
      expect(m.status, m.stderr).toBe(0);
    },
    /** Each database that isn't a template, as "name|encoding|collation|character type|owner". */
    databases: () => sql("select concat_ws('|', datname, pg_encoding_to_char(encoding), datcollate, datctype, pg_get_userbyid(datdba)) from pg_database where not datistemplate order by datname", "postgres").split("\n"),
    /** The command the runbooks give. --no-deps: the database is up, and stays as it is when the env file changes. */
    now: () => compose("run", "--rm", "-T", "--no-deps", "backup", "--now"),
    portalDumps: () => readdirSync(backups).filter((f) => PORTAL_DUMP.test(f)).sort(),
    documensoDumps: () => readdirSync(backups).filter((f) => DOC_DUMP.test(f)).sort(),
    recorded: () => JSON.parse(sql("select coalesce((select value from setting where key = 'backup.last_success'), 'null'::jsonb)")) as { file: string; documenso: { file: string } | null } | null,
    /** Back up now on Settings, Backups: the request the page writes. */
    ask: () => sql("insert into backup_request (kind, requested_label) values ('backup', 'admin@club.org') returning id"),
    /** The outcome of the newest finished backup request that isn't one of these, once the service has done one. */
    async finished(but: string[], seconds: number) {
      for (let i = 0; i < seconds; i++) {
        const row = sql(`select json_build_object('id', id, 'outcome', outcome, 'words', words, 'by', requested_label) from backup_request where finished_at is not null and id::text <> all ('{${but.join(",")}}') order by finished_at desc limit 1`);
        if (row) return JSON.parse(row) as { id: string; outcome: string; words: string; by: string | null };
        await pause(1000);
      }
      throw new Error(`no backup request was finished: ${compose("logs", "backup").stdout}`);
    },
    tearDown() {
      compose("down", "-v", "--remove-orphans");
      for (const d of [work, backups]) rmSync(d, { recursive: true, force: true });
    },
  };
}
