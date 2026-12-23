import { describe, it, expect, beforeEach, vi } from "vitest";
import { asParent, asStaff, pageOutcome, renderPage } from "../helpers/signed-in";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { asc, eq, sql } from "drizzle-orm";

// The Display page's notifications card draws nothing on the server (what the browser can do is read after mount), so
// the props the page hands it are caught here instead.
const card = vi.hoisted(() => ({ props: null as null | Record<string, unknown> }));
vi.mock("@/app/(parent)/display/notification-settings", () => ({
  NotificationSettings: (p: Record<string, unknown>) => { card.props = p; return null; },
}));

import { db } from "@/lib/db/client";
import { auditLog, requirement, role, roleAssignment, roleRule, season, seasonStep, setting } from "@/lib/db/schema";
import { AccessDenied } from "@/lib/guards";
import { GRANTABLE } from "@/lib/permissions/registry";
import { PARTS_SETTING, partsInUse, setPartInUse } from "@/lib/settings/parts";
import { FORMS_COMING_SOON, VOLUNTEERING_COMING_SOON } from "@/lib/seasons/setup";
import PartsSettingsPage from "@/app/staff/(app)/settings/parts/page";
import { setPartInUseAction } from "@/app/staff/(app)/settings/parts/actions";
import { RAIL_STATUS } from "@/app/staff/(app)/settings/statuses";
import FormsPage from "@/app/(parent)/forms/page";
import VolunteerPage from "@/app/(parent)/volunteer/page";
import DisplayPage from "@/app/(parent)/display/page";
import SignedFormsPage from "@/app/staff/(app)/forms/page";
import VolunteerEventsPage from "@/app/staff/(app)/volunteer/page";
import VolunteerCreditPage from "@/app/staff/(app)/volunteer/credit/page";
import SeasonSetupPage from "@/app/staff/(app)/seasons/[id]/page";
import { addRequirementAction, createSeasonAction } from "@/app/staff/(app)/seasons/actions";
import { comingSoon, emptyDb, resetDb, seedStaff } from "../helpers/db";
import { seedSignedInParent, seedTwoFamilies } from "../helpers/parent";
import { seedSeason } from "../helpers/season";

/**
 * Forms and volunteering can each be "coming soon" (issue 214, src/lib/settings/parts.ts): an Admin's choice on
 * Settings; while a part is coming soon its parent page says so and nothing else, Seasons doesn't offer its kind for a
 * new requirement, volunteering's push choice is left off Display, and its staff pages carry one line saying so.
 */
const audits = () => db.select().from(auditLog).where(eq(auditLog.action, "settings.parts.change")).orderBy(asc(auditLog.id));
const FORMS_SOON = "Forms are coming soon";
const FORMS_BODY = "Soon you&#x27;ll be able to read and sign your club&#x27;s forms right here. Until then, the club will share them the way it always has.";
const VOLUNTEER_SOON = "Volunteer sign-ups are coming soon";
const VOLUNTEER_BODY = "Soon you&#x27;ll be able to find shifts and sign up right here. Until then, the club will share volunteer sign-ups the way it always has.";
const FIELDS = { title: "Medical release", required: true, amount: null, amountUnit: null, dueOn: null };

async function staffWith(email: string, ...patterns: string[]) {
  const s = await seedStaff({ email, name: email });
  const [r] = await db.insert(role).values({ key: `r-${email}`, name: `Role ${email}` }).returning();
  await db.insert(roleRule).values(patterns.map((pattern) => ({ roleId: r!.id, kind: "include" as const, pattern })));
  await db.insert(roleAssignment).values({ roleId: r!.id, staffUserId: s.id });
  return s;
}

/** Migration 0078's statement, found by its tag, run as the migrator would run it. */
const migration = () => {
  const file = readdirSync("drizzle").find((f) => f.endsWith("_parts_in_use.sql"));
  if (!file) throw new Error("no parts_in_use migration");
  return readFileSync(path.join("drizzle", file), "utf8");
};
const stored = async () => (await db.select().from(setting).where(eq(setting.key, PARTS_SETTING)))[0]?.value;

