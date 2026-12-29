import { describe, it, expect, beforeEach, vi } from "vitest";

type Msg = { to: string; subject: string; text: string; html: string };
const mail = vi.hoisted(() => ({ outbox: [] as Msg[] }));
vi.mock("@/lib/mail/senders", () => ({ SMTP_PASSWORD_AAD: "mail:smtp-password", buildSender: async () => async (m: Msg) => { mail.outbox.push(m); } }));
const pushes = vi.hoisted(() => ({ sent: [] as string[] }));
vi.mock("@/lib/push/sender", () => ({ deliverPush: async (sub: { endpoint: string }) => { pushes.sent.push(sub.endpoint); return { ok: true }; } }));

import { asParent, asStaff, pageOutcome, renderPage } from "../helpers/signed-in";
import { asc, desc, eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { auditLog, clubGroup, clubMessage, guardian, messageGroup, messageMail, messageRead, parent, pushSend, pushSubscription, setting, student } from "@/lib/db/schema";
import type { ParentIdentity } from "@/lib/auth/resolve";
import { editMessageAction, postMessageAction } from "@/app/staff/(app)/messages/actions";
import EditMessagePage from "@/app/staff/(app)/messages/[id]/edit/page";
import NewMessagePage from "@/app/staff/(app)/messages/new/page";
import StaffMessagePage from "@/app/staff/(app)/messages/[id]/page";
import StaffMessagesPage from "@/app/staff/(app)/messages/page";
import ParentHome from "@/app/(parent)/page";
import MessagesPage from "@/app/(parent)/messages/page";
import MessagePage from "@/app/(parent)/messages/[id]/page";
import StaffProfilePage from "@/app/(parent)/messages/from/[staffId]/page";
import { GET as fileRoute } from "@/app/(parent)/messages/files/[id]/route";
import { groupChoices } from "@/lib/groups/groups";
import { emailReach, groupAddresses, sendMessageMail } from "@/lib/messages/mail";
import { familiesReached } from "@/lib/messages/staff";
import { turnOnMine } from "@/lib/push/mine";
import { sendPushes } from "@/lib/push/queue";
import { MESSAGES_SETTING } from "@/lib/settings/messages";
import { resetDb, seedGuardian, seedStaff, seedWorkingMail } from "../helpers/db";
import { seedClubGroup } from "../helpers/calendar";
import { join, leave } from "../helpers/groups";
import { seedMessage, seedMessageFile } from "../helpers/messages";
import { FAMILY_A, FAMILY_B, seedParentIn, seedSignedInParent, type SeededParent } from "../helpers/parent";
import { studentRecord } from "../helpers/volunteer";

/**
 * Messages for groups (docs/superpowers/specs/2026-12-21-groups-everywhere-design.md, slice G2, issue #400): who may
 * see one, on every way to it, who is emailed and pushed, then and just before each goes, and what staff choose.
 * tests/integration/parent-isolation.test.ts renders every parent page with a message for each family's own group.
 */
vi.setConfig({ testTimeout: 30_000 });
type Staff = { id: string; name: string; email: string };
const A1 = FAMILY_A.students[0]!.qboId, A2 = FAMILY_A.students[1]!.qboId, B1 = FAMILY_B.students[0]!.qboId;
const body = (text: string) => ({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] });
const askFile = (id: string) => fileRoute(new Request(`http://localhost/messages/files/${id}`), { params: Promise.resolve({ id }) });
const reads = () => db.select({ parentId: messageRead.parentId, messageId: messageRead.messageId }).from(messageRead);
const queuedTo = async () => (await db.select({ address: messageMail.address }).from(messageMail).orderBy(asc(messageMail.address))).map((r) => r.address);
const endpoint = (tag: string) => `https://fcm.googleapis.com/fcm/send/${tag}`;
const device = async (identity: ParentIdentity, tag: string) => {
  const keys = { p256dh: Buffer.alloc(65, 4).toString("base64url"), auth: Buffer.alloc(16, 9).toString("base64url") };
  expect(await turnOnMine({ ...identity, ip: null }, { endpoint: endpoint(tag), keys }, undefined)).toMatchObject({ ok: true });
};
const post = (o: { audience?: unknown; groupIds?: unknown; email?: boolean; title?: string }) => {
  asStaff(admin);
  return postMessageAction({ title: o.title ?? "Sticks on Tuesday", body: body("Bring your own sticks."), files: [], email: o.email ?? false, audience: o.audience, groupIds: o.groupIds });
};
async function posted(groupIds: string[], email = true): Promise<string> {
  const r = await post({ audience: groupIds.length ? "groups" : "everyone", groupIds, email });
  if (!r.ok) throw new Error(r.errors.join(" "));
  return r.id;
}

