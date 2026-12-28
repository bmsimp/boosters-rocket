import { describe, it, expect, beforeEach, vi } from "vitest";

type Msg = { to: string; subject: string; text: string; html: string };
const mail = vi.hoisted(() => ({ outbox: [] as Msg[] }));
vi.mock("@/lib/mail/senders", () => ({ SMTP_PASSWORD_AAD: "mail:smtp-password", buildSender: async () => async (m: Msg) => { mail.outbox.push(m); } }));
const pushes = vi.hoisted(() => ({ sent: [] as { endpoint: string; payload: string }[] }));
vi.mock("@/lib/push/sender", () => ({ deliverPush: async (sub: { endpoint: string }, payload: string) => { pushes.sent.push({ endpoint: sub.endpoint, payload }); return { ok: true }; } }));

import { asParent, asStaff, pageOutcome, renderPage, type Page } from "../helpers/signed-in";
import { and, asc, eq } from "drizzle-orm";
import { env } from "@/env";
import { db } from "@/lib/db/client";
import { auditLog, clubMessage, family, guardian, messageFile, messageMail, messageRead, messageVersion, parent, pushSend, role, roleAssignment, roleRule, setting } from "@/lib/db/schema";
import type { ParentIdentity } from "@/lib/auth/resolve";
import type { AppFamilyId } from "@/lib/families/ids";
import { deleteMessageAction, editMessageAction, postMessageAction, removeHeldFileAction } from "@/app/staff/(app)/messages/actions";
import EditMessagePage from "@/app/staff/(app)/messages/[id]/edit/page";
import NewMessagePage from "@/app/staff/(app)/messages/new/page";
import StaffMessagePage from "@/app/staff/(app)/messages/[id]/page";
import StaffMessagesPage from "@/app/staff/(app)/messages/page";
import StaffFamilyPage from "@/app/staff/(app)/roster/[id]/page";
import SettingsPage from "@/app/staff/(app)/settings/page";
import { GET as staffFileRoute } from "@/app/staff/(app)/messages/files/[id]/route";
import { POST as uploadRoute } from "@/app/staff/(app)/messages/files/route";
import ParentHome from "@/app/(parent)/page";
import MessagesPage from "@/app/(parent)/messages/page";
import MessagePage from "@/app/(parent)/messages/[id]/page";
import StaffProfilePage from "@/app/(parent)/messages/from/[staffId]/page";
import { GET as fileRoute } from "@/app/(parent)/messages/files/[id]/route";
import { sendMessageMail } from "@/lib/messages/mail";
import { deleteMessage } from "@/lib/messages/staff";
import { turnOnMine } from "@/lib/push/mine";
import { sendPushes } from "@/lib/push/queue";
import { MESSAGES_SETTING } from "@/lib/settings/messages";
import { accountingOff, resetDb, seedGuardian, seedStaff, seedWorkingMail } from "../helpers/db";
import { seedMessage, seedMessageFile } from "../helpers/messages";
import { PDF } from "../helpers/message-files";
import { FAMILY_A, FAMILY_B, seedParentIn, seedSignedInParent, type SeededParent } from "../helpers/parent";
import { studentRecord } from "../helpers/volunteer";

/**
 * A message to one family (docs/superpowers/specs/2026-12-21-messages-next-design.md, section 3, issue #277): who may
 * see one on every way to it, parents and staff; who is emailed and pushed, then and just before each goes; and what
 * staff post, change and delete. tests/integration/parent-isolation.test.ts holds each family's against the other's.
 */
vi.setConfig({ testTimeout: 60_000 });
type Staff = { id: string; name: string; email: string };
const POST = "Messages.Post.ReadWrite", ONE_FAMILY = "Messages.Family.ReadWrite";
const UNKNOWN = "00000000-0000-4000-8000-000000000000";
const NOT_FROM_PAGE = { ok: false, errors: ["That didn't go through. Reload the page and try again."] };
const body = (text: string) => ({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] });
const draft = (title: string, email = false) => ({ title, body: body("The deposit came back."), files: [] as string[], email });
const params = (id: string) => ({ params: Promise.resolve({ id }) });
const askFile = (id: string) => fileRoute(new Request(`http://localhost/messages/files/${id}`), params(id));
const askStaffFile = (id: string) => staffFileRoute(new Request(`http://localhost/staff/messages/files/${id}`), params(id));
const answerOf = async (r: Response) => [r.status, await r.text(), Object.fromEntries(r.headers)];
const upload = (messageId: string) => uploadRoute(new Request(`http://localhost/staff/messages/files?${new URLSearchParams({ name: "a.pdf", message: messageId })}`, {
  method: "POST", body: PDF as Uint8Array<ArrayBuffer>, duplex: "half",
  headers: { "content-type": "application/octet-stream", origin: new URL(env.APP_URL).origin, "content-length": String(PDF.byteLength) } } as RequestInit));
