import { describe, it, expect, beforeEach, vi } from "vitest";

type Msg = { to: string; subject: string; text: string };
const mail = vi.hoisted(() => ({ outbox: [] as Msg[], tried: [] as string[], reject: new Set<string>(), rejectWords: "", down: false }));
vi.mock("@/lib/mail/senders", async () => {
  const { MailSendError } = await import("@/lib/mail/types");
  return {
    SMTP_PASSWORD_AAD: "mail:smtp-password",
    buildSender: async () => async (m: Msg) => {
      mail.tried.push(m.to);
      if (mail.down) throw new MailSendError("The mail server couldn't be reached. (ECONNREFUSED)", false);
      if (mail.reject.has(m.to) || (mail.rejectWords && m.subject.includes(mail.rejectWords))) throw new MailSendError("The mail server didn't accept the message. (554)", false);
      mail.outbox.push(m);
    },
  };
});

import { asc, eq } from "drizzle-orm";
import { readFileSync } from "node:fs";
import { db } from "@/lib/db/client";
import { absenceMail, calendarMail, clubMessage, duesPaymentMail, messageMail, messageVersion, setting, storeBuyer, storeOrder, storeOrderLine, storeOrderMail, storeReceiptMail } from "@/lib/db/schema";
import { sendAbsenceMail } from "@/lib/calendar/absence-mail";
import { sendCalendarMail } from "@/lib/calendar/mail";
import { sendDuesPaidMail } from "@/lib/dues/paid-mail";
import type { AppStudentId } from "@/lib/families/ids";
import type { MailQueue } from "@/lib/mail/queue";
import { sendMessageMail } from "@/lib/messages/mail";
import { MESSAGES_SETTING } from "@/lib/settings/messages";
import { sendReceipts } from "@/lib/store/receipt-mail";
import { sendOrderSentMail } from "@/lib/store/sent-mail";
import { seedClubEvent } from "../helpers/calendar";
import { seedDuesPayment } from "../helpers/dues";
import { resetDb, seedStaff, seedWorkingMail } from "../helpers/db";
import { FAMILY_A, FAMILY_B, seedSignedInParent, type SeededParent } from "../helpers/parent";
import { seedSeason } from "../helpers/season";
import { seedStoreItem, seedStoreOrder } from "../helpers/store";
import { studentRecord } from "../helpers/volunteer";

/**
 * What the five mail queues share (src/lib/mail/queue.ts, issue #472): an email the mail always rejects goes behind the
 * others and ends failed while other mail goes, and an outage spends no try. No real mail: the sender is replaced above.
 */
let a: SeededParent, b: SeededParent, badStaff: { id: string; email: string }, goodStaff: { id: string; email: string };
let student: AppStudentId, size: string, fee: string;
const bodyOf = (text: string) => ({ type: "doc" as const, content: [{ type: "paragraph" as const, content: [{ type: "text" as const, text }] }] });

