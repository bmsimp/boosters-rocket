// Staff only: the club's discount codes (docs/superpowers/specs/2026-12-22-store-discount-codes-design.md, section 3):
// every code with how many orders of any family used it, and making, changing and ending one. No parent code may import
// it (STAFF_ONLY_IMPORTS in tests/integration/page-guards.test.ts); a family's side is ./codes.ts. Every write is one
// transaction with its audit row.
import "server-only";
import { and, asc, desc, eq, inArray, isNull, lt, sql } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { storeCode, storeCodeItem, storeItem, storeOrder } from "@/lib/db/schema";
import { writeAudit } from "@/lib/audit/log";
import { isCalendarDate } from "@/lib/seasons/progress";
import { clubToday } from "@/lib/settings/club";
import { MAX_USES, typedOff } from "./code-words";
import { codesOffered, codesStanding, USED_IN } from "./codes";
import type { StoreCodeKind } from "./rules";
import type { Done, StaffOp } from "./staff";
import { holdStoreWhere, sourceOf, storeWhere } from "./where";

/** An item a code can be for. */
export type CodeItem = { id: string; name: string };
/** A code as Discount codes lists it. `items`: its chosen items, null for the whole bag. */
export type StaffCode = {
  id: string; words: string; kind: StoreCodeKind; off: number; items: CodeItem[] | null;
  /** For chosen items, none of which families see in the store now. */
  noneInStore: boolean;
  usesMax: number | null; onceEach: boolean; uses: number;
  /** An order names it, one closed unpaid too: only its end and its limit can change. */
  used: boolean;
  running: boolean;
  /** The last day it works, or the day it ended; null for one that runs until staff end it. */
  endsOn: string | null;
};
/** What the form sends, as typed. `itemIds`: null for the whole bag. */
export type CodeInput = { words: string; kind: StoreCodeKind; off: string; itemIds: string[] | null; endsOn: string; usesMax: string; onceEach: boolean };

const NOT_NOW = "The club's store doesn't take discount codes now. Reload the page.";
const OVER = "That code has ended. Reload the page.";
const refuse = (...errors: string[]): Done => ({ ok: false, errors });

/** Items families see in the club's store now, in their order: those a code can be made for. */
async function itemsNow(tx?: Tx): Promise<CodeItem[]> {
  const source = sourceOf(await storeWhere(tx));
  if (!source) return [];
  return (tx ?? db).select({ id: storeItem.id, name: storeItem.name }).from(storeItem)
    .where(and(eq(storeItem.source, source), eq(storeItem.shown, true), isNull(storeItem.goneAt))).orderBy(asc(storeItem.place), asc(storeItem.name), asc(storeItem.id));
}

/** Every code, running ones first, then the newest first, and the items a new one can be for. Names no family. */
export async function codesForStaff(): Promise<{ codes: StaffCode[]; items: CodeItem[] }> {
  const today = await clubToday();
  const [rows, chosen, uses, items] = await Promise.all([
    db.select().from(storeCode).orderBy(desc(storeCode.createdAt), asc(storeCode.id)),
    db.select({ codeId: storeCodeItem.codeId, id: storeItem.id, name: storeItem.name }).from(storeCodeItem).innerJoin(storeItem, eq(storeItem.id, storeCodeItem.itemId)).orderBy(asc(storeItem.name), asc(storeItem.id)),
    db.select({ codeId: storeOrder.codeId, all: sql<number>`count(*)::int`, counted: sql<number>`count(*) filter (where ${inArray(storeOrder.state, USED_IN)})::int` })
      .from(storeOrder).where(sql`${storeOrder.codeId} is not null`).groupBy(storeOrder.codeId),
    itemsNow(),
  ]);
  const codes = await Promise.all(rows.map(async (c): Promise<StaffCode> => {
    const mine = chosen.filter((r) => r.codeId === c.id).map((r) => ({ id: r.id, name: r.name }));
    const used = uses.find((u) => u.codeId === c.id);
    const endedDay = c.endedAt && (await clubToday(c.endedAt));
    return {
      id: c.id, words: c.words, kind: c.kind, off: (c.kind === "amount" ? c.amountCents : c.percent)!, items: c.chosenItems ? mine : null,
      noneInStore: c.chosenItems && !mine.some((m) => items.some((i) => i.id === m.id)),
      usesMax: c.usesMax, onceEach: c.onceEach, uses: used?.counted ?? 0, used: used !== undefined,
      running: c.endedAt === null && (c.endsOn === null || c.endsOn >= today),
      endsOn: endedDay && (c.endsOn === null || endedDay < c.endsOn) ? endedDay : c.endsOn,
    };
  }));
  return { codes: [...codes.filter((c) => c.running), ...codes.filter((c) => !c.running)], items };
}

type Checked = { words: string; kind: StoreCodeKind; amountCents: number | null; percent: number | null; itemIds: string[] | null; endsOn: string | null; usesMax: number | null; onceEach: boolean };

