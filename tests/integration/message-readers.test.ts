import { describe, it, expect, beforeEach, vi } from "vitest";
import { asParent, asStaff, pageOutcome, renderPage } from "../helpers/signed-in";
import { asc, eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { auditLog, clubGroupMember, family, guardian, messageRead, messageVersion, parent, role, roleAssignment, roleRule } from "@/lib/db/schema";
import { deleteMessageAction, editMessageAction } from "@/app/staff/(app)/messages/actions";
import StaffMessagePage from "@/app/staff/(app)/messages/[id]/page";
import ReadersPage from "@/app/staff/(app)/messages/[id]/readers/page";
import MessagePage from "@/app/(parent)/messages/[id]/page";
import MessagesPage from "@/app/(parent)/messages/page";
import { messageReaders, openedWords } from "@/lib/messages/readers";
import { resetDb, seedGuardian, seedParent, seedStaff } from "../helpers/db";
import { seedClubGroup } from "../helpers/calendar";
import { seedMessage } from "../helpers/messages";
import { FAMILY_A, FAMILY_B, seedParentIn, seedSignedInParent, type SeededParent } from "../helpers/parent";

/**
 * Who has opened a message (docs/superpowers/specs/2026-12-21-messages-next-design.md, section 9, issue #282): counted
 * by what each parent's own list calls read, over those who can sign in now and may see it, named only for staff who may
 * see the roster, and said to the parents themselves.
 */
vi.setConfig({ testTimeout: 30_000 });
type Staff = { id: string; name: string; email: string };
const POST = "Messages.Post.ReadWrite", ONE_FAMILY = "Messages.Family.ReadWrite";
const LINE = "The club can see that you&#x27;ve opened this message.", SEE_WHO = "See who has opened it";
const body = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Changed." }] }] };
const params = (id: string) => ({ params: { id } });
const audits = (action: string) => db.select().from(auditLog).where(eq(auditLog.action, action)).orderBy(asc(auditLog.id));
async function staffWith(email: string, name: string, ...patterns: string[]): Promise<Staff> {
  const s = await seedStaff({ email, name });
  const [r] = await db.insert(role).values({ key: `r-${email}`, name: `Role ${email}` }).returning();
  await db.insert(roleRule).values(patterns.map((pattern) => ({ roleId: r!.id, kind: "include" as const, pattern })));
  await db.insert(roleAssignment).values({ roleId: r!.id, staffUserId: s.id });
  return s;
}
const opens = async (p: SeededParent | { identity: SeededParent["identity"] }, id: string) => { asParent(p.identity); return renderPage(MessagePage, params(id)); };
const counted = async (id: string) => { const r = await messageReaders(id); return [r.filter((x) => x.openedAt).length, r.length]; };

let admin: Staff, coach: Staff, plain: Staff, a: SeededParent, b: SeededParent, both: { identity: SeededParent["identity"] };
beforeEach(async () => {
  await resetDb();
  admin = await seedStaff({ email: "admin@club.org", name: "Ada Admin", admin: true });
  coach = await staffWith("coach@club.org", "Casey Coach", POST, "Roster.Read");
  plain = await staffWith("plain@club.org", "Pat Plain", POST, ONE_FAMILY);
  a = await seedSignedInParent(FAMILY_A);
  b = await seedSignedInParent(FAMILY_B);
  both = await seedParentIn({ familyQboId: FAMILY_A.family.qboId, name: "Bo Both", email: "bo.both@families.example" });
  await seedGuardian({ parentId: both.identity.parentId, familyQboId: FAMILY_B.family.qboId, status: "active" });
  await db.update(family).set({ name: "Rivera" }).where(eq(family.id, a.identity.familyId));
  await db.update(family).set({ name: "Okafor" }).where(eq(family.id, b.identity.familyId));
});

describe("the count", () => {
  it("is of each parent who can sign in now, once, those who stopped emails among them, and opened as their own list says", async () => {
    // Neither can sign in: one blocked, one in no family.
    const blocked = await seedParent({ name: "Blake Blocked", email: "blake@family-b.example", blocked: true });
    await seedGuardian({ parentId: blocked.id, familyQboId: FAMILY_B.family.qboId, status: "active" });
    await seedParent({ name: "Nora Nofamily", email: "nora@example.org" });
    await db.update(parent).set({ messageEmails: false }).where(eq(parent.id, a.identity.parentId));
    const id = await seedMessage({ postedBy: coach.id, titles: ["Uniform day"] });
    expect(await counted(id)).toEqual([0, 3]);
    await opens(a, id);
    await opens(both, id);
    expect(await counted(id)).toEqual([2, 3]);
    const readers = await messageReaders(id);
    expect(readers[0]).toMatchObject({ id: b.identity.parentId, openedAt: null });
    expect(readers.find((r) => r.name === "Bo Both")!.families).toEqual(["Okafor", "Rivera"]);
    expect(openedWords(readers)).toBe("Opened in the portal by 2 of 3 parents.");

    // A quiet edit leaves it; an emailed one makes it new again for everyone, as their lists say.
    asStaff(coach);
    expect(await editMessageAction(id, { title: "Uniform day", body, files: [], email: false })).toMatchObject({ ok: true });
    expect(await counted(id)).toEqual([2, 3]);
    await db.update(messageVersion).set({ emailed: true }).where(eq(messageVersion.n, 2));
    expect(await counted(id)).toEqual([0, 3]);
    asParent(a.identity);
    expect(await renderPage(MessagesPage)).toContain(">New<");
    await opens(a, id);
    expect(await counted(id)).toEqual([1, 3]);
  });

  it("leaves out, of both numbers, someone who opened it and can no longer see it", async () => {
    const group = await seedClubGroup("Tubas", [FAMILY_A.students[0]!.qboId, FAMILY_B.students[0]!.qboId]);
    const id = await seedMessage({ postedBy: coach.id, titles: ["Tuba call"], groups: [group] });
    await opens(a, id);
    await opens(b, id);
    expect(await counted(id)).toEqual([2, 3]);
    // Family A's student leaves the group: A's parent is gone, and Bo is reached through B alone.
    const kept = await db.select({ studentId: clubGroupMember.studentId }).from(clubGroupMember);
    const { studentRecord } = await import("../helpers/volunteer");
    await db.delete(clubGroupMember).where(eq(clubGroupMember.studentId, await studentRecord(FAMILY_A.students[0]!.qboId)));
    expect(kept).toHaveLength(2);
    expect(await counted(id)).toEqual([1, 2]);
    expect((await messageReaders(id)).find((r) => r.name === "Bo Both")!.families).toEqual(["Okafor"]);
    expect(await db.select().from(messageRead)).toHaveLength(2);
  });

  it("of a message to one family is of its own guardians, and says so when nobody can read it", async () => {
    const id = await seedMessage({ postedBy: admin.id, titles: ["Trip deposit"], family: a.identity.familyId });
    const readers = await messageReaders(id);
    expect(readers.map((r) => r.id).sort()).toEqual([a.identity.parentId, both.identity.parentId].sort());
    expect(readers.map((r) => r.families)).toEqual([["Rivera"], ["Rivera"]]);
    await db.update(guardian).set({ status: "disabled" }).where(eq(guardian.familyId, a.identity.familyId));
    expect(openedWords(await messageReaders(id))).toBe("No parents can read this message yet.");
    asStaff(admin);
    const page = await renderPage(StaffMessagePage, params(id));
    expect(page).toContain("No parents can read this message yet.");
    expect(page).not.toContain(SEE_WHO);
  });
});

describe("who may be named", () => {
  it("the count is for anyone who posts, the names for those who may see the roster", async () => {
    const id = await seedMessage({ postedBy: plain.id, titles: ["Uniform day"] });
    await opens(a, id);
    asStaff(coach);
    const page = await renderPage(StaffMessagePage, params(id));
    expect(page).toContain("Opened in the portal by 1 of 3 parents.");
    expect(page).toContain(SEE_WHO);
    const list = await renderPage(ReadersPage, params(id));
    for (const words of [a.spec.parent.name, b.spec.parent.name, "Bo Both", "Rivera", "Okafor", "Not opened", "Uniform day"]) expect(list).toContain(words);
    expect(list.indexOf(b.spec.parent.name)).toBeLessThan(list.indexOf(a.spec.parent.name));
    expect(list).not.toContain("@");
    // Its own poster, with no roster permission.
    asStaff(plain);
    const theirs = await renderPage(StaffMessagePage, params(id));
    expect(theirs).toContain("Opened in the portal by 1 of 3 parents.");
    expect(theirs).not.toContain(SEE_WHO);
    expect(await pageOutcome(ReadersPage, params(id))).toEqual({ notFound: true });
    expect(await audits("message.family.read")).toEqual([]);
  });

  it("one family's is Not found without the permission to message one, and recorded before it shows with it", async () => {
    const id = await seedMessage({ postedBy: coach.id, titles: ["Trip deposit"], family: a.identity.familyId });
    asStaff(coach);
    expect(await pageOutcome(ReadersPage, params(id))).toEqual({ notFound: true });
    expect(await audits("message.family.read")).toEqual([]);
    asStaff(admin);
    expect(await renderPage(ReadersPage, params(id))).toContain(a.spec.parent.name);
    expect((await audits("message.family.read")).map((r) => r.actorId)).toEqual([admin.id]);
  });

  it("a deleted message has none, and neither has an address that isn't one", async () => {
    const id = await seedMessage({ postedBy: coach.id, titles: ["Uniform day"] });
    await opens(a, id);
    asStaff(admin);
    expect(await deleteMessageAction(id)).toMatchObject({ ok: true });
    expect(await messageReaders(id)).toEqual([]);
    for (const at of [id, "x", "00000000-0000-4000-8000-000000000000"]) expect(await pageOutcome(ReadersPage, params(at))).toEqual({ notFound: true });
    expect(await renderPage(StaffMessagePage, params(id))).not.toContain("Opened in the portal");
  });
});

it("tells the parent, on the message and on each earlier version of it", async () => {
  const id = await seedMessage({ postedBy: coach.id, titles: ["First words", "Second words"] });
  expect((await opens(a, id)).split(LINE)).toHaveLength(2);
  const earlier = await renderPage(MessagePage, { params: { id }, searchParams: { version: "1" } });
  expect(earlier).toContain("First words");
  expect(earlier.split(LINE)).toHaveLength(2);
});
