import { and, asc, eq, inArray, ne } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { family, guardian, parent, student } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { guardianRowCounts, studentsRuleInForce } from "@/lib/parents/sessions";
import type { AddResult } from "@/plugins/types";
import { asAppStudentId, type AppFamilyId, type AppStudentId } from "./ids";
import { checkRecordName } from "./names";
import { recordNameWords } from "./words";

// An inactive family or student made active again by staff, in the portal only (issue #254). The saves here are what
// the two ways share: by hand with no books (./by-hand.ts), and with QuickBooks on for a record with no link
// (changeInPortal(), src/plugins/quickbooks/writes/writes.ts). Each caller holds the records lock, has looked the
// record up and locked its row, and has made its own refusals first. Nothing is sent anywhere. No guardian row is
// touched and no sign-in hold is set or ended: who may sign in follows by the gate's own rule (guardianRowCounts()),
// and is said. A student's forms and season ticks stay as they were while inactive, so they carry on; places on
// shifts to come were freed by the worker (src/lib/volunteer/inactive.ts) and don't come back.
// Staff-only: any family's guardians by name (tests/integration/page-guards.test.ts, STAFF_ONLY_IMPORTS).

/**
 * Who makes the change, and what its audit row says of the books (`books: "none"`, or `quickbooks: "not_sent"`).
 * `heldNext`: where the family's page ends a hold on its sign-ins, said after the hold is (LET_THEM_IN, where it has that card).
 */
export type ActiveAgainOp = { actor: Actor; ip: string | null; permission: string; books: Record<string, string>; heldNext?: string };
type FamilyRow = typeof family.$inferSelect;
type StudentRow = typeof student.$inferSelect;

export const ACTIVE_AGAIN_COPY = {
  already: "That is active already, so nothing was changed. Reload the page.",
  familyFirst: "This student's family is inactive, so nothing was changed. Make the family active again first.",
  students: "The family's students changed since this page was opened, so nothing was changed. Reload the page.",
} as const;
/** How many students one press may name: far more than any family has. */
export const RETURNING_MAX = 100;

