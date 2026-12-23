// Staff answer a parent's ask for another guardian (docs/superpowers/specs/2026-12-21-guardian-requests-design.md,
// sections 3 and 4). Staff only (STAFF_ONLY_IMPORTS in tests/integration/page-guards.test.ts): it reads every family's
// asks, a family's guardians, whoever holds the address asked for, and the note staff keep; and its add gives an
// address a family's sign-in, through addGuardian() (./guardians.ts) unchanged. Behind `Roster.Family.ReadWrite`.
import "server-only";
import { and, asc, count, eq, ne } from "drizzle-orm";
import { env } from "@/env";
import { db, type Tx } from "@/lib/db/client";
import { family, guardian, guardianRequest, parent, staffUser, type GuardianRequestState } from "@/lib/db/schema";
import { writeAudit } from "@/lib/audit/log";
import type { AppFamilyId } from "@/lib/families/ids";
import { recordNameWords } from "@/lib/families/words";
import { guardianRequestAnsweredMessage } from "@/lib/mail/messages";
import { currentBrand, sendMail } from "@/lib/mail/send";
import { isUuid } from "@/lib/seasons/ids";
import { addGuardian, type AddGuardianResult, type Waits } from "./guardians";
import { rowHeld } from "./guardian-requests";
import type { StaffOp } from "./people";
import { guardianRowCounts, studentsRuleInForce } from "./sessions";
import { getParentSettings, parentDoorClosed } from "./settings";

/** The longest note staff may keep with a decline. */
export const DECLINE_NOTE_MAX = 500;

/** How many asks wait, for the staff home: a count alone. */
export async function waitingRequests(): Promise<number> {
  const [{ n }] = (await db.select({ n: count() }).from(guardianRequest).where(eq(guardianRequest.state, "waiting"))) as [{ n: number }];
  return Number(n);
}

export type RequestRow = { id: string; name: string; familyName: string; askerName: string; askedAt: Date };

/** Every waiting ask, the oldest first. Not audited, as the other lists of many families aren't. */
export async function listRequests(): Promise<RequestRow[]> {
  const rows = await db.select({ id: guardianRequest.id, name: guardianRequest.name, familyName: family.name, askerName: parent.name, askedAt: guardianRequest.createdAt })
    .from(guardianRequest).innerJoin(family, eq(family.id, guardianRequest.familyId)).innerJoin(parent, eq(parent.id, guardianRequest.askedBy))
    .where(eq(guardianRequest.state, "waiting")).orderBy(asc(guardianRequest.createdAt), asc(guardianRequest.id));
  return rows.map((r) => ({ ...r, familyName: recordNameWords(r.familyName, "family") }));
}

/**
 * Where the person who asked stands: `guardian` while they have an open row in the family and aren't blocked, which an
 * add needs; `mailed` while they could also sign in to it now (guardianRowCounts(), parent sign-ins on), so nobody is
 * emailed a link to a page the gate would refuse them.
 */
async function askerStanding(familyId: AppFamilyId, askedBy: string, tx?: Tx): Promise<{ name: string; email: string; guardian: boolean; mailed: boolean }> {
  const q = tx ?? db;
  const [[p], [open], [counts], settings] = await Promise.all([
    q.select({ name: parent.name, email: parent.email, blocked: parent.blocked }).from(parent).where(eq(parent.id, askedBy)),
    q.select({ id: guardian.id }).from(guardian).where(and(eq(guardian.parentId, askedBy), eq(guardian.familyId, familyId), ne(guardian.status, "disabled"))),
    q.select({ id: guardian.id }).from(guardian).where(and(eq(guardian.parentId, askedBy), eq(guardian.familyId, familyId), guardianRowCounts(await studentsRuleInForce(tx)))),
    getParentSettings(tx),
  ]);
  const isGuardian = open !== undefined && !p!.blocked;
  return { name: p!.name, email: p!.email, guardian: isGuardian, mailed: isGuardian && counts !== undefined && !parentDoorClosed(settings) };
}

