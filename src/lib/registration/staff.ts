// Staff answer a new family's registration (docs/superpowers/specs/2026-12-21-family-registration-design.md, section 4).
// Staff only (STAFF_ONLY_IMPORTS in tests/integration/page-guards.test.ts): it compares what a stranger typed with every
// family, student and guardian, and its add makes a family and gives addresses its sign-in, by the ways staff use today:
// howToAdd() and addGuardian(). Behind `Roster.Family.ReadWrite`.
import "server-only";
import { and, asc, count, eq, inArray, isNull, lt, ne, or, sql } from "drizzle-orm";
import { env } from "@/env";
import { db, type Tx } from "@/lib/db/client";
import { family, guardian, parent, registration, registrationStudent, staffUser, student, type RegistrationState } from "@/lib/db/schema";
import { writeAudit } from "@/lib/audit/log";
import { howToAdd } from "@/lib/families/how-to-add";
import { asAppFamilyId, asAppStudentId, type AppFamilyId } from "@/lib/families/ids";
import { nameKey } from "@/lib/families/names";
import { recordNameWords } from "@/lib/families/words";
import { registrationAddedMessage, registrationDeclinedMessage } from "@/lib/mail/messages";
import { currentBrand, sendMail } from "@/lib/mail/send";
import { holderOf, oneAtATime, type Holder } from "@/lib/parents/guardian-request-answers";
import { addGuardian, type AddGuardianResult, type Waits } from "@/lib/parents/guardians";
import type { StaffOp } from "@/lib/parents/people";
import { getParentSettings, parentDoorClosed } from "@/lib/parents/settings";
import { isUuid } from "@/lib/seasons/ids";
import { currentRosterTag } from "@/lib/seasons/roster-lock";
import { familiesByHand, recordLinks, recordSends } from "@/plugins";
import type { AddOp, AddResult } from "@/plugins/types";
import { REGISTRATION_NOTE_MAX } from "./rules";

/** How many registrations wait, for the staff home: a count alone. */
export async function waitingRegistrations(): Promise<number> {
  const [{ n }] = (await db.select({ n: count() }).from(registration).where(eq(registration.state, "waiting"))) as [{ n: number }];
  return Number(n);
}

export type RegistrationRow = { id: string; name: string; familyName: string; sentAt: Date };
/** Every waiting registration, the oldest first. Not audited, as the other lists of many families aren't. */
export const listRegistrations = (): Promise<RegistrationRow[]> =>
  db.select({ id: registration.id, name: registration.name, familyName: registration.familyName, sentAt: registration.createdAt }).from(registration)
    .where(eq(registration.state, "waiting")).orderBy(asc(registration.createdAt), asc(registration.id));

/** Something of a family in the portal that is the same as what was sent. */
export type Match = { family: { id: AppFamilyId; name: string }; same: "family_name" } | { family: { id: AppFamilyId; name: string }; same: "student_name" | "email"; who: string };

/** Families of the same name, students of the same name (inactive ones too), and families a holder of either address is a guardian of. */
async function matchesOf(familyName: string, students: readonly string[], holders: readonly (Holder | null)[]): Promise<Match[]> {
  const [families, kids] = await Promise.all([
    db.select({ id: family.id, name: family.name }).from(family).orderBy(asc(family.name), asc(family.id)),
    db.select({ name: student.name, familyId: family.id, familyName: family.name }).from(student).innerJoin(family, eq(family.id, student.familyId)).orderBy(asc(student.name), asc(student.id)),
  ]);
  const wanted = new Set(students.map(nameKey));
  return [
    ...families.filter((f) => f.name !== null && nameKey(f.name) === nameKey(familyName)).map((f) => ({ family: { id: f.id, name: recordNameWords(f.name, "family") }, same: "family_name" as const })),
    ...kids.filter((k) => k.name !== null && wanted.has(nameKey(k.name))).map((k) => ({ family: { id: k.familyId, name: recordNameWords(k.familyName, "family") }, same: "student_name" as const, who: k.name! })),
    ...holders.flatMap((h) => (h ? h.families.map((f) => ({ family: f, same: "email" as const, who: h.name })) : [])),
  ];
}

/**
 * The email a guardian is sent once the family is added: the `welcome`, for someone never welcomed while welcomes are on;
 * otherwise `added`, the short one (tellAdded()); or `blocked`, none for that reason. Null: none is left to send, since the
 * welcome of an earlier press's add is on its way or sent, or staff removed them since.
 */