const endpoint = (tag: string) => `https://fcm.googleapis.com/fcm/send/${tag}`;
const device = async (identity: ParentIdentity, tag: string) => {
  const keys = { p256dh: Buffer.alloc(65, 4).toString("base64url"), auth: Buffer.alloc(16, 9).toString("base64url") };
  expect(await turnOnMine({ ...identity, ip: null }, { endpoint: endpoint(tag), keys }, undefined)).toMatchObject({ ok: true });
};
/** The Settings Overview's words, its tags taken out. */
const overview = async () => (await renderPage(SettingsPage)).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
const audits = (action: string) => db.select().from(auditLog).where(eq(auditLog.action, action)).orderBy(asc(auditLog.id));

async function staffWith(email: string, name: string, ...patterns: string[]): Promise<Staff> {
  const s = await seedStaff({ email, name });
  const [r] = await db.insert(role).values({ key: `r-${email}`, name: `Role ${email}` }).returning();
  await db.insert(roleRule).values(patterns.map((pattern) => ({ roleId: r!.id, kind: "include" as const, pattern })));
  await db.insert(roleAssignment).values({ roleId: r!.id, staffUserId: s.id });
  return s;
}
/** Posts to one family from its form, as `who`, and answers the message's id. */
async function posted(who: Staff, familyId: AppFamilyId, o: { title?: string; email?: boolean } = {}): Promise<string> {
  asStaff(who);
  const r = await postMessageAction({ ...draft(o.title ?? "Trip deposit", o.email), audience: "family", groupIds: [], familyId: String(familyId) });
  if (!r.ok) throw new Error(r.errors.join(" "));
  return r.id;
}

/** `dana` may message one family, `casey` may only post. `both` is a guardian of both families, with A showing. */
let admin: Staff, dana: Staff, casey: Staff, a: SeededParent, b: SeededParent, both: ParentIdentity, famA: AppFamilyId, famB: AppFamilyId;
beforeEach(async () => {
  await resetDb();
  mail.outbox.length = 0; pushes.sent.length = 0;
  admin = await seedStaff({ email: "admin@club.org", name: "Ada Admin", admin: true });
  dana = await staffWith("dana@club.org", "Dana Reyes", POST, ONE_FAMILY, "Roster.Read", "Settings.Club.Read");
  casey = await staffWith("casey@club.org", "Casey Coach", POST, "Roster.Read", "Settings.Club.Read");
  a = await seedSignedInParent(FAMILY_A);
  b = await seedSignedInParent(FAMILY_B);
  both = (await seedParentIn({ familyQboId: FAMILY_A.family.qboId, name: "Bo Both", email: "bo.both@families.example" })).identity;
  await seedGuardian({ parentId: both.parentId, familyQboId: FAMILY_B.family.qboId, status: "active" });
  famA = a.identity.familyId; famB = b.identity.familyId;
  await db.update(family).set({ name: "Rivera" }).where(eq(family.id, famA));
  await db.update(family).set({ name: "Okafor Family" }).where(eq(family.id, famB));
  await db.insert(setting).values({ key: MESSAGES_SETTING, value: { emailAllowed: true } });
  await seedWorkingMail();
});

