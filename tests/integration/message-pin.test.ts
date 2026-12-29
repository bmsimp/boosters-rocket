import { describe, it, expect, beforeEach, vi } from "vitest";

const mail = vi.hoisted(() => ({ outbox: [] as unknown[] }));
vi.mock("@/lib/mail/senders", () => ({ SMTP_PASSWORD_AAD: "mail:smtp-password", buildSender: async () => async (m: unknown) => { mail.outbox.push(m); } }));

import { asParent, asStaff, renderPage } from "../helpers/signed-in";
import { asc, eq, isNotNull } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { auditLog, clubMessage, messageMail, pushSend, role, roleAssignment, roleRule, setting } from "@/lib/db/schema";
import { deleteMessageAction, pinMessageAction, unpinMessageAction } from "@/app/staff/(app)/messages/actions";
import StaffMessagePage from "@/app/staff/(app)/messages/[id]/page";
import StaffMessagesPage from "@/app/staff/(app)/messages/page";
import ParentHome from "@/app/(parent)/page";
import MessagesPage from "@/app/(parent)/messages/page";
import MessagePage from "@/app/(parent)/messages/[id]/page";
import StaffProfilePage from "@/app/(parent)/messages/from/[staffId]/page";
import { listMessages, pinMessage } from "@/lib/messages/staff";
import { MESSAGES_SETTING } from "@/lib/settings/messages";
import { resetDb, seedStaff, seedWorkingMail } from "../helpers/db";
import { seedClubGroup } from "../helpers/calendar";
import { seedMessage } from "../helpers/messages";
import { FAMILY_A, FAMILY_B, seedSignedInParent, type SeededParent } from "../helpers/parent";

/**
 * A message pinned to the top of Messages (docs/superpowers/specs/2026-12-21-messages-next-design.md, section 5, issue
 * #279): one at a time, for the lists alone, by anyone who may post, and never one to a single family.
 */
vi.setConfig({ testTimeout: 30_000 });
type Staff = { id: string; name: string; email: string };
const UNKNOWN = "00000000-0000-4000-8000-000000000000";
const NOT_FROM_PAGE = { ok: false, errors: ["That didn't go through. Reload the page and try again."] };
const PINNED = { ok: true, message: "Pinned to the top of Messages." }, DOWN = { ok: true, message: "Taken down from the top of Messages." };
const at = (day: number) => new Date(Date.UTC(2026, 9, day, 15));
const pinnedIds = async () => (await db.select({ id: clubMessage.id }).from(clubMessage).where(isNotNull(clubMessage.pinnedAt))).map((r) => r.id);
const audits = (action: string) => db.select().from(auditLog).where(eq(auditLog.action, action)).orderBy(asc(auditLog.id));
const params = (id: string) => ({ params: { id } });
/** The titles on the page, in the order they are drawn. */
const order = (html: string, titles: string[]) => titles.map((t) => [t, html.indexOf(`>${t}<`)] as const).filter(([, i]) => i >= 0).sort((x, y) => x[1] - y[1]).map(([t]) => t);

let coach: Staff, dana: Staff, admin: Staff, a: SeededParent, b: SeededParent, oldest: string, middle: string, newest: string;
const TITLES = ["Band camp packing", "Uniform day", "Concert tickets"];
beforeEach(async () => {
  await resetDb();
  mail.outbox.length = 0;
  coach = await seedStaff({ email: "coach@club.org", name: "Casey Coach" });
  dana = await seedStaff({ email: "dana@club.org", name: "Dana Reyes" });
  admin = await seedStaff({ email: "admin@club.org", name: "Ada Admin", admin: true });
  const [r] = await db.insert(role).values({ key: "poster", name: "Poster" }).returning();
  await db.insert(roleRule).values({ roleId: r!.id, kind: "include", pattern: "Messages.Post.ReadWrite" });
  await db.insert(roleAssignment).values([coach, dana].map((s) => ({ roleId: r!.id, staffUserId: s.id })));
  a = await seedSignedInParent(FAMILY_A);
  b = await seedSignedInParent(FAMILY_B);
  oldest = await seedMessage({ postedBy: coach.id, titles: [TITLES[0]!], postedAt: at(1) });
  middle = await seedMessage({ postedBy: coach.id, titles: [TITLES[1]!], postedAt: at(2) });
  newest = await seedMessage({ postedBy: coach.id, titles: [TITLES[2]!], postedAt: at(3) });
});

