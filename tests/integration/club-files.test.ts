import { describe, it, expect, beforeEach } from "vitest";
import { asParent, asRefusedStaff, asStaff, pageOutcome, renderPage, signedOut } from "../helpers/signed-in";

import { asc, eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { auditLog, clubFile, family, role, roleAssignment, roleRule } from "@/lib/db/schema";
import { env } from "@/env";
import ParentHome from "@/app/(parent)/page";
import ClubFilesPage from "@/app/(parent)/files/page";
import { GET as parentRoute } from "@/app/(parent)/files/[id]/route";
import FilesPage from "@/app/staff/(app)/files/page";
import { GET as staffRoute } from "@/app/staff/(app)/files/[id]/route";
import { POST as uploadRoute } from "@/app/staff/(app)/files/upload/route";
import { moveFileAction, removeFileAction, renameFileAction } from "@/app/staff/(app)/files/actions";
import { CLUB_FILE_MAX_BYTES } from "@/lib/files/club-rules";
import { menuOf } from "../helpers/menu";
import { resetDb, seedStaff, untilALockIsAwaited } from "../helpers/db";
import { seedSignedInParent, type SeededParent } from "../helpers/parent";
import { seedClubFile } from "../helpers/club-files";
import { DOCX, EXE, HTML, JPEG, PDF, pdfOfSize, SVG } from "../helpers/message-files";

/**
 * Club files, slice F1 (docs/superpowers/specs/2026-12-22-club-files-design.md): staff add, replace, rename, move and
 * remove the files; every parent of an active family opens those for everyone, and nobody else does. Files for groups are in
 * tests/integration/club-file-groups.test.ts.
 */
type Staff = { id: string; name: string; email: string };
const NOBODY = "00000000-0000-4000-8000-000000000000";
const audits = (action: string) => db.select().from(auditLog).where(eq(auditLog.action, action)).orderBy(asc(auditLog.id));
const rows = () => db.select().from(clubFile).orderBy(asc(clubFile.position));
const names = async () => (await rows()).map((f) => f.name);
const askParent = (id: string) => parentRoute(new Request(`http://localhost/files/${id}`), { params: Promise.resolve({ id }) });
const askStaff = (id: string) => staffRoute(new Request(`http://localhost/staff/files/${id}`), { params: Promise.resolve({ id }) });

async function staffWith(email: string, ...patterns: string[]): Promise<Staff> {
  const s = await seedStaff({ email, name: `Staff ${email}` });
  const [r] = await db.insert(role).values({ key: `r-${email}`, name: `Role ${email}` }).returning();
  await db.insert(roleRule).values(patterns.map((pattern) => ({ roleId: r!.id, kind: "include" as const, pattern })));
  await db.insert(roleAssignment).values({ roleId: r!.id, staffUserId: s.id });
  return s;
}

type Sent = { origin?: string | null; length?: string | null; body?: BodyInit };
/** Sends a file as the page's form does: its bytes, and the rest in the query string, from the portal's own page. */
async function send(bytes: Uint8Array, query: Record<string, string>, o: Sent = {}) {
  const headers = new Headers({ "content-type": "application/octet-stream" });
  const origin = o.origin === undefined ? new URL(env.APP_URL).origin : o.origin;
  if (origin !== null) headers.set("origin", origin);
  const length = o.length === undefined ? String(bytes.byteLength) : o.length;
  if (length !== null) headers.set("content-length", length);
  const res = await uploadRoute(new Request(`http://localhost/staff/files/upload?${new URLSearchParams(query)}`,
    { method: "POST", headers, body: o.body ?? (bytes as Uint8Array<ArrayBuffer>), duplex: "half" } as RequestInit));
  expect(res.headers.get("cache-control")).toBe("no-store");
  return { status: res.status, body: await res.json() as { ok: true; message: string } | { ok: false; errors: string[] } };
}
const add = (name: string, bytes: Uint8Array = PDF, file = `${name}.pdf`, o?: Sent) => send(bytes, { file, name, audience: "everyone" }, o);
const replace = (id: string, revision: number, bytes: Uint8Array, file = "new.pdf") => send(bytes, { file, replace: id, revision: String(revision) });

let keeper: Staff, a: SeededParent;
beforeEach(async () => {
  await resetDb();
  keeper = await staffWith("keeper@club.org", "Files.Club.ReadWrite");
  a = await seedSignedInParent();
  signedOut();
});

describe("adding a file", () => {
  it("puts it at the top with its bytes and what they are, audited with its name, type and size", async () => {
    asStaff(keeper);
    expect(await add("Uniform care", DOCX, "care.docx")).toEqual({ status: 200, body: { ok: true, message: "Added Uniform care. Every family can open it now." } });
    expect(await add("  Band\nhandbook ")).toMatchObject({ status: 200 });
    const [top, next] = await rows();
    expect(top).toMatchObject({ name: "Band handbook", type: "pdf", size: PDF.byteLength, position: 1, revision: 1, addedBy: keeper.id, replacedAt: null });
    expect(new Uint8Array(top!.bytes)).toEqual(PDF);
    expect(next).toMatchObject({ name: "Uniform care", type: "docx", position: 2 });
    expect(await audits("files.add")).toMatchObject([{ actorId: keeper.id, targetId: next!.id }, { targetId: top!.id, permission: "Files.Club.ReadWrite", after: { name: "Band handbook", type: "pdf", size: PDF.byteLength, audience: "everyone", groupIds: [] } }]);
  });

  it("refuses nobody, a parent, and staff without the permission in the same words before the body is read, the last audited, and another site's page", async () => {
    const refused = { status: 403, body: { ok: false, errors: ["That didn't go through. Please try again. If it keeps happening, sign out and back in."] } };
    expect(await add("A")).toEqual(refused);
    asRefusedStaff();
    expect(await add("A")).toEqual(refused);
    asParent(a.identity);
    expect(await add("A")).toEqual(refused);
    signedOut();
    const poster = await staffWith("poster@club.org", "Messages.Post.ReadWrite", "Roster.Read");
    asStaff(poster);
    let pulled = false;
    const watched = new ReadableStream<Uint8Array>({ pull(c) { pulled = true; c.enqueue(PDF); c.close(); } }, { highWaterMark: 0 });
    expect(await add("A", PDF, "a.pdf", { body: watched })).toEqual(refused);
    expect(pulled).toBe(false);
    expect(await audits("access.refused")).toMatchObject([{ actorId: poster.id, permission: "Files.Club.ReadWrite" }]);
    asStaff(keeper);
    for (const origin of ["https://elsewhere.example", null]) expect(await add("A", PDF, "a.pdf", { origin })).toEqual(refused);
    expect(await rows()).toEqual([]);
  });

  it("refuses a file over 10 MB by its length, unread, one longer than it said and one with no length", async () => {
    asStaff(keeper);
    let pulled = false;
    const never = new ReadableStream<Uint8Array>({ pull() { pulled = true; } }, { highWaterMark: 0 });
    expect(await add("Huge", PDF, "huge.pdf", { length: String(CLUB_FILE_MAX_BYTES + 1), body: never })).toEqual({ status: 413, body: { ok: false, errors: ["huge.pdf is over 10 MB. Make it smaller, or share it another way."] } });
    expect(pulled).toBe(false);
    expect(await add("Sneaky", PDF, "a.pdf", { length: "4" })).toMatchObject({ status: 400 });
    expect(await add("Unsized", PDF, "a.pdf", { length: null })).toMatchObject({ status: 411 });
    expect(await rows()).toEqual([]);
  });

  it("refuses a renamed program, an SVG, a page named .pdf and an empty file, a name that is empty or too long, and a request not from the form", async () => {
    asStaff(keeper);
    for (const [file, bytes] of [["minutes.pdf", EXE], ["logo.svg", SVG], ["form.pdf", HTML]] as const) {
      expect(await add("A", bytes, file), file).toMatchObject({ status: 400, body: { errors: [expect.stringContaining(`${file} isn't a picture`)] } });
    }
    expect((await add("A", new Uint8Array(), "empty.pdf")).body).toEqual({ ok: false, errors: ["empty.pdf is empty."] });
    expect((await add("  \n ")).body).toEqual({ ok: false, errors: ["Type the name families will see."] });
    expect((await add("x".repeat(121))).body).toEqual({ ok: false, errors: ["Keep the name to 120 characters."] });
    const id = await seedClubFile({ name: "Kept", addedBy: keeper.id });
    for (const q of [{ name: "A", audience: "everyone" }, { file: "a.pdf" }, { file: "a.pdf", name: "A", audience: "everyone", replace: id, revision: "1" }, { file: "a.pdf", replace: "nope", revision: "1" }, { file: "a.pdf", replace: id }] as Record<string, string>[]) {
      if (q.replace === id && !q.name) q.revision = "x";
      expect(await send(PDF, q), JSON.stringify(q)).toMatchObject({ status: 400, body: { errors: ["That didn't go through. Reload the page and try again."] } });
    }
    expect(await names()).toEqual(["Kept"]);
    expect(await audits("files.add")).toEqual([]);
  });

  it("holds at most 30 files", async () => {
    for (let i = 1; i <= 30; i++) await seedClubFile({ name: `File ${i}`, addedBy: keeper.id, position: i });
    asStaff(keeper);
    expect((await add("One more")).body).toEqual({ ok: false, errors: ["The club already has 30 files. Remove one first."] });
    expect(await rows()).toHaveLength(30);
  });

  it("holds at most 100 MB in all, a replacement counted in place of the old copy, and two staff at once counted one after the other", async () => {
    // Room for exactly one more PDF.
    for (let i = 1; i <= 9; i++) await seedClubFile({ name: `Big ${i}`, addedBy: keeper.id, position: i, size: CLUB_FILE_MAX_BYTES });
    const last = await seedClubFile({ name: "Big 10", addedBy: keeper.id, position: 10, size: CLUB_FILE_MAX_BYTES - PDF.byteLength });
    asStaff(keeper);
    let both: Promise<Awaited<ReturnType<typeof add>>[]>;
    await db.transaction(async (tx) => {
      await tx.execute("SELECT pg_advisory_xact_lock(hashtext('booster.club_files'))");
      both = Promise.all([add("First"), add("Second")]);
      await untilALockIsAwaited(15_000, 2);
    });
    const answers = (await both!).map((r) => r.body);
    expect(answers.filter((r) => r.ok)).toHaveLength(1);
    expect(answers.filter((r) => !r.ok)).toEqual([{ ok: false, errors: ["This would take the club's files over 100 MB. Remove one first."] }]);
    expect((await rows()).reduce((n, f) => n + f.size, 0)).toBe(100 * 1024 * 1024);
    // One byte more than the old copy is over; the old copy's own size isn't.
    const [added] = await rows();
    expect((await replace(added!.id, 1, pdfOfSize(PDF.byteLength + 1))).body).toMatchObject({ ok: false, errors: [expect.stringContaining("over 100 MB")] });
    expect((await replace(added!.id, 1, PDF)).body).toMatchObject({ ok: true });
    expect((await replace(last, 1, pdfOfSize(2000))).body).toMatchObject({ ok: true });
  });
});

describe("changing the list", () => {
  it("replaces a file in place: the same address, name and place, the old bytes gone, a page out of date refused", async () => {
    await seedClubFile({ name: "Parking map", addedBy: keeper.id, position: 1 });
    const id = await seedClubFile({ name: "Handbook", addedBy: keeper.id, position: 2 });
    asStaff(keeper);
    expect((await replace(id, 1, JPEG, "scan.jpg")).body).toEqual({ ok: true, message: "Replaced Handbook. Families get the new copy from now on." });
    const [, f] = await rows();
    expect(f).toMatchObject({ id, name: "Handbook", type: "jpeg", size: JPEG.byteLength, position: 2, revision: 2, replacedBy: keeper.id });
    expect(new Uint8Array(f!.bytes)).toEqual(JPEG);
    expect(await rows()).toHaveLength(2);
    asParent(a.identity);
    expect(new Uint8Array(await (await askParent(id)).arrayBuffer())).toEqual(JPEG);
    asStaff(keeper);
    const stale = { ok: false, errors: ["Someone changed this file since you opened the page. Reload it and try again."] };
    expect((await replace(id, 1, PDF)).body).toEqual(stale);
    expect(await renameFileAction(id, 1, "Old page")).toEqual(stale);
    expect((await replace(NOBODY, 1, PDF)).body).toEqual({ ok: false, errors: ["That file isn't there any more. Reload the page."] });
    expect(await audits("files.replace")).toMatchObject([{ targetId: id, before: { name: "Handbook", type: "pdf" }, after: { name: "Handbook", type: "jpeg", size: JPEG.byteLength } }]);
  });

  it("changes a name, moves a file and removes one, each audited; the ends of the list and wrong arguments refused", async () => {
    const one = await seedClubFile({ name: "One", addedBy: keeper.id, position: 1 }), two = await seedClubFile({ name: "Two", addedBy: keeper.id, position: 2 });
    asStaff(keeper);
    expect(await renameFileAction(two, 1, " Second ")).toEqual({ ok: true, message: "Saved. Families see it as Second." });
    expect(await renameFileAction(two, 2, "Second")).toMatchObject({ ok: true });
    expect(await renameFileAction(two, 2, "  ")).toEqual({ ok: false, errors: ["Type the name families will see."] });
    expect(await moveFileAction(two, "up")).toEqual({ ok: true, message: "Moved Second up: 1 of 2 now." });
    expect(await names()).toEqual(["Second", "One"]);
    expect(await moveFileAction(two, "up")).toMatchObject({ ok: false });
    expect(await moveFileAction(one, "down")).toMatchObject({ ok: false });
    expect(await removeFileAction(one)).toEqual({ ok: true, message: "Removed One. Families can't open it any more." });
    expect(await removeFileAction(one)).toMatchObject({ ok: false });
    expect(await names()).toEqual(["Second"]);
    for (const bad of [renameFileAction("x", 2, "N"), renameFileAction(two, "2", "N"), renameFileAction(two, 2, 7), moveFileAction(two, "sideways"), moveFileAction(null, "up"), removeFileAction({})]) {
      expect(await bad).toEqual({ ok: false, errors: ["That didn't go through. Reload the page and try again."] });
    }
    expect(await audits("files.rename")).toMatchObject([{ targetId: two, before: { name: "Two" }, after: { name: "Second", type: "pdf", size: PDF.byteLength } }]);
    expect(await audits("files.move")).toMatchObject([{ targetId: two, after: { name: "Second", way: "up" } }]);
    expect(await audits("files.remove")).toMatchObject([{ targetId: one, before: { name: "One", type: "pdf", size: PDF.byteLength, audience: "everyone", groupIds: [] } }]);
  });

  it("refuses each press to staff without the permission", async () => {
    const id = await seedClubFile({ name: "One", addedBy: keeper.id });
    asStaff(await staffWith("poster@club.org", "Messages.Post.ReadWrite"));
    for (const press of [() => renameFileAction(id, 1, "N"), () => moveFileAction(id, "up"), () => removeFileAction(id)]) await expect(press()).rejects.toThrow("Not allowed");
    expect(await pageOutcome(FilesPage)).toMatchObject({ redirect: "/refused" });
    expect(await names()).toEqual(["One"]);
  });
});

describe("the staff page", () => {
  it("lists the files in families' order, each with its menu, Move up gray on the first and Move down on the last, and how much is used", async () => {
    const top = await seedClubFile({ name: "Packing <list>", addedBy: keeper.id, position: 1, size: 3 * 1024 * 1024 });
    await seedClubFile({ name: "Map", addedBy: keeper.id, position: 2, type: "jpeg", bytes: JPEG, size: 1024 * 1024 });
    asStaff(keeper);
    const html = await renderPage(FilesPage);
    expect(html).toContain("Packing &lt;list&gt;");
    expect(html).toContain(`href="/staff/files/${top}"`);
    expect(html.indexOf("Packing")).toBeLessThan(html.indexOf(">Map<"));
    // One menu for each, the same entries in the same order, the one its place rules out gray.
    expect(menuOf(html, "Packing &lt;list&gt;")).toEqual(["Replace this file", "Change the name", "Move up (not now)", "Move down", "Remove this file"]);
    expect(menuOf(html, "Map")).toEqual(["Replace this file", "Change the name", "Move up", "Move down (not now)", "Remove this file"]);
    expect(html).toContain("Using 4 MB of 100 MB.");
    for (const words of ["Add a file", "Who it&#x27;s for", "Replace this file", "Change the name", "Remove this file"]) expect(html).toContain(words);
  });

  it("opens a file for staff who may keep files, a picture inline and the rest as attachment.<ext>, and sends anyone else away with no bytes", async () => {
    const pdf = await seedClubFile({ name: 'Hand"book', addedBy: keeper.id }), pic = await seedClubFile({ name: "Map", addedBy: keeper.id, type: "jpeg", bytes: JPEG });
    asStaff(keeper);
    const r = await askStaff(pdf);
    expect(Object.fromEntries(r.headers)).toMatchObject({ "content-type": "application/pdf", "content-disposition": 'attachment; filename="attachment.pdf"', "cache-control": "no-store", "x-content-type-options": "nosniff" });
    expect(new Uint8Array(await r.arrayBuffer())).toEqual(PDF);
    expect((await askStaff(pic)).headers.get("content-disposition")).toBe('inline; filename="attachment.jpg"');
    for (const bad of [NOBODY, "nope"]) expect((await askStaff(bad)).status).toBe(404);
    asStaff(await staffWith("poster@club.org", "Messages.Post.ReadWrite"));
    const refused = await askStaff(pdf);
    expect(refused.headers.get("location")).toMatch(/\/refused$/);
    expect(await refused.text()).toBe("");
    signedOut();
    expect((await askStaff(pdf)).headers.get("location")).toMatch(/\/staff\/sign-in$/);
  });
});

describe("what parents see", () => {
  it("lists every file in staff's order, a picture to open and the rest to download, and never who added it", async () => {
    asParent(a.identity);
    expect(await renderPage(ClubFilesPage)).toContain("No club files for your family yet.");
    expect(await renderPage(ParentHome)).not.toContain("Club files");
    const old = await seedClubFile({ name: "Handbook", addedBy: keeper.id, position: 2, addedAt: new Date("2027-06-02T12:00:00Z"), replacedAt: new Date("2027-07-20T12:00:00Z") });
    const map = await seedClubFile({ name: "Stadium map", addedBy: keeper.id, position: 1, type: "jpeg", bytes: JPEG, addedAt: new Date("2027-06-03T12:00:00Z") });
    const html = await renderPage(ClubFilesPage);
    expect(html.indexOf("Stadium map")).toBeLessThan(html.indexOf("Handbook"));
    expect(html).toMatch(new RegExp(`href="/files/${old}"[^>]*>Download<span class="visually-hidden"> Handbook`));
    expect(html).toMatch(new RegExp(`href="/files/${map}"[^>]*>Open<span class="visually-hidden"> Stadium map`));
    expect(html).toContain("Updated ");
    expect(html).toContain("Added ");
    expect(html).not.toContain(keeper.name);
    // Home names the one added or updated last, not the first in the list.
    const home = await renderPage(ParentHome);
    expect(home).toContain("See club files");
    expect(home).toContain("Handbook");
    expect(home).not.toContain("Stadium map");
  });

  it("opens a file for a parent of an active family, no-store and with a fixed name, unaudited", async () => {
    const id = await seedClubFile({ name: 'Hand"book', addedBy: keeper.id });
    const before = await db.$count(auditLog);
    asParent(a.identity);
    const r = await askParent(id);
    expect(r.status).toBe(200);
    expect(Object.fromEntries(r.headers)).toMatchObject({ "content-type": "application/pdf", "content-disposition": 'attachment; filename="attachment.pdf"', "cache-control": "no-store", "x-content-type-options": "nosniff" });
    expect(new Uint8Array(await r.arrayBuffer())).toEqual(PDF);
    expect(await db.$count(auditLog)).toBe(before);
  });

  it("answers nobody, staff, a parent of an inactive family and an unknown id with one 404 and no bytes", async () => {
    const id = await seedClubFile({ name: "Handbook", addedBy: keeper.id });
    const answers = [await askParent(id)];
    asStaff(keeper);
    answers.push(await askParent(id));
    signedOut();
    asParent(a.identity);
    answers.push(await askParent(NOBODY), await askParent("nope"));
    await db.update(family).set({ active: false }).where(eq(family.id, a.identity.familyId));
    answers.push(await askParent(id));
    for (const r of answers) {
      expect([r.status, await r.text(), r.headers.get("cache-control"), r.headers.get("x-content-type-options")]).toEqual([404, "Not found", "no-store", "nosniff"]);
    }
    // And its pages show the not-set-up box and no file.
    for (const Page of [ClubFilesPage, ParentHome]) expect(await renderPage(Page)).not.toContain("Handbook");
  });
});