describe("a parent and a message to one family", () => {
  it("is Not found for another family, lists and counts nowhere, and makes no read row; its own family reads it", async () => {
    const id = await seedMessage({ postedBy: dana.id, titles: ["Trip deposit"], family: famB });
    const file = await seedMessageFile(id, "Receipt.pdf");
    asParent(a.identity);
    expect(await pageOutcome(MessagePage, { params: { id } })).toEqual({ notFound: true });
    expect(await pageOutcome(StaffProfilePage, { params: { staffId: dana.id } })).toEqual({ notFound: true });
    expect(await answerOf(await askFile(file))).toEqual(await answerOf(await askFile(UNKNOWN)));
    expect(await renderPage(MessagesPage)).toContain("No messages yet");
    expect(await renderPage(ParentHome)).not.toContain("home-messages");
    expect(await db.select().from(messageRead)).toEqual([]);
    asParent(b.identity);
    expect(await renderPage(MessagePage, { params: { id } })).toContain("For the Okafor Family · ");
    expect((await askFile(file)).status).toBe(200);
    expect((await db.select().from(messageRead)).map((r) => r.parentId)).toEqual([b.identity.parentId]);
  });

  it("opens for a guardian of both families while the other is showing, naming its family, until their row there closes", async () => {
    const id = await seedMessage({ postedBy: dana.id, titles: ["Trip deposit"], family: famB });
    expect(both.familyId).toBe(famA);
    asParent(both);
    expect(await renderPage(MessagePage, { params: { id } })).toContain("For the Okafor Family · ");
    expect(await renderPage(MessagesPage)).toContain("Trip deposit");
    await db.update(guardian).set({ status: "disabled", disabledReason: "removed" }).where(and(eq(guardian.familyId, famB), eq(guardian.parentId, both.parentId)));
    expect(await pageOutcome(MessagePage, { params: { id } })).toEqual({ notFound: true });
  });

  it("is read by a guardian added after it was posted, and says For your family when the family has no name", async () => {
    const id = await seedMessage({ postedBy: dana.id, titles: ["Trip deposit"], family: famA });
    const later = (await seedParentIn({ familyQboId: FAMILY_A.family.qboId, name: "Lee Later", email: "lee@families.example" })).identity;
    await db.update(family).set({ name: null }).where(eq(family.id, famA));
    asParent(later);
    expect(await renderPage(MessagePage, { params: { id } })).toContain("For your family · ");
  });
});

describe("the email and the push of a message to one family", () => {
  beforeEach(async () => { await device(a.identity, "a"); await device(b.identity, "b"); await device(both, "both"); });
  const reached = async () => { await sendMessageMail(); await sendPushes(); return { mail: mail.outbox.map((m) => m.to).sort(), push: pushes.sent.map((p) => p.endpoint).sort() }; };
  const inA = { mail: [FAMILY_A.parent.email, "bo.both@families.example"].sort(), push: [endpoint("a"), endpoint("both")].sort() };

  it("go to that family's guardians alone, saying who it is for in the email and nothing new in the push, and an emailed edit's too", async () => {
    const id = await posted(dana, famA, { email: true });
    expect((await db.select().from(messageMail)).map((m) => m.address).sort()).toEqual(inA.mail);
    expect(await db.select().from(pushSend)).toHaveLength(2);
    expect(await reached()).toEqual(inA);
    for (const m of mail.outbox) expect(m.text).toContain("Dana Reyes posted a message for your family.");
    for (const p of pushes.sent) expect(p.payload).not.toMatch(/Rivera|family|Trip/i);
    mail.outbox.length = 0; pushes.sent.length = 0;
    asStaff(dana);
    expect(await editMessageAction(id, draft("Trip deposit, corrected", true))).toEqual({ ok: true,
      message: "Saved. This family now sees this version, marked new again, and it is being emailed to 2 addresses as an update." });
    expect(await reached()).toEqual(inA);
    for (const m of mail.outbox) expect(m.text).toContain("Dana Reyes updated a message for your family.");
  });

  it("don't go to a guardian whose row closed between the queue and the send", async () => {
    await posted(dana, famA, { email: true });
    await db.update(guardian).set({ status: "disabled", disabledReason: "removed" }).where(and(eq(guardian.familyId, famA), eq(guardian.parentId, both.parentId)));
    expect(await reached()).toEqual({ mail: [FAMILY_A.parent.email], push: [endpoint("a")] });
    expect(await db.select().from(messageMail).where(eq(messageMail.status, "queued"))).toEqual([]);
  });

  it("go to nobody once the family is made inactive before the send", async () => {
    await posted(dana, famA, { email: true });
    await db.update(family).set({ active: false }).where(eq(family.id, famA));
    expect(await reached()).toEqual({ mail: [], push: [] });
  });
});

