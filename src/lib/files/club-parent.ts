// Privacy: parent code (PARENT_CODE_ELSEWHERE in tests/integration/page-guards.test.ts). The club's files, the same for
// every family, read for the session's family alone (ctx.familyId) and only while its record is active: a family the
// portal may not show gets none of them. It says nothing of who on the staff added a file, and imports nothing
// staff-only (./club-staff.ts).
import "server-only";
import { asc, eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { clubFile } from "@/lib/db/schema";
import type { AppFamilyId } from "@/lib/families/ids";
import { activeFamilyOf } from "@/lib/families/session-family";
import { isUuid } from "@/lib/seasons/ids";
import type { FileType } from "./types";

/** A file as a parent sees it listed: `updated` when staff have put a new copy in its place, and `at` when that was, or when it was added. */
export type MyClubFile = { id: string; name: string; type: FileType; size: number; at: Date; updated: boolean };

/** The club's files in the order staff chose; null for a family whose record isn't active. The bytes aren't read. */
export async function myClubFiles(familyId: AppFamilyId): Promise<MyClubFile[] | null> {
  if (!(await activeFamilyOf(familyId))) return null;
  const rows = await db.select({ id: clubFile.id, name: clubFile.name, type: clubFile.type, size: clubFile.size, addedAt: clubFile.addedAt, replacedAt: clubFile.replacedAt })
    .from(clubFile).orderBy(asc(clubFile.position), asc(clubFile.id));
  return rows.map(({ addedAt, replacedAt, ...f }) => ({ ...f, at: replacedAt ?? addedAt, updated: replacedAt !== null }));
}

/** The file added or updated last, for Home's card; null when there are none. Pure. */
export const newestOf = (files: readonly MyClubFile[]): MyClubFile | null =>
  files.reduce<MyClubFile | null>((newest, f) => (!newest || f.at > newest.at ? f : newest), null);

/** One file's bytes for the session's family; null for an inactive family, an unknown id or one that isn't an id. */
export async function myClubFile(familyId: AppFamilyId, id: string): Promise<{ type: FileType; bytes: Buffer } | null> {
  if (!(await activeFamilyOf(familyId)) || !isUuid(id)) return null;
  const [f] = await db.select({ type: clubFile.type, bytes: clubFile.bytes }).from(clubFile).where(eq(clubFile.id, id));
  return f ?? null;
}