const listed = (names: readonly string[]) => (names.length <= 1 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`);
const refuse = (error: string): AddResult => ({ ok: false, errors: [error] });
/** Said after a hold where the family's page has the Sign-ins held card: the page with QuickBooks on. */
export const LET_THEM_IN = "Let them in under Sign-ins held on this page.";
const withNext = (held: string, next: string | undefined) => (next ? `${held} ${next}` : held);
const HELD = "Its sign-ins are still held, so its guardians can't sign in to it yet.";
/** The door is open only while the club's parent sign-ins are on (src/lib/parents/settings.ts), so whoever can sign in is said with it. */
const WHILE_ON = "while parent sign-ins are on";
const NOBODY = "It has no guardian who can sign in.";

/** The people whose guardian row of the family counts at the gate now and who aren't blocked, by name. */
async function signingIn(tx: Tx, familyId: AppFamilyId, rule: boolean): Promise<string[]> {
  const rows = await tx.select({ name: parent.name }).from(guardian).innerJoin(parent, eq(parent.id, guardian.parentId))
    .where(and(eq(guardian.familyId, familyId), eq(parent.blocked, false), guardianRowCounts(rule))).orderBy(asc(parent.name), asc(guardian.id));
  return rows.map((r) => r.name);
}
const anyActiveStudent = async (tx: Tx, familyId: AppFamilyId) =>
  (await tx.select({ id: student.id }).from(student).where(and(eq(student.familyId, familyId), eq(student.active, true))).limit(1)).length > 0;

/**
 * What the page says before the press, of who could sign in to the family after it: `family`, for an inactive family,
 * with no student ticked (`none`) and with one (`some`); `student`, for an active family, when bringing a student back
 * would open it to its guardians, and null when it would let nobody in who can't already.
 */
export type ReturnWords = { family: { none: string; some: string }; student: string | null };
export async function returnWords(familyId: AppFamilyId, heldNext?: string): Promise<ReturnWords> {
  const [[f], people, rule, withStudent] = await Promise.all([
    db.select({ name: family.name, held: family.signinHeldAt }).from(family).where(eq(family.id, familyId)),
    db.select({ name: parent.name }).from(guardian).innerJoin(parent, eq(parent.id, guardian.parentId))
      .where(and(eq(guardian.familyId, familyId), ne(guardian.status, "disabled"), eq(parent.blocked, false))).orderBy(asc(parent.name), asc(guardian.id)),
    studentsRuleInForce(),
    db.select({ id: student.id }).from(student).where(and(eq(student.familyId, familyId), eq(student.active, true))).limit(1),
  ]);
  if (!f) return { family: { none: NOBODY, some: NOBODY }, student: null };
  if (f.held !== null) { const held = withNext(HELD, heldNext); return { family: { none: held, some: held }, student: null }; }
  if (people.length === 0) return { family: { none: NOBODY, some: NOBODY }, student: null };
  const who = listed(people.map((p) => p.name));
  const some = `${who} will be able to sign in to it again, ${WHILE_ON}.`;
  return {
    family: { some, none: rule ? "Nobody can sign in to it until it has an active student." : some },
    student: rule && withStudent.length === 0 ? `${recordNameWords(f.name, "family")} will have an active student again, so ${who} will be able to sign in to it, ${WHILE_ON}.` : null,
  };
}

/**
 * An inactive family (`f`, its row locked) made active with the students ticked and no other. Each ticked id is
 * untrusted: it must name an inactive student of this family, or nothing is changed. `refuseStudent` is the caller's
 * own refusal of one of them (a linked one, with QuickBooks on). `taken` refuses a name another active family holds,
 * offering a free one: the press that takes the offer sends it as `name`, held to the portal's own rules alone, so a
 * name the family already had never stops it coming back. Audited `roster.record.made_active`, and
 * `roster.record.renamed` too when it comes back under another name.
 */
export async function makeFamilyActive(tx: Tx, f: FamilyRow, ask: { studentIds: readonly unknown[]; name: unknown }, o: ActiveAgainOp & {
  taken: (name: string) => Promise<AddResult | null>; refuseStudent?: (s: { id: AppStudentId; name: string }) => Promise<string | null> }): Promise<AddResult> {
  if (f.active) return refuse(ACTIVE_AGAIN_COPY.already);
  let name = f.name;
  if (ask.name !== null) {
    const typed = checkRecordName(ask.name);
    if (!typed.ok) return refuse(typed.error);
    name = typed.name;
  }
  const taken = name === null ? null : await o.taken(name);
  if (taken) return taken;

  const ids = [...new Set(ask.studentIds.map((id) => String(id).toLowerCase()))];
  const rows = ids.length === 0 ? [] : await tx.select().from(student).where(and(inArray(student.id, ids.map(asAppStudentId)), eq(student.familyId, f.id)))
    .orderBy(asc(student.name), asc(student.id)).for("update");
  if (rows.length !== ids.length || rows.some((s) => s.active)) return refuse(ACTIVE_AGAIN_COPY.students);
  for (const s of rows) {
    const no = await o.refuseStudent?.({ id: s.id, name: recordNameWords(s.name, "student") });
    if (no) return refuse(no);
  }

  const now = new Date(), familyId = String(f.id);
  await tx.update(family).set({ active: true, name, updatedAt: now }).where(eq(family.id, f.id));
  if (rows.length) await tx.update(student).set({ active: true, updatedAt: now }).where(inArray(student.id, rows.map((s) => s.id)));
  const audit = (action: string, before: Record<string, unknown>, after: Record<string, unknown>) =>
    writeAudit({ actor: o.actor, action, permission: o.permission, ip: o.ip, targetType: "family", targetId: familyId, before, after: { kind: "family", familyId, ...after, ...o.books } }, tx);
  if (name !== f.name) await audit("roster.record.renamed", { name: f.name }, { name });
  await audit("roster.record.made_active", { active: false }, { students: rows.map((s) => String(s.id)), signinsHeld: f.signinHeldAt !== null });

  const rule = await studentsRuleInForce(tx);
  const people = await signingIn(tx, f.id, rule);
  const signins = f.signinHeldAt !== null ? withNext(HELD, o.heldNext) : people.length ? `${listed(people)} can sign in to it again, ${WHILE_ON}.`
    : rule && !(await anyActiveStudent(tx, f.id)) ? "It has no active student, so its guardians can't sign in to it until it has one." : NOBODY;
  const familyWords = recordNameWords(f.name, "family");
  return { ok: true, message: `Made ${familyWords} active again${name !== f.name ? ` as ${name}` : ""}${rows.length ? `, with ${listed(rows.map((s) => recordNameWords(s.name, "student")))}` : ""}. ${signins}` };
}

/**
 * An inactive student (`s`, their row locked) of the active family `f` made active, alone. Audited
 * `roster.record.made_active`. While the students rule is in force and the family had no active student, this opens
 * the family to its guardians, which the answer says, naming them; a hold on its sign-ins stays, and is said.
 */
export async function makeStudentActive(tx: Tx, s: StudentRow, f: FamilyRow, o: ActiveAgainOp): Promise<AddResult> {
  if (!f.active) return refuse(ACTIVE_AGAIN_COPY.familyFirst);
  if (s.active) return refuse(ACTIVE_AGAIN_COPY.already);
  const rule = await studentsRuleInForce(tx);
  const opens = rule && !(await anyActiveStudent(tx, f.id));
  await tx.update(student).set({ active: true, updatedAt: new Date() }).where(eq(student.id, s.id));
  await writeAudit({ actor: o.actor, action: "roster.record.made_active", permission: o.permission, ip: o.ip, targetType: "student", targetId: String(s.id), before: { active: false },
    after: { kind: "student", studentId: String(s.id), familyId: String(f.id), signinsHeld: f.signinHeldAt !== null, ...o.books } }, tx);
  const familyWords = recordNameWords(f.name, "family");
  const people = opens && f.signinHeldAt === null ? await signingIn(tx, f.id, rule) : [];
  const signins = f.signinHeldAt !== null ? ` ${withNext(`${familyWords}'s sign-ins are still held, so its guardians can't sign in to it yet.`, o.heldNext)}`
    : !opens ? "" : people.length ? ` ${familyWords} has an active student now, so ${listed(people)} can sign in to it, ${WHILE_ON}.` : ` ${familyWords} has no guardian who can sign in.`;
  return { ok: true, message: `Made ${recordNameWords(s.name, "student")} active again.${signins}` };
}
