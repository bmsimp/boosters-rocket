import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";

/**
 * A club's own backups, run for real from deploy/compose.yml with docker compose: its db service, made by
 * deploy/initdb/, and its backup service, with that file's own settings and entrypoint. Without Documenso
 * (DOCUMENSO_DB_PASSWORD empty, as deploy/.env.example has it) each way of asking backs up the portal's database and
 * records it for Health. With it, a Documenso database that isn't there backs up nothing.
 */
const root = path.resolve(__dirname, "../..");
const IMAGE = /^\s+image:\s*(postgres:\S+)/m.exec(readFileSync(path.join(root, "deploy/compose.yml"), "utf8"))![1]!;
const PORTAL_DUMP = /^booster-rocket-\d{8}T\d{6}Z\.dump$/, DOC_DUMP = /^documenso-\d{8}T\d{6}Z\.dump$/;
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** One installation: a compose project of its own, with its env file and backups folder in a temporary folder. */
function installation(documensoPassword: string) {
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
  // Only so the test can run the portal's migrations: the compose file gives the database no port on this machine, and
  // makes it in SQL_ASCII, where they stop (issue #502: the encoding goes from here once that is fixed).
  writeFileSync(path.join(work, "for-migrations.yml"),
    'services:\n  db:\n    ports: ["127.0.0.1::5432"]\n    environment:\n      POSTGRES_INITDB_ARGS: "--encoding=UTF8"\n');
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
    start() {
      const up = compose("up", "-d", "--wait", "db");
      expect(up.status, up.stderr).toBe(0);
      const at = compose("port", "db", "5432").stdout.trim();
      const m = spawnSync("node", ["scripts/migrate.mjs"], { cwd: root, encoding: "utf8", env: { ...env, DATABASE_URL: `postgresql://booster:portal-not-secret@${at}/booster` } });
      expect(m.status, m.stderr).toBe(0);
    },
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

beforeAll(() => {
  const there = spawnSync("docker", ["image", "inspect", IMAGE]).status === 0 || spawnSync("docker", ["pull", "-q", IMAGE], { timeout: 280_000 }).status === 0;
  expect(there, `docker can't run ${IMAGE}`).toBe(true);
}, 300_000);

describe("an installation without Documenso", { timeout: 300_000 }, () => {
  let club: ReturnType<typeof installation>;
  beforeAll(() => { club = installation(""); club.start(); }, 300_000);
  afterAll(() => club?.tearDown(), 300_000);

  it("backs up the portal's database with --now, says Documenso's isn't there, and records it", () => {
    expect(club.sql("select count(*) from pg_database where datname = 'documenso'")).toBe("0");
    const r = club.now();
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain("This server has no database named documenso, so Documenso's database was not backed up.");
    expect(club.portalDumps()).toHaveLength(1);
    expect(club.documensoDumps()).toEqual([]);
    expect(club.recorded()).toMatchObject({ file: club.portalDumps()[0], documenso: null });
  });

  it("backs it up for Back up now, and by itself at the nightly time, and records each", async () => {
    // At least 15 seconds away, so the service is up and looking before the minute comes.
    club.save({ BACKUP_AT: new Date(Date.now() + 75_000).toISOString().slice(11, 16) });
    const asked = club.ask();
    const up = club.compose("up", "-d", "--no-deps", "backup");
    expect(up.status, up.stderr).toBe(0);
    expect(await club.finished([], 60)).toEqual({ id: asked, outcome: "ok", words: "Backed up.", by: "admin@club.org" });
    expect(club.portalDumps()).toHaveLength(2);
    expect(club.recorded()).toMatchObject({ file: club.portalDumps()[1], documenso: null });

    expect(await club.finished([asked], 120)).toMatchObject({ outcome: "ok", words: "Backed up.", by: null });
    expect(club.portalDumps()).toHaveLength(3);
    expect(club.recorded()).toMatchObject({ file: club.portalDumps()[2], documenso: null });
    expect(club.documensoDumps()).toEqual([]);
  });
});

describe("an installation with Documenso", { timeout: 300_000 }, () => {
  let club: ReturnType<typeof installation>;
  beforeAll(() => { club = installation("documenso-not-secret"); club.start(); }, 300_000);
  afterAll(() => club?.tearDown(), 300_000);

  it("backs up both databases", () => {
    const r = club.now();
    expect(r.status, r.stderr).toBe(0);
    expect(club.portalDumps()).toHaveLength(1);
    expect(club.documensoDumps()).toHaveLength(1);
    expect(club.recorded()).toMatchObject({ file: club.portalDumps()[0], documenso: { file: club.documensoDumps()[0] } });
  });

  it("still backs up Documenso's database when its password was emptied later", () => {
    club.save({ DOCUMENSO_DB_PASSWORD: "" });
    try {
      const r = club.now();
      expect(r.status, r.stderr).toBe(0);
      expect(club.documensoDumps()).toHaveLength(2);
    } finally { club.save({ DOCUMENSO_DB_PASSWORD: "documenso-not-secret" }); }
  });

  it("backs up nothing when Documenso's database isn't there, and says so", async () => {
    const had = club.portalDumps(), record = club.recorded();
    club.sql("drop database documenso", "postgres");
    const says = "Documenso's database documenso isn't on this server. Nothing was backed up.";
    const r = club.now();
    expect(r.status).toBe(3);
    expect(r.stderr).toContain(says);

    const asked = club.ask();
    expect(club.compose("up", "-d", "--no-deps", "backup").status).toBe(0);
    const done = await club.finished([], 60);
    expect(done).toMatchObject({ id: asked, outcome: "failed" });
    expect(done.words).toContain(says);
    expect(club.portalDumps()).toEqual(had);
    expect(club.recorded()).toEqual(record);
  });
});
