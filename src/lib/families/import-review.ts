// The review of a spreadsheet of families, and its save (docs/superpowers/specs/2026-12-21-spreadsheet-import-design.md,
// sections 4 to 6), for a club with no books. Staff-only (tests/integration/page-guards.test.ts, STAFF_ONLY_IMPORTS): it
// names whoever holds an address in the file, with their families, and gives addresses a family's sign-in.
//
// Nothing of a file rests in the portal unsaved. The review carries a seal; each save sends the file again with it, and
// the review is worked out afresh and must seal to the same. A press saves in groups, so what the press itself has made
// so far, found by its id in the audit rows of its adds, is left out of that working: anything else that changed refuses.
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { and, eq, inArray, ne, sql } from "drizzle-orm";
import { env } from "@/env";
import { db } from "@/lib/db/client";
import { auditLog, family, guardian, parent } from "@/lib/db/schema";
import { writeAudit } from "@/lib/audit/log";
import { importGuardian, type ImportGuardianResult, type Waits } from "@/lib/parents/guardians";
import { hasRowThatCounts, studentsRuleApplies } from "@/lib/parents/sessions";
import { getParentSettings } from "@/lib/parents/settings";
import { familiesByHand } from "@/plugins";
import { addImportedFamily, BY_HAND_COPY, type ByHandOp } from "./by-hand";
import type { AppFamilyId } from "./ids";
import { GROUP_MAX, readFamiliesFile, type FileFamily, type RowProblem } from "./import-file";
import { nameKey } from "./names";
import { recordNameWords } from "./words";

export type ReviewGuardian = {
  name: string; email: string;
  /** Who holds the address in the portal already, by the portal's name for them, and the families they are a guardian of. */
  known: { name: string; families: string[] } | null;
  /** The file's other families that list the same address: one person in each. */
  alsoIn: string[];
  /** Saving this family would owe them a welcome email, were welcomes on. */
  welcome: boolean;
};
export type ReviewFamily = { id: string; name: string; students: string[]; twice: string[]; guardians: ReviewGuardian[] };
/** What the page is shown. No id of a person, and of a family only one already in the portal, for the link to its page. */
export type Review = {
  pressId: string; seal: string;
  counts: { families: number; students: number; guardians: number };
  ignored: string[];
  problems: RowProblem[];
  /** How many families have a row to fix, and are left out whole. */
  leftOut: number;
  /** Families with a guardian the portal already knows: they start unticked. */
  look: ReviewFamily[];
  ready: ReviewFamily[];
  already: { id: AppFamilyId; name: string; noGuardians: boolean }[];
  welcomesOn: boolean;
};

export const IMPORT_COPY = {
  changed: "The portal changed since you checked the file. Nothing more was added. Check the file again.",
  failed: "Something went wrong in the portal, so nothing more was added. Choose the file again: families already added are left as they are.",
  blocked: (email: string) => `The person with ${email} is blocked. Unblock them on their page first, or take them out of this row.`,
  added: (n: Added) => (n.families === 0 ? "No family was added." : `Added ${plural(n.families, "family", "families")}, with ${plural(n.students, "student", "students")} and ${plural(n.guardians, "guardian", "guardians")}.`),
} as const;
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Why a guardian wasn't added, in words. */
const NOT_ADDED: Record<Exclude<ImportGuardianResult, { ok: true }>["reason"] | "failed", string> = {
  busy: "The portal was busy at that moment.",
  taken: "Someone else took that address while you were looking.",
  moved: "The person with that address changed it while you were looking.",
  blocked: "The person with that address is blocked.",
  already: "They are a guardian of this family already.",
  removed: "They were added to this family and removed again meanwhile.",
  invalid: "The portal can't take that name or address.",
  no_family: "The family isn't in the portal any more.",
  inactive: "The family was made inactive meanwhile.",
  waiting: "The club's books were turned on meanwhile.",
  making: "The club's books were turned on meanwhile.",
  changing: "The club's books were turned on meanwhile.",
  other_company: "The club's books were turned on meanwhile.",
  failed: "Something went wrong as they were being added.",
};