/** The form's fields, checked, every problem said in a sentence. */
async function checkCode(input: CodeInput): Promise<{ ok: true; code: Checked } | { ok: false; errors: string[] }> {
  const errors: string[] = [];
  const words = input.words.trim();
  if (!/^[A-Za-z0-9-]{3,20}$/.test(words)) errors.push("Enter a code of 3 to 20 letters, numbers and dashes.");
  const off = typedOff(input.kind, input.off);
  if (off === null) errors.push(input.kind === "amount" ? "Enter the amount in dollars and cents, such as 5 or 5.00, up to $1,000." : "Enter the percentage as a whole number from 1 to 100.");
  if (input.itemIds?.length === 0) errors.push("Tick at least one item, or choose The whole bag.");
  const endsOn = input.endsOn.trim() || null;
  if (endsOn !== null && !isCalendarDate(endsOn)) errors.push("Enter the last day as a day on the calendar, or leave it empty.");
  else if (endsOn !== null && endsOn < (await clubToday())) errors.push("The last day can't be before today.");
  const typedMax = input.usesMax.trim();
  const usesMax = typedMax === "" ? null : /^\d{1,6}$/.test(typedMax) ? Number(typedMax) : NaN;
  if (usesMax !== null && !(usesMax >= 1 && usesMax <= MAX_USES)) errors.push("Enter the uses in all as a whole number of 1 or more, or leave it empty.");
  if (errors.length) return { ok: false, errors };
  return { ok: true, code: { words, kind: input.kind, amountCents: input.kind === "amount" ? off : null, percent: input.kind === "percent" ? off : null,
    itemIds: input.itemIds && [...new Set(input.itemIds)], endsOn, usesMax, onceEach: input.onceEach } };
}

/** The code's row's columns. */
const columns = (c: Checked) => ({ words: c.words, capitals: c.words.toUpperCase(), kind: c.kind, amountCents: c.amountCents, percent: c.percent, chosenItems: c.itemIds !== null,
  endsOn: c.endsOn, usesMax: c.usesMax, onceEach: c.onceEach });
/** What the audit log keeps of a code. */
const facts = (c: Checked) => ({ code: c.words, ...(c.kind === "amount" ? { amountCents: c.amountCents } : { percent: c.percent }), items: c.itemIds ?? "all", endsOn: c.endsOn, usesMax: c.usesMax, onceEach: c.onceEach });

/**
 * Before a code is written: one write at a time, so two never take the same word at once, and its items held before the
 * code is, since saving an item waits on sizes a checkout holds while that checkout waits for its code.
 */
async function holdCodes(tx: Tx, itemIds: string[] | null): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('booster.store_codes'))`);
  if (itemIds) await tx.select({ id: storeItem.id }).from(storeItem).where(inArray(storeItem.id, itemIds)).orderBy(asc(storeItem.id)).for("key share");
}

/** Why these items can't be the code's: each must be one families see now, or already the code's. Null when they can. */
async function itemsProblem(tx: Tx, itemIds: string[] | null, had: readonly string[] = []): Promise<Done | null> {
  if (itemIds === null) return null;
  const now = new Set([...(await itemsNow(tx)).map((i) => i.id), ...had]);
  return itemIds.every((id) => now.has(id)) ? null : refuse("One of those items isn't in the store any more. Reload the page.");
}

/** Ends any code of this word that is past its last day, so its word can be used again: audited as ended, on its own day. */
async function endPast(tx: Tx, capitals: string, op: StaffOp): Promise<void> {
  const past = await tx.update(storeCode).set({ endedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(storeCode.capitals, capitals), isNull(storeCode.endedAt), lt(storeCode.endsOn, await clubToday(undefined, tx)))).returning({ id: storeCode.id, words: storeCode.words, endsOn: storeCode.endsOn });
  for (const p of past) {
    await writeAudit({ actor: op.actor, action: "store.code.ended", permission: op.permission, targetType: "store_code", targetId: p.id, after: { code: p.words, why: "past_its_last_day", endsOn: p.endsOn }, ip: op.ip }, tx);
  }
}

const TAKEN = "A code with that word is running already. End it first, or choose another word.";

/** Makes a code, running at once; while the books don't allow discounts, or haven't said, the answer says families can't use it yet. */
export async function makeCode(input: CodeInput, staffUserId: string, op: StaffOp): Promise<Done> {
  const r = await checkCode(input);
  if (!r.ok) return r;
  return db.transaction(async (tx): Promise<Done> => {
    await holdStoreWhere(tx);
    const standing = await codesStanding(await storeWhere(tx), tx);
    if (standing === "none") return refuse(NOT_NOW);
    await holdCodes(tx, r.code.itemIds);
    const problem = await itemsProblem(tx, r.code.itemIds);
    if (problem) return problem;
    await endPast(tx, r.code.words.toUpperCase(), op);
    // The index of codes not ended refuses a word in use.
    const [row] = await tx.insert(storeCode).values({ ...columns(r.code), madeBy: staffUserId }).onConflictDoNothing().returning({ id: storeCode.id });
    if (!row) return refuse(TAKEN);
    if (r.code.itemIds) await tx.insert(storeCodeItem).values(r.code.itemIds.map((itemId) => ({ codeId: row.id, itemId })));
    await writeAudit({ actor: op.actor, action: "store.code.made", permission: op.permission, targetType: "store_code", targetId: row.id, after: facts(r.code), ip: op.ip }, tx);
    return { ok: true, message: standing === "yes" ? `${r.code.words} is ready to use.` : `${r.code.words} is saved. Families can't use it yet.` };
  });
}

