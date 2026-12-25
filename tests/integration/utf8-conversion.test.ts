import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { installation, pullPostgres } from "../helpers/club-installation";

/**
 * An installation whose Postgres was made in SQL_ASCII (issue #502), as scripts/postgres-guard.sh once made them, run
 * for real from deploy/compose.yml: the migrate step stops before it changes anything, and the commands of
 * docs/runbooks/updates.md, "Converting an old database to UTF-8", make both databases UTF-8 with every row the same.
 * The server's own default stays SQL_ASCII, so a restore from Settings, Backups must ask for UTF-8 too.
 */
const APPROVED = 'The portal\'s database was made in an old text format (SQL_ASCII), and this version needs UTF-8. Nothing has been changed and the portal has not started. The database can be converted with a backup and a restore, which keeps everything: follow "Converting an old database to UTF-8" in docs/runbooks/updates.md.';
const NAMES = ["Zoë Núñez", "François Dvořák", "李小龙", "Παύλος Σ", "Łukasz 🎺", "Plain"];
const OLD = { booster: "booster|SQL_ASCII|C|C|booster", documenso: "documenso|SQL_ASCII|C|C|documenso" };
const NEW = { booster: "booster|UTF8|en_US.utf8|en_US.utf8|booster", documenso: "documenso|UTF8|en_US.utf8|en_US.utf8|documenso" };
const SERVER = "postgres|SQL_ASCII|C|C|postgres";
const RESTORE = "/opt/booster-rocket/scripts/restore.sh";

type Journal = { entries: { tag: string }[] };
const journal = JSON.parse(readFileSync("drizzle/meta/_journal.json", "utf8")) as Journal;
/** The first migration that needs UTF-8: an SQL_ASCII installation can only be at one before it. */
const NEEDS_UTF8 = journal.entries.findIndex((e) => e.tag === "0114_message_pin_search_emails");