let admin: Staff, a: SeededParent, b: SeededParent;
/** Drumline holds A's first student, Tubas B's. `both` is a guardian of both families, with A showing. */
let drumline: string, tubas: string, both: ParentIdentity;
beforeEach(async () => {
  await resetDb();
  mail.outbox.length = 0; pushes.sent.length = 0;
  admin = await seedStaff({ email: "admin@club.org", name: "Ada Admin", admin: true });
  a = await seedSignedInParent(FAMILY_A);
  b = await seedSignedInParent(FAMILY_B);
  both = (await seedParentIn({ familyQboId: FAMILY_A.family.qboId, name: "Bo Both", email: "bo.both@families.example" })).identity;
  await seedGuardian({ parentId: both.parentId, familyQboId: FAMILY_B.family.qboId, status: "active" });
  drumline = await seedClubGroup("Drumline", [A1]);
  tubas = await seedClubGroup("Tubas", [B1]);
  await db.insert(setting).values({ key: MESSAGES_SETTING, value: { emailAllowed: true } });
  await seedWorkingMail();
});

describe("who may see a message for groups", () => {
  it("answers Not found to anyone else for the message, its file and its poster, lists and counts it nowhere, and makes no read row", async () => {
    const leader = await seedStaff({ email: "tuba.leader@club.org", name: "Tully Tubaleader" });
    const id = await seedMessage({ postedBy: leader.id, titles: ["Tuba polish day"], groups: [tubas] });
    const file = await seedMessageFile(id, "Polish.pdf");
    asParent(a.identity);
    expect(await pageOutcome(MessagePage, { params: { id } })).toEqual({ notFound: true });
    expect(await pageOutcome(StaffProfilePage, { params: { staffId: leader.id } })).toEqual({ notFound: true });
    const refused = await askFile(file), unknown = await askFile("00000000-0000-4000-8000-000000000000");
    expect([refused.status, await refused.text(), Object.fromEntries(refused.headers)]).toEqual([unknown.status, await unknown.text(), Object.fromEntries(unknown.headers)]);
    expect(refused.status).toBe(404);
    expect(await renderPage(MessagesPage)).toContain("No messages yet");
    expect(await renderPage(ParentHome)).not.toContain("home-messages");
    expect(await reads()).toEqual([]);
    // It is there for B, the same three ways.
    asParent(b.identity);
    expect(await renderPage(MessagePage, { params: { id } })).toContain("Tuba polish day");
    expect(await renderPage(StaffProfilePage, { params: { staffId: leader.id } })).toContain("Tuba polish day");
    expect((await askFile(file)).status).toBe(200);
    expect(await reads()).toEqual([{ parentId: b.identity.parentId, messageId: id }]);
  });

  it("shows a poster's profile with only the messages this parent may see", async () => {
    await seedMessage({ postedBy: admin.id, titles: ["Tuba polish day"], groups: [tubas] });
    await seedMessage({ postedBy: admin.id, titles: ["Car wash"] });
    asParent(a.identity);
    const html = await renderPage(StaffProfilePage, { params: { staffId: admin.id } });
    expect(html).toContain("Car wash");
    expect(html).not.toContain("Tuba");
  });

  it("opens B's message for a guardian of both families while A is showing", async () => {
    const id = await seedMessage({ postedBy: admin.id, titles: ["Tuba polish day"], groups: [tubas] });
    const file = await seedMessageFile(id, "Polish.pdf");
    expect(both.familyId).toBe(a.identity.familyId);
    asParent(both);
    expect(await renderPage(MessagePage, { params: { id } })).toContain("For Tubas · ");
    expect((await askFile(file)).status).toBe(200);
    expect(await renderPage(MessagesPage)).toContain("Tuba polish day");
    // Their row in B's family closed, it is no longer theirs.
    await db.update(guardian).set({ status: "disabled", disabledReason: "removed" }).where(eq(guardian.familyId, b.identity.familyId));
    expect(await pageOutcome(MessagePage, { params: { id } })).toEqual({ notFound: true });
  });

  it("follows the group as it is now: a student who leaves or is made inactive takes it away, one who joins brings it", async () => {
    const id = await seedMessage({ postedBy: admin.id, titles: ["Sticks"], groups: [drumline] });
    asParent(a.identity);
    const sees = async () => "html" in (await pageOutcome(MessagePage, { params: { id } }));
    expect(await sees()).toBe(true);
    await leave(drumline, A1);
    expect(await sees()).toBe(false);
    await join(drumline, A2);
    expect(await sees()).toBe(true);
    await db.update(student).set({ active: false }).where(eq(student.id, await studentRecord(A2)));
    expect(await sees()).toBe(false);
  });

  it("names only the groups this parent's own students are in, and says nothing on a message for everyone", async () => {
    const flags = await seedClubGroup("Color guard", [A2]);
    const id = await seedMessage({ postedBy: admin.id, titles: ["Bus times"], groups: [drumline, tubas, flags] });
    const all = await seedMessage({ postedBy: admin.id, titles: ["Car wash"] });
    asParent(a.identity);
    const mine = await renderPage(MessagePage, { params: { id } });
    expect(mine).toContain("For Color guard and Drumline · ");
    expect(mine).not.toContain("Tubas");
    asParent(b.identity);
    const theirs = await renderPage(MessagePage, { params: { id } });
    expect(theirs).toContain("For Tubas · ");
    expect(theirs).not.toMatch(/Color guard|Drumline/);
    expect(await renderPage(MessagePage, { params: { id: all } })).not.toContain("For ");
  });

  it("keeps an inactive group's messages, and offers the group for no new one", async () => {
    const id = await posted([drumline], false);
    await db.update(clubGroup).set({ active: false, inactiveSince: "2026-12-01" }).where(eq(clubGroup.id, drumline));
    asParent(a.identity);
    expect(await renderPage(MessagePage, { params: { id } })).toContain("For Drumline · ");
    expect((await groupChoices()).map((g) => g.name)).toEqual(["Tubas"]);
    expect([...(await groupAddresses()).keys()]).toEqual([tubas]);
    expect(await post({ audience: "groups", groupIds: [drumline] })).toEqual({ ok: false, errors: ["Drumline is inactive now. Untick it, then try again."] });
    asStaff(admin);
    expect(await renderPage(StaffMessagesPage)).toContain("Drumline (inactive)");
  });
});

