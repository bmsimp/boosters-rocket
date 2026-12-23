import type { Sql, TransactionSql } from "postgres";
import { E2E_CALENDAR } from "./calendar-seed";

/** The club files for everyone scripts/seed-e2e.ts seeds, in the order families see them: made-up papers, with fixed ids. */
export const E2E_FILES = [
  { id: "f11e0000-0000-4000-8000-000000000001", name: "Band handbook", type: "pdf", added: "2026-11-02T17:00:00Z", replaced: null },
  { id: "f11e0000-0000-4000-8000-000000000002", name: "Packing list for away games", type: "pdf", added: "2026-11-02T17:00:00Z", replaced: "2026-11-20T17:00:00Z" },
  { id: "f11e0000-0000-4000-8000-000000000003", name: "Stadium parking map", type: "png", added: "2026-11-02T17:00:00Z", replaced: null },
] as const;

/**
 * The files for groups it seeds under them (issue #426): one for Drumline, which the Quetzalcoatl family's Xochitl is in,
 * and one for the second family's group, which no page of Zelda's shows while the Quetzalcoatl family is showing (its
 * name and id are in OTHER_FAMILIES, tests/e2e/parent-session.spec.ts).
 */
export const E2E_GROUP_FILES = {
  own: { id: "f11e0000-0000-4000-8000-000000000004", name: "Stick and pad list", group: "Drumline", groupId: E2E_CALENDAR.ownGroup },
  other: { id: "f11e0000-0000-4000-8000-000000000005", name: "Zephyr valve oil guide", group: E2E_CALENDAR.otherGroupName, groupId: E2E_CALENDAR.otherGroup },
} as const;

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

/** After storeClubFiles() and storeCalendar(), whose groups they are for. */
export async function storeGroupFiles(sql: TransactionSql, staffId: string): Promise<void> {
  for (const [i, f] of [E2E_GROUP_FILES.own, E2E_GROUP_FILES.other].entries()) {
    await sql`INSERT INTO club_file (id, name, type, size, bytes, audience, position, added_by, added_at)
      VALUES (${f.id}, ${f.name}, 'pdf', ${BYTES.pdf.byteLength}, ${BYTES.pdf}, 'groups', ${E2E_FILES.length + 1 + i}, ${staffId}, '2026-11-02T17:00:00Z')`;
    await sql`INSERT INTO club_file_group (file_id, group_id) VALUES (${f.id}, ${f.groupId})`;
  }
}