export type AddMail = "welcome" | "added" | "blocked" | null;
/** A guardian a registration names. `added`: an earlier press opened their row, or they are a guardian of the family it made already. */
export type RegisteredGuardian = { name: string; email: string; confirmed: boolean; added: boolean; holder: Holder | null; mail: AddMail };
export type RegistrationShownToStaff = {
  id: string; familyName: string; state: RegistrationState; sentAt: Date;
  guardians: [RegisteredGuardian] | [RegisteredGuardian, RegisteredGuardian];
  students: { position: number; name: string; added: boolean }[];
  /** The family an add has made, and what its students and guardians wait for: the books taking it (`queued`), or being asked now. */
  made: { id: AppFamilyId; name: string; waits: FamilyWait | null } | null;
  matches: Match[];
  answer: { by: string | null; at: Date; note: string | null } | null;
  /** When someone sent the welcome gets it: `later`, once parent sign-ins are on. */
  welcomes: "now" | "later";
  /** The club is at Strict: someone never welcomed can set up no sign-in from the short email, which tells them to ask the club. */
  strict: boolean;
};

/** `queued`: on its way to the books, or stuck there; `sending`: being made there now; `not_there`: the books refused it, weren't asked or it was given up. */
export type FamilyWait = "queued" | "sending" | "not_there";

/**
 * What a family's students and guardians wait for, or null. A guardian added to a family the books don't hold is never
 * made there, so staff who may link a family there put it there first; anyone else's adds stay in the portal. Asked in a transaction of its own that ends at once: the
 * books' answer holds the family against any send until its transaction ends, and the students' adds send.
 */
const booksWait = (familyId: AppFamilyId, mayLink: boolean) => db.transaction(async (tx): Promise<FamilyWait | null> => {
  if (await familiesByHand(tx)) return null;
  const waits = await recordSends().familyCreateWaiting(tx, familyId);
  if (waits || !mayLink) return waits;
  return (await recordLinks().familyLinkState(familyId, tx)).state === "none" ? "not_there" : null;
});

/**
 * One registration with what staff need to answer it, read by its id from a page's address (null for anything that names
 * none). Audited before any of it is returned (`registration.read`).
 */
export async function openRegistration(id: string, o: StaffOp & { mayLink: boolean }): Promise<RegistrationShownToStaff | null> {
  if (!isUuid(id)) return null;
  const [row] = await db.select({ r: registration, familyName: family.name, staffName: staffUser.name, staffEmail: staffUser.email }).from(registration)
    .leftJoin(family, eq(family.id, registration.familyId)).leftJoin(staffUser, eq(staffUser.id, registration.answeredBy)).where(eq(registration.id, id));
  if (!row) return null;
  const { r } = row;
  await writeAudit({ actor: o.actor, action: "registration.read", permission: o.permission, targetType: r.familyId ? "family" : "registration", targetId: r.familyId ? String(r.familyId) : r.id,
    after: { registrationId: r.id }, ip: o.ip });
  const waiting = r.state === "waiting";
  const [students, own, other, settings, waits] = await Promise.all([
    db.select().from(registrationStudent).where(eq(registrationStudent.registrationId, r.id)).orderBy(asc(registrationStudent.position)),
    waiting ? holderOf(r.email, r.familyId) : null, waiting && r.otherEmail ? holderOf(r.otherEmail, r.familyId) : null, getParentSettings(),
    waiting && r.familyId ? booksWait(r.familyId, o.mayLink) : null,
  ]);
  const madeRows = waiting && r.familyId ? await addedRows(db, r.familyId, r) : [];
  const mailOf = (email: string, rowId: string | null, holder: Holder | null): AddMail => {
    const row = madeRows.find((m) => (rowId !== null ? m.id === rowId : m.email === email));
    if (row) return row.blocked ? "blocked" : row.tell ? "added" : null;
    if (!waiting || rowId !== null) return null;
    if (holder?.blocked) return "blocked";
    return settings.welcome && !holder?.welcomed ? "welcome" : "added";
  };
  const first: RegisteredGuardian = { name: r.name, email: r.email, confirmed: true, added: r.ownGuardianId !== null || (own?.here ?? false), holder: own, mail: mailOf(r.email, r.ownGuardianId, own) };
  return {
    id: r.id, familyName: r.familyName, state: r.state, sentAt: r.createdAt,
    guardians: r.otherName !== null && r.otherEmail !== null ? [first, { name: r.otherName, email: r.otherEmail, confirmed: false, added: r.otherGuardianId !== null || (other?.here ?? false), holder: other, mail: mailOf(r.otherEmail, r.otherGuardianId, other) }] : [first],
    students: students.map((s) => ({ position: s.position, name: s.name, added: s.studentId !== null })),
    made: r.familyId ? { id: r.familyId, name: recordNameWords(row.familyName, "family"), waits } : null,
    matches: waiting && !r.familyId ? await matchesOf(r.familyName, students.map((s) => s.name), [own, other]) : [],
    answer: r.answeredAt ? { by: row.staffName || row.staffEmail, at: r.answeredAt, note: r.note } : null,
    welcomes: parentDoorClosed(settings) ? "later" : "now", strict: settings.level === "strict",
  };
}