describe("posting to groups", () => {
  it("keeps who it is for and audits the audience and the groups' ids", async () => {
    const id = await posted([tubas, drumline]);
    const everyone = await posted([], false);
    expect((await db.select({ id: clubMessage.id, audience: clubMessage.audience }).from(clubMessage).orderBy(asc(clubMessage.postedAt)))).toEqual([{ id, audience: "groups" }, { id: everyone, audience: "everyone" }]);
    expect((await db.select().from(messageGroup)).map((g) => [g.messageId, g.groupId]).sort()).toEqual([[id, tubas], [id, drumline]].sort());
    const [last, first] = await db.select({ targetId: auditLog.targetId, after: auditLog.after }).from(auditLog).where(eq(auditLog.action, "message.post")).orderBy(desc(auditLog.id));
    expect(first).toMatchObject({ targetId: id, after: { audience: "groups", groupIds: [tubas, drumline], emailed: true, addresses: 3 } });
    expect(last).toMatchObject({ targetId: everyone, after: { audience: "everyone", groupIds: [] } });
  });

  it("refuses no group ticked, one that isn't there, and a form that doesn't say who it's for, keeping nothing", async () => {
    expect(await post({ audience: "groups", groupIds: [] })).toEqual({ ok: false, errors: ["Tick at least one group, or choose Everyone."] });
    expect(await post({ audience: "groups", groupIds: [drumline, crypto.randomUUID()] })).toMatchObject({ ok: false, errors: [expect.stringContaining("isn't there any more")] });
    await db.update(clubGroup).set({ active: false, inactiveSince: "2026-12-01" }).where(eq(clubGroup.id, tubas));
    expect(await post({ audience: "groups", groupIds: [drumline, tubas] })).toEqual({ ok: false, errors: ["Tubas is inactive now. Untick it, then try again."] });
    for (const [audience, groupIds] of [[undefined, undefined], ["groups", "x"], ["groups", ["x"]], ["all", []], [null, []]] as const) expect(await post({ audience, groupIds }), String(audience)).toMatchObject({ ok: false });
    expect(await db.select().from(clubMessage)).toEqual([]);
    expect(await db.select().from(pushSend)).toEqual([]);
  });

  it("never changes who it is for in an edit, whatever is sent, and says so on the edit page", async () => {
    const id = await posted([drumline], false);
    expect(await editMessageAction(id, { title: "Sticks, again", body: body("New."), files: [], email: false, audience: "everyone", groupIds: [tubas] })).toMatchObject({ ok: true });
    expect((await db.select().from(clubMessage))[0]!.audience).toBe("groups");
    expect((await db.select().from(messageGroup)).map((g) => g.groupId)).toEqual([drumline]);
    const html = await renderPage(EditMessagePage, { params: { id } });
    expect(html).toContain("This message is for Drumline.");
    expect(await renderPage(StaffMessagePage, { params: { id } })).toContain("For Drumline · Posted by ");
    expect(html).not.toContain("Chosen groups");
    expect(html).toContain("Goes to 2 addresses, and shows as new again.");
  });

  it("lists who each is for, and hands the form counts that match who is reached, with no address", async () => {
    const everyoneId = await posted([], false);
    await posted([drumline, tubas], false);
    const list = await renderPage(StaffMessagesPage);
    expect(list).toContain("Drumline and Tubas");
    expect(list).toContain("Everyone");
    const html = await renderPage(NewMessagePage);
    expect(html).toContain("Chosen groups");
    expect(html).toContain("This goes to 2 families.");
    expect(html).toContain("Goes to 3 addresses.");
    const numbers = await groupAddresses(), choices = await groupChoices();
    const union = (lists: number[][]) => new Set(lists.flat()).size;
    // Drumline: A's parent and the guardian of both. Tubas: B's and the same guardian, counted once between them.
    expect([numbers.get(drumline)!.length, numbers.get(tubas)!.length, union([...numbers.values()])]).toEqual([2, 2, 3]);
    expect(union(choices.map((c) => c.reaches))).toBe(2);
    expect([await emailReach(), await emailReach(everyoneId), await familiesReached()]).toEqual([3, 3, 2]);
    expect(JSON.stringify([choices, [...numbers]])).not.toMatch(/@/);
  });
});

