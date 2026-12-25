import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { cpSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { scratchDatabase } from "../setup/database-url";
import { dropScratchDatabase, makeScratchDatabase } from "../setup/worker-databases";

/**
 * Migrations 0101 and 0102 (the signing spec's slice 5): a document is kept by its signing service's key and its id there.
 * Every document there is, is Documenso's; a signer's id in the service becomes text; and Documenso is on for a club that
 * has connected it, and for no other.
 */
const DATABASE_WORK = 300_000;
const { name: NAME, url: DB_URL } = scratchDatabase("migrate_signing");
const folders: string[] = [];

/** The migrations folder as it was before the one tagged `tag`. */
function migrationsBefore(tag: string): string {
  const folder = mkdtempSync(path.join(tmpdir(), "br-migrate-signing-"));
  folders.push(folder);
  cpSync("drizzle", folder, { recursive: true });
  const journal = path.join(folder, "meta", "_journal.json");
  const j = JSON.parse(readFileSync(journal, "utf8")) as { entries: { idx: number; tag: string }[] };
  const at = j.entries.find((e) => e.tag.endsWith(tag))!.idx;
  j.entries = j.entries.filter((e) => e.idx < at);
  writeFileSync(journal, JSON.stringify(j));
  return folder;
}
const q = async <T>(f: (pg: postgres.Sql) => Promise<T>) => {
  const pg = postgres(DB_URL, { max: 1, onnotice: () => {} });
  try { return await f(pg); } finally { await pg.end(); }
};
const migrateWith = (folder: string) => q((pg) => migrate(drizzle(pg), { migrationsFolder: folder }));
/** The fill of `plugins.on`, as 0101 runs it. */
const PLUGINS_FILL = readFileSync("drizzle/0101_signing_service_additive.sql", "utf8").split("--> statement-breakpoint").at(-1)!;

const at = "2026-11-10T15:00:00.000Z";
const ana = { parentId: "p-ana", name: "Ana Ash", email: "ana@kept.example" }, ben = { parentId: "p-ben", name: "Ben Ash", email: "ben@kept.example" };
let ids: Record<string, string> = {};

describe("migrations 0101 and 0102: a document is kept by its signing service", { timeout: 60_000 }, () => {
  beforeAll(async () => {
    await makeScratchDatabase("migrate_signing");
    await migrateWith(migrationsBefore("signing_service_additive"));
    await q(async (pg) => {
      const [f] = await pg`INSERT INTO family (name, active) VALUES ('Ash Family', true) RETURNING id`;
      const [s] = await pg`INSERT INTO season (name, is_current) VALUES ('Fall', true) RETURNING id`;
      const [step] = await pg`INSERT INTO season_step (season_id, name, position) VALUES (${s!.id as string}, 'Forms', 0) RETURNING id`;
      const form = async (title: string) => (await pg`INSERT INTO requirement (step_id, kind, title, applies_to, position) VALUES (${step!.id as string}, 'form', ${title}, 'family', 0) RETURNING id`)[0]!.id as string;
      const request = async (title: string, state: string, signedIn: string | null, envelope: string | null, status: string | null, signers: unknown[]) =>
        (await pg`INSERT INTO signature_request (requirement_id, family_id, state, signed_in, envelope_id, envelope_status, signers)
          VALUES (${await form(title)}, ${f!.id as string}, ${state}, ${signedIn}, ${envelope}, ${status}, ${pg.json(signers as never)}) RETURNING id`)[0]!.id as string;
      ids = {
        waiting: await request("Waiting", "waiting", "documenso", "envelope_waiting", "PENDING", [{ ...ben, recipientId: 42, signedAt: at }, { ...ana, recipientId: 7, signedAt: null }]),
        portal: await request("Here", "complete", "portal", null, null, [{ ...ana, recipientId: null, signedAt: at }]),
        unopened: await request("Unopened", "not_opened", null, null, null, []),
      };
      await pg`INSERT INTO signed_form_evidence (request_id, subject_kind, family_id, form_title, signed_in, envelope_id, signers, consents, originals)
        VALUES (${ids.waiting!}, 'family', ${f!.id as string}, 'Kept', 'documenso', 'envelope_kept', '[]', '[]', '[]'), (${ids.portal!}, 'family', ${f!.id as string}, 'Here', 'portal', null, '[]', '[]', '[]')`;
      await pg`INSERT INTO form_withdrawal (envelope_id, any_signed, tries) VALUES ('envelope_left', true, 3)`;
      await pg`INSERT INTO setting (key, value) VALUES ('plugins.on', '["quickbooks"]'), ('forms', '{"origin":"https://sign.kept.example"}')`;
    });
    await migrateWith(path.resolve("drizzle"));
  }, DATABASE_WORK);
  afterAll(async () => {
    await dropScratchDatabase(NAME);
    for (const folder of folders) rmSync(folder, { recursive: true, force: true });
  }, DATABASE_WORK);

  it("keeps every request's document, its status and its signers in their order, their ids as text", async () => {
    const rows = await q((pg) => pg`SELECT id, state, signed_in, document_id, document_status, signers FROM signature_request`);
    const of = (id: string) => ({ ...rows.find((r) => r.id === id)! });
    expect(of(ids.waiting!)).toMatchObject({ state: "waiting", signed_in: "documenso", document_id: "envelope_waiting", document_status: "PENDING",
      signers: [{ ...ben, recipientId: "42", signedAt: at }, { ...ana, recipientId: "7", signedAt: null }] });
    expect(of(ids.portal!)).toMatchObject({ state: "complete", signed_in: "portal", document_id: null, signers: [{ ...ana, recipientId: null, signedAt: at }] });
    expect(of(ids.unopened!)).toMatchObject({ state: "not_opened", signed_in: null, document_id: null, signers: [] });
  });

  it("keeps the evidence's document and what is left to withdraw, and drops the old names", async () => {
    const [evidence, left, old] = await q(async (pg) => [
      await pg`SELECT signed_in, document_id FROM signed_form_evidence ORDER BY signed_in COLLATE "C"`, await pg`SELECT signed_in, document_id, any_signed, tries, reason FROM form_withdrawal`,
      await pg`SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public' AND column_name LIKE 'envelope%'`]);
    expect(evidence.map((r) => ({ ...r }))).toEqual([{ signed_in: "documenso", document_id: "envelope_kept" }, { signed_in: "portal", document_id: null }]);
    expect(left.map((r) => ({ ...r }))).toEqual([{ signed_in: "documenso", document_id: "envelope_left", any_signed: true, tries: 3, reason: "student_moved" }]);
    expect([...old]).toEqual([]);
  });

  it("refuses a document of no service, and one service's document twice, but not two services' with one id", async () => {
    const refusal = async (run: (pg: postgres.Sql) => Promise<unknown>) => (await q(run).then(() => null, (e: unknown) => e as Error))?.message;
    expect(await refusal((pg) => pg`UPDATE signature_request SET document_id = 'x' WHERE id = ${ids.unopened!}`)).toMatch(/signature_request_document/);
    expect(await refusal((pg) => pg`UPDATE signature_request SET signed_in = 'documenso', document_id = 'envelope_waiting' WHERE id = ${ids.unopened!}`)).toMatch(/signature_request_document_uq/);
    expect(await refusal((pg) => pg`UPDATE signature_request SET signed_in = 'another', document_id = 'envelope_waiting' WHERE id = ${ids.unopened!}`)).toBeUndefined();
    expect(await refusal((pg) => pg`INSERT INTO form_withdrawal (signed_in, document_id, any_signed) VALUES ('another', 'envelope_left', false)`)).toBeUndefined();
  });

  it("turns Documenso on only for a club that connected it, once, and stores no list where there is none", async () => {
    const on = () => q(async (pg) => (await pg`SELECT value FROM setting WHERE key = 'plugins.on'`)[0]?.value as unknown);
    const fill = () => q((pg) => pg.unsafe(PLUGINS_FILL));
    expect(await on()).toEqual(["quickbooks", "documenso"]);
    await fill();
    expect(await on()).toEqual(["quickbooks", "documenso"]);
    await q((pg) => pg`UPDATE setting SET value = '[]' WHERE key = 'plugins.on'`);
    await fill();
    expect(await on()).toEqual(["documenso"]);
    await q((pg) => pg`DELETE FROM setting WHERE key = 'plugins.on'`);
    await fill();
    expect(await on()).toBeUndefined();
    await q((pg) => pg`INSERT INTO setting (key, value) VALUES ('plugins.on', '["quickbooks"]')`);
    await q((pg) => pg`DELETE FROM setting WHERE key = 'forms'`);
    await fill();
    expect(await on()).toEqual(["quickbooks"]);
  });
});
