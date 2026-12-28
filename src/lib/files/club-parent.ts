// Privacy: parent code (PARENT_CODE_ELSEWHERE in tests/integration/page-guards.test.ts). The club's files,
// read for the session's family alone (ctx.familyId) and only while its record is active: a family the portal may not
// show gets none of them. Every read goes through the one condition of who a file is for (./club-audience.ts), so a file
// for groups none of the family's students is in isn't there at all. It says nothing of who on the staff added a file, and imports nothing
// staff-only (./club-staff.ts).
import "server-only";
import { and, asc, eq, exists, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { clubFile, family } from "@/lib/db/schema";
import type { AppFamilyId } from "@/lib/families/ids";
import { activeFamilyOf } from "@/lib/families/session-family";
import { isUuid } from "@/lib/seasons/ids";
import { familyGroupsOf, fileIsFor } from "./club-audience";
import type { FileType } from "./types";

/** A file as a parent sees it listed: `updated` when staff have put a new copy in its place, and `at` when that was, or when it was added. `forGroups`: for a file for groups, those of them this family's own students are in; empty for everyone's. */
export type MyClubFile = { id: string; name: string; type: FileType; size: number; at: Date; updated: boolean; forGroups: string[] };

/** The club's files this family may see, in the order staff chose; null for a family whose record isn't active. The bytes aren't read. */
export async function myClubFiles(familyId: AppFamilyId): Promise<MyClubFile[] | null> {
  if (!(await activeFamilyOf(familyId))) return null;
  const rows = await db.select({ id: clubFile.id, name: clubFile.name, type: clubFile.type, size: clubFile.size, addedAt: clubFile.addedAt, replacedAt: clubFile.replacedAt })
    .from(clubFile).where(fileIsFor(familyId)).orderBy(asc(clubFile.position), asc(clubFile.id));
  const groups = await familyGroupsOf(familyId, rows.map((f) => f.id));
  return rows.map(({ addedAt, replacedAt, ...f }) => ({ ...f, at: replacedAt ?? addedAt, updated: replacedAt !== null, forGroups: groups.get(f.id) ?? [] }));
}

/** How many club files this family may see, for More: 0 for a family whose record isn't active. One read. */
export async function countMyClubFiles(familyId: AppFamilyId): Promise<number> {
  const active = db.select({ one: sql`1` }).from(family).where(and(eq(family.id, familyId), eq(family.active, true)));
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(clubFile).where(and(exists(active), fileIsFor(familyId)));
  return r?.n ?? 0;
}

/** The file added or updated last, for Home's card; null when there are none. Pure. */
export const newestOf = (files: readonly MyClubFile[]): MyClubFile | null =>
  files.reduce<MyClubFile | null>((newest, f) => (!newest || f.at > newest.at ? f : newest), null);

/** One file's bytes for the session's family; null for an inactive family, a file that isn't for it, an unknown id or one that isn't an id. */
export async function myClubFile(familyId: AppFamilyId, id: string): Promise<{ type: FileType; bytes: Buffer } | null> {
  if (!(await activeFamilyOf(familyId)) || !isUuid(id)) return null;
  const [f] = await db.select({ type: clubFile.type, bytes: clubFile.bytes }).from(clubFile).where(and(eq(clubFile.id, id), fileIsFor(familyId)));
  return f ?? null;
}