/**
 * Who has the address asked for now. `here`: they are an open guardian of this family already; `before`: they were one,
 * and that was ended, so an add gives it back; `welcomed`: they have had their welcome email already.
 */
export type Holder = { id: string; name: string; blocked: boolean; here: boolean; before: boolean; welcomed: boolean; families: { id: AppFamilyId; name: string }[] };

/** Whoever has the address, as staff are shown them; `familyId`, the family they may join, or null while it isn't made. */
export async function holderOf(email: string, familyId: AppFamilyId | null): Promise<Holder | null> {
  const [p] = await db.select({ id: parent.id, name: parent.name, blocked: parent.blocked, welcomedAt: parent.welcomedAt }).from(parent).where(eq(parent.email, email));
  if (!p) return null;
  const rows = await db.select({ id: family.id, name: family.name, status: guardian.status }).from(guardian).innerJoin(family, eq(family.id, guardian.familyId))
    .where(eq(guardian.parentId, p.id)).orderBy(asc(family.name), asc(family.id));
  const own = rows.find((r) => r.id === familyId), open = rows.filter((r) => r.status !== "disabled");
  return { id: p.id, name: p.name, blocked: p.blocked, welcomed: p.welcomedAt !== null, here: own !== undefined && own.status !== "disabled", before: own?.status === "disabled", families: open.filter((r) => r.id !== familyId).map((r) => ({ id: r.id, name: recordNameWords(r.name, "family") })) };
}

/** `held`: a take from the books holds the family's sign-ins, so nobody added can sign in to it yet. */
export type RequestShown = {
  id: string; name: string; email: string; state: GuardianRequestState; askedAt: Date;
  family: { id: AppFamilyId; name: string; active: boolean; held: boolean };
  asker: { name: string; guardian: boolean; mailed: boolean };
  /** Once answered: by whom, when, and the note. */
  answer: { by: string | null; at: Date; note: string | null } | null;
  holder: Holder | null;
  guardians: { id: string; name: string; email: string }[];
  /** When someone never welcomed is sent a link to set up their sign-in: `later`, once parent sign-ins are on. */
  welcomes: "now" | "later" | "off";
};

/**
 * One ask with what staff need to answer it, read by its id from a page's address (null for anything that names none).
 * Audited before any of it is returned (`roster.guardian_request.read`), naming the family.
 */
export async function openRequest(id: string, o: StaffOp): Promise<RequestShown | null> {
  if (!isUuid(id)) return null;
  const [r] = await db.select({ q: guardianRequest, familyName: family.name, familyActive: family.active, heldAt: family.signinHeldAt, staffName: staffUser.name, staffEmail: staffUser.email }).from(guardianRequest)
    .innerJoin(family, eq(family.id, guardianRequest.familyId)).leftJoin(staffUser, eq(staffUser.id, guardianRequest.answeredBy)).where(eq(guardianRequest.id, id));
  if (!r) return null;
  const { q } = r;
  await writeAudit({ actor: o.actor, action: "roster.guardian_request.read", permission: o.permission, targetType: "family", targetId: String(q.familyId), after: { requestId: q.id }, ip: o.ip });
  const [asker, holder, guardians, settings] = await Promise.all([
    askerStanding(q.familyId, q.askedBy), holderOf(q.email, q.familyId),
    db.select({ id: guardian.id, name: parent.name, email: parent.email }).from(guardian).innerJoin(parent, eq(parent.id, guardian.parentId))
      .where(and(eq(guardian.familyId, q.familyId), ne(guardian.status, "disabled"))).orderBy(asc(parent.name), asc(guardian.id)),
    getParentSettings(),
  ]);
  return {
    id: q.id, name: q.name, email: q.email, state: q.state, askedAt: q.createdAt,
    family: { id: q.familyId, name: recordNameWords(r.familyName, "family"), active: r.familyActive, held: r.heldAt !== null },
    asker: { name: asker.name, guardian: asker.guardian, mailed: asker.mailed },
    answer: q.answeredAt ? { by: r.staffName || r.staffEmail, at: q.answeredAt, note: q.note } : null,
    holder, guardians, welcomes: !settings.welcome ? "off" : parentDoorClosed(settings) ? "later" : "now",
  };
}