/** The code, locked, while it is running; null once it has ended. A checkout with it waits for this, and this for it. */
async function runningCode(tx: Tx, id: string) {
  const [c] = await tx.select().from(storeCode).where(and(eq(storeCode.id, id), isNull(storeCode.endedAt))).for("update");
  return c && (c.endsOn === null || c.endsOn >= (await clubToday(undefined, tx))) ? c : null;
}

/**
 * Changes a running code. Once an order names it only its last day and its limit can change, so one code never means
 * two things; anything else sent for it is refused.
 */
export async function changeCode(id: string, input: CodeInput, op: StaffOp): Promise<Done> {
  const r = await checkCode(input);
  if (!r.ok) return r;
  return db.transaction(async (tx): Promise<Done> => {
    await holdStoreWhere(tx);
    if (!(await codesOffered(await storeWhere(tx), tx))) return refuse(NOT_NOW);
    await holdCodes(tx, r.code.itemIds);
    const had = await runningCode(tx, id);
    if (!had) return refuse(OVER);
    const hadItems = (await tx.select({ id: storeCodeItem.itemId }).from(storeCodeItem).where(eq(storeCodeItem.codeId, id)).orderBy(asc(storeCodeItem.itemId))).map((i) => i.id);
    const before: Checked = { ...had, itemIds: had.chosenItems ? hadItems : null };
    const [orders] = await tx.select({ all: sql<number>`count(*)::int`, counted: sql<number>`count(*) filter (where ${inArray(storeOrder.state, USED_IN)})::int` }).from(storeOrder).where(eq(storeOrder.codeId, id));
    const next = r.code;
    const same = next.words === before.words && next.kind === before.kind && next.amountCents === before.amountCents && next.percent === before.percent && next.onceEach === before.onceEach
      && JSON.stringify(next.itemIds && [...next.itemIds].sort()) === JSON.stringify(before.itemIds && [...before.itemIds].sort());
    if (orders!.all > 0 && !same) return refuse("An order has this code now, so only its last day and its limit can change. Reload the page.");
    if (next.usesMax !== null && next.usesMax < orders!.counted) return refuse(`${orders!.counted} ${orders!.counted === 1 ? "order has" : "orders have"} used it already. Enter ${orders!.counted} or more.`);
    const problem = await itemsProblem(tx, next.itemIds, hadItems);
    if (problem) return problem;
    const capitals = next.words.toUpperCase();
    if (capitals !== had.capitals) {
      await endPast(tx, capitals, op);
      const [taken] = await tx.select({ id: storeCode.id }).from(storeCode).where(and(eq(storeCode.capitals, capitals), isNull(storeCode.endedAt)));
      if (taken) return refuse(TAKEN);
    }
    await tx.update(storeCode).set({ ...columns(next), updatedAt: new Date() }).where(eq(storeCode.id, id));
    if (!same) {
      await tx.delete(storeCodeItem).where(eq(storeCodeItem.codeId, id));
      if (next.itemIds) await tx.insert(storeCodeItem).values(next.itemIds.map((itemId) => ({ codeId: id, itemId })));
    }
    await writeAudit({ actor: op.actor, action: "store.code.changed", permission: op.permission, targetType: "store_code", targetId: id, before: facts(before), after: facts(next), ip: op.ip }, tx);
    return { ok: true, message: `${next.words} is saved.` };
  });
}

/** Ends a running code now. Orders already placed keep their discount. */
export async function endCode(id: string, op: StaffOp): Promise<Done> {
  return db.transaction(async (tx): Promise<Done> => {
    const had = await runningCode(tx, id);
    if (!had) return refuse(OVER);
    await tx.update(storeCode).set({ endedAt: new Date(), updatedAt: new Date() }).where(eq(storeCode.id, id));
    await writeAudit({ actor: op.actor, action: "store.code.ended", permission: op.permission, targetType: "store_code", targetId: id, after: { code: had.words, why: "by_staff" }, ip: op.ip }, tx);
    return { ok: true, message: `${had.words} has ended.` };
  });
}
