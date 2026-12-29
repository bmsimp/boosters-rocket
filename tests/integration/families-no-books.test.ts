import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const who = vi.hoisted(() => ({ staff: null as null | { door: "staff"; staffUserId: string; name: string; email: string } }));
vi.mock("@/lib/auth/identity", () => ({
  getStaffIdentity: async () => who.staff, hasStaffSession: async () => Boolean(who.staff),
  getParentIdentity: async () => null, getParentState: async () => ({ status: "none" }), hasParentSession: async () => false,
}));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "cf-connecting-ip": "203.0.113.41" }), cookies: async () => ({ get: () => undefined }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => { throw Object.assign(new Error("NEXT_REDIRECT"), { url }); },
  notFound: () => { throw Object.assign(new Error("NEXT_NOT_FOUND"), { notFound: true }); },
  usePathname: () => "/staff/roster",
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ refresh: () => undefined, push: () => undefined }),
}));

import { renderToStaticMarkup } from "react-dom/server";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { auditLog, family, guardian, parent, setting, student, writeQueue } from "@/lib/db/schema";
import RosterPage from "@/app/staff/(app)/roster/page";
import RosterEntryPage from "@/app/staff/(app)/roster/[id]/page";
import { activateFamilyAction, activateStudentAction, addStudentAction, addStudentHereAction, createAction, deactivateHereAction, moveAction, renameHereAction } from "@/app/staff/(app)/roster/write-actions";
import { createAndLinkAction, deactivateAction, deactivateLinkedAction, giveUpAction, renameLinkedAction, tryAgainAction } from "@/plugins/quickbooks/families/write-actions";
import { addGuardianAction } from "@/app/staff/(app)/parents/actions";
import { setRequireStudents } from "@/lib/parents/switches";
import { ACTIVE_AGAIN_COPY, returnWords } from "@/lib/families/active-again";
import { addFamilyByHand, BY_HAND_COPY, changeByHand, makeActiveByHand } from "@/lib/families/by-hand";
import { BY_HAND, howToAdd } from "@/lib/families/how-to-add";
import { accountingOn } from "@/plugins";
import { asAppFamilyId, type AppFamilyId } from "@/lib/families/ids";
import { accountingOff, resetDb, seedStaff } from "../helpers/db";
import { staffWith } from "../helpers/roster-writes";
import { rowNamed } from "../helpers/table";

// Families and students with no books (stage 5's slice P2, docs/superpowers/specs/2026-11-28-accounting-plugin-design.md
// section 2): with no accounting plugin on, staff run the roster by hand from the Families pages. Each change saves at
// once with its audit row, and nothing leaves the portal. With QuickBooks on, adding goes the way it went
// (tests/integration/families-by-hand.test.ts and the other roster tests, which run with QuickBooks on).

const audits = async (action: string) => (await db.select().from(auditLog)).filter((r) => r.action === action);
const familyNamed = async (name: string) => (await db.select().from(family).where(eq(family.name, name)))[0]!;
const studentNamed = async (name: string) => (await db.select().from(student).where(eq(student.name, name)))[0]!;
const list = async (q?: string, show?: string) => renderToStaticMarkup(await RosterPage({ searchParams: Promise.resolve({ ...(q && { q }), ...(show && { show }) }) }));
const entry = async (id: AppFamilyId) => renderToStaticMarkup(await RosterEntryPage({ params: Promise.resolve({ id: String(id) }) }));
const admin = { actor: { door: "staff" as const, id: null, label: "admin@club.org" }, ip: null, permission: "Settings.Parents.ReadWrite" };

let fetched: ReturnType<typeof vi.spyOn>;
beforeEach(async () => {
  await resetDb();
  await accountingOff();
  const s = await seedStaff({ email: "registrar@club.org", name: "Reg Istrar", admin: true });
  who.staff = { door: "staff", staffUserId: s.id, name: s.name, email: s.email };
  // Nothing leaves the portal: no request to QuickBooks, the relay or anyone else.
  fetched = vi.spyOn(globalThis, "fetch");
});
afterEach(() => {
  expect(fetched).not.toHaveBeenCalled();
  fetched.mockRestore();
});

