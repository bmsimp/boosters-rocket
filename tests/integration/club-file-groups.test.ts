import { describe, it, expect, beforeEach, vi } from "vitest";
import { asParent, asStaff, renderPage } from "../helpers/signed-in";

import { asc, eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { auditLog, clubFile, clubFileGroup, clubGroup, family, role, roleAssignment, roleRule, student } from "@/lib/db/schema";
import type { ParentIdentity } from "@/lib/auth/resolve";
import { env } from "@/env";
import ParentHome from "@/app/(parent)/page";
import ClubFilesPage from "@/app/(parent)/files/page";
import { GET as parentRoute } from "@/app/(parent)/files/[id]/route";
import FilesPage from "@/app/staff/(app)/files/page";
import { AddFile } from "@/app/staff/(app)/files/file-forms";
import { GET as staffRoute } from "@/app/staff/(app)/files/[id]/route";
import { POST as uploadRoute } from "@/app/staff/(app)/files/upload/route";
import { moveFileAction, removeFileAction, renameFileAction } from "@/app/staff/(app)/files/actions";
import { CLUB_FILE_MAX_BYTES } from "@/lib/files/club-rules";
import { resetDb, seedGuardian, seedStaff, untilALockIsAwaited } from "../helpers/db";
import { seedClubGroup } from "../helpers/calendar";
import { seedClubFile } from "../helpers/club-files";
import { join, leave } from "../helpers/groups";
import { JPEG, PDF } from "../helpers/message-files";
import { FAMILY_A, FAMILY_B, seedParentIn, seedSignedInParent, type SeededParent } from "../helpers/parent";
import { studentRecord } from "../helpers/volunteer";

/**
 * Club files for groups, slice F2 (docs/superpowers/specs/2026-12-22-club-files-design.md, section 8, issue #426): which
 * family may see one, on every way to it, and what staff choose. tests/integration/parent-isolation.test.ts renders
 * every parent page with a file for each family's own group.
 */
vi.setConfig({ testTimeout: 30_000 });
const A1 = FAMILY_A.students[0]!.qboId, A2 = FAMILY_A.students[1]!.qboId, B1 = FAMILY_B.students[0]!.qboId;
const NOBODY = "00000000-0000-4000-8000-000000000000";
const NOT_FROM_PAGE = "That didn't go through. Reload the page and try again.";
const ask = (id: string) => parentRoute(new Request(`http://localhost/files/${id}`), { params: Promise.resolve({ id }) });
/** Everything an answer says: its status, its headers and its body. */
const whole = async (r: Response) => [r.status, Object.fromEntries(r.headers), await r.text()];
const audits = (action: string) => db.select().from(auditLog).where(eq(auditLog.action, action)).orderBy(asc(auditLog.id));
const forIds = async () => (await db.select({ groupId: clubFileGroup.groupId }).from(clubFileGroup)).map((r) => r.groupId).sort();

/** Sends what a form would: the bytes, the query's pairs in order. */
async function send(query: [string, string][], bytes: Uint8Array = PDF) {
  asStaff(keeper);
  const res = await uploadRoute(new Request(`http://localhost/staff/files/upload?${new URLSearchParams(query)}`, { method: "POST",
    headers: { "content-type": "application/octet-stream", origin: new URL(env.APP_URL).origin, "content-length": String(bytes.byteLength) }, body: bytes as Uint8Array<ArrayBuffer> }));
  return { status: res.status, body: await res.json() as { ok: true; message: string } | { ok: false; errors: string[] } };
}
const add = (name: string, groups: string[]) => send([["file", `${name}.pdf`], ["name", name], ["audience", "groups"], ...groups.map((g) => ["group", g] as [string, string])]);
const sees = async (id: string) => {
  const listed = (await renderPage(ClubFilesPage)).includes(`href="/files/${id}"`), opened = (await ask(id)).status === 200;
  expect(listed, "the list and the bytes agree").toBe(opened);
  return opened;
};

/** The props a page hands one of its components, found in what the page returns. */
function propsGiven(node: unknown, type: unknown): Record<string, unknown> | null {
  if (Array.isArray(node)) { for (const n of node) { const found = propsGiven(n, type); if (found) return found; } return null; }
  if (typeof node !== "object" || node === null || !("props" in node)) return null;
  const el = node as { type: unknown; props: Record<string, unknown> };
  return el.type === type ? el.props : propsGiven(Object.values(el.props), type);
}

let keeper: { id: string; name: string; email: string }, a: SeededParent, b: SeededParent, both: ParentIdentity;
/** Drumline holds A's first student, Tubas B's. `both` is a guardian of both families, with A showing. */
let drumline: string, tubas: string;
beforeEach(async () => {
  await resetDb();
  keeper = await seedStaff({ email: "keeper@club.org", name: "Kit Keeper" });
  const [r] = await db.insert(role).values({ key: "files", name: "Files" }).returning();
  await db.insert(roleRule).values({ roleId: r!.id, kind: "include", pattern: "Files.Club.ReadWrite" });
  await db.insert(roleAssignment).values({ roleId: r!.id, staffUserId: keeper.id });
  a = await seedSignedInParent(FAMILY_A);
  b = await seedSignedInParent(FAMILY_B);
  both = (await seedParentIn({ familyQboId: FAMILY_A.family.qboId, name: "Bo Both", email: "bo.both@families.example" })).identity;
  await seedGuardian({ parentId: both.parentId, familyQboId: FAMILY_B.family.qboId, status: "active" });
  drumline = await seedClubGroup("Drumline", [A1]);
  tubas = await seedClubGroup("Tubas", [B1]);
});

describe("which family may see a file for groups", () => {
  it("answers another family exactly as it answers an unknown id, with no bytes, and never lists or hints at the file", async () => {
    const id = await seedClubFile({ name: "Tuba polish", addedBy: keeper.id, groups: [tubas] });
    asParent(a.identity);
    const refused = await whole(await ask(id));
    expect(refused).toEqual(await whole(await ask(NOBODY)));
    expect(refused).toMatchObject([404, { "cache-control": "no-store", "x-content-type-options": "nosniff" }, "Not found"]);
    const page = await renderPage(ClubFilesPage);
    expect(page).toContain("No club files for your family yet.");
    expect(page).not.toMatch(/Tuba/);
    const home = await renderPage(ParentHome);
    expect(home).not.toContain("See club files");
    expect(home).not.toMatch(/Tuba polish/);
    asParent(b.identity);
    expect(new Uint8Array(await (await ask(id)).arrayBuffer())).toEqual(PDF);
    expect(await renderPage(ClubFilesPage)).toContain("Tuba polish");
    expect(await renderPage(ParentHome)).toContain("Tuba polish");
  });

  it("goes by the family showing: a guardian of both opens B's file only once they switch to B", async () => {
    const id = await seedClubFile({ name: "Tuba polish", addedBy: keeper.id, groups: [tubas] });
    expect(both.familyId).toBe(a.identity.familyId);
    asParent(both);
    expect(await sees(id)).toBe(false);
    expect(await renderPage(ParentHome)).not.toContain("Tuba polish");
    asParent({ ...both, familyId: b.identity.familyId });
    expect(await sees(id)).toBe(true);
    expect(await renderPage(ParentHome)).toContain("Tuba polish");
  });

  it("follows the groups as they are now: joining brings a file; leaving, being made inactive or moving family takes it away", async () => {
    const id = await seedClubFile({ name: "Sticks", addedBy: keeper.id, groups: [drumline] });
    const a2 = await studentRecord(A2);
    asParent(a.identity);
    expect(await sees(id)).toBe(true);
    await leave(drumline, A1);
    expect(await sees(id)).toBe(false);
    await join(drumline, A2);
    expect(await sees(id)).toBe(true);
    await db.update(student).set({ active: false }).where(eq(student.id, a2));
    expect(await sees(id)).toBe(false);
    await db.update(student).set({ active: true }).where(eq(student.id, a2));
    expect(await sees(id)).toBe(true);
    await db.update(student).set({ familyId: b.identity.familyId }).where(eq(student.id, a2));
    expect(await sees(id)).toBe(false);
    asParent(b.identity);
    expect(await sees(id)).toBe(true);
  });

  it("gives an inactive family nothing, its own group's file among them", async () => {
    const id = await seedClubFile({ name: "Sticks", addedBy: keeper.id, groups: [drumline] });
    await db.update(family).set({ active: false }).where(eq(family.id, a.identity.familyId));
    asParent(a.identity);
    expect((await ask(id)).status).toBe(404);
    for (const Page of [ClubFilesPage, ParentHome]) expect(await renderPage(Page)).not.toContain("Sticks");
  });

  it("still gives a file for everyone to every family, students in groups or not", async () => {
    const id = await seedClubFile({ name: "Handbook", addedBy: keeper.id });
    await leave(drumline, A1);
    for (const who of [a.identity, b.identity, both]) {
      asParent(who);
      expect(await sees(id)).toBe(true);
      expect(await renderPage(ClubFilesPage)).not.toContain("For ");
    }
  });

  it("names on Home the newest file this family may see, not the club's newest", async () => {
    await seedClubFile({ name: "Handbook", addedBy: keeper.id, position: 1, addedAt: new Date("2027-06-01T12:00:00Z") });
    await seedClubFile({ name: "Sticks", addedBy: keeper.id, position: 2, addedAt: new Date("2027-06-02T12:00:00Z"), groups: [drumline] });
    await seedClubFile({ name: "Tuba polish", addedBy: keeper.id, position: 3, addedAt: new Date("2027-06-03T12:00:00Z"), groups: [tubas] });
    asParent(a.identity);
    const home = await renderPage(ParentHome);
    expect(home).toContain("Sticks");
    expect(home).not.toMatch(/Handbook|Tuba polish|For Drumline/);
  });

  it("names on its row only the groups this family's own students are in", async () => {
    const flags = await seedClubGroup("Color guard", [A2]);
    await seedClubFile({ name: "Bus times", addedBy: keeper.id, groups: [drumline, tubas, flags] });
    asParent(a.identity);
    const mine = await renderPage(ClubFilesPage);
    expect(mine).toContain("For Color guard and Drumline");
    expect(mine).not.toContain("Tubas");
    asParent(b.identity);
    const theirs = await renderPage(ClubFilesPage);
    expect(theirs).toContain("For Tubas");
    expect(theirs).not.toMatch(/Color guard|Drumline/);
    // A group only an inactive student of theirs is in is no longer theirs: the file stays, for the other one.
    await db.update(student).set({ active: false }).where(eq(student.id, await studentRecord(A2)));
    asParent(a.identity);
    const after = await renderPage(ClubFilesPage);
    expect(after).toContain("For Drumline");
    expect(after).not.toContain("Color guard");
  });

  it("keeps an inactive group's files, marked for staff and not for parents, and offers the group for no new one", async () => {
    const id = await seedClubFile({ name: "Sticks", addedBy: keeper.id, groups: [drumline] });
    await db.update(clubGroup).set({ active: false, inactiveSince: "2026-12-01" }).where(eq(clubGroup.id, drumline));
    asParent(a.identity);
    expect(await sees(id)).toBe(true);
    const page = await renderPage(ClubFilesPage);
    expect(page).toContain("For Drumline");
    expect(page).not.toContain("inactive");
    asStaff(keeper);
    expect(await renderPage(FilesPage)).toContain("Drumline (inactive)");
    expect(await add("More sticks", [drumline])).toEqual({ status: 400, body: { ok: false, errors: ["Drumline is inactive now. Untick it, then add this file again."] } });
  });
});

describe("staff choosing who a file is for", () => {
  it("keeps the groups, says so, and audits the audience and the groups' ids", async () => {
    expect(await add("Bus times", [drumline, tubas, drumline])).toEqual({ status: 200, body: { ok: true, message: "Added Bus times. Families in the groups you chose can open it now." } });
    const [f] = await db.select().from(clubFile);
    expect(f).toMatchObject({ name: "Bus times", audience: "groups", position: 1 });
    expect(await forIds()).toEqual([drumline, tubas].sort());
    expect(await audits("files.add")).toMatchObject([{ targetId: f!.id, after: { name: "Bus times", type: "pdf", size: PDF.byteLength, audience: "groups", groupIds: [drumline, tubas] } }]);
    const html = await renderPage(FilesPage);
    expect(html).toContain("Drumline and Tubas");
    expect(html).toContain("Chosen groups");
    expect(html).toContain("This goes to 2 families.");
  });

  it("refuses an add that doesn't say who it's for, no group ticked, an id that isn't a group's and an inactive group, saving nothing", async () => {
    const base: [string, string][] = [["file", "a.pdf"], ["name", "A"]];
    const malformed: [string, string][][] = [base, [...base, ["group", drumline]], [...base, ["audience", "groups"], ["group", "nope"]], [...base, ["audience", "everyone"], ["group", drumline]],
      [...base, ["audience", "groups"], ["audience", "everyone"], ["group", drumline]]];
    for (const q of malformed) expect(await send(q), JSON.stringify(q)).toEqual({ status: 400, body: { ok: false, errors: [NOT_FROM_PAGE] } });
    expect((await send([...base, ["audience", "all"]])).body).toEqual({ ok: false, errors: ["Choose who it's for."] });
    expect((await add("A", [])).body).toEqual({ ok: false, errors: ["Tick at least one group, or choose Everyone."] });
    expect((await add("A", [drumline, NOBODY])).body).toEqual({ ok: false, errors: ["One of the groups ticked isn't there any more. Untick it, then add this file again."] });
    await db.update(clubGroup).set({ active: false, inactiveSince: "2026-12-01" }).where(eq(clubGroup.id, tubas));
    expect((await add("A", [drumline, tubas])).body).toEqual({ ok: false, errors: ["Tubas is inactive now. Untick it, then add this file again."] });
    expect([await db.select().from(clubFile), await db.select().from(clubFileGroup), await audits("files.add")]).toEqual([[], [], []]);
  });

  it("reads the groups again once it holds the lock: one made inactive while the add waited is refused", async () => {
    let waiting: ReturnType<typeof add>;
    await db.transaction(async (tx) => {
      await tx.execute("SELECT pg_advisory_xact_lock(hashtext('booster.club_files'))");
      waiting = add("Sticks", [drumline]);
      await untilALockIsAwaited(15_000, 1);
      await tx.update(clubGroup).set({ active: false, inactiveSince: "2026-12-01" }).where(eq(clubGroup.id, drumline));
    });
    expect((await waiting!).body).toMatchObject({ ok: false, errors: [expect.stringContaining("Drumline is inactive now.")] });
    expect(await db.select().from(clubFile)).toEqual([]);
  });

  it("keeps who it is for through a new copy, a new name and a move, whatever is sent", async () => {
    const id = await seedClubFile({ name: "Sticks", addedBy: keeper.id, position: 1, groups: [drumline] });
    await seedClubFile({ name: "Handbook", addedBy: keeper.id, position: 2 });
    const copy: [string, string][] = [["file", "b.jpg"], ["replace", id], ["revision", "1"]];
    expect((await send([...copy, ["audience", "everyone"]], JPEG)).body).toEqual({ ok: false, errors: [NOT_FROM_PAGE] });
    expect((await send([...copy, ["group", tubas]], JPEG)).body).toEqual({ ok: false, errors: [NOT_FROM_PAGE] });
    expect((await send(copy, JPEG)).body).toMatchObject({ ok: true });
    expect(await renameFileAction(id, 2, "Stick list")).toMatchObject({ ok: true });
    expect(await moveFileAction(id, "down")).toMatchObject({ ok: true });
    const [f] = await db.select().from(clubFile).where(eq(clubFile.id, id));
    expect(f).toMatchObject({ name: "Stick list", type: "jpeg", position: 2, audience: "groups" });
    expect(await forIds()).toEqual([drumline]);
    asParent(b.identity);
    expect(await sees(id)).toBe(false);
  });

  it("takes a removed file's groups with it, kept in the audit row, and leaves the groups", async () => {
    const id = await seedClubFile({ name: "Sticks", addedBy: keeper.id, groups: [drumline] });
    asStaff(keeper);
    expect(await removeFileAction(id)).toMatchObject({ ok: true });
    expect(await forIds()).toEqual([]);
    expect(await db.$count(clubGroup)).toBe(2);
    expect(await audits("files.remove")).toMatchObject([{ targetId: id, before: { name: "Sticks", audience: "groups", groupIds: [drumline] } }]);
  });

  it("counts files for groups toward the 100 MB and the 30 files", async () => {
    for (let i = 1; i <= 10; i++) await seedClubFile({ name: `Big ${i}`, addedBy: keeper.id, position: i, size: CLUB_FILE_MAX_BYTES, groups: [i % 2 ? drumline : tubas] });
    expect((await add("One more", [drumline])).body).toEqual({ ok: false, errors: ["This would take the club's files over 100 MB. Remove one first."] });
    await db.update(clubFile).set({ size: 1 });
    for (let i = 11; i <= 30; i++) await seedClubFile({ name: `Small ${i}`, addedBy: keeper.id, position: i, groups: [tubas] });
    expect((await add("One more", [drumline])).body).toEqual({ ok: false, errors: ["The club already has 30 files. Remove one first."] });
  });

  it("opens every file for staff who keep them, and hands the form counts that name no family", async () => {
    const id = await seedClubFile({ name: "Sticks", addedBy: keeper.id, groups: [drumline] });
    asStaff(keeper);
    expect((await staffRoute(new Request(`http://localhost/staff/files/${id}`), { params: Promise.resolve({ id }) })).status).toBe(200);
    // Read from the form's props, which go to the browser and are never in the page's HTML.
    const given = propsGiven(await FilesPage(), AddFile);
    expect(given).toMatchObject({ families: 2, groups: [{ name: "Drumline", students: 1 }, { name: "Tubas", students: 1 }] });
    const students = (await db.select({ id: student.id }).from(student)).map((s) => s.id);
    expect(students.length).toBeGreaterThan(0);
    for (const secret of [a.identity.familyId, b.identity.familyId, ...students, FAMILY_A.family.name, FAMILY_B.family.name]) expect(JSON.stringify(given)).not.toContain(String(secret));
  });

  it("offers Add a group with no groups yet, only to staff who may add one", async () => {
    await db.update(clubGroup).set({ active: false, inactiveSince: "2026-12-01" });
    asStaff(keeper);
    const html = await renderPage(FilesPage);
    expect(html).toContain("No groups yet.");
    expect(html).not.toContain("Add a group");
    asStaff(await seedStaff({ email: "admin@club.org", name: "Ada Admin", admin: true }));
    expect(await renderPage(FilesPage)).toContain("Add a group");
  });
});
