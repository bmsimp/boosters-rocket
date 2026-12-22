import { describe, it, expect, beforeEach } from "vitest";
import { asc, eq } from "drizzle-orm";
import { asRefusedStaff, asStaff, renderPage, signedOut } from "../helpers/signed-in";
import { db } from "@/lib/db/client";
import { auditLog, clubGroup, family, guardian, parent, requirement, role, roleAssignment, roleRule, student } from "@/lib/db/schema";
import { clubToday } from "@/lib/settings/club";
import { GET as rosterRoute } from "@/app/staff/(app)/roster/download/route";
import { GET as groupRoute } from "@/app/staff/(app)/calendar/groups/[id]/download/route";
import { GET as progressRoute } from "@/app/staff/(app)/seasons/progress/[requirementId]/download/route";
import RosterPage from "@/app/staff/(app)/roster/page";
import CalendarGroupPage from "@/app/staff/(app)/calendar/groups/[id]/page";
import RequirementProgressPage from "@/app/staff/(app)/seasons/progress/[requirementId]/page";
import { recordOfCustomer } from "../helpers/app-records";
import { accountingOff, resetDb, seedGuardian, seedParent, seedStaff } from "../helpers/db";
import { FAMILY_A, FAMILY_B, PERSON_ADDRESS, seedTwoFamilies, type SeededParent } from "../helpers/parent";
import { seedRosterRead, storeShape } from "../helpers/roster-cache";
import { BAND_CAMP, TRIP_DEPOSIT } from "../helpers/season";

/**
 * Download this list (issue #341): the roster, a group and a requirement's progress as CSV files. Each checks its page's
 * own permission first, audits the download with counts and no name, and holds only what the reader may have: never a
 * staff note, a waiver's reason, an amount or a mailing address, a phone only for Parents.ReadWrite, and never a
 * guardian whose sign-in for the family has ended.
 */
type Staff = { id: string; name: string; email: string };
const NOBODYS = "5d0c2b7e-0000-4000-8000-00000000c0de";
const audits = (action: string) => db.select().from(auditLog).where(eq(auditLog.action, action)).orderBy(asc(auditLog.id));
const DOWNLOADS = ["roster.list.downloaded", "calendar.group.downloaded", "season.progress.downloaded"];
const downloadsAudited = async () => (await Promise.all(DOWNLOADS.map(audits))).flat();

async function staffWith(email: string, ...patterns: string[]): Promise<Staff> {
  const s = await seedStaff({ email, name: email.split("@")[0] });
  const [r] = await db.insert(role).values({ key: `r-${email}`, name: `Role ${email}` }).returning();
  await db.insert(roleRule).values(patterns.map((pattern) => ({ roleId: r!.id, kind: "include" as const, pattern })));
  await db.insert(roleAssignment).values({ roleId: r!.id, staffUserId: s.id });
  return s;
}

const roster = (q = "") => rosterRoute(new Request(`http://localhost/staff/roster/download${q}`));
const group = (id: string) => groupRoute(new Request(`http://localhost/staff/calendar/groups/${id}/download`), { params: Promise.resolve({ id }) });
const progress = (id: string, q = "") => progressRoute(new Request(`http://localhost/staff/seasons/progress/${id}/download${q}`), { params: Promise.resolve({ requirementId: id }) });

/** A file's rows as cells, its header first. Every cell is quoted, and none here holds a line break. */
async function rowsOf(res: Response): Promise<string[][]> {
  expect(res.status).toBe(200);
  const text = (await res.text()).replace(/^\uFEFF/, "");
  return text.split("\r\n").filter(Boolean).map((line) => [...line.matchAll(/"((?:[^"]|"")*)"/g)].map((m) => m[1]!.replaceAll('""', '"')));
}
const requirementNamed = async (title: string) => (await db.select({ id: requirement.id }).from(requirement).where(eq(requirement.title, title)))[0]!.id;
const groupOf = async (p: SeededParent) => (await db.select({ id: clubGroup.id, name: clubGroup.name }).from(clubGroup)).find((g) => p.markers.includes(g.name))!.id;

let a: SeededParent, b: SeededParent, reader: Staff, keeper: Staff;
const [A1, A2] = FAMILY_A.students.map((s) => s.name) as [string, string], [B1, B2] = FAMILY_B.students.map((s) => s.name) as [string, string];
const AF = FAMILY_A.family.name, BF = FAMILY_B.family.name, AP = FAMILY_A.parent, BP = FAMILY_B.parent;