describe("how a family is added", () => {
  it("is QuickBooks' way while it is on, and the core's by hand while no books are kept", async () => {
    expect(await howToAdd()).toBe(BY_HAND);
    await db.update(setting).set({ value: ["quickbooks"] }).where(eq(setting.key, "plugins.on"));
    expect((await accountingOn())?.key).toBe("quickbooks");
    expect(await howToAdd()).not.toBe(BY_HAND);
    expect(await howToAdd()).toBe((await accountingOn())!.slots["families.howToAdd"]);
  });
});

describe("with no books, staff", () => {
  it("add a family, audited, sending nothing, and are refused a name another active family has", async () => {
    expect(await createAction("none", "family", "  Rivera   Family ")).toEqual({ ok: true, message: "Added Rivera Family. Add its students and guardians on its page." });
    const f = await familyNamed("Rivera Family");
    expect(f.active).toBe(true);
    const [row] = await audits("roster.family.added");
    expect(row).toMatchObject({ door: "staff", permission: "Roster.Family.ReadWrite", targetType: "family", targetId: String(f.id),
      after: { familyId: String(f.id), name: "Rivera Family", role: "family", books: "none" } });
    expect(await createAction("none", "family", "rivera family")).toEqual({ ok: false, offer: "rivera family (2)",
      errors: ["Another family is called “rivera family”, and every family's name must be different. You could use “rivera family (2)” instead."] });
    expect(await createAction("none", "family", "   ")).toEqual({ ok: false, errors: ["Enter a name."] });
    // A colon is QuickBooks' rule, not the portal's.
    expect((await createAction("none", "family", "Rivera: Smith")).ok).toBe(true);
    // A member is the books' idea.
    expect(await createAction("none", "member", "Solo")).toEqual({ ok: false, errors: [BY_HAND_COPY.familyOnly] });
    expect(await db.select().from(writeQueue)).toEqual([]);
  });

  it("add, rename and make inactive a student, and rename and make inactive a family with its students", async () => {
    await createAction("none", "family", "Chen Family");
    const f = await familyNamed("Chen Family");
    // Either of the family page's forms adds the portal's student.
    expect(await addStudentHereAction("none", String(f.id), "Mei Chen")).toEqual({ ok: true, message: "Added Mei Chen to Chen Family." });
    expect(await addStudentAction("none", String(f.id), "Li Chen")).toEqual({ ok: true, message: "Added Li Chen to Chen Family." });
    const mei = await studentNamed("Mei Chen");
    expect(mei.familyId).toEqual(f.id);
    expect((await audits("roster.student.added")).map((r) => r.after)).toEqual([
      { studentId: String(mei.id), familyId: String(f.id), name: "Mei Chen", books: "none" }, expect.objectContaining({ name: "Li Chen" })]);

    expect(await renameHereAction("none", "student", String(mei.id), "Mei L. Chen")).toEqual({ ok: true, message: "Renamed Mei Chen to Mei L. Chen." });
    expect(await renameHereAction("none", "family", String(f.id), "The Chens")).toEqual({ ok: true, message: "Renamed Chen Family to The Chens." });
    expect(await renameHereAction("none", "family", String(f.id), "The Chens")).toEqual({ ok: false, errors: [BY_HAND_COPY.alreadyNamed] });
    expect((await audits("roster.record.renamed")).map((r) => r.after)).toEqual([
      { kind: "student", studentId: String(mei.id), familyId: String(f.id), name: "Mei L. Chen", books: "none" },
      { kind: "family", familyId: String(f.id), name: "The Chens", books: "none" }]);

    expect(await deactivateHereAction("none", "student", String(mei.id))).toEqual({ ok: true, message: "Made Mei L. Chen inactive." });
    expect(await renameHereAction("none", "student", String(mei.id), "Again")).toEqual({ ok: false, errors: [BY_HAND_COPY.inactive] });
    expect(await deactivateHereAction("none", "family", String(f.id))).toEqual({ ok: true, message: "Made The Chens inactive, with its student." });
    expect((await db.select().from(student).where(eq(student.familyId, f.id))).map((s) => s.active)).toEqual([false, false]);
    expect((await audits("roster.record.made_inactive")).map((r) => r.targetType)).toEqual(["student", "family"]);
    expect(await addStudentHereAction("none", String(f.id), "Late")).toEqual({ ok: false, errors: [BY_HAND_COPY.inactive] });
    expect(await db.select().from(writeQueue)).toEqual([]);
  });

  it("move a student, with the move's follow-ups, and say what it did to who signs in", async () => {
    await setRequireStudents(true, admin);
    await createAction("none", "family", "From Family");
    await createAction("none", "family", "To Family");
    const from = await familyNamed("From Family"), to = await familyNamed("To Family");
    expect(await addStudentHereAction("none", String(from.id), "Sam")).toEqual({ ok: true,
      message: "Added Sam to From Family. From Family has an active student now, so its guardians can sign in to it." });
    const sam = await studentNamed("Sam");
    expect(await moveAction("none", String(sam.id), String(to.id))).toEqual({ ok: true,
      message: "Moved Sam to To Family. From Family has no active student now, so its guardians can't sign in to it until it has one again. To Family has an active student now, so its guardians can sign in to it." });
    expect((await studentNamed("Sam")).familyId).toEqual(to.id);
    expect((await audits("roster.record.moved"))[0]!.after).toEqual({ kind: "student", studentId: String(sam.id), familyId: String(to.id), fromFamilyId: String(from.id), books: "none" });
    expect((await audits("roster.student.move.followed"))[0]!.after).toMatchObject({ studentId: String(sam.id), formsMoved: 0, placesGivenUp: 0 });
    expect(await moveAction("none", String(sam.id), String(to.id))).toEqual({ ok: false, errors: [BY_HAND_COPY.alreadyThere] });
    expect(await moveAction("none", String(sam.id), "00000000-0000-4000-8000-000000000000")).toEqual({ ok: false, errors: [BY_HAND_COPY.notToFamily] });
  });

  it("add a guardian to a family the portal keeps", async () => {
    await createAction("none", "family", "Ortiz Family");
    const f = await familyNamed("Ortiz Family");
    const r = await addGuardianAction(String(f.id), "Ana Ortiz", "ana@example.com");
    expect(r.ok).toBe(true);
    expect((await db.select().from(guardian).where(eq(guardian.familyId, f.id)))).toHaveLength(1);
    // Its save's event (records.events) has no handler with no books: nothing is queued for any books.
    expect(await db.select().from(writeQueue)).toEqual([]);
  });

  it("are refused, changing nothing, once the books were turned on after the page was drawn", async () => {
    await createAction("none", "family", "Kim Family");
    const f = await familyNamed("Kim Family");
    await db.update(setting).set({ value: ["quickbooks"] }).where(eq(setting.key, "plugins.on"));
    const op = { actor: { door: "staff" as const, id: who.staff!.staffUserId, label: who.staff!.email }, ip: null, permission: "Roster.Family.ReadWrite" };
    expect(await addFamilyByHand({ role: "family", name: "Late Family", typeQboId: null }, op)).toEqual({ ok: false, errors: [BY_HAND_COPY.booksOn] });
    expect(await changeByHand({ op: "rename_family", familyId: String(f.id), name: "Changed" }, op)).toEqual({ ok: false, errors: [BY_HAND_COPY.booksOn] });
    expect((await familyNamed("Kim Family")).name).toBe("Kim Family");
    expect(await audits("roster.record.renamed")).toEqual([]);
  });

  it("are offered none of QuickBooks' own presses, which are refused as every guard refuses (stage 5's slice P9), changing nothing", async () => {
    await createAction("none", "family", "Ng Family");
    const f = await familyNamed("Ng Family");
    await expect(createAndLinkAction("none", String(f.id))).rejects.toThrow("Not allowed");
    await expect(deactivateAction("none", "10", "0")).rejects.toThrow("Not allowed");
    await expect(tryAgainAction("00000000-0000-4000-8000-000000000000")).rejects.toThrow("Not allowed");
    await expect(giveUpAction("00000000-0000-4000-8000-000000000000", "note")).rejects.toThrow("Not allowed");
    // A page drawn while QuickBooks was on: its forms for a linked record are refused too, and nothing is renamed.
    await expect(renameLinkedAction("none", "family", String(f.id), "The Ngs")).rejects.toThrow("Not allowed");
    await expect(deactivateLinkedAction("none", "family", String(f.id))).rejects.toThrow("Not allowed");
    expect((await familyNamed("Ng Family")).active).toBe(true);
  });

  it("are refused for ids that name no record", async () => {
    const nobody = "00000000-0000-4000-8000-000000000000";
    expect(await addStudentHereAction("none", nobody, "X")).toEqual({ ok: false, errors: [BY_HAND_COPY.gone] });
    expect(await renameHereAction("none", "student", nobody, "X")).toEqual({ ok: false, errors: [BY_HAND_COPY.gone] });
    expect(await deactivateHereAction("none", "family", nobody)).toEqual({ ok: false, errors: [BY_HAND_COPY.gone] });
  });
});