describe("staff without the permission", () => {
  it("get for one family's message what an unknown id gets, on every page, file route and action, its poster included", async () => {
    // Casey's own message to one family, from when they might: posted, with a file, a second version and a file held for an edit.
    const id = await seedMessage({ postedBy: casey.id, titles: ["Trip deposit", "Trip deposit, corrected"], family: famA });
    const file = await seedMessageFile(id, "Receipt.pdf", 2);
    const [held] = await db.insert(messageFile).values({ messageId: id, heldBy: casey.id, name: "Draft.pdf", type: "pdf", size: PDF.byteLength, bytes: Buffer.from(PDF) }).returning({ id: messageFile.id });
    const before = { m: await db.select().from(clubMessage), v: await db.select().from(messageVersion), f: await db.select().from(messageFile) };
    asStaff(casey);
    const pages: [string, Page, Record<string, string>?][] = [["page", StaffMessagePage], ["earlier version", StaffMessagePage, { version: "1" }], ["edit", EditMessagePage]];
    for (const [name, page, searchParams] of pages) {
      const ask = (which: string) => pageOutcome(page, { params: { id: which }, ...(searchParams ? { searchParams } : {}) });
      expect(await ask(UNKNOWN), name).toEqual({ notFound: true });
      expect(await ask(id), name).toEqual({ notFound: true });
    }
    for (const f of [file, held!.id]) expect(await answerOf(await askStaffFile(f))).toEqual(await answerOf(await askStaffFile(UNKNOWN)));
    expect(await answerOf(await upload(id))).toEqual(await answerOf(await upload(UNKNOWN)));
    expect(await editMessageAction(id, draft("Mine"))).toEqual(await editMessageAction(UNKNOWN, draft("Mine")));
    expect(await removeHeldFileAction(held!.id)).toEqual(await removeHeldFileAction(UNKNOWN));
    await expect(deleteMessageAction(id)).rejects.toThrow();
    // Only an Admin may delete today; the write itself holds the same rule, whoever is let delete later.
    const who = { staffUserId: casey.id, actor: { door: "staff" as const, id: casey.id, label: casey.email }, ip: null, oneFamily: false };
    expect(await deleteMessage({ ...who, messageId: id })).toEqual(await deleteMessage({ ...who, messageId: UNKNOWN }));
    expect({ m: await db.select().from(clubMessage), v: await db.select().from(messageVersion), f: await db.select().from(messageFile) }).toEqual(before);
    // Nothing in the audit log says there was such a message.
    expect(JSON.stringify(await db.select().from(auditLog))).not.toContain(id);
    // No list, no count, and no word of the page it can't use.
    const list = await renderPage(StaffMessagesPage);
    expect(list).toContain("No messages yet");
    expect(list).not.toMatch(/Trip deposit|Rivera|To message one family/);
    expect(await overview()).toMatch(/Posted 0 messages/);
    // Someone who may sees it, and counts it.
    asStaff(dana);
    expect(await renderPage(StaffMessagesPage)).toContain("Trip deposit, corrected");
    expect(await overview()).toMatch(/Posted 1 message/);
    expect((await askStaffFile(file)).status).toBe(200);
  });

  it("get no button on a family's page, no form for a family, and no way to post to one, which is audited as refused", async () => {
    asStaff(casey);
    expect(await renderPage(StaffFamilyPage, { params: { id: String(famA) } })).not.toContain("Message this family");
    expect(await pageOutcome(NewMessagePage, { searchParams: { family: String(famA) } })).toEqual({ notFound: true });
    expect(await postMessageAction({ ...draft("Hello"), audience: "family", groupIds: [], familyId: String(famA) })).toEqual(NOT_FROM_PAGE);
    expect(await db.select().from(clubMessage)).toEqual([]);
    expect((await audits("access.refused")).at(-1)).toMatchObject({ actorId: casey.id, permission: ONE_FAMILY });
  });

  it("are those whose role has a pattern that would cover it, and those with it but no permission to post", async () => {
    const id = await seedMessage({ postedBy: dana.id, titles: ["Trip deposit"], family: famA });
    for (const [email, ...patterns] of [["wide@club.org", "*"], ["msgs@club.org", "Messages.*", "Roster.Read"]] as const) {
      asStaff(await staffWith(email, "Wide Role", ...patterns));
      expect(await pageOutcome(StaffMessagePage, { params: { id } }), email).toEqual({ notFound: true });
      expect(await renderPage(StaffFamilyPage, { params: { id: String(famA) } }), email).not.toContain("Message this family");
    }
    asStaff(await staffWith("half@club.org", "Half Role", ONE_FAMILY, "Roster.Read"));
    expect(await renderPage(StaffFamilyPage, { params: { id: String(famA) } })).not.toContain("Message this family");
    expect(await pageOutcome(StaffMessagePage, { params: { id } })).not.toHaveProperty("html");
    asStaff(admin);
    expect(await renderPage(StaffMessagePage, { params: { id } })).toContain("For the Rivera family · Posted by Dana Reyes");
  });
});

