import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const who = vi.hoisted(() => ({ staff: null as null | { door: "staff"; staffUserId: string; name: string; email: string } }));
vi.mock("@/lib/auth/identity", () => ({
  getStaffIdentity: async () => who.staff, hasStaffSession: async () => Boolean(who.staff),
  getParentIdentity: async () => null, getParentState: async () => ({ status: "none" }), hasParentSession: async () => false,
}));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "cf-connecting-ip": "203.0.113.41" }), cookies: async () => ({ get: () => undefined }) }));
const redrawn = vi.hoisted(() => ({ count: 0 }));
vi.mock("next/cache", () => ({ revalidatePath: () => { redrawn.count++; } }));
// What happens in the portal just after a family of the file is saved, before the next.
const between = vi.hoisted(() => ({ run: null as null | (() => Promise<unknown>) }));
vi.mock("@/lib/families/by-hand", async (original) => {
  const real = await original<typeof import("@/lib/families/by-hand")>();
  return { ...real, addImportedFamily: async (...a: Parameters<typeof real.addImportedFamily>) => {
    const made = await real.addImportedFamily(...a);
    await between.run?.();
    return made;
  } };
});
vi.mock("next/navigation", () => ({
  redirect: (url: string) => { throw Object.assign(new Error("NEXT_REDIRECT"), { url }); },
  notFound: () => { throw Object.assign(new Error("NEXT_NOT_FOUND"), { notFound: true }); },
  usePathname: () => "/staff/roster/import", useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ refresh: () => undefined, push: () => undefined }),
}));

import { renderToStaticMarkup } from "react-dom/server";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { auditLog, family, guardian, parent, setting, student, writeQueue } from "@/lib/db/schema";
import ImportFamiliesPage from "@/app/staff/(app)/roster/import/page";
import RosterPage from "@/app/staff/(app)/roster/page";
import { checkFileAction, saveFamiliesAction } from "@/app/staff/(app)/roster/import/actions";
import { createAction, renameHereAction } from "@/app/staff/(app)/roster/write-actions";
import { addGuardianAction } from "@/app/staff/(app)/parents/actions";
import { BY_HAND_COPY } from "@/lib/families/by-hand";
import { FILE_COPY, FILE_MAX } from "@/lib/families/import-file";
import { IMPORT_COPY, type Review } from "@/lib/families/import-review";
import { accountingOff, resetDb, seedStaff } from "../helpers/db";
import { seedParentSettings } from "../helpers/roster-cache";

// Add families from a spreadsheet (docs/superpowers/specs/2026-12-21-spreadsheet-import-design.md, section 8): the review and
// its save, through the page's own actions, in a club with no books.

const HEAD = "Family,Student,Guardian 1,Guardian 1 email,Guardian 2,Guardian 2 email";
const file = (...lines: string[]) => new Blob([[HEAD, ...lines].join("\r\n")]);
const audits = async (action: string) => (await db.select().from(auditLog)).filter((r) => r.action === action);
const activeNames = async () => (await db.select().from(family).where(eq(family.active, true))).map((f) => f.name).sort();
const parentAt = async (email: string) => (await db.select().from(parent).where(eq(parent.email, email)))[0];
const familyNamed = async (name: string) => (await db.select().from(family).where(eq(family.name, name)))[0]!;
async function check(f: Blob): Promise<Review> {
  const r = await checkFileAction(f);
  if (!r.ok) throw new Error(r.errors.join(" "));
  return r.review;
}
const save = (f: Blob, r: Review, ids: string[]) => saveFamiliesAction(f, r.pressId, r.seal, ids);
const ids = (fs: { id: string }[]) => fs.map((f) => f.id);
const NOTHING = { families: 0, students: 0, guardians: 0 };
const booksOn = () => db.update(setting).set({ value: ["quickbooks"] }).where(eq(setting.key, "plugins.on"));

const RIVERA = ["Rivera Family,Maya Rivera,Alex Rivera,alex@example.com,Sam Rivera,sam@example.com", "Rivera Family,Leo Rivera,,,,"];
const BROOKS = "Brooks Family,Theo Brooks,Kim Brooks,kim@example.com,,";