describe("an installation whose databases are SQL_ASCII", { timeout: 300_000 }, () => {
  let club: ReturnType<typeof installation>;
  const on = async <T>(database: "booster" | "documenso", f: (pg: postgres.Sql) => Promise<T>) => {
    const pg = postgres(club.url(database), { max: 1, onnotice: () => {} });
    try { return await f(pg); } finally { await pg.end({ timeout: 5 }); }
  };
  /** Every table with every row as text, in one order whatever the database's own locale. */
  const everything = (database: "booster" | "documenso") => on(database, async (pg) => {
    const tables = await pg<{ s: string; t: string }[]>`select schemaname as s, tablename as t from pg_tables where schemaname not in ('pg_catalog', 'information_schema') order by schemaname collate "C", tablename collate "C"`;
    const all: Record<string, string[]> = {};
    for (const { s, t } of tables) all[`${s}.${t}`] = (await pg<{ r: string }[]>`select x::text as r from ${pg(s)}.${pg(t)} x order by x::text collate "C"`).map((x) => x.r);
    return all;
  });
  const applied = () => on("booster", async (pg) => Number((await pg`select count(*)::int as n from drizzle.__drizzle_migrations`)[0]!.n));
  const names = () => on("booster", async (pg) => (await pg<{ name: string }[]>`select name from family`).map((r) => r.name).sort());
  /** The runbook's restore, as it is typed. */
  const restore = (file: string, database: "booster" | "documenso") =>
    club.compose("run", "--rm", "-T", "--entrypoint", "bash", "backup", RESTORE, `/backups/${file}`, database, "--replace", "--owner", database);

  beforeAll(async () => {
    pullPostgres();
    club = installation("documenso-not-secret", { initdbArgs: "--encoding=SQL_ASCII --locale=C" });
    club.save({ COMPOSE_PROFILES: "documenso" }); // as a club with forms has it, so the runbook's stop can name documenso
    club.up();
    // The portal as the last version that runs on SQL_ASCII left it.
    const folder = mkdtempSync(path.join(tmpdir(), "br-before-utf8-"));
    try {
      const dir = path.join(folder, "drizzle");
      cpSync(path.resolve("drizzle"), dir, { recursive: true });
      writeFileSync(path.join(dir, "meta", "_journal.json"), JSON.stringify({ ...journal, entries: journal.entries.slice(0, NEEDS_UTF8) }));
      await on("booster", (pg) => migrate(drizzle(pg), { migrationsFolder: dir }));
    } finally { rmSync(folder, { recursive: true, force: true }); }
    await on("booster", async (pg) => {
      for (const name of NAMES) await pg`insert into family (name, active) values (${name}, true)`;
      await pg`insert into setting (key, value) values ('test.words', ${pg.json({ club: "Música É" })})`;
      await pg`insert into audit_log (door, actor_label, action) values ('staff', 'Renée', 'test.words')`;
    });
    await on("documenso", async (pg) => {
      await pg.unsafe('create table "Envelope" (id serial primary key, title text not null)');
      for (const title of NAMES) await pg`insert into "Envelope" (title) values (${title})`;
    });
  }, 300_000);
  afterAll(() => club?.tearDown(), 300_000);

  it("stops the migrate step first, in the approved words, with the backup check and without, and applies nothing", async () => {
    expect(NEEDS_UTF8).toBeGreaterThan(0);
    expect(club.databases()).toEqual([OLD.booster, OLD.documenso, SERVER]);
    const before = await everything("booster");
    for (const args of [[], ["--backup-check"]]) {
      const r = club.migrate(...args);
      expect(r.status).toBe(1);
      expect(r.stderr).toBe(`${APPROVED}\n`);
      expect(r.stdout).toBe("");
    }
    expect(await everything("booster")).toEqual(before);
  });

  it("doesn't restore bytes that aren't valid UTF-8, and leaves the database as it was", async () => {
    club.sql("insert into family (name, active) values (E'Caf\\xe9', false)");
    expect(club.now().status).toBe(0);
    club.sql("delete from family where not active");
    const before = await everything("booster");
    const r = restore(club.portalDumps().at(-1)!, "booster");
    expect(r.status).toBe(4);
    expect(r.stderr).toContain('invalid byte sequence for encoding "UTF8"');
    expect(r.stderr).toContain("The backup didn't load. The database booster was left as it was.");
    expect(club.databases()).toEqual([OLD.booster, OLD.documenso, SERVER]);
    expect(await everything("booster")).toEqual(before);

    // The same backup, asked for from Settings, Backups.
    const stamp = /(\d{8}T\d{6}Z)/.exec(club.portalDumps().at(-1)!)![1]!;
    const id = club.sql(`insert into backup_request (kind, backup_at) values ('restore', '${stamp}') returning id`);
    const look = club.compose("run", "--rm", "-T", "--no-deps", "backup", "--once");
    expect(look.status, look.stderr).toBe(0);
    expect(club.sql(`select outcome || ': ' || words from backup_request where id = '${id}'`)).toBe("failed: The backup didn't load, so nothing was put back. The backup made just before is in the list.");
    expect(club.databases()).toEqual([OLD.booster, OLD.documenso, SERVER]);
    expect(await names()).toEqual([...NAMES].sort());
  });

  it("becomes UTF-8 by the runbook's backup and restore, every row and owner the same, and the update then runs", async () => {
    const before = { booster: await everything("booster"), documenso: await everything("documenso") };
    expect(club.compose("stop", "app", "worker", "documenso", "backup").status).toBe(0);
    expect(club.now().status).toBe(0);
    for (const [file, database] of [[club.portalDumps().at(-1)!, "booster"], [club.documensoDumps().at(-1)!, "documenso"]] as const) {
      const r = restore(file, database);
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toContain(`owned by ${database}), replacing what was there.`);
      expect(await everything(database)).toEqual(before[database]);
    }
    expect(club.databases()).toEqual([NEW.booster, NEW.documenso, SERVER]);
    expect(club.sql("select distinct pg_get_userbyid(relowner) from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname in ('public', 'drizzle')")).toBe("booster");
    expect(await names()).toEqual([...NAMES].sort());
    expect(await applied()).toBe(NEEDS_UTF8);

    expect(club.now().status).toBe(0);
    const m = club.migrate("--backup-check");
    expect(m.status, m.stderr).toBe(0);
    expect(m.stdout).toContain("migrated");
    expect(await applied()).toBe(journal.entries.length);
    expect(await names()).toEqual([...NAMES].sort());
  });

  it("stays UTF-8 when a backup is put back from Settings, Backups, though the server still makes SQL_ASCII by default", async () => {
    expect(club.now().status).toBe(0);
    const stamp = /(\d{8}T\d{6}Z)/.exec(club.portalDumps().at(-1)!)![1]!;
    await on("booster", async (pg) => {
      await pg`insert into family (name, active) values ('Après', true)`;
      await pg`insert into backup_request (kind, backup_at, requested_label) values ('restore', ${stamp}, 'admin@club.org')`;
    });
    const r = club.compose("run", "--rm", "-T", "--no-deps", "backup", "--once");
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain(`Put back the backup from ${stamp}.`);
    expect(club.databases()).toEqual([NEW.booster, NEW.documenso, SERVER]);
    expect(await names()).toEqual([...NAMES].sort());
  });
});