/** A family of the file as the save needs it: each guardian with the person who holds the address, or none. */
type Planned = FileFamily & { people: { name: string; email: string; person: string | null }[] };
type Worked = { review: Omit<Review, "pressId" | "seal">; planned: Map<string, Planned>; knownIds: string[]; key: unknown };

/** What a press has made so far: its families and the people it made, by its id in its adds' audit rows (none for a new review). */
async function madeBy(pressId: string | null): Promise<{ families: Set<string>; people: Set<string> }> {
  if (pressId === null) return { families: new Set(), people: new Set() };
  const rows = await db.select({ action: auditLog.action, id: auditLog.targetId }).from(auditLog)
    .where(and(inArray(auditLog.action, ["roster.family.added", "parent.create"]), sql`${auditLog.after}->>'import' = ${pressId}`));
  const of = (action: string) => new Set(rows.flatMap((r) => (r.action === action && r.id !== null ? [r.id] : [])));
  return { families: of("roster.family.added"), people: of("parent.create") };
}

/** Works the review out from the file and the portal as it is now, less what `made` names. */
async function workOut(bytes: Uint8Array, made: { families: Set<string>; people: Set<string> }): Promise<{ ok: true; worked: Worked } | { ok: false; error: string }> {
  const read = readFamiliesFile(bytes);
  if (!read.ok) return read;
  const active = (await db.select({ id: family.id, name: family.name }).from(family).where(eq(family.active, true))).filter((f) => !made.families.has(String(f.id)));
  const byName = new Map(active.flatMap((f) => (f.name === null ? [] : [[nameKey(f.name), { id: f.id, name: f.name }] as const])));
  const there = read.families.flatMap((f) => byName.get(nameKey(f.name)) ?? []);
  const fresh = read.families.filter((f) => !byName.has(nameKey(f.name)));

  const addresses = [...new Set(fresh.flatMap((f) => f.guardians.map((g) => g.email)))];
  const holders = addresses.length === 0 ? [] : (await db.select({ id: parent.id, name: parent.name, email: parent.email, blocked: parent.blocked,
    welcomedAt: parent.welcomedAt, welcomeOwed: parent.welcomeOwed }).from(parent).where(inArray(parent.email, addresses))).filter((p) => !made.people.has(p.id));
  const holder = new Map(holders.map((p) => [p.email, p]));

  // A blocked person's address is a row to fix, and its family is left out whole.
  const problems = [...read.problems];
  const good: FileFamily[] = [];
  for (const f of fresh) {
    const blocked = f.guardians.filter((g) => holder.get(g.email)?.blocked);
    for (const g of blocked) problems.push({ rows: f.rows, family: f.name, what: IMPORT_COPY.blocked(g.email) });
    if (blocked.length === 0) good.push(f);
  }
  problems.sort((a, b) => a.rows[0]! - b.rows[0]!);

  const placesOf = new Map<string, { id: string; name: string }[]>();
  if (holders.length > 0) {
    const places = await db.select({ parentId: guardian.parentId, id: family.id, name: family.name }).from(guardian).innerJoin(family, eq(family.id, guardian.familyId))
      .where(and(inArray(guardian.parentId, holders.map((p) => p.id)), ne(guardian.status, "disabled")));
    for (const p of places) if (!made.families.has(String(p.id))) placesOf.set(p.parentId, [...(placesOf.get(p.parentId) ?? []), { id: String(p.id), name: recordNameWords(p.name, "family") }]);
    for (const list of placesOf.values()) list.sort((a, b) => a.name.localeCompare(b.name, "en") || (a.id < b.id ? -1 : 1));
  }
  const thereIds = there.map((f) => f.id);
  const withGuardians = thereIds.length === 0 ? new Set<string>() : new Set((await db.select({ id: guardian.familyId }).from(guardian)
    .where(and(inArray(guardian.familyId, thereIds), ne(guardian.status, "disabled")))).map((r) => String(r.id)));

  const settings = await getParentSettings();
  const studentsRule = studentsRuleApplies(settings.requireActiveStudents);
  // Owed a mail already, and with a family they can sign in to: the worker sends it whatever is ticked here.
  const owed = holders.filter((p) => p.welcomeOwed).map((p) => p.id);
  const onItsWay = owed.length === 0 ? new Set<string>() : new Set((await db.select({ id: parent.id }).from(parent)
    .where(and(inArray(parent.id, owed), hasRowThatCounts(studentsRule)))).map((p) => p.id));
  const inFile = new Map<string, FileFamily[]>();
  for (const f of good) for (const g of f.guardians) inFile.set(g.email, [...(inFile.get(g.email) ?? []), f]);
  const shown = good.map((f): ReviewFamily => ({ id: f.id, name: f.name, students: f.students, twice: f.twice, guardians: f.guardians.map((g) => {
    const p = holder.get(g.email);
    return {
      name: g.name, email: g.email, known: p ? { name: p.name, families: (placesOf.get(p.id) ?? []).map((x) => x.name) } : null,
      alsoIn: inFile.get(g.email)!.filter((x) => x.id !== f.id).map((x) => x.name),
      // The rule an add owes a welcome by, and that the worker sends one by: a family with no student waits for one while the club asks for one.
      // Someone owed one from before, held back because no family lets them in, gets it by this family.
      welcome: (!p || (p.welcomeOwed ? !onItsWay.has(p.id) : p.welcomedAt === null)) && (!studentsRule || f.students.length > 0),
    };
  }) }));
  const planned = new Map(good.map((f) => [f.id, { ...f, people: f.guardians.map((g) => ({ ...g, person: holder.get(g.email)?.id ?? null })) }]));
  const isKnown = (f: ReviewFamily) => f.guardians.some((g) => g.known !== null);
  const welcomesOn = settings.welcome && settings.signin;
  return { ok: true, worked: {
    planned, knownIds: holders.map((p) => p.id),
    review: { counts: read.counts, ignored: read.ignored, problems, leftOut: read.leftOut + fresh.length - good.length, look: shown.filter(isKnown), ready: shown.filter((f) => !isKnown(f)),
      already: there.map((f) => ({ id: f.id, name: f.name, noGuardians: !withGuardians.has(String(f.id)) })), welcomesOn },
    // What the review showed, for the seal. Whose welcome is owed is left out: this press changes that as it goes.
    key: [welcomesOn, studentsRule, problems, there.map((f) => [String(f.id), f.name]),
      shown.map((f) => [f.id, f.name, f.students, f.guardians.map((g) => [g.name, g.email, holder.get(g.email)?.id ?? null, g.known])])],
  } };
}

