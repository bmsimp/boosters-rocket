import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import { installation, pullPostgres } from "../helpers/club-installation";

/**
 * A club's own backups, run for real from deploy/compose.yml with docker compose: its db service, made by
 * deploy/initdb/, and its backup service, with that file's own settings and entrypoint. Without Documenso
 * (DOCUMENSO_DB_PASSWORD empty, as deploy/.env.example has it) each way of asking backs up the portal's database and
 * records it for Health. With it, a Documenso database that isn't there backs up nothing.
 */
const migrationCount = (JSON.parse(readFileSync("drizzle/meta/_journal.json", "utf8")) as { entries: unknown[] }).entries.length;

beforeAll(() => pullPostgres(), 300_000);

describe("an installation without Documenso", { timeout: 300_000 }, () => {
  let club: ReturnType<typeof installation>;
  beforeAll(() => { club = installation(""); club.start(); }, 300_000);
  afterAll(() => club?.tearDown(), 300_000);

  it("is made in UTF-8, in the image's own locale, and every migration has run", () => {
    expect(club.databases()).toEqual(["booster|UTF8|en_US.utf8|en_US.utf8|booster", "postgres|UTF8|en_US.utf8|en_US.utf8|postgres"]);
    expect(club.sql("select count(*) from drizzle.__drizzle_migrations")).toBe(String(migrationCount));
  });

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

  it("has both databases in UTF-8, in the image's own locale", () => {
    expect(club.databases()).toEqual(["booster|UTF8|en_US.utf8|en_US.utf8|booster", "documenso|UTF8|en_US.utf8|en_US.utf8|documenso", "postgres|UTF8|en_US.utf8|en_US.utf8|postgres"]);
  });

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