type Row = typeof registration.$inferSelect;

type AddedRow = { id: string; name: string; email: string; blocked: boolean; tell: boolean };
/**
 * The open guardian rows of the family a registration made, for the guardians it names: by the row written on it, else by
 * the address. `tell`: their add owes them the short email, since no welcome is coming (`welcome_owed`) and none has gone
 * since their row was made. Read from what is stored, not from what an add answered, so a press that finishes a stopped
 * add still knows it, and a welcome the worker sent in between isn't followed by a second email. `back`: rows this press
 * opened again, which keep the day they were first made, so a welcome since then says nothing of this add.
 */
async function addedRows(q: Pick<Tx, "select">, familyId: AppFamilyId, r: Pick<Row, "email" | "otherEmail" | "ownGuardianId" | "otherGuardianId">, back: string[] = []): Promise<AddedRow[]> {
  const ids = [r.ownGuardianId, r.otherGuardianId].filter((v) => v !== null);
  const emails = [r.ownGuardianId === null ? r.email : null, r.otherGuardianId === null ? r.otherEmail : null].filter((v) => v !== null);
  const rows = await q.select({ id: guardian.id, name: parent.name, email: parent.email, blocked: parent.blocked,
    tell: sql<boolean>`${or(lt(parent.welcomedAt, guardian.createdAt), and(eq(parent.welcomeOwed, false), or(isNull(parent.welcomedAt), inArray(guardian.id, back))))}` })
    .from(guardian).innerJoin(parent, eq(parent.id, guardian.parentId))
    .where(and(eq(guardian.familyId, familyId), ne(guardian.status, "disabled"), or(inArray(guardian.id, ids), inArray(parent.email, emails)))).orderBy(asc(guardian.createdAt), asc(guardian.id));
  return rows.map((g) => ({ ...g, tell: g.tell === true }));
}

/** Who was sent the short email once a registration was added, and whether it could be handed over. */
export type ToldAdded = { name: string; mailed: boolean };
/** Sends it, one to each, after the add has been stored: a mail that failed changes nothing. */
async function tellAdded(people: readonly AddedRow[]): Promise<ToldAdded[]> {
  if (people.length === 0) return [];
  const ready = await Promise.all([currentBrand(), getParentSettings()]).catch(() => null);
  if (!ready) return people.map((p) => ({ name: p.name, mailed: false })); // the add stands: staff are told the email didn't go
  const [brand, settings] = ready;
  const how = { appUrl: env.APP_URL.replace(/\/+$/, ""), signins: !parentDoorClosed(settings), strict: settings.level === "strict" };
  return Promise.all(people.map(async (p) => ({ name: p.name, mailed: (await sendMail(registrationAddedMessage(brand, p.email, how), { purpose: "registration_added" })).ok })));
}
export type NotAnswered = { ok: false; reason: "not_there" | "answered" | "being_answered" };

/**
 * Runs an answer holding the registration, by an advisory lock and not its row: an add saves the records it makes on
 * other connections, each writing itself on the registration as it is saved. Whoever comes second is told so at once.
 */
async function answering<T>(id: string, work: (tx: Tx, r: Row) => Promise<T>): Promise<T | NotAnswered> {
  if (!isUuid(id)) return { ok: false, reason: "not_there" };
  return db.transaction(async (tx): Promise<T | NotAnswered> => {
    const [lock] = (await tx.execute(sql`select pg_try_advisory_xact_lock(hashtext(${`booster.registration:${id.toLowerCase()}`})) as locked`)) as unknown as { locked: boolean }[];
    if (!lock?.locked) return { ok: false, reason: "being_answered" };
    const [r] = await tx.select().from(registration).where(eq(registration.id, id));
    if (!r) return { ok: false, reason: "not_there" };
    return r.state === "waiting" ? work(tx, r) : { ok: false, reason: "answered" };
  });
}