/** The seal: whose review it is, the press's id and all it showed, in a domain of its own. */
const sealOf = (staffId: string | null, pressId: string, key: unknown) =>
  createHmac("sha256", env.BETTER_AUTH_SECRET).update(`roster-import:${JSON.stringify([staffId, pressId, key])}`).digest("base64url");
const sealHolds = (want: string, got: string) => { const w = Buffer.from(want), g = Buffer.from(got); return w.length === g.length && timingSafeEqual(w, g); };

/**
 * Check the file: reads it and saves nothing. Audited (`roster.import.checked`) only when it names people the portal
 * already has, with their ids: never the file, nor its name.
 */
export async function checkImport(bytes: Uint8Array, o: ByHandOp): Promise<{ ok: true; review: Review } | { ok: false; errors: string[] }> {
  if (!(await familiesByHand())) return { ok: false, errors: [BY_HAND_COPY.booksOn] };
  const r = await workOut(bytes, await madeBy(null));
  if (!r.ok) return { ok: false, errors: [r.error] };
  const { review, knownIds, key } = r.worked;
  const pressId = randomUUID();
  if (knownIds.length > 0) {
    await writeAudit({ actor: o.actor, action: "roster.import.checked", permission: o.permission, ip: o.ip, targetType: "roster_import", targetId: pressId, after: { people: knownIds } });
  }
  return { ok: true, review: { ...review, pressId, seal: sealOf(o.actor.id, pressId, key) } };
}