describe("posting to one family", () => {
  it("starts from its page, with and without the books, and opens a form that names it and records the look", async () => {
    asStaff(dana);
    const button = `href="/staff/messages/new?family=${famA}"`;
    expect(await renderPage(StaffFamilyPage, { params: { id: String(famA) } })).toContain(button);
    const html = await renderPage(NewMessagePage, { searchParams: { family: String(famA) } });
    for (const words of ["For the Rivera family", "This goes to 2 parents in the Rivera family.", "Also email this family", "Goes to 2 addresses."]) expect(html).toContain(words);
    expect(html).not.toMatch(/Chosen groups|Okafor|@families|This goes to \d+ famil/);
    expect((await audits("roster.family.read")).at(-1)).toMatchObject({ actorId: dana.id, permission: ONE_FAMILY, targetType: "family", targetId: String(famA) });
    await accountingOff();
    expect(await renderPage(StaffFamilyPage, { params: { id: String(famA) } })).toContain(button);
    // The ordinary form never offers one family.
    const ordinary = await renderPage(NewMessagePage);
    expect(ordinary).toContain("Everyone");
    expect(ordinary).not.toMatch(/Rivera|Okafor|this family/);
  });

  it("is for that family, listed and titled by its name, its row and its audit rows naming it and never what it says", async () => {
    const id = await posted(dana, famA);
    expect(await db.select({ audience: clubMessage.audience, familyId: clubMessage.familyId }).from(clubMessage)).toEqual([{ audience: "family", familyId: famA }]);
    expect(await renderPage(StaffMessagesPage)).toContain("The Rivera family");
    expect(await audits("message.family.read")).toEqual([]);
    expect(await renderPage(StaffMessagePage, { params: { id } })).toContain("For the Rivera family · ");
    expect(await renderPage(EditMessagePage, { params: { id } })).toContain("This message is for the Rivera family.");
    const reads = await audits("message.family.read");
    expect(reads).toHaveLength(2);
    for (const r of reads) expect(r).toMatchObject({ actorId: dana.id, permission: ONE_FAMILY, targetType: "family", targetId: String(famA), after: { messageId: id } });
    // An edit can't move it, whatever is sent.
    expect(await editMessageAction(id, { ...draft("Trip deposit, again"), audience: "family", groupIds: [], familyId: String(famB) })).toMatchObject({ ok: true });
    expect((await db.select().from(clubMessage))[0]).toMatchObject({ audience: "family", familyId: famA });
    asStaff(admin);
    expect(await deleteMessageAction(id)).toEqual({ ok: true, message: "Deleted. This family no longer sees it, and no more of its email is sent." });
    expect((await audits("message.post"))[0]).toMatchObject({ targetId: id, after: { audience: "family", groupIds: [], familyId: String(famA) } });
    expect((await audits("message.edit"))[0]).toMatchObject({ targetId: id, after: { version: 2, familyId: String(famA) } });
    expect((await audits("message.delete"))[0]).toMatchObject({ targetId: id, before: { familyId: String(famA) } });
    expect(JSON.stringify(await db.select().from(auditLog))).not.toMatch(/Trip deposit|came back/);
  });

  it("refuses a forged id, a student's, none, and a family's beside another audience, keeping nothing", async () => {
    asStaff(dana);
    const student = String(await studentRecord(FAMILY_A.students[0]!.qboId)), fam = String(famA);
    const tries: Record<string, unknown>[] = [
      ...[UNKNOWN, student, FAMILY_A.family.qboId, "", undefined, null, [fam], { id: fam }].map((familyId) => ({ audience: "family", groupIds: [], familyId })),
      { audience: "everyone", groupIds: [], familyId: fam }, { audience: "groups", groupIds: [UNKNOWN], familyId: fam }, { audience: "family", groupIds: [UNKNOWN], familyId: fam }, { audience: "family", familyId: fam },
    ];
    for (const t of tries) expect(await postMessageAction({ ...draft("Hello", true), ...t }), JSON.stringify(t)).toEqual(NOT_FROM_PAGE);
    for (const family of [UNKNOWN, student, FAMILY_A.family.qboId, "", [fam, fam]]) expect(await pageOutcome(NewMessagePage, { searchParams: { family } }), String(family)).toEqual({ notFound: true });
    expect([await db.select().from(clubMessage), await db.select().from(messageMail), await db.select().from(pushSend), await audits("roster.family.read")]).toEqual([[], [], [], []]);
  });

  it("refuses an inactive family in words, gives it no button and no form, and keeps what was posted for staff", async () => {
    const id = await posted(dana, famA);
    await db.update(family).set({ active: false }).where(eq(family.id, famA));
    expect(await postMessageAction({ ...draft("Another"), audience: "family", groupIds: [], familyId: String(famA) }))
      .toEqual({ ok: false, errors: ["The Rivera family is inactive now, so this message can't be posted."] });
    expect(await db.select().from(clubMessage)).toHaveLength(1);
    expect(await pageOutcome(NewMessagePage, { searchParams: { family: String(famA) } })).toEqual({ notFound: true });
    expect(await renderPage(StaffFamilyPage, { params: { id: String(famA) } })).not.toContain("Message this family");
    expect(await renderPage(StaffMessagePage, { params: { id } })).toContain("For the Rivera family · ");
  });

  it("still posts to a family no one can sign in for, says so, and offers no email", async () => {
    await db.update(guardian).set({ status: "disabled", disabledReason: "removed" }).where(eq(guardian.familyId, famA));
    asStaff(dana);
    const html = await renderPage(NewMessagePage, { searchParams: { family: String(famA) } });
    expect(html).toContain("This goes to 0 parents in the Rivera family.");
    expect(html).not.toContain("Also email");
    const id = await posted(dana, famA, { email: true });
    expect(await db.select().from(messageMail)).toEqual([]);
    expect(await renderPage(EditMessagePage, { params: { id } })).not.toContain("about this change");
  });

  it("counts a guardian blocked from signing in out of the form's numbers, as the email does", async () => {
    await db.update(parent).set({ blocked: true }).where(eq(parent.id, both.parentId));
    const id = await posted(dana, famA, { email: true });
    const queued = (await db.select().from(messageMail)).length;
    expect(await renderPage(EditMessagePage, { params: { id } })).toContain(`Goes to ${queued} ${queued === 1 ? "address" : "addresses"}, and shows as new again.`);
    expect(await renderPage(NewMessagePage, { searchParams: { family: String(famA) } })).toContain(`Goes to ${queued} ${queued === 1 ? "address" : "addresses"}.`);
  });
});