/** Whether the person who asked was told by email: `none` when they can't sign in to the family, so nobody was. */
export type Told = "sent" | "failed" | "none";
type NotAnswered = { ok: false; reason: "not_there" | "answered" | "being_answered" | "asker_gone" | "holder_changed" | "was_guardian" };
type Held = { familyId: AppFamilyId; askedBy: string; name: string; email: string };

/**
 * Runs an answer holding the ask's row, so an add, a decline and a take-back never cross: whoever comes second is told
 * so, never kept waiting (a waiter would hold a database connection the add itself needs). The parent's own row is
 * never taken here: addGuardian() takes the row of whoever has the address, on a connection of its own.
 */
async function answering<T>(id: string, work: (tx: Tx, r: Held) => Promise<T>): Promise<T | NotAnswered> {
  if (!isUuid(id)) return { ok: false, reason: "not_there" };
  try {
    return await db.transaction(async (tx): Promise<T | NotAnswered> => {
      const [row] = await tx.select().from(guardianRequest).where(eq(guardianRequest.id, id)).for("update", { noWait: true });
      if (!row) return { ok: false, reason: "not_there" };
      if (row.state !== "waiting") return { ok: false, reason: "answered" };
      return work(tx, { familyId: row.familyId, askedBy: row.askedBy, name: row.name, email: row.email });
    });
  } catch (e) {
    if (rowHeld(e)) return { ok: false, reason: "being_answered" };
    throw e;
  }
}

let lastAdd: Promise<unknown> = Promise.resolve();
/**
 * Runs the adds from requests, and from families' registrations (src/lib/registration/staff.ts), one after another in
 * this process. Each holds the ask's row on one database connection
 * and the guardian's "being sent" lock on another while addGuardian() saves on a third: a few different asks added at
 * once could hold every connection of the pool with each waiting for one more, and nothing would ever let go.
 */
export function oneAtATime<T>(work: () => Promise<T>): Promise<T> {
  const run = lastAdd.then(work);
  lastAdd = run.catch(() => undefined);
  return run;
}

/** Tells the person who asked, after the answer is stored: the card's own words. A mail that failed changes nothing. */
async function tell(r: { name: string; askerEmail: string; mailed: boolean; added: boolean }): Promise<Told> {
  if (!r.mailed) return "none";
  const mail = guardianRequestAnsweredMessage(await currentBrand(), r.askerEmail, { name: r.name, added: r.added, link: `${env.APP_URL.replace(/\/+$/, "")}/family` });
  return (await sendMail(mail, { purpose: "guardian_request_answered" })).ok ? "sent" : "failed";
}

export type AddRequestResult =
  /** `how`: a new membership, one that had ended given back, or a guardian of the family already, only marked. */
  | { ok: true; how: "added" | "back" | "already"; name: string; askerName: string; told: Told; familyId: AppFamilyId; quickbooks: string[] }
  | NotAnswered | Exclude<AddGuardianResult, { ok: true }>;

/**
 * Adds the person asked for: addGuardian(), its checks, its audit rows and what it sends unchanged, then the ask marked
 * added with its own audit row. `samePerson`: the id of whoever the page showed as having the address, or null when it
 * showed nobody; anyone else by now is refused as addGuardian() refuses it, and an address the person shown no longer
 * has is refused too (`holder_changed`), since addGuardian() would make someone new of it. `shownBefore`: the page said
 * they were a guardian of this family before; without it, someone whose membership has ended, since the page was read or
 * before, is refused (`was_guardian`), so nobody the club removed is let back in unseen. addGuardian() commits on its
 * own, before the mark: a portal stopped between the two leaves the ask waiting, and the next press finds them a
 * guardian already and only marks it. Any other refusal leaves the ask waiting.
 */