describe("whether forms and volunteering are in use", () => {
  beforeEach(resetDb);

  it("is coming soon for both with nothing stored, a new installation, and for a value that can't be read", async () => {
    await db.delete(setting).where(eq(setting.key, PARTS_SETTING));
    expect(await partsInUse()).toEqual({ forms: false, volunteering: false, lending: false });
    expect(await RAIL_STATUS.parts([])).toEqual({ tone: "neutral", words: "None in use" });
    await db.insert(setting).values({ key: PARTS_SETTING, value: { forms: "yes", volunteering: 1 } });
    expect(await partsInUse()).toEqual({ forms: false, volunteering: false, lending: false });
  });

  it("is put in use and set to coming soon by an Admin, one part at a time, each change audited with before and after", async () => {
    const admin = await seedStaff({ email: "admin@club.org", name: "Ada Admin", admin: true });
    asStaff(admin);
    expect(await RAIL_STATUS.parts([])).toEqual({ tone: "done", words: "2 of 3 in use" });
    expect(await setPartInUseAction("forms", true)).toMatchObject({ ok: true });
    expect(await audits()).toHaveLength(0); // saving what is set writes nothing
    expect(await setPartInUseAction("volunteering", false)).toEqual({ ok: true, message: "Saved. Families see that volunteer sign-ups are coming soon." });
    expect(await partsInUse()).toEqual({ forms: true, volunteering: false, lending: false });
    expect(await RAIL_STATUS.parts([])).toEqual({ tone: "done", words: "Forms in use" });
    expect(await setPartInUseAction("forms", false)).toEqual({ ok: true, message: "Saved. Families see that forms are coming soon." });
    expect(await setPartInUseAction("volunteering", true)).toEqual({ ok: true, message: "Saved. Families can see shifts and sign up." });
    expect(await RAIL_STATUS.parts([])).toEqual({ tone: "done", words: "Volunteering in use" });
    const rows = await audits();
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({ actorId: admin.id, permission: "Settings.Parts.ReadWrite", targetType: "setting", targetId: PARTS_SETTING,
      before: { forms: true, volunteering: true, lending: false }, after: { forms: true, volunteering: false, lending: false } });
    expect(rows[2]).toMatchObject({ before: { forms: false, volunteering: false, lending: false }, after: { forms: false, volunteering: true, lending: false } });
  });

  it("loses neither Admin's change when both press at once on a new installation, with no row yet", async () => {
    await db.delete(setting).where(eq(setting.key, PARTS_SETTING));
    const actor = { door: "staff" as const, id: (await seedStaff({ email: "admin@club.org", admin: true })).id, label: "admin@club.org" };
    await Promise.all([setPartInUse("forms", true, { actor, ip: null }), setPartInUse("volunteering", true, { actor, ip: null })]);
    expect(await partsInUse()).toEqual({ forms: true, volunteering: true, lending: false });
    const rows = await audits();
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.before)).toContainEqual({ forms: false, volunteering: false, lending: false });
    expect(rows[1]!.after).toEqual({ forms: true, volunteering: true, lending: false });
  });

  it("refuses a part it doesn't know and anything but a boolean", async () => {
    asStaff(await seedStaff({ email: "admin@club.org", admin: true }));
    for (const [part, inUse] of [["store", false], ["forms", "false"], ["volunteering", 0], [null, true], [{}, false]] as const) {
      expect(await setPartInUseAction(part, inUse)).toMatchObject({ ok: false });
    }
    expect(await audits()).toHaveLength(0);
  });

  it("can't be changed by the widest custom role, nor by a parent", async () => {
    asStaff(await staffWith("wide@club.org", ...GRANTABLE));
    await expect(setPartInUseAction("forms", false)).rejects.toBeInstanceOf(AccessDenied);
    asParent((await seedSignedInParent()).identity);
    await expect(setPartInUseAction("forms", false)).rejects.toBeInstanceOf(AccessDenied);
    expect(await partsInUse()).toEqual({ forms: true, volunteering: true, lending: false });
  });

  it("shows an Admin the buttons, someone who may see the club settings what is set and who can change it, and nobody else the page", async () => {
    await comingSoon("volunteering");
    asStaff(await seedStaff({ email: "admin@club.org", admin: true }));
    const admin = await renderPage(PartsSettingsPage);
    expect(admin).toContain("Set forms to coming soon");
    expect(admin).toContain("Put volunteering in use");
    asStaff(await staffWith("reader@club.org", "Settings.Club.Read"));
    const reader = await renderPage(PartsSettingsPage);
    expect(reader).toContain("In use");
    expect(reader).toContain("Coming soon");
    expect(reader).toContain("Only an Admin can change this.");
    expect(reader).not.toContain("<button");
    asStaff(await staffWith("roster@club.org", "Roster.Read"));
    expect("html" in await pageOutcome(PartsSettingsPage)).toBe(false);
  });
});

