// Privacy: a parent's asks for another guardian of their family (docs/superpowers/specs/2026-12-21-guardian-requests-design.md),
// the parent's side. Parent code (PARENT_CODE_ELSEWHERE in tests/integration/page-guards.test.ts): it imports nothing
// staff-only, reads and changes only the session's own person's asks in the session's own family, and never looks the
// typed address up, so its answer can't tell a parent whether anyone has it, whose it is, or who the family's other
// guardians are. An ask gives nobody anything: staff add or decline (./guardian-request-answers.ts, staff only).
import "server-only";
import { and, count, desc, eq, gt, inArray, or } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { guardian, guardianRequest, parent, parentAuthSession, type GuardianRequestState } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import type { AppFamilyId } from "@/lib/families/ids";
import { isUuid } from "@/lib/seasons/ids";
import { guardianEmail, personName } from "./guardian-input";
import { giveBackRateLimit, takeRateLimitPlace } from "./rate-limit";
import { guardianRowCounts, studentsRuleInForce } from "./sessions";

/** How many asks of one person in one family may wait at once. */
export const WAITING_MAX = 2;
/** How long an answered ask stays on the parent's card. */
export const ANSWER_SHOWN_DAYS = 30;

/** Whose asks: the session's family and person, never anything a page sends. */
export type Asker = { familyId: AppFamilyId; parentId: string };
type Op = Asker & { sessionId: string; actor: Actor; ip: string | null };

/** One of the parent's own asks, as their card shows it: the name they typed, never the staff note or who answered. */
export type MyGuardianRequest = { id: string; name: string; state: Exclude<GuardianRequestState, "taken_back">; askedAt: Date };

/** The person's own asks in this family: every waiting one, and those answered in the last 30 days, the newest first. */
export async function myGuardianRequests(who: Asker, now = new Date()): Promise<MyGuardianRequest[]> {
  const rows = await db.select({ id: guardianRequest.id, name: guardianRequest.name, state: guardianRequest.state, askedAt: guardianRequest.createdAt }).from(guardianRequest)
    .where(and(eq(guardianRequest.familyId, who.familyId), eq(guardianRequest.askedBy, who.parentId),
      or(eq(guardianRequest.state, "waiting"),
        and(inArray(guardianRequest.state, ["added", "declined"]), gt(guardianRequest.answeredAt, new Date(now.getTime() - ANSWER_SHOWN_DAYS * 86_400_000))))))
    .orderBy(desc(guardianRequest.createdAt), desc(guardianRequest.id));
  return rows as MyGuardianRequest[];
}

export type AskResult = { ok: true } | { ok: false; reason: "invalid_name" | "invalid_email" | "own_email" | "already_asked" | "two_waiting" | "five_today" | "gone" };

/**
 * The person's row, held (so two presses are taken in turn, and one never lands after a block or a reset), with the
 * session and the guardian row in the family found again: null when any no longer stands. Answers their address now.
 */
async function holdAsker(tx: Tx, o: Op): Promise<{ email: string } | null> {
  const [p] = await tx.select({ email: parent.email, blocked: parent.blocked }).from(parent).where(eq(parent.id, o.parentId)).for("update");
  if (!p || p.blocked) return null;
  const [session] = await tx.select({ id: parentAuthSession.id }).from(parentAuthSession)
    .where(and(eq(parentAuthSession.id, o.sessionId), gt(parentAuthSession.expiresAt, new Date())));
  if (!session) return null;
  const [g] = await tx.select({ id: guardian.id }).from(guardian)
    .where(and(eq(guardian.parentId, o.parentId), eq(guardian.familyId, o.familyId), guardianRowCounts(await studentsRuleInForce(tx)))).limit(1);
  return g ? { email: p.email } : null;
}

/**
 * Stores an ask, with its audit row. Each refusal counts only what this person did (their own address, their own
 * waiting asks, their own five a day), so none says anything of the address or of the family's other guardians. The
 * day's count is per person: a place is taken first, so presses at once can't slip past, and given back when nothing
 * was stored.
 */
