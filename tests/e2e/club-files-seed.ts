import type { Sql } from "postgres";

/** The club files scripts/seed-e2e.ts seeds, in the order families see them: made-up papers, with fixed ids. */
export const E2E_FILES = [
  { id: "f11e0000-0000-4000-8000-000000000001", name: "Band handbook", type: "pdf", added: "2026-11-02T17:00:00Z", replaced: null },
  { id: "f11e0000-0000-4000-8000-000000000002", name: "Packing list for away games", type: "pdf", added: "2026-11-02T17:00:00Z", replaced: "2026-11-20T17:00:00Z" },
  { id: "f11e0000-0000-4000-8000-000000000003", name: "Stadium parking map", type: "png", added: "2026-11-02T17:00:00Z", replaced: null },
] as const;

/** A one-page PDF with nothing on it, and a one-pixel PNG. */
const BYTES = {
  pdf: Buffer.from("%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n"),
  png: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"),
};

export async function storeClubFiles(sql: Sql, staffId: string): Promise<void> {
  await sql`DELETE FROM club_file`;
  for (const [i, f] of E2E_FILES.entries()) {
    const bytes = BYTES[f.type];
    await sql`INSERT INTO club_file (id, name, type, size, bytes, position, added_by, added_at, replaced_by, replaced_at)
      VALUES (${f.id}, ${f.name}, ${f.type}, ${bytes.byteLength}, ${bytes}, ${i + 1}, ${staffId}, ${f.added}, ${f.replaced ? staffId : null}, ${f.replaced})`;
  }
}
