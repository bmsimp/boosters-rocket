// Staff only: Bill families (the billing spec, sections 4 to 6). The browser sends which check it was shown and the ids
// ticked, and nothing else: the amount, the due date and what QuickBooks held are the check's own, kept on the server.
// Everything is read again under the roster lock, and the bills, their queued writes and their audit rows are saved in one
// transaction, or nothing is. The write queue sends them (./writes.ts); nobody waits on QuickBooks here, but for the
// second read of a check older than 15 minutes, which holds no lock.
import "server-only";
import { randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { qboBill, qboBillCheck, requirement, writeQueue, type BillFound } from "@/lib/db/schema";
import { writeAudit } from "@/lib/audit/log";
import { clubToday } from "@/lib/settings/club";
import { pluginOn } from "@/plugins";
import { getRosterSource } from "@/plugins/quickbooks/books/source";
import { ROSTER_LOCK, shapeHolds } from "@/plugins/quickbooks/books/shape";
import { writable } from "@/plugins/quickbooks/buyouts/writes";
import { BILL_COPY, billable, CHANGED, readAndKeep, refuse, type BillOp, type Refused } from "./check";
import { CHECK_MINUTES, endedSince, LIVE_BILLS } from "./rules";
import { billedElsewhere, customersOf, everyoneAsked } from "./who";

export const PRESS_COPY = {
  nobody: "Tick at least one to bill.",
  again: "This page was checked again since it was drawn, so nothing was billed. Reload the page and look over who to bill.",
  duePast: "The due date has passed since you checked, so nothing was billed. Check who to bill again with a later day.",
  notTheirs: "Someone ticked can't be billed for this any more, so nothing was billed. Check who to bill again.",
  already: "Someone ticked is billed already, so nothing was billed. Reload the page to see where each one stands.",
  relinked: "Someone ticked is on another customer in QuickBooks since you checked, so nothing was billed. Check who to bill again.",
  elsewhere: "Someone ticked is being billed for another payment with the same product, so nothing was billed. Check who to bill again in a few minutes.",
  ended: "A bill for someone ticked was given up or refused since you checked, so nothing was billed. Check who to bill again in a minute.",
  moved: "QuickBooks has changed since you checked, and someone ticked has an invoice now, so nothing was billed. Look over who to bill, and try again.",
} as const;
const onTheirWay = (n: number) => (n === 1 ? "1 invoice is on its way to QuickBooks." : `${n} invoices are on their way to QuickBooks.`);

/** Whether someone may be billed on what a check found: nothing for them, or an invoice on their family that staff looked at and ticked anyway. */
export const mayBill = (f: BillFound | undefined): boolean => f !== undefined && f.as !== "invoiced";

const invoicesIn = (f: BillFound | undefined): number => (f === undefined || f.as === "none" ? 0 : f.invoices);

/** Bills the ticked families or students, from one check of the person's own. */
export async function billThem(requirementId: string, checkId: string, ids: readonly string[], o: BillOp, now: Date = new Date()): Promise<{ ok: true; message: string } | Refused> {
  if (ids.length === 0) return refuse(PRESS_COPY.nobody);
  const wanted = [...new Set(ids)];
  let [check] = await db.select().from(qboBillCheck).where(and(eq(qboBillCheck.staffUserId, o.staffUserId), eq(qboBillCheck.requirementId, requirementId)));
  if (!check || check.id !== checkId) return refuse(PRESS_COPY.again);
  if (!wanted.every((id) => mayBill(check!.found[id]))) return refuse(PRESS_COPY.notTheirs);
  if (now.getTime() - check.readAt.getTime() > CHECK_MINUTES * 60_000) {
    // Older than its 15 minutes: QuickBooks is read again before anything is saved, and must say the same of everyone ticked.
    const [r] = await db.select().from(requirement).where(eq(requirement.id, requirementId));
    if (!r || r.itemQboId !== check.itemQboId || r.countInvoicesFrom !== check.countFrom || r.dueOn !== check.paymentDueOn) return refuse(CHANGED);
    const again = await readAndKeep(r, { realmId: check.realmId, itemQboId: check.itemQboId, amountCents: check.amountCents, dueOn: check.dueOn, countFrom: check.countFrom }, o);
    if (!again.ok) return again;
    const before = check.found;
    if (!wanted.every((id) => again.check.found[id]?.as === before[id]!.as && invoicesIn(again.check.found[id]) === invoicesIn(before[id]))) return refuse(PRESS_COPY.moved);
    check = again.check;
  }
  const c = check;
  return db.transaction(async (tx) => {
    await tx.execute(sql`set local lock_timeout = '10s'`);
    await tx.execute(sql`select pg_advisory_xact_lock_shared(${ROSTER_LOCK})`);
    if (!(await pluginOn("quickbooks", tx)) || !(await shapeHolds(tx)) || (await getRosterSource(tx)) !== c.realmId || !(await writable(tx, c.realmId))) return refuse(BILL_COPY.notConnected);
    // One press at a time for a product, whichever payment it is for: an invoice for one counts for the other.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`qbo_bill:${c.realmId}:${c.itemQboId}`}, 0))`);
    // Held alone: two presses for one payment go one after the other, and its product can't change between them.
    const [r] = await tx.select().from(requirement).where(eq(requirement.id, requirementId)).for("update");
    if (!r || r.itemQboId !== c.itemQboId || r.countInvoicesFrom !== c.countFrom || r.dueOn !== c.paymentDueOn) return refuse(CHANGED);
    const [still] = await tx.select({ id: qboBillCheck.id }).from(qboBillCheck).where(eq(qboBillCheck.id, c.id)).for("update");
    if (!still) return refuse(PRESS_COPY.again);
    const product = await billable(r, c.realmId, tx);
    if (!product.ok) return product;
    const today = await clubToday(now, tx);
    if (c.dueOn < today) return refuse(PRESS_COPY.duePast);
    const asked = new Map((await everyoneAsked(r, tx)).map((a) => [a.id, a]));
    const them = wanted.map((id) => asked.get(id));
    if (!them.every((a) => a !== undefined && a.cant === null && a.customerQboId !== null && !a.waived && !a.paidElsewhere?.met && a.payingOnline === null)) return refuse(PRESS_COPY.notTheirs);
    // What was read was of the customers they were on then.
    if (!them.every((a) => c.found[a!.id]?.read.join() === customersOf(a!).join())) return refuse(PRESS_COPY.relinked);
    const elsewhere = await billedElsewhere({ requirementId: r.id, itemQboId: c.itemQboId, realmId: c.realmId, since: c.readAt }, tx);
    const others = them.flatMap((a) => customersOf(a!).flatMap((id) => elsewhere.get(id) ?? []));
    if (others.length) return refuse(others.some((x) => !x.ended) ? PRESS_COPY.elsewhere : PRESS_COPY.ended);
    const bills = await tx.select().from(qboBill).where(and(eq(qboBill.requirementId, r.id), inArray(qboBill.state, [...LIVE_BILLS, "refused"])));
    const those = (which: (b: (typeof bills)[number]) => boolean) => new Set(bills.filter(which).map((b) => String(b.studentId ?? b.familyId)));
    const billed = those((b) => b.state !== "refused"), ended = those((b) => endedSince(b, c.readAt));
    if (wanted.some((id) => billed.has(id))) return refuse(PRESS_COPY.already);
    // Its invoice may be there after all, which only a check begun since can say.
    if (wanted.some((id) => ended.has(id))) return refuse(PRESS_COPY.ended);
    const at = new Date();
    const rows = them.map((a) => ({ bill: { id: randomUUID(), requirementId: r.id, familyId: a!.familyId, studentId: a!.studentId, customerQboId: a!.customerQboId!, itemQboId: c.itemQboId, realmId: c.realmId,
      amountCents: c.amountCents, dueOn: c.dueOn, state: "being_made" as const, askedBy: o.staffUserId, createdAt: at, updatedAt: at }, queueId: randomUUID(), onFamily: c.found[a!.id]!.as === "on_family", email: a!.email }));
    // `qbo_bill_family_live_uq` and `qbo_bill_student_live_uq` hold whatever got here: one that conflicts fails the whole press.
    await tx.insert(qboBill).values(rows.map((x) => x.bill));
    await tx.insert(writeQueue).values(rows.map(({ bill: b, queueId, email, onFamily }) => ({ id: queueId, realmId: b.realmId, targetQboId: null, familyId: b.familyId, studentId: null, sent: false, tries: 0, nextTryAt: at,
      askedBy: o.staffUserId, askedByLabel: o.actor.label,
      request: { op: "bill_create" as const, billId: b.id, customerQboId: b.customerQboId, itemQboId: b.itemQboId, amountCents: b.amountCents, dueOn: b.dueOn, billedOn: today, ...(email === null ? {} : { billEmail: email }), ...(onFamily ? { onFamily: true as const } : {}) } })));
    for (const { bill: b, queueId, email } of rows) {
      await writeAudit({ actor: o.actor, action: "bill.asked", permission: o.permission, ip: o.ip, targetType: "qbo_bill", targetId: b.id,
        after: { state: "being_made", requirementId: r.id, title: r.title, familyId: b.familyId, ...(b.studentId ? { studentId: b.studentId } : {}), customerQboId: b.customerQboId, itemQboId: b.itemQboId,
          amountCents: b.amountCents, dueOn: b.dueOn, payLinkAsked: email !== null, queueId } }, tx);
    }
    return { ok: true as const, message: onTheirWay(rows.length) };
  }).catch((e: unknown): Refused => {
    if (codeOf(e) === "23505") return refuse(PRESS_COPY.already);
    if (codeOf(e) === "55P03") return refuse("The roster is being read from QuickBooks just now, so nothing was billed. Try again in a moment.");
    throw e;
  });
}
const codeOf = (e: unknown): unknown => (typeof e === "object" && e !== null ? (e as { code?: unknown }).code ?? codeOf((e as { cause?: unknown }).cause) : undefined);
