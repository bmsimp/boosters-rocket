// Staff only: Download this list (issue #341), the rows of the roster's, a group's and a requirement's CSV files. Each
// reads many families with their guardians' sign-in addresses, so parent code never imports it (STAFF_ONLY_IMPORTS in
// tests/integration/page-guards.test.ts). The portal's own records alone: nothing here asks any books. A file never
// holds a staff note, a waiver's reason, an amount or a mailing address: only what a function below names goes in.
import "server-only";
import { and, eq, inArray, ne } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { guardian, parent, family } from "@/lib/db/schema";
import { csvLine } from "@/lib/audit/csv";
import { groupStudents } from "@/lib/groups/groups";
import { whoseDetailsNow } from "@/lib/parents/my-family";
import { can, type Effective } from "@/lib/permissions/effective";
import { isUuid } from "@/lib/seasons/ids";
import { choiceAsked, choiceOf, loadRequirementProgress, type ProgressRow } from "@/lib/seasons/staff-progress";
import { loadSeasonFamilies } from "@/lib/seasons/subjects";
import type { AppFamilyId } from "./ids";

/** What the reader may be given beyond the names: guardians with their emails (Roster.Read), and phones too (Parents.ReadWrite as well). */
export type ListReader = { guardians: boolean; phones: boolean };
export function listReader(e: Effective): ListReader {
  const guardians = can(e, "Roster.Read");
  return { guardians, phones: guardians && can(e, "Parents.ReadWrite") };
}

/** A list as CSV text: its header and one line for each row. */
export type DownloadList = { header: string; lines: string[] };
type Row = { familyId: AppFamilyId | null; cells: string[] };
type Guardian = { name: string; email: string; phone: string };

const COLLATOR = new Intl.Collator("en", { sensitivity: "base" });

/**
 * The guardians of these families, by family: those whose sign-in for the family hasn't ended (`guardian.status`) and
 * who aren't blocked. One whose family's sign-ins are only on hold (`family.signin_held_at`) is still its guardian, so is
 * here, though the portal's own mail waits for them. By name.
 */
async function guardiansOf(ids: AppFamilyId[]): Promise<Map<string, Guardian[]>> {
  const out = new Map<string, Guardian[]>();
  if (ids.length === 0) return out;
  const rows = await db.select({ familyId: guardian.familyId, name: parent.name, email: parent.email, phone: parent.phone }).from(guardian)
    .innerJoin(parent, eq(parent.id, guardian.parentId))
    .where(and(inArray(guardian.familyId, ids), ne(guardian.status, "disabled"), eq(parent.blocked, false)));
  rows.sort((a, b) => COLLATOR.compare(a.name, b.name) || (a.email < b.email ? -1 : 1));
  for (const { familyId, name, email, phone } of rows) {
    const key = String(familyId);
    out.set(key, [...(out.get(key) ?? []), { name, email, phone: phone ?? "" }]);
  }
  return out;
}

/** The phone each of these family records holds, for a club whose details are the family's (whoseDetailsNow()). */
async function familyPhones(ids: AppFamilyId[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  return new Map((await db.select({ id: family.id, phone: family.phone }).from(family).where(inArray(family.id, ids))).map((f) => [String(f.id), f.phone ?? ""]));
}

/**
 * The rows with each family's guardians after them, a name and an email column for each, as many as the family with the
 * most has. Phones only for a reader who may have them: each guardian's own, or one Family phone where the club's
 * books keep the details on the family. Every cell goes through csvLine(), which makes a formula text.
 */
async function withGuardians(headers: string[], rows: Row[], may: ListReader): Promise<DownloadList> {
  if (!may.guardians) return { header: csvLine(headers), lines: rows.map((r) => csvLine(r.cells)) };
  const ids = [...new Set(rows.flatMap((r) => (r.familyId === null ? [] : [r.familyId])))];
  const whose = may.phones ? await whoseDetailsNow() : null;
  const [guardians, phones] = await Promise.all([guardiansOf(ids), whose === "family" ? familyPhones(ids) : null]);
  const most = Math.max(1, ...[...guardians.values()].map((g) => g.length));
  const each = Array.from({ length: most }, (_, i) => i);
  const own = whose === "person";
  return {
    header: csvLine([...headers, ...(phones ? ["Family phone"] : []),
      ...each.flatMap((i) => [`Guardian ${i + 1}`, `Guardian ${i + 1} email`, ...(own ? [`Guardian ${i + 1} phone`] : [])])]),
    lines: rows.map((r) => {
      const theirs = guardians.get(String(r.familyId)) ?? [];
      return csvLine([...r.cells, ...(phones ? [phones.get(String(r.familyId)) ?? ""] : []),
        ...each.flatMap((i) => { const g = theirs[i]; return [g?.name ?? "", g?.email ?? "", ...(own ? [g?.phone ?? ""] : [])]; })]);
    }),
  };
}

/**
 * The roster: a line for each active student of an active family, and one for an active family with no students.
 * `find` keeps the families the page's own search shows: those whose name holds it.
 */
export async function rosterList(find: string, may: ListReader): Promise<DownloadList> {
  const q = find.toLowerCase();
  const families = (await loadSeasonFamilies()).filter((f) => !q || f.name.toLowerCase().includes(q));
  return withGuardians(["Student", "Family"], families.flatMap((f): Row[] => (f.students.length === 0 ? [{ familyId: f.id, cells: ["", f.name] }]
    : f.students.map((s) => ({ familyId: f.id, cells: [s.name, f.name] })))), may);
}

/** A group's active students, as its page lists them, whether the group is active or not; null for any other id. */
export async function groupList(groupId: string, may: ListReader): Promise<DownloadList | null> {
  const students = await groupStudents(groupId);
  return students && withGuardians(["Student", "Family"], students.map((s) => ({ familyId: s.familyId, cells: [s.name, s.familyName] })), may);
}

const STATUS = { done: "Done", waived: "Waived", todo: "Not done" } as const;

/**
 * How a row stands, in the page's words but never with an amount. Asked for none, the books' words hold none, but a
 * payment tracked by hand still reads what is owed ("$150.00 owed"), so one still to pay says only that.
 */
const wordsOf = (row: ProgressRow, byHand: boolean) => (byHand && row.state === "todo" ? "Not paid yet" : row.words);

/**
 * A requirement's progress: everyone it is asked of now, with their family, whether it is done, and how it stands in
 * words; for a question, the answer too, in its choice's words of now. `find` and `choice` keep those the page's own
 * search shows. Null for an id that is no requirement's.
 */
export async function progressList(requirementId: string, find: string, may: ListReader, choice = ""): Promise<DownloadList | null> {
  const progress = isUuid(requirementId) ? await loadRequirementProgress(requirementId, "none") : null;
  if (!progress) return null;
  const q = find.toLowerCase(), byHand = progress.payments === "byHand", students = progress.requirement.appliesTo === "student", asks = progress.answers !== null, only = choiceAsked(progress.answers, choice);
  const rows = progress.rows.filter((r) => (!q || r.name.toLowerCase().includes(q) || r.familyName.toLowerCase().includes(q)) && (!only || choiceOf(r) === only));
  return withGuardians([...(students ? ["Student"] : []), "Family", "Status", "Where it stands", ...(asks ? ["Answer"] : [])],
    rows.map((r) => ({ familyId: r.familyId, cells: [...(students ? [r.name] : []), r.familyName, STATUS[r.state], wordsOf(r, byHand), ...(asks ? [r.answer?.words ?? ""] : [])] })), may);
}