export async function addFromRequest(id: string, samePerson: string | null, shownBefore: boolean, staffUserId: string, o: StaffOp, w: Waits = {}): Promise<AddRequestResult> {
  const r = await oneAtATime(() => answering(id, async (tx, q) => {
    const asker = await askerStanding(q.familyId, q.askedBy, tx);
    if (!asker.guardian) return { ok: false as const, reason: "asker_gone" as const };
    const [p] = await tx.select({ id: parent.id, blocked: parent.blocked }).from(parent).where(eq(parent.email, q.email));
    if (samePerson !== null && p?.id !== samePerson) return { ok: false as const, reason: "holder_changed" as const };
    // Their row in this family, held while it is open, so a removal can't land between this look and the mark.
    const [own] = p ? await tx.select({ status: guardian.status }).from(guardian).where(and(eq(guardian.parentId, p.id), eq(guardian.familyId, q.familyId), ne(guardian.status, "disabled"))).for("share")
      : [];
    if (own && p!.blocked) return { ok: false as const, reason: "blocked" as const };
    if (p && !own && samePerson !== null && !shownBefore) {
      const [closed] = await tx.select({ id: guardian.id }).from(guardian).where(and(eq(guardian.parentId, p.id), eq(guardian.familyId, q.familyId)));
      if (closed) return { ok: false as const, reason: "was_guardian" as const };
    }
    const added = own ? { ok: false as const, reason: "already" as const } : await addGuardian(q.familyId, { name: q.name, email: q.email, samePerson }, o, w);
    if (!added.ok && added.reason !== "already") return added;
    await tx.update(guardianRequest).set({ state: "added", answeredBy: staffUserId, answeredAt: new Date() }).where(eq(guardianRequest.id, id));
    await writeAudit({ actor: o.actor, action: "roster.guardian_request.added", permission: o.permission, targetType: "family", targetId: String(q.familyId),
      after: { requestId: id, name: q.name, email: q.email, ...(added.ok ? { guardianId: added.guardianId } : { alreadyGuardian: true }) }, ip: o.ip }, tx);
    const how = !added.ok ? "already" as const : added.outcome === "reinstated" ? "back" as const : "added" as const;
    return { ok: true as const, how, q, asker, name: added.ok ? added.name : q.name, quickbooks: added.ok ? added.quickbooks : [] };
  }));
  if (!r.ok) return r;
  const told = await tell({ name: r.q.name, askerEmail: r.asker.email, mailed: r.asker.mailed, added: true });
  return { ok: true, how: r.how, name: r.name, askerName: r.asker.name, told, familyId: r.q.familyId, quickbooks: r.quickbooks };
}

export type DeclineResult = { ok: true; name: string; askerName: string; told: Told } | NotAnswered | { ok: false; reason: "invalid_note" };

/** Declines the ask, with staff's own note (optional, never sent to a parent), and tells the person who asked. */
export async function declineRequest(id: string, rawNote: string, staffUserId: string, o: StaffOp): Promise<DeclineResult> {
  const note = rawNote.trim() || null;
  if (note !== null && note.length > DECLINE_NOTE_MAX) return { ok: false, reason: "invalid_note" };
  const r = await answering(id, async (tx, q) => {
    const asker = await askerStanding(q.familyId, q.askedBy, tx);
    await tx.update(guardianRequest).set({ state: "declined", note, answeredBy: staffUserId, answeredAt: new Date() }).where(eq(guardianRequest.id, id));
    await writeAudit({ actor: o.actor, action: "roster.guardian_request.declined", permission: o.permission, targetType: "family", targetId: String(q.familyId),
      after: { requestId: id, name: q.name, email: q.email, ...(note ? { note } : {}) }, ip: o.ip }, tx);
    return { ok: true as const, q, asker };
  });
  if (!r.ok) return r;
  return { ok: true, name: r.q.name, askerName: r.asker.name, told: await tell({ name: r.q.name, askerEmail: r.asker.email, mailed: r.asker.mailed, added: false }) };
}