describe("an Admin's delete of a message to one family", () => {
  it("clears the family from the row, names none after, and stays hidden from staff who may not message one", async () => {
    const id = await posted(dana, famA);
    asStaff(admin);
    expect(await deleteMessageAction(id)).toMatchObject({ ok: true });
    expect((await db.select().from(clubMessage))[0]).toMatchObject({ audience: "family", familyId: null, deletedBy: admin.id });
    for (const who of [admin, dana]) {
      asStaff(who);
      const list = await renderPage(StaffMessagesPage);
      expect(list).toContain("One family");
      expect(list).toContain("Deleted");
      expect(list).not.toContain("Rivera");
      expect(await renderPage(StaffMessagePage, { params: { id } })).toContain("Deleted message");
    }
    asStaff(casey);
    expect(await renderPage(StaffMessagesPage)).not.toMatch(/Deleted|One family/);
    expect(await pageOutcome(StaffMessagePage, { params: { id } })).toEqual({ notFound: true });
    asParent(a.identity);
    expect(await pageOutcome(MessagePage, { params: { id } })).toEqual({ notFound: true });
  });
});

describe("the message table", () => {
  it("holds a family exactly when the message is for one, or none once it is deleted", async () => {
    const add = (v: Partial<typeof clubMessage.$inferInsert>) => db.insert(clubMessage).values({ postedBy: dana.id, ...v } as typeof clubMessage.$inferInsert);
    await expect(add({ audience: "family" })).rejects.toThrow();
    await expect(add({ audience: "everyone", familyId: famA })).rejects.toThrow();
    await expect(add({ audience: "groups", familyId: famA })).rejects.toThrow();
    await add({ audience: "family", familyId: famA });
    await add({ audience: "family", deletedAt: new Date(), deletedBy: admin.id });
    // A family with a message can't be removed from under it.
    await expect(db.delete(family).where(eq(family.id, famA))).rejects.toThrow();
  });
});
