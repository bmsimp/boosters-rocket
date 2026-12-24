import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { cpSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import type { MessageBody } from "@/lib/messages/body";
import { searchText } from "@/lib/messages/search";
import { scratchDatabase } from "../setup/database-url";
import { dropScratchDatabase, makeScratchDatabase } from "../setup/worker-databases";

/**
 * Migration 0113 (messages next, issue #279): a version saved before it gets the very text a save writes today
 * (searchText(), src/lib/messages/search.ts), every parent goes on getting club messages by email, and nothing is pinned.
 */
const { name: NAME, url: DB_URL } = scratchDatabase("migrate_msg_search");
const folders: string[] = [];
function migrationsBefore(tag: string): string {
  const folder = mkdtempSync(path.join(tmpdir(), "br-migrate-msg-search-"));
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

const text = (t: string) => ({ type: "text" as const, text: t });
const VERSIONS: { title: string; body: MessageBody }[] = [
  { title: "Café à la CRÈME", body: { type: "doc", content: [{ type: "paragraph", content: [text("Señor  Muñoz\tsays"), { type: "hardBreak" }, text("100% _yes_ \\ no")] }] } },
  { title: "ΣΑΣ İstanbul ﬁne Ⅳ ½ ＦＵＬＬ", body: { type: "doc", content: [{ type: "heading", attrs: { level: 2 }, content: [text("Ho"), { ...text("me"), marks: [{ type: "bold" }] }] }, { type: "paragraph" },
    { type: "bulletList", content: [{ type: "listItem", content: [{ type: "paragraph", content: [text("one")] }, { type: "orderedList", attrs: { start: 3 }, content: [{ type: "listItem", content: [{ type: "paragraph", content: [text("two")] }] }] }] }] },
    { type: "image", attrs: { attachment: "00000000-0000-4000-8000-000000000001", alt: "Team photo" } },
    { type: "paragraph", content: [{ ...text("map"), marks: [{ type: "link", attrs: { href: "https://secret.example/route" } }] }] }] } },
  { title: "Straße, naïve 😀 日本語 한국어", body: { type: "doc", content: [{ type: "paragraph", content: [text("  spaced\u00a0out  ")] }] } },
  { title: "Empty", body: { type: "doc", content: [] } },
];

describe("migration 0113: messages can be found, pinned and not emailed", { timeout: 60_000 }, () => {
  beforeAll(async () => {
    await makeScratchDatabase("migrate_msg_search");
    await migrateWith(migrationsBefore("message_pin_search_emails"));
    await q(async (pg) => {
      const [s] = await pg`INSERT INTO staff_user (email, name, status) VALUES ('dana@kept.example', 'Dana', 'active') RETURNING id`;
      await pg`INSERT INTO parent (name, email) VALUES ('Ana Ash', 'ana@kept.example')`;
      const [m] = await pg`INSERT INTO message (posted_by) VALUES (${s!.id as string}) RETURNING id`;
      for (const [i, v] of VERSIONS.entries()) await pg`INSERT INTO message_version (message_id, n, title, body) VALUES (${m!.id as string}, ${i + 1}, ${v.title}, ${pg.json(v.body as never)})`;
    });
    await migrateWith(path.resolve("drizzle"));
  }, 300_000);
  afterAll(async () => {
    await dropScratchDatabase(NAME);
    for (const folder of folders) rmSync(folder, { recursive: true, force: true });
  });

  it("writes for every version what a save writes for the same words", async () => {
    const rows = await q((pg) => pg`SELECT search_text FROM message_version ORDER BY n`);
    expect(rows.map((r) => r.search_text)).toEqual(VERSIONS.map((v) => searchText(v.title, v.body)));
    expect(rows[0]!.search_text).toBe("cafe a la creme senor munoz says 100% _yes_ \\ no");
  });

  it("leaves every parent emailed, nothing pinned, and no function behind", async () => {
    expect(await q((pg) => pg`SELECT message_emails FROM parent`)).toMatchObject([{ message_emails: true }]);
    expect(await q((pg) => pg`SELECT id FROM message WHERE pinned_at IS NOT NULL OR pinned_by IS NOT NULL`)).toHaveLength(0);
    expect(await q((pg) => pg`SELECT proname FROM pg_proc WHERE proname = 'message_words'`)).toHaveLength(0);
  });

  it("lets a release before it go on saving a version, which is found by nothing until it is saved again", async () => {
    await q(async (pg) => {
      const [m] = await pg`SELECT id FROM message`;
      await pg`INSERT INTO message_version (message_id, n, title, body) VALUES (${m!.id as string}, 9, 'Old release', '{"type":"doc","content":[]}')`;
      expect((await pg`SELECT search_text FROM message_version WHERE n = 9`)[0]!.search_text).toBe("");
    });
  });
});