describe("migration 0078", () => {
  beforeEach(async () => { await emptyDb(); });
  const setup = (status: "open" | "finished") => db.insert(setting).values({ key: "setup.state", value: { status, step: "admin", adminEmail: null, finishedAt: null } })
    .onConflictDoUpdate({ target: setting.key, set: { value: { status, step: "admin", adminEmail: null, finishedAt: null } } });

  it("keeps both in use where setup is finished: a club already using them sees no change", async () => {
    await setup("finished");
    await db.execute(sql.raw(migration()));
    expect(await stored()).toEqual({ forms: true, volunteering: true });
  });

  it("leaves a new installation, or one still in setup, with both coming soon", async () => {
    await db.execute(sql.raw(migration()));
    expect(await stored()).toBeUndefined();
    await setup("open");
    await db.execute(sql.raw(migration()));
    expect(await stored()).toBeUndefined();
    expect(await partsInUse()).toEqual({ forms: false, volunteering: false, lending: false });
  });

  it("keeps a value already stored", async () => {
    await setup("finished");
    await db.insert(setting).values({ key: PARTS_SETTING, value: { forms: true, volunteering: false } });
    await db.execute(sql.raw(migration()));
    expect(await stored()).toEqual({ forms: true, volunteering: false });
  });
});

describe("a part coming soon, for families", () => {
  beforeEach(resetDb);

  it("leaves the Forms page saying only that forms are coming soon, with nothing of the family", async () => {
    const { a, b } = await seedTwoFamilies();
    asParent(a.identity);
    expect(await renderPage(FormsPage)).not.toContain(FORMS_SOON);
    await comingSoon("forms");
    const html = await renderPage(FormsPage);
    expect(html).toContain(FORMS_SOON);
    expect(html).toContain(FORMS_BODY);
    for (const m of [...a.markers, ...b.markers]) expect(html).not.toContain(m);
    // Volunteering is still in use.
    expect(await renderPage(VolunteerPage)).not.toContain(VOLUNTEER_SOON);
  });

  it("leaves the Volunteer page saying only that sign-ups are coming soon, with nothing of the family", async () => {
    const { a, b } = await seedTwoFamilies();
    asParent(a.identity);
    expect(await renderPage(VolunteerPage)).not.toContain(VOLUNTEER_SOON);
    await comingSoon("volunteering");
    const html = await renderPage(VolunteerPage);
    expect(html).toContain(VOLUNTEER_SOON);
    expect(html).toContain(VOLUNTEER_BODY);
    expect(html).not.toContain("Your sign-ups");
    for (const m of [...a.markers, ...b.markers]) expect(html).not.toContain(m);
    expect(await renderPage(FormsPage)).not.toContain(FORMS_SOON);
  });

  it("leaves the Volunteer shifts choice off Display while volunteering is coming soon", async () => {
    const { a } = await seedTwoFamilies();
    asParent(a.identity);
    card.props = null;
    await renderPage(DisplayPage);
    expect(card.props).toMatchObject({ shifts: true, forms: true });
    await comingSoon("volunteering");
    card.props = null;
    await renderPage(DisplayPage);
    expect(card.props).toMatchObject({ shifts: false, kinds: { messages: true, dueDates: true, shifts: false } });
  });
});