describe("the email and the push of a message for groups", () => {
  beforeEach(async () => { await device(a.identity, "a"); await device(b.identity, "b"); await device(both, "both"); });
  const reached = async () => { await sendMessageMail(); await sendPushes(); return { mail: mail.outbox.map((m) => m.to).sort(), push: [...pushes.sent].sort() }; };
  /** The devices a push waits for, before the send asks again. */
  const pushesQueued = async () => (await db.select({ endpoint: pushSubscription.endpoint }).from(pushSend).innerJoin(pushSubscription, eq(pushSubscription.id, pushSend.subscriptionId))).map((r) => r.endpoint).sort();
  const addressA = FAMILY_A.parent.email, addressB = FAMILY_B.parent.email, addressBoth = "bo.both@families.example";

  it("go to its groups' guardians alone, and an emailed edit's too", async () => {
    const id = await posted([drumline]);
    expect(await queuedTo()).toEqual([addressA, addressBoth].sort());
    expect(await pushesQueued()).toEqual([endpoint("a"), endpoint("both")].sort());
    expect(await reached()).toEqual({ mail: [addressA, addressBoth].sort(), push: [endpoint("a"), endpoint("both")].sort() });
    mail.outbox.length = 0; pushes.sent.length = 0;
    asStaff(admin);
    expect(await editMessageAction(id, { title: "Sticks, changed", body: body("New."), files: [], email: true })).toMatchObject({ ok: true });
    expect(await pushesQueued()).toEqual([endpoint("a"), endpoint("both")].sort());
    expect(await reached()).toEqual({ mail: [addressA, addressBoth].sort(), push: [endpoint("a"), endpoint("both")].sort() });
  });

  it("don't go once the student is taken out between the queue and the send, for a post and for an emailed edit", async () => {
    const id = await posted([drumline]);
    await leave(drumline, A1);
    expect(await reached()).toEqual({ mail: [], push: [] });
    expect([await db.select().from(messageMail), await db.select().from(pushSend)]).toEqual([[], []]);
    const [wake] = await db.select().from(auditLog).where(eq(auditLog.action, "message.mail.sent"));
    expect(wake!.after).toEqual({ sent: 0, failed: 0, retrying: 0, dropped: 2 });
    await join(drumline, A1);
    asStaff(admin);
    expect(await editMessageAction(id, { title: "Sticks, changed", body: body("New."), files: [], email: true })).toMatchObject({ ok: true });
    expect(await queuedTo()).toHaveLength(2);
    await leave(drumline, A1);
    expect(await reached()).toEqual({ mail: [], push: [] });
  });

  it("still go to someone with another way in", async () => {
    await posted([drumline, tubas]);
    await leave(drumline, A1);
    expect(await reached()).toEqual({ mail: [addressB, addressBoth].sort(), push: [endpoint("b"), endpoint("both")].sort() });
  });

  it("send nothing to an address that is no longer the person's sign-in address", async () => {
    await posted([drumline]);
    await db.update(parent).set({ email: "new.address@family-a.example" }).where(eq(parent.id, a.identity.parentId));
    expect((await reached()).mail).toEqual([addressBoth]);
    expect(await db.select().from(messageMail).where(eq(messageMail.status, "queued"))).toEqual([]);
  });

  it("reach the same people as before for everyone, students in groups or not", async () => {
    await leave(drumline, A1);
    await posted([]);
    expect(await reached()).toEqual({ mail: [addressA, addressB, addressBoth].sort(), push: [endpoint("a"), endpoint("b"), endpoint("both")].sort() });
  });
});
