import { describe, it, expect, beforeEach } from "vitest";
import { asStaff, asParent, renderPage, pageOutcome } from "../helpers/signed-in";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { auditLog, role, roleAssignment, roleRule, setting } from "@/lib/db/schema";
import { AccessDenied } from "@/lib/guards";
import { GRANTABLE } from "@/lib/permissions/registry";
import { CALENDAR_SETTING, calendarFeedsAllowed } from "@/lib/settings/calendar";
import CalendarSettingsPage from "@/app/staff/(app)/settings/calendar/page";
import { setCalendarFeedsAction } from "@/app/staff/(app)/settings/calendar/actions";
import { RAIL_STATUS } from "@/app/staff/(app)/settings/statuses";
import { resetDb, seedStaff } from "../helpers/db";
import { seedSignedInParent } from "../helpers/parent";

/** Settings, Calendar links (the calendar spec, section 5; slice C3): the club's one switch for families' calendar links, an Admin's alone. */
const audits = () => db.select().from(auditLog).where(eq(auditLog.action, "settings.calendar.change"));

async function staffWith(email: string, ...patterns: string[]) {
  const s = await seedStaff({ email, name: email });
  const [r] = await db.insert(role).values({ key: `r-${email}`, name: `Role ${email}` }).returning();
  await db.insert(roleRule).values(patterns.map((pattern) => ({ roleId: r!.id, kind: "include" as const, pattern })));
  await db.insert(roleAssignment).values({ roleId: r!.id, staffUserId: s.id });
  return s;
}

describe("the club's switch for calendar links", () => {
  beforeEach(resetDb);

  it("is on until an Admin turns it off, audited with before and after, and on again", async () => {
    expect(await calendarFeedsAllowed()).toBe(true);
    expect(await RAIL_STATUS.calendar([])).toEqual({ tone: "done", words: "Links on" });
    const admin = await seedStaff({ email: "admin@club.org", name: "Ada Admin", admin: true });
    asStaff(admin);
    expect(await setCalendarFeedsAction(true)).toMatchObject({ ok: true });
    expect(await audits()).toHaveLength(0); // saving what is set writes nothing
    expect(await setCalendarFeedsAction(false)).toEqual({ ok: true, message: "Saved. Families' calendar links have stopped." });
    expect(await calendarFeedsAllowed()).toBe(false);
    expect(await RAIL_STATUS.calendar([])).toEqual({ tone: "neutral", words: "Links off" });
    expect(await setCalendarFeedsAction(true)).toEqual({ ok: true, message: "Saved. Families' calendar links work again." });
    const rows = await audits();
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ actorId: admin.id, permission: "Settings.Calendar.ReadWrite", targetType: "setting", targetId: CALENDAR_SETTING,
      before: { allowed: true }, after: { allowed: false } });
    expect(rows[1]).toMatchObject({ before: { allowed: false }, after: { allowed: true } });
  });

  it("refuses anything but a boolean, and reads a stored value it can't read as off", async () => {
    asStaff(await seedStaff({ email: "admin@club.org", admin: true }));
    for (const bad of ["false", 0, null, undefined, {}]) expect(await setCalendarFeedsAction(bad)).toMatchObject({ ok: false });
    expect(await audits()).toHaveLength(0);
    await db.insert(setting).values({ key: CALENDAR_SETTING, value: { allowed: "yes" } });
    expect(await calendarFeedsAllowed()).toBe(false);
  });

  it("can't be switched by the widest custom role, nor by a parent", async () => {
    asStaff(await staffWith("wide@club.org", ...GRANTABLE));
    await expect(setCalendarFeedsAction(false)).rejects.toBeInstanceOf(AccessDenied);
    asParent((await seedSignedInParent()).identity);
    await expect(setCalendarFeedsAction(false)).rejects.toBeInstanceOf(AccessDenied);
    expect(await calendarFeedsAllowed()).toBe(true);
  });

  it("shows an Admin the switch, someone who may see the club settings what is set and who can change it, and nobody else the page", async () => {
    asStaff(await seedStaff({ email: "admin@club.org", admin: true }));
    const admin = await renderPage(CalendarSettingsPage);
    expect(admin).toContain("On: parents can add their family&#x27;s calendar to their phone");
    expect(admin).toContain("Turn calendar links off");
    asStaff(await staffWith("reader@club.org", "Settings.Club.Read"));
    const reader = await renderPage(CalendarSettingsPage);
    expect(reader).toContain("On: parents can add their family&#x27;s calendar to their phone");
    expect(reader).toContain("Only an Admin can change this.");
    expect(reader).not.toContain("<button");
    asStaff(await staffWith("roster@club.org", "Roster.Read"));
    expect("html" in await pageOutcome(CalendarSettingsPage)).toBe(false);
  });
});