describe("pinning a message", () => {
  it("puts it first for parents and staff, once, still New, and changes nothing else", async () => {
    await db.insert(setting).values({ key: MESSAGES_SETTING, value: { emailAllowed: true } });
    await seedWorkingMail();
    asParent(b.identity);
    await renderPage(MessagePage, params(oldest));
    // Anyone who may post, not its poster alone.
    asStaff(dana);
    expect(await renderPage(StaffMessagePage, params(oldest))).toContain("Pin to the top");
    expect(await pinMessageAction(oldest, null)).toEqual(PINNED);
    expect(await pinnedIds()).toEqual([oldest]);

    asParent(a.identity);
    const list = await renderPage(MessagesPage);
    expect(order(list, TITLES)).toEqual(["Band camp packing", "Concert tickets", "Uniform day"]);
    expect(list.split(">Band camp packing<")).toHaveLength(2);
    expect(list.split("Pinned</span>")).toHaveLength(2);
    expect(list.split(">New<")).toHaveLength(4);
    // Home still names the newest new message, and the poster's own page is newest first with no pin.
    const home = await renderPage(ParentHome);
    expect(home).toContain("3 new messages from the club");
    expect(home).toContain("Concert tickets");
    expect(home).not.toContain("Band camp packing");
    const profile = await renderPage(StaffProfilePage, { params: { staffId: coach.id } });
    expect(order(profile, TITLES)).toEqual(["Concert tickets", "Uniform day", "Band camp packing"]);
    expect(profile).not.toContain("Pinned</span>");
    // New again to nobody who had read it.
    asParent(b.identity);
    expect((await renderPage(MessagesPage)).split(">New<")).toHaveLength(3);

    asStaff(coach);
    const plain = "Messages, the newest first", withPin = "Messages, the pinned one first, then the newest";
    const staffList = await renderPage(StaffMessagesPage);
    // With one pinned the dates aren't in order, so nothing says they are.
    expect(staffList).toContain(withPin);
    expect(staffList).not.toContain("aria-sort");
    expect(order(staffList, TITLES)).toEqual(["Band camp packing", "Concert tickets", "Uniform day"]);
    expect(staffList.match(/<span class="badge[^"]*">(?:<svg[\s\S]*?<\/svg>)?Pinned<\/span>/g)).toHaveLength(1); // the label, not its column's own name
    expect(await renderPage(StaffMessagePage, params(oldest))).toContain("Take down from the top");
    await unpinMessageAction(oldest);
    const unpinned = await renderPage(StaffMessagesPage);
    expect(unpinned).toContain(plain);
    expect(unpinned).toContain('aria-sort="descending"');
    await pinMessageAction(oldest, null);

    expect(await db.select().from(messageMail)).toEqual([]);
    expect(await db.select().from(pushSend)).toEqual([]);
    expect(mail.outbox).toEqual([]);
    const [row] = await audits("message.pin");
    expect(row).toMatchObject({ actorId: dana.id, permission: "Messages.Post.ReadWrite", targetId: oldest, before: { pinned: null }, after: { pinned: oldest } });
    expect(JSON.stringify(row)).not.toContain("Band camp");
  });

  it("replaces the one it was told of, and leaves one it wasn't told of, saying which", async () => {
    asStaff(coach);
    await pinMessageAction(oldest, null);
    // The page names the one that would go.
    const page = await renderPage(StaffMessagePage, params(newest));
    expect(page).toContain("This replaces &quot;Band camp packing&quot; at the top.");
    expect(await pinMessageAction(newest, oldest)).toEqual(PINNED);
    expect(await pinnedIds()).toEqual([newest]);
    expect((await audits("message.pin"))[1]).toMatchObject({ before: { pinned: oldest }, after: { pinned: newest } });
    for (const told of [null, oldest]) {
      expect(await pinMessageAction(middle, told)).toEqual({ ok: false, errors: ['"Concert tickets" is pinned at the top now. Pin this one again to replace it.'] });
    }
    expect(await pinnedIds()).toEqual([newest]);
    // Pinning what is pinned already writes nothing more.
    expect(await pinMessageAction(newest, null)).toEqual(PINNED);
    expect(await audits("message.pin")).toHaveLength(2);
  });

  it("leaves one pinned when two people pin at once, with an answer for each", async () => {
    const pin = (who: Staff, messageId: string) => pinMessage({ staffUserId: who.id, oneFamily: false, actor: { door: "staff", id: who.id, label: who.email }, ip: null, messageId, replaces: null });
    const answers = await Promise.all([pin(coach, oldest), pin(dana, newest)]);
    expect(answers.map((r) => r.ok).sort()).toEqual([false, true]);
    expect(await pinnedIds()).toEqual([answers[0]!.ok ? oldest : newest]);
    expect(await audits("message.pin")).toHaveLength(1);
  });

  it("is taken down by anyone who may post, audited, once", async () => {
    asStaff(coach);
    await pinMessageAction(oldest, null);
    asStaff(dana);
    expect(await unpinMessageAction(oldest)).toEqual(DOWN);
    expect(await unpinMessageAction(oldest)).toEqual(DOWN);
    expect(await pinnedIds()).toEqual([]);
    expect((await audits("message.unpin")).map((r) => [r.actorId, r.before, r.after])).toEqual([[dana.id, { pinned: oldest }, { pinned: null }]]);
    expect((await listMessages(false)).map((m) => m.id)).toEqual([newest, middle, oldest]);
  });

  it("ends with an Admin's delete, in the same write, and a deleted message can't be pinned", async () => {
    asStaff(admin);
    await pinMessageAction(oldest, null);
    expect(await deleteMessageAction(oldest)).toMatchObject({ ok: true });
    expect(await pinnedIds()).toEqual([]);
    expect(await pinMessageAction(oldest, null)).toMatchObject({ ok: false });
    expect(await pinMessageAction(newest, null)).toEqual(PINNED);
  });

  it("takes the place of one that a release before pins deleted without taking it down", async () => {
    await db.update(clubMessage).set({ pinnedAt: new Date(), pinnedBy: coach.id, deletedAt: new Date(), deletedBy: admin.id }).where(eq(clubMessage.id, oldest));
    asStaff(coach);
    expect(await renderPage(StaffMessagesPage)).not.toContain("Pinned</span>");
    expect(await pinMessageAction(newest, null)).toEqual(PINNED);
    expect(await pinnedIds()).toEqual([newest]);
  });
});

describe("what can't be pinned", () => {
  it("a message to one family: no button, and refused as an id that isn't a message, whoever asks", async () => {
    const own = await seedMessage({ postedBy: admin.id, titles: ["Trip deposit"], family: a.identity.familyId });
    asStaff(admin);
    expect(await renderPage(StaffMessagePage, params(own))).not.toContain("Pin to the top");
    for (const who of [admin, coach]) {
      asStaff(who);
      expect(await pinMessageAction(own, null)).toEqual(NOT_FROM_PAGE);
      expect(await unpinMessageAction(own)).toEqual(NOT_FROM_PAGE);
    }
    expect(await pinnedIds()).toEqual([]);
    await expect(db.update(clubMessage).set({ pinnedAt: new Date(), pinnedBy: admin.id }).where(eq(clubMessage.id, own))).rejects.toThrow();
  });

  it("anything the page didn't send, and anything from someone who may not post", async () => {
    asStaff(coach);
    for (const id of [UNKNOWN, "x", null, {}, 5]) {
      expect(await pinMessageAction(id, null)).toEqual(NOT_FROM_PAGE);
      expect(await unpinMessageAction(id)).toEqual(NOT_FROM_PAGE);
    }
    for (const told of ["x", {}, 5, undefined]) expect(await pinMessageAction(newest, told)).toEqual(NOT_FROM_PAGE);
    asStaff(await seedStaff({ email: "norole@club.org", name: "Nia Norole" }));
    await expect(pinMessageAction(newest, null)).rejects.toThrow();
    await expect(unpinMessageAction(newest)).rejects.toThrow();
    expect(await pinnedIds()).toEqual([]);
  });

  it("a pinned message for groups is on the lists of those it is for, and no one else's", async () => {
    const group = await seedClubGroup("Low brass", [FAMILY_A.students[0]!.qboId]);
    const forGroup = await seedMessage({ postedBy: coach.id, titles: ["Low brass call"], groups: [group], postedAt: at(1) });
    asStaff(coach);
    expect(await pinMessageAction(forGroup, null)).toEqual(PINNED);
    asParent(a.identity);
    expect(order(await renderPage(MessagesPage), ["Low brass call", ...TITLES])[0]).toBe("Low brass call");
    asParent(b.identity);
    const theirs = await renderPage(MessagesPage);
    expect(theirs).not.toContain("Low brass call");
    expect(theirs).not.toContain("Pinned</span>");
  });
});