export type Added = { families: number; students: number; guardians: number };
export type NotAdded = { name: string; email: string; family: string; familyId: AppFamilyId; why: string };
/** A group's answer: what it added and each guardian it didn't, and, when it stopped, why. */
export type GroupAnswer = { added: Added; notAdded: NotAdded[] } & ({ ok: true; message: string } | { ok: false; errors: string[] });

/**
 * Saves one group of the ticked families (`ids`, 1 to GROUP_MAX of the review's): the review is worked out again and must
 * seal to the same, else nothing more is added. Then each family in turn: the family and its students in one transaction
 * (addImportedFamily()), and its guardians after, each in its own (importGuardian()), which checks again under its locks
 * that an address nobody held is still held by nobody but a person this press made. Audited `roster.import.saved` once,
 * with the press's id, the counts and the family ids. A family this press made already is passed over, so a group sent
 * twice adds nobody twice.
 */
export async function saveImportGroup(bytes: Uint8Array, ask: { pressId: string; seal: string; ids: readonly string[] }, o: ByHandOp, w: Waits = {}): Promise<GroupAnswer> {
  const added: Added = { families: 0, students: 0, guardians: 0 }, notAdded: NotAdded[] = [];
  const stop = (error: string): GroupAnswer => ({ ok: false, errors: [error], added, notAdded });
  if (!(await familiesByHand())) return stop(BY_HAND_COPY.booksOn);
  const made = await madeBy(ask.pressId);
  const r = await workOut(bytes, made);
  if (!r.ok || !sealHolds(sealOf(o.actor.id, ask.pressId, r.worked.key), ask.seal)) return stop(IMPORT_COPY.changed);
  const chosen = ask.ids.map((id) => r.worked.planned.get(id));
  if (ask.ids.length < 1 || ask.ids.length > GROUP_MAX || !chosen.every((f) => f !== undefined)) return stop(IMPORT_COPY.changed);
  const mine = made.families.size === 0 ? new Set<string>()
    : new Set((await db.select({ name: family.name }).from(family).where(inArray(family.id, [...made.families] as unknown as AppFamilyId[]))).flatMap((f) => (f.name === null ? [] : [nameKey(f.name)])));

  const familyIds: AppFamilyId[] = [];
  const why: Record<string, number> = {};
  let stopped: string | null = null;
  for (const f of chosen) {
    if (mine.has(nameKey(f.name))) continue;
    let saved: Awaited<ReturnType<typeof addImportedFamily>>;
    try {
      saved = await addImportedFamily({ name: f.name, students: f.students, pressId: ask.pressId }, o);
    } catch {
      stopped = IMPORT_COPY.failed; // nothing of this family was kept: its transaction rolled back
      break;
    }
    if (!saved.ok) { stopped = saved.reason === "books_on" ? BY_HAND_COPY.booksOn : IMPORT_COPY.changed; break; }
    familyIds.push(saved.familyId);
    added.families++;
    added.students += f.students.length;
    for (const g of f.people) {
      let reason: keyof typeof NOT_ADDED | null = null;
      try {
        const done = await importGuardian(saved.familyId, { name: g.name, email: g.email, person: g.person ?? "new", parentCustomerId: null, pressId: ask.pressId,
          madeHere: made.people, linkedBy: o.actor.id ?? "" }, { actor: o.actor, ip: o.ip, permission: o.permission }, w);
        if (done.ok) { added.guardians++; if (done.person === "new") made.people.add(done.parentId); } else reason = done.reason;
      } catch {
        reason = "failed";
      }
      if (reason === null) continue;
      why[reason] = (why[reason] ?? 0) + 1;
      notAdded.push({ name: g.name, email: g.email, family: f.name, familyId: saved.familyId, why: NOT_ADDED[reason] });
    }
  }
  if (familyIds.length > 0) {
    await writeAudit({ actor: o.actor, action: "roster.import.saved", permission: o.permission, ip: o.ip, targetType: "roster_import", targetId: ask.pressId,
      after: { pressId: ask.pressId, ...added, notAdded: why, familyIds: familyIds.map(String) } });
  }
  return stopped === null ? { ok: true, message: IMPORT_COPY.added(added), added, notAdded } : stop(stopped);
}
