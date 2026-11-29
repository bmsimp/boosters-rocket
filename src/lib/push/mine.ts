// A parent's own notifications on this device (docs/agents/push.md): parent code (PARENT_CODE_ELSEWHERE in
// tests/integration/page-guards.test.ts). Every read and write is of the session's own row, by `ctx.sessionId`: the
// device is the session. Nothing here takes an id from the browser; the one thing it takes, the browser's subscription,
// is checked as untrusted (checkSubscription()).
import "server-only";
import { and, eq, inArray, ne } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { parentAuthSession, pushSubscription } from "@/lib/db/schema";
import { writeAudit } from "@/lib/audit/log";
import type { ParentCtx } from "@/lib/guards";
import { parentActor } from "@/lib/parents/sessions";
import { ALL_KINDS, checkKinds, checkSubscription, type PushKinds } from "./rules";

export type MyPush = { on: false } | { on: true; kinds: PushKinds };
type Result = { ok: true; message: string } | { ok: false; errors: string[] };

const NOT_SAVED: Result = { ok: false, errors: ["This device's notifications couldn't be turned on. Try again."] };
const actorOf = (ctx: ParentCtx) => parentActor({ id: ctx.parentId, email: ctx.email });

/** This session's notifications: whether they are on here, and which kinds. */
export async function myPush(ctx: Pick<ParentCtx, "sessionId" | "parentId">): Promise<MyPush> {
  const [row] = await db.select({ messages: pushSubscription.messages, dueDates: pushSubscription.dueDates, shifts: pushSubscription.shifts })
    .from(pushSubscription).where(and(eq(pushSubscription.sessionId, ctx.sessionId), eq(pushSubscription.parentId, ctx.parentId)));
  return row ? { on: true, kinds: row } : { on: false };
}

/**
 * Turns notifications on for this session's device, with the kinds chosen (all of them when none are given). The same
 * browser's push address held by another session (signed in before as someone else, or earlier as this person) is
 * moved here: a device gets only its current sign-in's pushes. Audited with the kinds, never the address or keys.
 */
export async function turnOnMine(ctx: ParentCtx, sub: unknown, kinds: unknown): Promise<Result> {
  const s = checkSubscription(sub);
  const k = kinds === undefined ? ALL_KINDS : checkKinds(kinds);
  if (!s || !k) return NOT_SAVED;
  try {
    await db.transaction(async (tx) => {
      // The same browser's address held by another sign-in: counted in the audit row (as someone else's or as this
      // person's), never named.
      const moved = await tx.delete(pushSubscription).where(and(eq(pushSubscription.endpoint, s.endpoint), ne(pushSubscription.sessionId, ctx.sessionId)))
        .returning({ parentId: pushSubscription.parentId });
      await tx.delete(pushSubscription).where(eq(pushSubscription.sessionId, ctx.sessionId));
      await tx.insert(pushSubscription).values({ sessionId: ctx.sessionId, parentId: ctx.parentId, ...s, ...k });
      const fromOthers = moved.filter((m) => m.parentId !== ctx.parentId).length;
      await writeAudit({ actor: actorOf(ctx), action: "parent.push.on", targetType: "parent", targetId: ctx.parentId,
        after: { ...k, ...(moved.length ? { movedFromAnotherSignin: moved.length - fromOthers, movedFromAnotherPerson: fromOthers } : {}) }, ip: ctx.ip }, tx);
    });
  } catch {
    // The session ended between the page and the press (its row is gone): nothing is kept.
    return NOT_SAVED;
  }
  return { ok: true, message: "Notifications are on for this device." };
}

/** Saves which kinds this device is told about. Refused when notifications aren't on here. */
export async function saveMyKinds(ctx: ParentCtx, kinds: unknown): Promise<Result> {
  const k = checkKinds(kinds);
  if (!k) return { ok: false, errors: ["Those choices couldn't be saved. Try again."] };
  return db.transaction(async (tx) => {
    const rows = await tx.update(pushSubscription).set({ ...k, updatedAt: new Date() })
      .where(and(eq(pushSubscription.sessionId, ctx.sessionId), eq(pushSubscription.parentId, ctx.parentId))).returning({ id: pushSubscription.id });
    if (!rows.length) return { ok: false as const, errors: ["Notifications aren't on for this device. Turn them on first."] };
    await writeAudit({ actor: actorOf(ctx), action: "parent.push.kinds", targetType: "parent", targetId: ctx.parentId, after: k, ip: ctx.ip }, tx);
    return { ok: true as const, message: "Saved. You'll get notices for what you ticked." };
  });
}

/** Turns notifications off for this device: its subscription and anything still waiting for it go. */
export async function turnOffMine(ctx: ParentCtx): Promise<Result> {
  return db.transaction(async (tx) => {
    const rows = await tx.delete(pushSubscription)
      .where(and(eq(pushSubscription.sessionId, ctx.sessionId), eq(pushSubscription.parentId, ctx.parentId))).returning({ id: pushSubscription.id });
    if (rows.length) await writeAudit({ actor: actorOf(ctx), action: "parent.push.off", targetType: "parent", targetId: ctx.parentId, ip: ctx.ip }, tx);
    return { ok: true as const, message: "Notifications are off for this device." };
  });
}

/**
 * In a forget's own transaction (src/lib/parents/signin-settings.ts), before the devices are deleted: the notifications
 * of this person's sessions made on those devices end, with the pushes waiting for them (the owner's decision of
 * 2026-11-29: a forgotten device stops getting notifications, though its session goes on). Returns how many ended; the
 * caller's audit row counts them.
 */
export async function endPushForDevices(tx: Tx, parentId: string, deviceIds: string[]): Promise<number> {
  if (deviceIds.length === 0) return 0;
  const sessions = tx.select({ id: parentAuthSession.id }).from(parentAuthSession).where(inArray(parentAuthSession.deviceId, deviceIds));
  const ended = await tx.delete(pushSubscription)
    .where(and(eq(pushSubscription.parentId, parentId), inArray(pushSubscription.sessionId, sessions))).returning({ id: pushSubscription.id });
  return ended.length;
}