let fetched: ReturnType<typeof vi.spyOn>;
beforeEach(async () => {
  await resetDb();
  await accountingOff();
  const s = await seedStaff({ email: "registrar@club.org", name: "Reg Istrar", admin: true });
  who.staff = { door: "staff", staffUserId: s.id, name: s.name, email: s.email };
  redrawn.count = 0;
  between.run = null;
  fetched = vi.spyOn(globalThis, "fetch");
});
afterEach(async () => {
  expect(fetched).not.toHaveBeenCalled(); // nothing leaves the portal
  fetched.mockRestore();
  expect(await db.select().from(writeQueue)).toEqual([]);
});

describe("the review", () => {
  it("saves nothing, and sorts families into rows to fix, look first, ready and already there", async () => {
    await createAction("none", "family", "Park Family");
    await createAction("none", "family", "Nguyen Family");
    await addGuardianAction(String((await familyNamed("Park Family")).id), "Dana Ortiz", "dana@example.com");
    const before = await activeNames();
    const r = await check(file(...RIVERA, "Ortiz Family,Nico Ortiz,D. Ortiz,DANA@example.com,,", "park family,Joon Park,,,,", "Nguyen Family,,,,,", "Chen Family,Mei Chen,Li Chen,,,"));
    expect(r.counts).toEqual({ families: 5, students: 5, guardians: 3 });
    expect(r.problems).toEqual([{ rows: [7], family: "Chen Family", what: FILE_COPY.noEmail("Guardian 1") }]);
    expect(r.leftOut).toBe(1);
    expect(r.look).toMatchObject([{ name: "Ortiz Family", guardians: [{ email: "dana@example.com", known: { name: "Dana Ortiz", families: ["Park Family"] } }] }]);
    expect(r.ready).toMatchObject([{ name: "Rivera Family", students: ["Maya Rivera", "Leo Rivera"], guardians: [{ email: "alex@example.com", known: null }, { email: "sam@example.com", known: null }] }]);
    expect(r.already.map((f) => [f.name, f.noGuardians])).toEqual([["Park Family", false], ["Nguyen Family", true]]);
    expect(await activeNames()).toEqual(before);
    // Audited with the person it named, and nothing of the file. No person's id reaches the page.
    const dana = (await parentAt("dana@example.com"))!;
    expect((await audits("roster.import.checked")).map((a) => a.after)).toEqual([{ people: [dana.id] }]);
    expect(JSON.stringify(r)).not.toContain(dana.id);
  });

  it("isn't audited when it names nobody the portal knows", async () => {
    await check(file(...RIVERA));
    expect(await audits("roster.import.checked")).toEqual([]);
  });

  it("makes a blocked person's address a row to fix, and shows one address in two families as one person", async () => {
    await db.insert(parent).values({ name: "Bly Block", email: "bly@example.com", blocked: true });
    const r = await check(file("Block Family,Bo Block,Bly Block,bly@example.com,,", "One Family,Al,Kim Brooks,kim@example.com,,", "Two Family,Bea,Kim Brooks,kim@example.com,,"));
    expect(r.problems).toEqual([{ rows: [2], family: "Block Family", what: IMPORT_COPY.blocked("bly@example.com") }]);
    expect(r.ready.map((f) => [f.name, f.guardians[0]!.alsoIn])).toEqual([["One Family", ["Two Family"]], ["Two Family", ["One Family"]]]);
  });

  it("says whom a save would welcome, as an add would", async () => {
    await db.insert(parent).values({ name: "Old Hand", email: "old@example.com", welcomedAt: new Date() });
    const f = file("Old Family,Ann,Old Hand,old@example.com,New Hand,new@example.com", "Bare Family,,Una Bare,una@example.com,,");
    const welcomes = (r: Review) => [...r.look, ...r.ready].flatMap((x) => x.guardians.map((g) => [g.email, g.welcome]));
    expect((await check(f)).welcomesOn).toBe(false);
    await seedParentSettings({ signin: true, welcome: true, requireActiveStudents: true });
    const on = await check(f);
    expect(on.welcomesOn).toBe(true);
    expect(welcomes(on)).toEqual([["old@example.com", false], ["new@example.com", true], ["una@example.com", false]]); // a family with no student waits for one
  });

  it("says someone owed a welcome that was held back gets it by this family, and not one whose is on its way", async () => {
    await seedParentSettings({ signin: true, welcome: true, requireActiveStudents: true });
    await createAction("none", "family", "Bare Family");
    await addGuardianAction(String((await familyNamed("Bare Family")).id), "Una Bare", "una@example.com");
    expect(await parentAt("una@example.com")).toMatchObject({ welcomeOwed: true, welcomedAt: null });
    const f = file("New Family,Ann,Una Bare,una@example.com,,");
    expect((await check(f)).look[0]!.guardians[0]!.welcome).toBe(true);
    await db.insert(student).values({ familyId: (await familyNamed("Bare Family")).id, name: "Bea Bare", active: true });
    expect((await check(f)).look[0]!.guardians[0]!.welcome).toBe(false);
  });
});