beforeEach(async () => {
  await resetDb();
  ({ a, b } = await seedTwoFamilies());
  reader = await staffWith("reader@club.example", "Roster.Read", "Season.Progress.Read");
  keeper = await staffWith("keeper@club.example", "Roster.Read", "Season.Progress.Read", "Parents.ReadWrite", "Finance.Balance.Read");
  signedOut();
});

describe("who may download a list", () => {
  it("checks the session and the page's own permission first, and answers anyone else with no rows", async () => {
    const g = await groupOf(a), r = await requirementNamed("Handbook read");
    const all = [() => roster(), () => group(g), () => progress(r)];
    for (const ask of all) {
      signedOut();
      const out = await ask();
      expect([out.status, new URL(out.headers.get("location")!).pathname, out.headers.get("cache-control"), await out.text()]).toEqual([307, "/staff/sign-in", "no-store", ""]);
      asRefusedStaff();
      expect(new URL((await ask()).headers.get("location")!).pathname).toBe("/refused");
    }
    const seasonOnly = await staffWith("season@club.example", "Season.Progress.Read"), rosterOnly = await staffWith("roster@club.example", "Roster.Read");
    asStaff(seasonOnly);
    for (const ask of [() => roster(), () => group(g)]) expect(new URL((await ask()).headers.get("location")!).pathname).toBe("/refused");
    asStaff(rosterOnly);
    expect(new URL((await progress(r)).headers.get("location")!).pathname).toBe("/refused");
    // An unknown id tells someone refused nothing: they are refused before it is looked up.
    expect(new URL((await progress(NOBODYS)).headers.get("location")!).pathname).toBe("/refused");
    expect((await audits("access.refused")).map((x) => x.permission)).toEqual(["Roster.Read", "Roster.Read", "Season.Progress.Read", "Season.Progress.Read"]);
    expect(await downloadsAudited()).toEqual([]);
  });

  it("answers Not found for an unknown group or requirement, with no download audited", async () => {
    asStaff(keeper);
    for (const id of [NOBODYS, "not-an-id"]) for (const ask of [group, progress]) {
      const res = await ask(id);
      expect([res.status, res.headers.get("cache-control"), await res.text()]).toEqual([404, "no-store", "Not found"]);
    }
    expect(await downloadsAudited()).toEqual([]);
  });
});