type Queue = { table: MailQueue; send: (now: Date) => Promise<{ sent: number; failed: number; retrying: number }>; add: (bad: boolean) => Promise<void>; to: (bad: boolean) => string };
const parentOf = (bad: boolean) => (bad ? a : b);
const parentAddress = (bad: boolean) => parentOf(bad).spec.parent.email;
const QUEUES: Record<string, Queue> = {
  "club messages": {
    table: messageMail, send: sendMessageMail, to: parentAddress,
    add: async (bad) => {
      const [m] = await db.insert(clubMessage).values({ postedBy: goodStaff.id }).returning({ id: clubMessage.id });
      const [v] = await db.insert(messageVersion).values({ messageId: m!.id, n: 1, title: "Schedule", body: bodyOf("Fridays"), searchText: "schedule fridays", emailed: true }).returning({ id: messageVersion.id });
      await db.insert(messageMail).values({ versionId: v!.id, address: parentAddress(bad) });
    },
  },
  "the calendar": {
    table: calendarMail, send: sendCalendarMail, to: parentAddress,
    add: async (bad) => {
      const id = await seedClubEvent({ title: "Rehearsal", createdBy: goodStaff.id, cancelled: { by: goodStaff.id } });
      await db.insert(calendarMail).values({ eventId: id, kind: "cancelled", eventIds: [id], revision: 0, address: parentAddress(bad) });
    },
  },
  "who can't make an event": {
    table: absenceMail, send: sendAbsenceMail, to: (bad) => (bad ? badStaff : goodStaff).email,
    add: async (bad) => {
      const staff = bad ? badStaff : goodStaff;
      const id = await seedClubEvent({ title: "Rehearsal", createdBy: goodStaff.id, asks: staff.id });
      await db.insert(absenceMail).values({ eventId: id, studentId: student, kind: "said", toStaffId: staff.id });
    },
  },
  "store orders sent": {
    table: storeOrderMail, send: sendOrderSentMail, to: parentAddress,
    add: async (bad) => {
      const who = parentOf(bad).identity;
      const id = await seedStoreOrder({ familyId: who.familyId, placedBy: who.parentId, ship: { cents: 800, address: { name: "Pat Example", line1: "1 Example Street", line2: "", city: "Springfield", state: "IL", zip: "62701" } },
        lines: [{ optionId: size, itemName: "Sticker", optionName: "One size", quantity: 1, priceCents: 400, forName: "The family" }] });
      await db.update(storeOrder).set({ sentAt: new Date(), sentBy: goodStaff.id }).where(eq(storeOrder.id, id));
      await db.insert(storeOrderMail).values({ orderId: id, toParentId: who.parentId });
    },
  },
  "dues payments in": {
    table: duesPaymentMail, send: sendDuesPaidMail, to: parentAddress,
    add: async (bad) => {
      const who = parentOf(bad).identity;
      const paymentId = await seedDuesPayment({ familyId: who.familyId, startedBy: who.parentId, lines: [{ requirementId: fee, title: "Membership", cents: 1000 }] });
      await db.insert(duesPaymentMail).values({ paymentId, toParentId: who.parentId });
    },
  },
  "receipts to the public shop's buyers": {
    table: storeReceiptMail, send: sendReceipts, to: (bad) => (bad ? "bad.buyer@example.net" : "good.buyer@example.net"),
    add: async (bad) => {
      const [o] = await db.insert(storeOrder).values({ source: "stripe", state: "paid", totalCents: 400, takenCents: 400, payPlugin: "stripe", paidAt: new Date() }).returning({ id: storeOrder.id });
      await db.insert(storeOrderLine).values({ orderId: o!.id, optionId: size, itemName: "Sticker", optionName: "One size", forName: "", quantity: 1, priceCents: 400 });
      await db.insert(storeBuyer).values({ orderId: o!.id, name: "Someone", email: bad ? "bad.buyer@example.net" : "good.buyer@example.net", pressId: crypto.randomUUID() });
      await db.insert(storeReceiptMail).values({ orderId: o!.id });
    },
  },
};
const rowsOf = (q: Queue) => { const t = q.table as typeof messageMail; return db.select({ status: t.status, tries: t.tries, reason: t.reason }).from(t).orderBy(asc(t.createdAt)); };

beforeEach(async () => {
  await resetDb();
  mail.outbox.length = 0; mail.tried.length = 0; mail.reject.clear(); mail.rejectWords = ""; mail.down = false;
  a = await seedSignedInParent(FAMILY_A);
  b = await seedSignedInParent(FAMILY_B);
  badStaff = await seedStaff({ email: "bad.box@club.example", name: "Bailey Box", admin: true });
  goodStaff = await seedStaff({ email: "good.box@club.example", name: "Gale Box", admin: true });
  student = await studentRecord(FAMILY_A.students[0]!.qboId) as AppStudentId;
  size = (await seedStoreItem({ name: "Sticker", options: [{ name: "One size", priceCents: 400, stock: 50 }] })).optionIds[0]!;
  fee = (await seedSeason({ name: "Fall 2026", steps: [{ name: "Fees", requirements: [{ title: "Membership", kind: "payment", appliesTo: "family", owedCents: 9000 }] }] })).requirementIds["Membership"]!;
  await db.insert(setting).values({ key: MESSAGES_SETTING, value: { emailAllowed: true } });
  await seedWorkingMail();
});