describe("with no books, staff make a record active again (issue #254)", () => {
  const NOBODY = "00000000-0000-4000-8000-000000000000";
  /** A family with these students and guardians, then made inactive with them all. */
  async function goneFamily(name: string, students: string[], guardians: string[] = []) {
    await createAction("none", "family", name);
    const f = await familyNamed(name);
    for (const s of students) await addStudentHereAction("none", String(f.id), s);
    for (const g of guardians) expect((await addGuardianAction(String(f.id), g, `${g.toLowerCase().replace(/ /g, ".")}@example.com`)).ok).toBe(true);
    expect((await deactivateHereAction("none", "family", String(f.id))).ok).toBe(true);
    return f;
  }
  const activeOf = async (id: AppFamilyId) => Object.fromEntries((await db.select().from(student).where(eq(student.familyId, id))).map((s) => [s.name, s.active]));

  it("bring a family back with only the students ticked, audited in one row, saying who can sign in", async () => {
    const f = await goneFamily("Oak Family", ["Amy Oak", "Bo Oak"], ["Ana Oak", "Ben Oak", "Cy Oak"]);
    // A blocked person and a removed guardian don't come back.
    await db.update(parent).set({ blocked: true }).where(eq(parent.name, "Ben Oak"));
    const [cy] = await db.select().from(parent).where(eq(parent.name, "Cy Oak"));
    await db.update(guardian).set({ status: "disabled", disabledReason: "removed" }).where(eq(guardian.parentId, cy!.id));
    expect((await returnWords(f.id)).family).toEqual({ some: "Ana Oak will be able to sign in to it again, while parent sign-ins are on.", none: "Ana Oak will be able to sign in to it again, while parent sign-ins are on." });
    const amy = await studentNamed("Amy Oak");
    expect(await activateFamilyAction("none", String(f.id), [String(amy.id)], null)).toEqual({ ok: true, message: "Made Oak Family active again, with Amy Oak. Ana Oak can sign in to it again, while parent sign-ins are on." });
    expect((await familyNamed("Oak Family")).active).toBe(true);
    expect(await activeOf(f.id)).toEqual({ "Amy Oak": true, "Bo Oak": false });
    const rows = await audits("roster.record.made_active");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ door: "staff", permission: "Roster.Family.ReadWrite", targetType: "family", targetId: String(f.id), before: { active: false },
      after: { kind: "family", familyId: String(f.id), students: [String(amy.id)], signinsHeld: false, books: "none" } });
    // Then the other student, alone.
    const bo = await studentNamed("Bo Oak");
    expect(await activateStudentAction("none", String(bo.id))).toEqual({ ok: true, message: "Made Bo Oak active again." });
    expect(await activeOf(f.id)).toEqual({ "Amy Oak": true, "Bo Oak": true });
    expect((await audits("roster.record.made_active"))[1]).toMatchObject({ targetType: "student", targetId: String(bo.id), after: { kind: "student", studentId: String(bo.id), familyId: String(f.id), books: "none" } });
    expect(await db.select().from(writeQueue)).toEqual([]);
  });

  it("are refused a student before the family, a record active already, and students who aren't this family's, changing nothing", async () => {
    const f = await goneFamily("Oak Family", ["Amy Oak"]), other = await goneFamily("Elm Family", ["Eve Elm"]);
    const amy = await studentNamed("Amy Oak"), eve = await studentNamed("Eve Elm");
    expect(await activateStudentAction("none", String(amy.id))).toEqual({ ok: false, errors: [ACTIVE_AGAIN_COPY.familyFirst] });
    for (const ids of [[String(eve.id)], [String(amy.id), String(eve.id)], [NOBODY]]) {
      expect(await activateFamilyAction("none", String(f.id), ids, null)).toEqual({ ok: false, errors: [ACTIVE_AGAIN_COPY.students] });
    }
    expect((await activateFamilyAction("none", String(f.id), ["x"], null)).ok).toBe(false);
    expect((await activateFamilyAction("none", String(f.id), "all" as unknown as string[], null)).ok).toBe(false);
    expect(await activateFamilyAction("none", NOBODY, [], null)).toEqual({ ok: false, errors: [BY_HAND_COPY.gone] });
    expect(await activateStudentAction("none", NOBODY)).toEqual({ ok: false, errors: [BY_HAND_COPY.gone] });
    expect((await familyNamed("Oak Family")).active).toBe(false);
    expect(await activeOf(other.id)).toEqual({ "Eve Elm": false });
    expect(await audits("roster.record.made_active")).toEqual([]);
    // The same press twice, from a page left open: the second changes nothing.
    expect((await activateFamilyAction("none", String(f.id), [String(amy.id)], null)).ok).toBe(true);
    expect(await activateFamilyAction("none", String(f.id), [String(amy.id)], null)).toEqual({ ok: false, errors: [ACTIVE_AGAIN_COPY.already] });
    expect(await activateStudentAction("none", String(amy.id))).toEqual({ ok: false, errors: [ACTIVE_AGAIN_COPY.already] });
    expect(await audits("roster.record.made_active")).toHaveLength(1);
  });

  it("are refused a family whose name another active family holds now, and bring it back under the free name offered", async () => {
    const f = await goneFamily("Oak: Family", ["Amy Oak"]);
    await createAction("none", "family", "oak: family");
    const amy = await studentNamed("Amy Oak");
    const refused = await activateFamilyAction("none", String(f.id), [String(amy.id)], null);
    expect(refused).toEqual({ ok: false, offer: "Oak: Family (2)", errors: ["Another family is called “Oak: Family”, and every family's name must be different. You could use “Oak: Family (2)” instead."] });
    expect(await activeOf(f.id)).toEqual({ "Amy Oak": false });
    expect(await activateFamilyAction("none", String(f.id), [String(amy.id)], "Oak: Family (2)")).toEqual({ ok: true,
      message: "Made Oak: Family active again as Oak: Family (2), with Amy Oak. It has no guardian who can sign in." });
    expect(await familyNamed("Oak: Family (2)")).toMatchObject({ id: f.id, active: true });
    expect((await audits("roster.record.renamed"))[0]).toMatchObject({ before: { name: "Oak: Family" }, after: { name: "Oak: Family (2)", books: "none" } });
  });

  it("read that nobody signs in with no active student while the students rule is in force, and that a student opens the family", async () => {
    await setRequireStudents(true, admin);
    const f = await goneFamily("Oak Family", ["Amy Oak", "Bo Oak"], ["Ana Oak"]);
    expect((await returnWords(f.id)).family).toEqual({ some: "Ana Oak will be able to sign in to it again, while parent sign-ins are on.",
      none: "Nobody can sign in to it until it has an active student." });
    expect(await activateFamilyAction("none", String(f.id), [], null)).toEqual({ ok: true,
      message: "Made Oak Family active again. It has no active student, so its guardians can't sign in to it until it has one." });
    expect((await returnWords(f.id)).student).toBe("Oak Family will have an active student again, so Ana Oak will be able to sign in to it, while parent sign-ins are on.");
    expect(await activateStudentAction("none", String((await studentNamed("Amy Oak")).id))).toEqual({ ok: true,
      message: "Made Amy Oak active again. Oak Family has an active student now, so Ana Oak can sign in to it, while parent sign-ins are on." });
    expect((await returnWords(f.id)).student).toBeNull();
    expect(await activateStudentAction("none", String((await studentNamed("Bo Oak")).id))).toEqual({ ok: true, message: "Made Bo Oak active again." });
  });

  it("keep a sign-in hold the family has, said, and set none", async () => {
    const f = await goneFamily("Oak Family", ["Amy Oak"], ["Ana Oak"]);
    const at = new Date("2026-12-01T12:00:00Z");
    await db.update(family).set({ signinHeldAt: at }).where(eq(family.id, f.id));
    expect((await returnWords(f.id)).family.some).toBe("Its sign-ins are still held, so its guardians can't sign in to it yet.");
    expect(await activateFamilyAction("none", String(f.id), [], null)).toEqual({ ok: true, message: "Made Oak Family active again. Its sign-ins are still held, so its guardians can't sign in to it yet." });
    expect(await activateStudentAction("none", String((await studentNamed("Amy Oak")).id))).toEqual({ ok: true,
      message: "Made Amy Oak active again. Oak Family's sign-ins are still held, so its guardians can't sign in to it yet." });
    expect((await familyNamed("Oak Family")).signinHeldAt).toEqual(at);
    const free = await goneFamily("Elm Family", [], ["Eve Elm"]);
    await activateFamilyAction("none", String(free.id), [], null);
    expect((await familyNamed("Elm Family")).signinHeldAt).toBeNull();
  });

  it("are refused once the books were turned on since the page was drawn", async () => {
    const f = await goneFamily("Oak Family", ["Amy Oak"]);
    await db.update(setting).set({ value: ["quickbooks"] }).where(eq(setting.key, "plugins.on"));
    const op = { actor: { door: "staff" as const, id: who.staff!.staffUserId, label: who.staff!.email }, ip: null, permission: "Roster.Family.ReadWrite" };
    expect(await makeActiveByHand({ familyId: String(f.id), studentIds: [], name: null }, op)).toEqual({ ok: false, errors: [BY_HAND_COPY.booksOn] });
    expect((await activateFamilyAction("none", String(f.id), [], null)).ok).toBe(false);
    expect((await activateStudentAction("none", String((await studentNamed("Amy Oak")).id))).ok).toBe(false);
    expect((await familyNamed("Oak Family")).active).toBe(false);
    expect(await audits("roster.record.made_active")).toEqual([]);
  });

  it("are offered it on an inactive family's page, no box ticked, and on an inactive student's row, and nobody else is", async () => {
    const f = await goneFamily("Oak Family", ["Amy Oak"], ["Ana Oak"]);
    const gone = await entry(f.id);
    for (const words of ["This family is inactive", "Make active again", "Make Oak Family active again", "Students to make active too", "Ana Oak will be able to sign in to it again, while parent sign-ins are on."]) expect(gone).toContain(words);
    expect(gone).not.toContain("checked=");
    expect(rowNamed(gone, "Amy Oak")).toEqual(["Amy Oak", "Not shown while inactive", "Inactive"]);
    expect(gone).not.toMatch(/QuickBooks|the books|customer/i);
    await activateFamilyAction("none", String(f.id), [], null);
    const back = await entry(f.id);
    expect(back).not.toContain("This family is inactive");
    expect(rowNamed(back, "Amy Oak")![3]).toMatch(/^Change this student: Amy OakRename, move or make inactiveMake active again/);
    // Someone who may see the roster but not change it is offered neither, and refused.
    const reader = await staffWith("reader@club.org", ["Roster.Read"]);
    who.staff = { door: "staff", staffUserId: reader.id, name: "Reader", email: reader.email };
    expect(await entry(f.id)).not.toContain("Make active again");
    await expect(activateStudentAction("none", String((await studentNamed("Amy Oak")).id))).rejects.toThrow("Not allowed");
    await expect(activateFamilyAction("none", String(f.id), [], null)).rejects.toThrow("Not allowed");
  });
});