/** What staff's page sends: the family's name as they left it, who they ticked for each address (null when the page showed nobody), and a student's name they changed after it was refused. */
export type AddAsk = { familyName: string; same: { own: string | null; other: string | null }; names: Readonly<Record<number, string>> };
export type AddRegistrationResult =
  /** `notes`: what the books said that staff should know, in the plugin's words; `attention` when any of it is left for them to do. */
  | { ok: true; done: true; familyName: string; notes: string[]; attention: boolean; told: ToldAdded[] }
  /** The family is saved, and its students and guardians wait until the books have it. `said`: why not, in the plugin's words, when this press asked them. */
  | { ok: true; done: false; familyName: string; waits: FamilyWait; said: string | null }
  | NotAnswered
  | { ok: false; reason: "holder_changed" | "not_ticked" | "blocked"; name: string }
  | { ok: false; reason: "family"; refused: Extract<AddResult, { ok: false }> }
  | { ok: false; reason: "student"; position: number; refused: Extract<AddResult, { ok: false }> }
  | { ok: false; reason: "guardian"; name: string; why: Exclude<AddGuardianResult, { ok: true }>["reason"] };

/** Whether a guardian can be added, before anything is made: nobody holds the address, or whoever the page showed and staff ticked does. */
async function guardianStops(tx: Tx, g: { name: string; email: string }, ticked: string | null, familyId: AppFamilyId | null): Promise<Extract<AddRegistrationResult, { ok: false }> | null> {
  const [p] = await tx.select({ id: parent.id, name: parent.name, blocked: parent.blocked }).from(parent).where(eq(parent.email, g.email));
  if (!p) return ticked === null ? null : { ok: false, reason: "holder_changed", name: g.name };
  if (familyId !== null) {
    const [here] = await tx.select({ id: guardian.id }).from(guardian).where(and(eq(guardian.parentId, p.id), eq(guardian.familyId, familyId), ne(guardian.status, "disabled")));
    if (here) return null; // added by an earlier press
  }
  if (p.blocked) return { ok: false, reason: "blocked", name: p.name };
  return ticked === p.id ? null : { ok: false, reason: ticked === null ? "not_ticked" : "holder_changed", name: p.name };
}

/**
 * Adds the family, then its students, then its guardians, each only if an earlier press didn't: the first press and the
 * one that finishes a stopped add are the same. Both guardians are checked before anything is made. The family and each
 * student write their id on the registration in the transaction that saves them (AddOp's `saved`), and a guardian's row
 * is written on it as soon as their add answers: one stopped in between is found by their address. So one whose address
 * changed since, or whom staff removed since, isn't added again. While the books haven't taken the family, its students
 * and guardians aren't made, so none is missed there. The registration is marked added once everything is there, with its own audit row; each
 * record's add writes its own as ever. A refusal keeps what was made, and the registration waiting.
 *
 * Once that is committed, each guardian their add left owed no welcome is sent the short email instead (tellAdded()), so
 * everyone it names who can use the portal hears, once: only the press that marks it added sends any.
 */