describe("the roster's file", () => {
  it("has a line for each active student and for an active family with none, with each guardian's name and email, sent uncached", async () => {
    await db.insert(family).values({ name: "Zimmer Family", active: true });
    await db.insert(family).values({ name: "Left Family", active: false });
    await db.update(student).set({ active: false }).where(eq(student.id, await recordOfCustomer(FAMILY_B.students[1]!.qboId, "student")));
    asStaff(reader);
    const res = await roster();
    expect(Object.fromEntries(["content-type", "content-disposition", "cache-control", "x-content-type-options"].map((h) => [h, res.headers.get(h)]))).toEqual({
      "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="roster-${await clubToday()}.csv"`, "cache-control": "no-store", "x-content-type-options": "nosniff" });
    expect(await rowsOf(res)).toEqual([
      ["Student", "Family", "Guardian 1", "Guardian 1 email"],
      [A1, AF, AP.name, AP.email], [A2, AF, AP.name, AP.email], [B1, BF, BP.name, BP.email], ["", "Zimmer Family", "", ""],
    ]);
    const [row] = await audits("roster.list.downloaded");
    expect(row).toMatchObject({ actorId: reader.id, permission: "Roster.Read", targetType: "roster", targetId: null, after: { lines: 4, searched: false, guardians: true, phones: false } });
  });

  it("follows the page's search, and keeps what was typed out of the audit log", async () => {
    await seedRosterRead(); // the page lists nothing until QuickBooks has been read
    asStaff(reader);
    expect(await renderPage(RosterPage, { searchParams: { q: "bracken" } })).toContain('href="/staff/roster/download?q=bracken"');
    expect((await rowsOf(await roster("?q=bracken"))).slice(1).map((r) => r[0])).toEqual([B1, B2]);
    const [row] = await audits("roster.list.downloaded");
    expect(row!.after).toEqual({ lines: 2, searched: true, guardians: true, phones: false });
    expect(await renderPage(RosterPage, { searchParams: { q: "nobody at all" } })).not.toContain("Download this list");
  });

  it("leaves out a guardian whose sign-in for the family has ended, and one who is blocked", async () => {
    const seedIn = async (name: string, o: { blocked?: boolean; ended?: boolean }) => {
      const p = await seedParent({ name, blocked: o.blocked });
      await seedGuardian({ parentId: p.id, familyId: a.identity.familyId, ...(o.ended ? { status: "disabled" as const, disabledReason: "removed" as const } : {}) });
    };
    await seedIn("Ended Guardian", { ended: true });
    await seedIn("Blocked Guardian", { blocked: true });
    await seedIn("Second Guardian", {});
    asStaff(keeper);
    const rows = await rowsOf(await roster());
    expect(rows[0]).toEqual(["Student", "Family", "Guardian 1", "Guardian 1 email", "Guardian 1 phone", "Guardian 2", "Guardian 2 email", "Guardian 2 phone"]);
    expect(rows[1]).toEqual([A1, AF, AP.name, AP.email, AP.phone, "Second Guardian", "second.guardian@example.com", ""]);
    expect(JSON.stringify(rows)).not.toMatch(/Ended|Blocked/i);
    // Sign-ins only on hold are paused, not ended: the family's guardians stay in the list.
    await db.update(family).set({ signinHeldAt: new Date() }).where(eq(family.id, a.identity.familyId));
    expect(await rowsOf(await roster())).toEqual(rows);
  });

  it("gives phones only to a reader who holds Parents.ReadWrite: each guardian's own, or the family's where the books keep the details there", async () => {
    await db.update(family).set({ phone: "210-555-0199" }).where(eq(family.id, a.identity.familyId));
    asStaff(keeper);
    expect((await rowsOf(await roster()))[1]).toEqual([A1, AF, AP.name, AP.email, AP.phone]);
    expect((await rowsOf(await group(await groupOf(a))))[1]).toEqual([A1, AF, AP.name, AP.email, AP.phone]);
    expect((await rowsOf(await progress(await requirementNamed("Handbook read"))))[1]).toEqual([AF, "Done", "Done", AP.name, AP.email, AP.phone]);
    asStaff(reader);
    const phones = [AP.phone, BP.phone, "210-555-0199"];
    const without = async () => { for (const text of [await (await roster()).text(), await (await group(await groupOf(a))).text(), await (await progress(await requirementNamed("Handbook read"))).text()]) {
      expect(text).not.toMatch(/phone/i);
      for (const p of phones) expect(text).not.toContain(p);
    } };
    await without();
    await storeShape({ kind: "layered", familyTypeId: "F", studentTypeId: "S", parentTypeId: null });
    asStaff(keeper);
    const rows = await rowsOf(await roster());
    expect(rows.slice(0, 2)).toEqual([["Student", "Family", "Family phone", "Guardian 1", "Guardian 1 email"], [A1, AF, "210-555-0199", AP.name, AP.email]]);
    asStaff(reader);
    await without();
  });

  it("makes a cell a spreadsheet would run into text", async () => {
    await db.update(student).set({ name: '=HYPERLINK("http://evil.example")' }).where(eq(student.id, await recordOfCustomer(FAMILY_A.students[0]!.qboId, "student")));
    await db.update(parent).set({ name: "+1 Guardian", phone: "+1 512 555 0171" }).where(eq(parent.id, a.identity.parentId));
    asStaff(keeper);
    const row = (await rowsOf(await roster())).find((r) => r[0]!.includes("HYPERLINK"))!;
    expect(row).toEqual([`'=HYPERLINK("http://evil.example")`, AF, "'+1 Guardian", AP.email, "'+1 512 555 0171"]);
  });
});

describe("a group's file", () => {
  it("has its active students alone, with their families and guardians, and its page has the button", async () => {
    const id = await groupOf(b);
    asStaff(reader);
    expect(await renderPage(CalendarGroupPage, { params: { id } })).toContain(`href="/staff/calendar/groups/${id}/download"`);
    const res = await group(id.toUpperCase()); // the audit row names the record as it is stored, however the address was typed
    expect(res.headers.get("content-disposition")).toBe(`attachment; filename="group-${await clubToday()}.csv"`);
    expect(await rowsOf(res)).toEqual([["Student", "Family", "Guardian 1", "Guardian 1 email"], [B1, BF, BP.name, BP.email]]);
    const [row] = await audits("calendar.group.downloaded");
    expect(row).toMatchObject({ actorId: reader.id, permission: "Roster.Read", targetType: "club_group", targetId: id, after: { lines: 1, searched: false, guardians: true, phones: false } });
    await db.update(student).set({ active: false }).where(eq(student.id, await recordOfCustomer(FAMILY_B.students[0]!.qboId, "student")));
    expect(await rowsOf(await group(id))).toHaveLength(1);
    expect(await renderPage(CalendarGroupPage, { params: { id } })).not.toContain("Download this list");
  });
});

describe("a requirement's file", () => {
  it("says who is done, who isn't and who is waived, with guardians only for a reader who holds Roster.Read", async () => {
    const fitting = await requirementNamed("Uniform fitting attended"), trailer = await requirementNamed("Trailer key returned QB82");
    asStaff(await staffWith("season@club.example", "Season.Progress.Read", "Parents.ReadWrite"));
    const res = await progress(fitting);
    expect(res.headers.get("content-disposition")).toBe(`attachment; filename="requirement-progress-${await clubToday()}.csv"`);
    expect(await rowsOf(res)).toEqual([["Student", "Family", "Status", "Where it stands"],
      [A1, AF, "Done", "Done"], [A2, AF, "Not done", "Not done yet"], [B1, BF, "Not done", "Not done yet"], [B2, BF, "Done", "Done"]]);
    expect(await rowsOf(await progress(trailer))).toEqual([["Family", "Status", "Where it stands"], [BF, "Waived", "Waived"]]);
    asStaff(reader);
    expect(await rowsOf(await progress(trailer))).toEqual([["Family", "Status", "Where it stands", "Guardian 1", "Guardian 1 email"], [BF, "Waived", "Waived", BP.name, BP.email]]);
    expect((await rowsOf(await progress(fitting, "?q=barnaby"))).slice(1).map((r) => r[0])).toEqual([B1]);
    expect(await renderPage(RequirementProgressPage, { params: { requirementId: fitting }, searchParams: { q: "barnaby" } })).toContain(`href="/staff/seasons/progress/${fitting}/download?q=barnaby"`);
    expect((await audits("season.progress.downloaded")).map((x) => [x.targetType, x.targetId, x.after])).toEqual([
      ["requirement", fitting, { lines: 4, searched: false, guardians: false, phones: false }], ["requirement", trailer, { lines: 1, searched: false, guardians: false, phones: false }],
      ["requirement", trailer, { lines: 1, searched: false, guardians: true, phones: false }], ["requirement", fitting, { lines: 1, searched: true, guardians: true, phones: false }]]);
  });

  it("holds no amount for a payment, by the books or by hand, even for a reader who may see what families owe", async () => {
    const trip = await requirementNamed(TRIP_DEPOSIT), camp = await requirementNamed(BAND_CAMP);
    asStaff(keeper);
    expect((await rowsOf(await progress(trip))).slice(1).map((r) => r.slice(0, 3))).toEqual([[AF, "Done", "Paid"], [BF, "Not done", "Not paid yet"]]);
    await accountingOff();
    await db.update(requirement).set({ owedCents: 15000 }).where(eq(requirement.id, trip));
    // The page itself says what is owed; the file doesn't.
    expect(await renderPage(RequirementProgressPage, { params: { requirementId: trip } })).toContain("$150.00 owed");
    for (const id of [trip, camp]) expect(await (await progress(id)).text()).not.toMatch(/\$|owed|150|40\.00|35\.00/);
    expect((await rowsOf(await progress(trip))).at(-1)!.slice(0, 3)).toEqual([BF, "Not done", "Not paid yet"]);
  });
});

describe("every file", () => {
  it("holds no staff note, waiver reason or mailing address, and is the same with QuickBooks on and with no books", async () => {
    asStaff(keeper);
    const requirements = await db.select({ id: requirement.id }).from(requirement);
    const everything = async () => [await (await roster()).text(), await (await group(await groupOf(a))).text(), await (await group(await groupOf(b))).text(),
      ...(await Promise.all(requirements.map(async (r) => (await progress(r.id)).text())))];
    const on = await everything();
    const never = [...a.season!.staffOnly, ...b.season!.staffOnly, ...Object.values(PERSON_ADDRESS).flatMap((v) => (typeof v === "string" ? [v] : Object.values(v as Record<string, string>))).filter((v) => v.length > 3)];
    expect(never.length).toBeGreaterThan(6);
    for (const text of on) for (const secret of never) expect(text).not.toContain(secret);
    await accountingOff();
    const off = await everything();
    for (const text of off) for (const secret of never) expect(text).not.toContain(secret);
    expect(off.slice(0, 3)).toEqual(on.slice(0, 3));
    expect(await renderPage(RosterPage)).toContain('href="/staff/roster/download"');
    // No name in any row the downloads wrote.
    const rows = JSON.stringify((await downloadsAudited()).map((r) => r.after));
    for (const name of [AF, BF, A1, B1, AP.name, BP.email]) expect(rows).not.toContain(name);
    expect(await db.select().from(guardian)).not.toHaveLength(0);
  });
});
