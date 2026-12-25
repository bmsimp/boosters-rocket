// Plain-JS migrations for the production image (no tsx). Same migrator and folder as src/lib/db/migrate.ts.
// With --backup-check (deploy/compose.yml's migrate service) it first refuses to change a database that holds data
// unless a backup was made recently (scripts/backup-check.mjs); without it (the proof of concept, which backs up first
// itself, and the image's smoke test) it migrates as it always has.
// Before either, it refuses to touch a database that isn't UTF-8 (issue #502): one made in SQL_ASCII is converted by a
// backup and a restore first, by hand.
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { backupCheck } from "./backup-check.mjs";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is not set");
  process.exit(1);
}
const folder = process.env.MIGRATIONS_DIR ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "drizzle");

const checked = process.argv.includes("--backup-check");

/** The owner's words, printed for a database that isn't UTF-8 (docs/runbooks/updates.md has the section they name). */
const NOT_UTF8 = "The portal's database was made in an old text format (SQL_ASCII), and this version needs UTF-8. Nothing has been changed and the portal has not started. The database can be converted with a backup and a restore, which keeps everything: follow \"Converting an old database to UTF-8\" in docs/runbooks/updates.md.";

/** What stops this start before anything is applied, or go. The encoding first: a fresh backup alone wouldn't help it. */
async function mayMigrate() {
  const [{ server_encoding: encoding }] = await pg`show server_encoding`;
  if (encoding !== "UTF8") return { go: false, words: null, message: NOT_UTF8 };
  return checked ? await backupCheck(pg, { folder }) : { go: true, words: null };
}

const pg = postgres(url, { max: 1, onnotice: () => {}, connect_timeout: 10 });
try {
  const check = await mayMigrate();
  if (check.words) console.log(check.words);
  if (!check.go) {
    console.error(check.message);
    process.exitCode = 1;
  } else {
    await migrate(drizzle(pg), { migrationsFolder: folder });
    console.log("migrated");
  }
} catch (e) {
  console.error("migration failed:", e instanceof Error ? e.message : e);
  // Drizzle wraps the database's error in its own, whose message is only the statement: the database's reason (a
  // migration that stops says why, with its counts) is its cause, printed on a line of its own. Only an error the
  // database itself sent says so (postgres-js gives it a severity): a cause that is the network's, such as a refused
  // connection, is not the database speaking and is left as drizzle's message says it.
  const cause = e instanceof Error && e.cause instanceof Error && typeof e.cause.severity === "string" ? e.cause.message : null;
  if (cause && cause !== e.message) console.error("the database said:", cause);
  process.exitCode = 1;
} finally {
  await pg.end({ timeout: 5 });
}