describe.each(Object.entries(QUEUES))("the queue of %s", (_, q) => {
  it("sets aside an email that is always rejected, sends the next, and fails it once other mail has gone after each try", async () => {
    await q.add(true); await q.add(false);
    mail.reject.add(q.to(true));
    const t0 = Date.now(), wake = (minutes: number) => q.send(new Date(t0 + minutes * 60_000));
    expect(await wake(0)).toEqual({ sent: 0, failed: 0, retrying: 1 });
    expect(mail.tried).toEqual([q.to(true)]);
    expect(await rowsOf(q)).toMatchObject([{ status: "queued", tries: 0 }, { status: "queued", tries: 0 }]);
    // The next wake that is due: the other goes first and is sent, which counts the try before it.
    expect(await wake(5)).toEqual({ sent: 1, failed: 0, retrying: 1 });
    expect(mail.tried).toEqual([q.to(true), q.to(false), q.to(true)]);
    expect(await rowsOf(q)).toMatchObject([{ status: "queued", tries: 1 }, { status: "sent", tries: 0 }]);
    // Alone, with no other mail going, it waits: that may be an outage.
    await wake(65); await wake(125); await wake(185);
    expect(mail.tried).toHaveLength(6);
    expect((await rowsOf(q))[0]).toMatchObject({ status: "queued", tries: 1 });
    // Other mail goes after it, twice.
    await q.add(false);
    expect(await wake(186)).toEqual({ sent: 1, failed: 0, retrying: 0 });
    expect((await rowsOf(q))[0]).toMatchObject({ status: "queued", tries: 2 });
    await wake(245);
    await q.add(false);
    expect(await wake(246)).toEqual({ sent: 1, failed: 1, retrying: 0 });
    expect((await rowsOf(q))[0]).toEqual({ status: "failed", tries: 3, reason: "The mail server didn't accept the message. (554)" });
    const tried = mail.tried.length;
    expect(await wake(400)).toEqual({ sent: 0, failed: 0, retrying: 0 });
    expect(mail.tried).toHaveLength(tried);
    expect(mail.outbox.map((m) => m.to)).toEqual([q.to(false), q.to(false), q.to(false)]);
  });

  it("counts no try and fails nothing while the mail is down for all, one ask a wake, then sends them", async () => {
    await q.add(true); await q.add(false);
    mail.down = true;
    const t0 = Date.now(), wake = (minutes: number) => q.send(new Date(t0 + minutes * 60_000));
    for (const [i, minutes] of [0, 5, 65, 125, 185, 245].entries()) {
      expect(await wake(minutes)).toEqual({ sent: 0, failed: 0, retrying: 1 });
      expect(mail.tried).toHaveLength(i + 1);
    }
    expect(await rowsOf(q)).toMatchObject([{ status: "queued", tries: 0 }, { status: "queued", tries: 0 }]);
    mail.down = false;
    expect(await wake(305)).toEqual({ sent: 2, failed: 0, retrying: 0 });
    expect((await rowsOf(q)).map((r) => r.status)).toEqual(["sent", "sent"]);
  });
});

describe("the queues together", () => {
  it("counts a try once another queue's email has gone after it", async () => {
    const messages = QUEUES["club messages"]!, orders = QUEUES["store orders sent"]!;
    await messages.add(true);
    mail.reject.add(messages.to(true));
    const t0 = Date.now();
    await messages.send(new Date(t0));
    await orders.add(false);
    await orders.send(new Date(t0));
    // Before it is due again: nothing is tried, and the try is counted once however many wakes look.
    await messages.send(new Date(t0 + 60_000)); await messages.send(new Date(t0 + 120_000));
    expect(mail.tried).toHaveLength(2);
    expect((await rowsOf(messages))[0]).toMatchObject({ status: "queued", tries: 1 });
  });

  it("puts every address of a message behind when its words are rejected, so the next message goes", async () => {
    const post = async (title: string, addresses: string[]) => {
      const [m] = await db.insert(clubMessage).values({ postedBy: goodStaff.id }).returning({ id: clubMessage.id });
      const [v] = await db.insert(messageVersion).values({ messageId: m!.id, n: 1, title, body: bodyOf("Fridays"), searchText: "fridays", emailed: true }).returning({ id: messageVersion.id });
      for (const address of addresses) await db.insert(messageMail).values({ versionId: v!.id, address });
    };
    const both = [parentAddress(true), parentAddress(false)];
    await post("Rejected words", both); await post("Good words", both);
    mail.rejectWords = "Rejected";
    const t0 = Date.now();
    await sendMessageMail(new Date(t0));
    expect(await sendMessageMail(new Date(t0 + 5 * 60_000))).toMatchObject({ sent: 2, failed: 0 });
    expect(mail.outbox.map((m) => m.subject)).toEqual(["Good words", "Good words"]);
  });

  it("keeps a press and its taking back in order behind the others when the first is rejected", async () => {
    const q = QUEUES["who can't make an event"]!;
    await q.add(true);
    const [said] = await db.select().from(absenceMail);
    await db.insert(absenceMail).values({ eventId: said!.eventId, studentId: student, kind: "undone", toStaffId: badStaff.id });
    await q.add(false);
    mail.reject.add(badStaff.email);
    const t0 = Date.now();
    await q.send(new Date(t0));
    mail.reject.clear();
    expect(await q.send(new Date(t0 + 5 * 60_000))).toEqual({ sent: 3, failed: 0, retrying: 0 });
    expect(mail.outbox.map((m) => [m.to, m.text.includes("after all")])).toEqual([[goodStaff.email, false], [badStaff.email, false], [badStaff.email, true]]);
  });

  it("gives every sender a lock of its own", () => {
    const locks = ["src/lib/messages/mail.ts", "src/lib/calendar/mail.ts", "src/lib/calendar/absence-mail.ts", "src/lib/store/sent-mail.ts", "src/lib/store/receipt-mail.ts", "src/lib/dues/paid-mail.ts", "src/lib/push/queue.ts"]
      .map((f) => /const SEND_LOCK = (\d+);/.exec(readFileSync(f, "utf8"))?.[1]);
    expect(locks.every(Boolean)).toBe(true);
    expect(new Set(locks).size).toBe(locks.length);
  });
});