describe("the Families pages with no books", () => {
  it("list every family with its counts and standing, find by name, and offer adding one, naming no books", async () => {
    await createAction("none", "family", "Rivera Family");
    await createAction("none", "family", "Chen Family");
    const rivera = await familyNamed("Rivera Family");
    await addStudentHereAction("none", String(rivera.id), "Leo Rivera");
    await addGuardianAction(String(rivera.id), "Ana Rivera", "ana@example.com");
    await deactivateHereAction("none", "family", String((await familyNamed("Chen Family")).id));
    const html = await list();
    expect(rowNamed(html, "Rivera Family")).toEqual(["Rivera Family", "1", "1", "Active"]);
    expect(rowNamed(html, "Chen Family")).toBeUndefined(); // inactive: a press away
    expect(rowNamed(await list("", "inactive"), "Chen Family")).toEqual(["Chen Family", "0", "0", "Inactive"]);
    expect(html).toContain(`href="/staff/roster/${rivera.id}"`);
    expect(html).toContain("Add a family");
    expect(html).not.toMatch(/QuickBooks|the books|customer/i);
    const found = await list("RIVER");
    expect(found).toContain("Rivera Family");
    expect(found).not.toContain("Chen Family");
    expect(await list("<b>")).toContain("No family matches &quot;&lt;b&gt;&quot;");
  });

  it("show a family's students, its changes and its sign-ins, recording the read first, naming no books", async () => {
    await createAction("none", "family", "Rivera Family");
    const f = await familyNamed("Rivera Family");
    await addStudentHereAction("none", String(f.id), "Leo Rivera");
    await addGuardianAction(String(f.id), "Ana Rivera", "ana@example.com");
    const html = await entry(f.id);
    expect(rowNamed(html, "Leo Rivera")!.slice(0, 3)).toEqual(["Leo Rivera", "None", "Active"]);
    expect(rowNamed(html, "Leo Rivera")![3]).toMatch(/^Change this student: Leo Rivera/); // the row's one menu, its Drawer after it
    for (const words of ["Change the family", "Rename or make Rivera Family inactive", "Add a student", "Change Leo Rivera", "Portal sign-ins", "Ana Rivera", "Add a guardian"]) expect(html).toContain(words);
    expect(html).not.toMatch(/QuickBooks|the books|customer|invoice|buy-out/i);
    expect((await audits("roster.family.read")).map((r) => r.targetId)).toEqual([String(f.id)]);
  });

  it("answer not found for an address that names no family", async () => {
    await expect(entry(asAppFamilyId("00000000-0000-4000-8000-000000000000"))).rejects.toMatchObject({ notFound: true });
    expect(await audits("roster.family.read")).toEqual([]);
  });
});