describe("a part coming soon, for staff", () => {
  beforeEach(resetDb);

  it("keeps its staff pages, each with one line saying families see it as coming soon and where to change it", async () => {
    asStaff(await seedStaff({ email: "admin@club.org", admin: true }));
    const FORMS_LINE = "Families see forms as coming soon. An Admin can change that in Settings, on the Forms, volunteering and lending page.";
    const VOLUNTEER_LINE = "Families see volunteering as coming soon. An Admin can change that in Settings, on the Forms, volunteering and lending page.";
    expect(await renderPage(SignedFormsPage)).not.toContain(FORMS_LINE);
    expect(await renderPage(VolunteerEventsPage)).not.toContain(VOLUNTEER_LINE);
    await comingSoon("forms", "volunteering");
    expect(await renderPage(SignedFormsPage)).toContain(FORMS_LINE);
    expect(await renderPage(VolunteerEventsPage)).toContain(VOLUNTEER_LINE);
    expect(await renderPage(VolunteerCreditPage)).toContain(VOLUNTEER_LINE);
  });

  it("doesn't offer its kind for a new requirement, nor copy one into a new season, and leaves those saved untouched", async () => {
    asStaff(await seedStaff({ email: "admin@club.org", admin: true }));
    const fall = await seedSeason({ name: "Fall 2026", steps: [{ name: "Join", requirements: [
      { title: "Two shifts", appliesTo: "family" }, { title: "Medical release", appliesTo: "student" }, { title: "Banquet RSVP", appliesTo: "family" }] }] });
    await db.update(requirement).set({ kind: "volunteer", amount: 2, amountUnit: "shifts" }).where(eq(requirement.id, fall.requirementIds["Two shifts"]!));
    await db.update(requirement).set({ kind: "form" }).where(eq(requirement.id, fall.requirementIds["Medical release"]!));
    await comingSoon("forms", "volunteering");

    const page = await renderPage(SeasonSetupPage, { params: { id: fall.seasonId } });
    expect(page).toContain(`<option value="form" disabled="">Form (set to coming soon in Settings)</option>`);
    expect(page).toContain(`<option value="volunteer" disabled="">Volunteering (set to coming soon in Settings)</option>`);
    expect(page).toContain(`<option value="checklist" selected="">Checklist item</option>`);
    expect(await addRequirementAction(fall.stepIds["Join"]!, "form", "student", FIELDS)).toEqual({ ok: false, errors: [FORMS_COMING_SOON] });
    expect(await addRequirementAction(fall.stepIds["Join"]!, "volunteer", "family", { ...FIELDS, title: "Shifts", amount: 2, amountUnit: "shifts" }))
      .toEqual({ ok: false, errors: [VOLUNTEERING_COMING_SOON] });

    expect((await createSeasonAction("Fall 2027", "last")).ok).toBe(true);
    const copy = (await db.select().from(season)).find((s) => s.name === "Fall 2027")!;
    const copied = await db.select({ title: requirement.title }).from(requirement).innerJoin(seasonStep, eq(requirement.stepId, seasonStep.id))
      .where(eq(seasonStep.seasonId, copy.id));
    expect(copied.map((r) => r.title)).toEqual(["Banquet RSVP"]);
    // The saved ones stay as they were.
    const kept = await db.select({ title: requirement.title, kind: requirement.kind }).from(requirement).where(eq(requirement.stepId, fall.stepIds["Join"]!)).orderBy(asc(requirement.position));
    expect(kept).toEqual([{ title: "Two shifts", kind: "volunteer" }, { title: "Medical release", kind: "form" }, { title: "Banquet RSVP", kind: "checklist" }]);

    // In use again, both kinds can be added.
    await db.update(setting).set({ value: { forms: true, volunteering: true } }).where(eq(setting.key, PARTS_SETTING));
    expect((await addRequirementAction(fall.stepIds["Join"]!, "form", "student", FIELDS)).ok).toBe(true);
  });
});