export async function addRegistration(id: string, ask: AddAsk, staffUserId: string, o: AddOp & StaffOp, w: Waits = {}): Promise<AddRegistrationResult> {
  let tell: AddedRow[] = [];
  const r = await oneAtATime(() => answering(id, async (tx, r): Promise<AddRegistrationResult> => {
    const people = [{ name: r.name, email: r.email, ticked: ask.same.own, added: r.ownGuardianId !== null, as: "ownGuardianId" as const },
      ...(r.otherName !== null && r.otherEmail !== null ? [{ name: r.otherName, email: r.otherEmail, ticked: ask.same.other, added: r.otherGuardianId !== null, as: "otherGuardianId" as const }] : [])];
    for (const g of people) { if (g.added) continue; const stop = await guardianStops(tx, g, g.ticked, r.familyId); if (stop) return stop; }

    const notes: string[] = [];
    let attention = false;
    const note = (a: Extract<AddResult, { ok: true }>) => { if (a.unlinked || a.status) notes.push(a.message); if (a.status === "attention") attention = true; };
    const [ways, rosterTag] = await Promise.all([howToAdd(), currentRosterTag()]);
    let familyId = r.familyId;
    if (familyId === null) {
      const made = await ways.family({ role: "family", name: ask.familyName, typeQboId: null }, rosterTag, { ...o, saved: async (saving, newId) => {
        familyId = asAppFamilyId(newId);
        await saving.update(registration).set({ familyId }).where(eq(registration.id, r.id));
      } });
      if (!made.ok) return { ok: false, reason: "family", refused: made };
      if (familyId === null) throw new Error("A family was added without saying which.");
      note(made);
    }
    const [f] = await tx.select({ name: family.name }).from(family).where(eq(family.id, familyId));
    const familyName = recordNameWords(f?.name ?? null, "family");
    const waits = await booksWait(familyId, o.mayLink);
    if (waits) return { ok: true, done: false, familyName, waits, said: notes[0] ?? null };

    const [link, shape] = await Promise.all([recordLinks().familyLinkState(familyId, tx), recordLinks().shape(tx)]);
    const asLinked = link.state === "linked" && shape?.kind === "layered" && shape.studentTypeId !== null;
    const students = await tx.select().from(registrationStudent).where(eq(registrationStudent.registrationId, r.id)).orderBy(asc(registrationStudent.position));
    for (const s of students) {
      if (s.studentId !== null) continue;
      const made = await ways.student(String(familyId), ask.names[s.position] ?? s.name, rosterTag, { ...o, asLinked, saved: async (saving, newId) => {
        await saving.update(registrationStudent).set({ studentId: asAppStudentId(newId) }).where(and(eq(registrationStudent.registrationId, r.id), eq(registrationStudent.position, s.position)));
      } });
      if (!made.ok) return { ok: false, reason: "student", position: s.position, refused: made };
      note(made);
    }

    const back: string[] = [];
    for (const g of people) {
      if (g.added) continue;
      const added = await addGuardian(familyId, { name: g.name, email: g.email, samePerson: g.ticked }, o, w);
      if (added.ok) {
        // On a connection of its own: a later guardian's refusal, or a stop, must not take it back with this transaction.
        await db.update(registration).set({ [g.as]: added.guardianId }).where(eq(registration.id, r.id));
        if (added.outcome === "reinstated") back.push(added.guardianId);
        notes.push(...added.quickbooks);
      } else if (added.reason !== "already") return { ok: false, reason: "guardian", name: g.name, why: added.reason };
    }
    const [now] = await tx.select().from(registration).where(eq(registration.id, r.id));
    tell = (await addedRows(tx, familyId, now!, back)).filter((g) => g.tell && !g.blocked);
    await tx.update(registration).set({ state: "added", answeredBy: staffUserId, answeredAt: new Date() }).where(eq(registration.id, r.id));
    await writeAudit({ actor: o.actor, action: "registration.added", permission: o.permission, targetType: "family", targetId: String(familyId),
      after: { registrationId: r.id, students: students.length, guardians: people.length }, ip: o.ip }, tx);
    return { ok: true, done: true, familyName, notes, attention, told: [] };
  }));
  return r.ok && r.done ? { ...r, told: await tellAdded(tell) } : r;
}

export type DeclineRegistrationResult = { ok: true; name: string; mailed: boolean } | NotAnswered | { ok: false; reason: "invalid_note" } | { ok: false; reason: "part_added" };

/** Declines a registration, with staff's own note (optional, never sent), and tells the address it confirmed. Not one whose family is made. */
export async function declineRegistration(id: string, rawNote: string, staffUserId: string, o: StaffOp): Promise<DeclineRegistrationResult> {
  const note = rawNote.trim() || null;
  if (note !== null && note.length > REGISTRATION_NOTE_MAX) return { ok: false, reason: "invalid_note" };
  const r = await answering(id, async (tx, row) => {
    if (row.familyId !== null) return { ok: false as const, reason: "part_added" as const };
    await tx.update(registration).set({ state: "declined", note, answeredBy: staffUserId, answeredAt: new Date() }).where(eq(registration.id, row.id));
    await writeAudit({ actor: o.actor, action: "registration.declined", permission: o.permission, targetType: "registration", targetId: row.id, after: note ? { note } : {}, ip: o.ip }, tx);
    return { ok: true as const, name: row.name, email: row.email };
  });
  if (!r.ok) return r;
  const mail = registrationDeclinedMessage(await currentBrand(), r.email);
  return { ok: true, name: r.name, mailed: (await sendMail(mail, { purpose: "registration_declined" })).ok };
}

/** Closes a registration of a family already here, or one whose add staff finish by hand. Nobody is emailed. */
export async function closeRegistration(id: string, staffUserId: string, o: StaffOp): Promise<{ ok: true } | NotAnswered> {
  return answering(id, async (tx, row) => {
    await tx.update(registration).set({ state: "closed", answeredBy: staffUserId, answeredAt: new Date() }).where(eq(registration.id, row.id));
    await writeAudit({ actor: o.actor, action: "registration.closed", permission: o.permission, targetType: row.familyId ? "family" : "registration", targetId: row.familyId ? String(row.familyId) : row.id,
      after: { registrationId: row.id, ...(row.familyId ? { partAdded: true } : {}) }, ip: o.ip }, tx);
    return { ok: true as const };
  });
}