describe("the save", () => {
  it("adds the ticked families whole, with their guardians and audit rows, and owes welcomes by the add's rule", async () => {
    await seedParentSettings({ signin: true, welcome: true, requireActiveStudents: false });
    const f = file(...RIVERA, BROOKS, "Left Family,Lee,,,,");
    const r = await check(f);
    expect(await save(f, r, ids(r.ready.slice(0, 2)))).toEqual({ ok: true, message: "Added 2 families, with 3 students and 3 guardians.", added: { families: 2, students: 3, guardians: 3 }, notAdded: [] });
    expect(await activeNames()).toEqual(["Brooks Family", "Rivera Family"]);
    const rivera = await familyNamed("Rivera Family");
    expect((await db.select().from(student).where(eq(student.familyId, rivera.id))).map((s) => [s.name, s.active]).sort()).toEqual([["Leo Rivera", true], ["Maya Rivera", true]]);
    expect(await parentAt("alex@example.com")).toMatchObject({ name: "Alex Rivera", welcomeOwed: true });
    const press = { import: r.pressId };
    expect((await audits("roster.family.added")).map((a) => a.after)).toEqual([expect.objectContaining({ name: "Rivera Family", books: "none", ...press }), expect.objectContaining({ name: "Brooks Family", ...press })]);
    for (const [action, n] of [["roster.student.added", 3], ["parent.create", 3], ["parent.access.granted", 3]] as const) {
      expect((await audits(action)).map((a) => a.after), action).toEqual(Array.from({ length: n }, () => expect.objectContaining(press)));
    }
    expect((await audits("roster.import.saved")).map((a) => [a.targetId, a.after])).toEqual([[r.pressId, { pressId: r.pressId, families: 2, students: 3, guardians: 3, notAdded: {},
      familyIds: [String(rivera.id), String((await familyNamed("Brooks Family")).id)] }]]);
  });

  it("goes on group after group on one seal, one person for an address in both, and a group sent again adds nobody", async () => {
    const f = file("One Family,Al,Kim Brooks,kim@example.com,,", "Two Family,Bea,Kim Brooks,kim@example.com,,");
    const r = await check(f);
    const [one, two] = ids(r.ready);
    expect((await save(f, r, [one!])).added).toEqual({ families: 1, students: 1, guardians: 1 });
    // Stopped here, what is saved is whole.
    expect(await db.select().from(student)).toHaveLength(1);
    expect((await save(f, r, [two!])).added).toEqual({ families: 1, students: 1, guardians: 1 });
    expect(await save(f, r, [one!])).toMatchObject({ ok: true, added: NOTHING });
    expect(await db.select().from(parent)).toHaveLength(1);
    expect(await db.select().from(guardian)).toHaveLength(2);
    expect(await activeNames()).toEqual(["One Family", "Two Family"]);
  });

  it("adds nobody twice from the same file: its families are already there the second time", async () => {
    const f = file(...RIVERA, BROOKS);
    const r = await check(f);
    await save(f, r, ids(r.ready));
    const again = await check(f);
    expect([again.look, again.ready, again.problems]).toEqual([[], [], []]);
    expect(again.already.map((x) => x.name)).toEqual(["Rivera Family", "Brooks Family"]);
    expect(await save(f, again, ids(r.ready))).toEqual({ ok: false, errors: [IMPORT_COPY.changed], added: NOTHING, notAdded: [] });
    expect(await db.select().from(guardian)).toHaveLength(3);
  });

  it("gives a person the portal knows a family only when that family was ticked, and never changes them", async () => {
    await createAction("none", "family", "Park Family");
    await addGuardianAction(String((await familyNamed("Park Family")).id), "Dana Ortiz", "dana@example.com");
    const dana = (await parentAt("dana@example.com"))!;
    const f = file("Ortiz Family,Nico,D. Ortiz,dana@example.com,,", BROOKS);
    const r = await check(f);
    await save(f, r, ids(r.ready));
    expect(await db.select().from(guardian).where(eq(guardian.parentId, dana.id))).toHaveLength(1);
    expect((await save(f, r, ids(r.look))).added).toEqual({ families: 1, students: 1, guardians: 1 });
    expect(await db.select().from(guardian).where(eq(guardian.parentId, dana.id))).toHaveLength(2);
    expect(await parentAt("dana@example.com")).toEqual(dana);
  });

  it("names a guardian who couldn't be added, with why, and leaves their family made", async () => {
    // The address is taken after the review was worked out again and before the guardian's own transaction.
    const f = file(BROOKS);
    const r = await check(f);
    const by = await import("@/lib/families/by-hand");
    const real = by.addImportedFamily;
    const spy = vi.spyOn(by, "addImportedFamily").mockImplementation(async (...args) => {
      const made = await real(...args);
      await db.insert(parent).values({ name: "Someone Else", email: "kim@example.com" });
      return made;
    });
    const done = await save(f, r, ids(r.ready)).finally(() => spy.mockRestore());
    expect(done).toMatchObject({ ok: true, added: { families: 1, students: 1, guardians: 0 },
      notAdded: [{ name: "Kim Brooks", email: "kim@example.com", family: "Brooks Family", familyId: (await familyNamed("Brooks Family")).id, why: "Someone else took that address while you were looking." }] });
    expect(await db.select().from(guardian)).toEqual([]);
    expect((await audits("roster.import.saved"))[0]!.after).toMatchObject({ guardians: 0, notAdded: { taken: 1 } });
  });
});