export async function askForGuardian(o: Op, input: { name: string; email: string }): Promise<AskResult> {
  const name = personName(input.name);
  if (name === null) return { ok: false, reason: "invalid_name" };
  const email = guardianEmail(input.email);
  if (email === null) return { ok: false, reason: "invalid_email" };
  const place = await takeRateLimitPlace("guardian_ask_parent", o.parentId);
  if (place.take !== "taken") {
    if (place.take === "first_refusal") {
      await writeAudit({ actor: o.actor, action: "parent.guardian.ask_refused", targetType: "family", targetId: String(o.familyId), after: { code: "rate_limited" }, ip: o.ip });
    }
    return { ok: false, reason: "five_today" };
  }
  let stored = false;
  try {
    const r = await db.transaction(async (tx): Promise<AskResult> => {
      const me = await holdAsker(tx, o);
      if (!me) return { ok: false, reason: "gone" };
      if (me.email === email) return { ok: false, reason: "own_email" };
      const mine = and(eq(guardianRequest.familyId, o.familyId), eq(guardianRequest.askedBy, o.parentId), eq(guardianRequest.state, "waiting"));
      const [same] = await tx.select({ id: guardianRequest.id }).from(guardianRequest).where(and(mine, eq(guardianRequest.email, email)));
      if (same) return { ok: false, reason: "already_asked" };
      const [{ n }] = (await tx.select({ n: count() }).from(guardianRequest).where(mine)) as [{ n: number }];
      if (Number(n) >= WAITING_MAX) return { ok: false, reason: "two_waiting" };
      const [row] = await tx.insert(guardianRequest).values({ familyId: o.familyId, askedBy: o.parentId, name, email }).returning({ id: guardianRequest.id });
      await writeAudit({ actor: o.actor, action: "parent.guardian.asked", targetType: "family", targetId: String(o.familyId),
        after: { requestId: row!.id, parentId: o.parentId, name, email }, ip: o.ip }, tx);
      return { ok: true };
    });
    stored = r.ok;
    return r;
  } finally {
    if (!stored) await giveBackRateLimit(place.placeId);
  }
}

/** A row someone else holds at this moment (`FOR UPDATE NOWAIT`). */
export function rowHeld(e: unknown): boolean {
  const code = (v: unknown) => (typeof v === "object" && v !== null ? (v as { code?: unknown }).code : undefined);
  return (code(e) ?? code((e as { cause?: unknown } | null)?.cause)) === "55P03";
}

export type TakeBackResult = { ok: true } | { ok: false; reason: "not_there" | "answered" | "being_answered" };

/**
 * Takes one of the person's own waiting asks back. `id` is from the page: it is found among this person's asks in this
 * family, or answered as if it weren't there. The row is tried for, never waited for: staff hold it through the whole
 * of an answer (./guardian-request-answers.ts).
 */
export async function takeBackRequest(o: Op, id: string): Promise<TakeBackResult> {
  if (!isUuid(id)) return { ok: false, reason: "not_there" };
  try {
    return await db.transaction(async (tx): Promise<TakeBackResult> => {
      const [row] = await tx.select({ state: guardianRequest.state, name: guardianRequest.name }).from(guardianRequest)
        .where(and(eq(guardianRequest.id, id), eq(guardianRequest.familyId, o.familyId), eq(guardianRequest.askedBy, o.parentId))).for("update", { noWait: true });
      if (!row || row.state === "taken_back") return { ok: false, reason: "not_there" };
      if (row.state !== "waiting") return { ok: false, reason: "answered" };
      await tx.update(guardianRequest).set({ state: "taken_back", answeredAt: new Date() }).where(eq(guardianRequest.id, id));
      await writeAudit({ actor: o.actor, action: "parent.guardian.taken_back", targetType: "family", targetId: String(o.familyId),
        after: { requestId: id, parentId: o.parentId, name: row.name }, ip: o.ip }, tx);
      return { ok: true };
    });
  } catch (e) {
    if (rowHeld(e)) return { ok: false, reason: "being_answered" };
    throw e;
  }
}