describe("the save refuses, adding nothing more,", () => {
  const changed = { ok: false, errors: [IMPORT_COPY.changed], added: NOTHING, notAdded: [] };

  it("once the portal has changed: a family by that name, a person at an address, or a switch of welcomes", async () => {
    const f = file(...RIVERA, BROOKS);
    const r = await check(f);
    expect((await save(f, r, [r.ready[0]!.id])).ok).toBe(true);
    await createAction("none", "family", "Brooks Family");
    expect(await save(f, r, [r.ready[1]!.id])).toEqual(changed); // between two groups
    const g = file("Lee Family,Al,Bo Lee,bo@example.com,,");
    const s = await check(g);
    await db.insert(parent).values({ name: "Bo Lee", email: "bo@example.com" });
    expect(await save(g, s, ids(s.ready))).toEqual(changed);
    const t = await check(g);
    await seedParentSettings({ signin: true, welcome: true, requireActiveStudents: false });
    expect(await save(g, t, ids(t.look))).toEqual(changed);
    expect(await activeNames()).toEqual(["Brooks Family", "Rivera Family"]);
  });

  it("for a changed seal, press, file or staff member, and a family the review left out", async () => {
    const f = file(...RIVERA, BROOKS, "Chen Family,Mei,Li Chen,,,");
    const r = await check(f), all = ids(r.ready);
    expect(await saveFamiliesAction(f, r.pressId, `${r.seal.slice(0, -2)}xx`, all)).toEqual(changed);
    expect(await saveFamiliesAction(f, "00000000-0000-4000-8000-000000000000", r.seal, all)).toEqual(changed);
    expect(await saveFamiliesAction(file(...RIVERA, "Brooks Family,Theo Brooks,Kim Brooks,other@example.com,,", "Chen Family,Mei,Li Chen,,,"), r.pressId, r.seal, all)).toEqual(changed);
    expect(await save(f, r, [all[0]!, "5"])).toEqual(changed);
    const other = await seedStaff({ email: "other@club.org", name: "Other", admin: true });
    who.staff = { door: "staff", staffUserId: other.id, name: other.name, email: other.email };
    expect(await save(f, r, all)).toEqual(changed);
    expect(await activeNames()).toEqual([]);
  });

  it("while any books are on, where the page isn't there and the button isn't drawn", async () => {
    const f = file(BROOKS), r = await check(f);
    expect(renderToStaticMarkup(await ImportFamiliesPage())).toContain("Check the file");
    expect(renderToStaticMarkup(await RosterPage({ searchParams: Promise.resolve({}) }))).toContain('href="/staff/roster/import"');
    await booksOn();
    expect(await checkFileAction(f)).toEqual({ ok: false, errors: [BY_HAND_COPY.booksOn] });
    expect(await save(f, r, ids(r.ready))).toEqual({ ...changed, errors: [BY_HAND_COPY.booksOn] });
    await expect(ImportFamiliesPage()).rejects.toMatchObject({ notFound: true });
    expect(await activeNames()).toEqual([]);
  });

  it("part way, once books are turned on: what was added is said, and the page isn't drawn again under the answer", async () => {
    const f = file(...RIVERA, BROOKS), r = await check(f);
    between.run = booksOn;
    const a = await save(f, r, ids(r.ready));
    expect(a).toMatchObject({ ok: false, errors: [BY_HAND_COPY.booksOn], added: { families: 1, students: 2 } });
    expect(await activeNames()).toEqual(["Rivera Family"]);
    expect(redrawn.count).toBe(0);
  });

  it("for staff who may not change families, and for anything the page doesn't send", async () => {
    const f = file(BROOKS), r = await check(f), all = ids(r.ready);
    for (const bad of [
      saveFamiliesAction("x" as never, r.pressId, r.seal, all), saveFamiliesAction(f, "no", r.seal, all), saveFamiliesAction(f, r.pressId, 1 as never, all),
      saveFamiliesAction(f, r.pressId, r.seal, []), saveFamiliesAction(f, r.pressId, r.seal, [...all, ...all]), saveFamiliesAction(f, r.pressId, r.seal, Array.from({ length: 26 }, (_, i) => String(i))),
      saveFamiliesAction(f, r.pressId, r.seal, [{}] as never),
    ]) expect(await bad).toMatchObject({ ok: false, added: NOTHING });
    expect((await checkFileAction({ size: 1 } as never)).ok).toBe(false);
    expect(await checkFileAction(new Blob([new Uint8Array(FILE_MAX + 1)]))).toEqual({ ok: false, errors: [FILE_COPY.tooBig] });
    const plain = await seedStaff({ email: "plain@club.org", name: "Plain", admin: false });
    who.staff = { door: "staff", staffUserId: plain.id, name: plain.name, email: plain.email };
    await expect(checkFileAction(f)).rejects.toThrow("Not allowed");
    await expect(save(f, r, all)).rejects.toThrow("Not allowed");
    await expect(ImportFamiliesPage()).rejects.toMatchObject({ url: "/refused" });
    expect(await activeNames()).toEqual([]);
  });

  it("only once a family is renamed does its name in a file make a new one", async () => {
    await createAction("none", "family", "Brooks Family");
    await renameHereAction("none", "family", String((await familyNamed("Brooks Family")).id), "The Brookses");
    expect((await check(file(BROOKS))).ready.map((x) => x.name)).toEqual(["Brooks Family"]);
  });
});
