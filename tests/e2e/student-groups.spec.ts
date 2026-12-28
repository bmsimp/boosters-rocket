import { test, expect } from "@playwright/test";
import postgres from "postgres";
import { E2E_CALENDAR } from "./calendar-seed";
import { staffSessionCookie } from "./staff-session";
import { menuButton, pick } from "./row-menu";

/**
 * Choose groups on a family's page (the groups spec, slice G3), which only a browser can show: the Drawer's ticks, the
 * answer drawn in it with the focus, the ticks kept as saved, and a save that stops a requirement asking first. Its
 * family, groups and requirement are its own, put in and taken away here.
 */
const sql = postgres(process.env.DATABASE_URL!);
test.afterAll(async () => { await sql.end(); });
test.beforeEach(async ({ context }) => { await context.addCookies([staffSessionCookie()]); });

test("a student joins two groups at once, and leaving one that asks for something asks first", async ({ page }, info) => {
  const p = info.project.name, ids = { family: crypto.randomUUID(), student: crypto.randomUUID(), brass: crypto.randomUUID(), guard: crypto.randomUUID(), asked: crypto.randomUUID() };
  const brass = `Low brass ${p}`, guard = `Winter guard ${p}`;
  await sql`INSERT INTO family (id, name, active) VALUES (${ids.family}, ${`Fernwood Family ${p}`}, true)`;
  await sql`INSERT INTO student (id, family_id, name, active) VALUES (${ids.student}, ${ids.family}, 'Juniper Fernwood', true)`;
  await sql`INSERT INTO club_group (id, name) VALUES (${ids.brass}, ${brass}), (${ids.guard}, ${guard})`;
  await sql`INSERT INTO requirement (id, step_id, kind, title, required, applies_to, covers, position) SELECT ${ids.asked}, step_id, 'checklist', 'Valve oil bought', false, 'student', 'groups', 310 FROM requirement WHERE id = ${E2E_CALENDAR.ownRequirement}`;
  await sql`INSERT INTO requirement_cover_group (requirement_id, group_id) VALUES (${ids.asked}, ${ids.brass})`;
  try {
    await page.goto(`/staff/roster/${ids.family}`);
    const row = page.getByRole("row", { name: /Juniper Fernwood/ });
    const named = row.getByRole("cell").first(); // the Groups cell: the row holds the closed Drawer's words too
    await expect(named).toContainText("None");
    // Where the page has more than Choose groups for its students, it is in the row's menu.
    const button = row.getByRole("link", { name: /^Choose groups/ });
    const openGroups = async () => { if (await menuButton(row).count()) await pick(row, "Choose groups"); else await button.click(); };
    await openGroups();
    const drawer = page.getByRole("dialog", { name: "Choose groups for Juniper Fernwood" });
    const box = (name: string) => drawer.getByRole("checkbox", { name: new RegExp(`^${name}`) });
    await box(brass).check();
    await box(guard).check();
    await drawer.getByRole("button", { name: "Save groups" }).click();
    const joined = drawer.getByText(`Juniper Fernwood added to ${brass} and ${guard}. 1 requirement is now asked of Juniper.`);
    await expect(joined).toBeVisible();
    await expect(drawer.locator(".notice")).toBeFocused();
    await expect(box(brass)).toBeChecked();
    await expect(drawer.getByText(`${brass} (1 student)`)).toBeVisible();

    // Leaving Winter guard alone stops nothing, so it wouldn't ask; Low brass does.
    await box(brass).uncheck();
    await expect(joined).toBeHidden(); // the old answer goes with the next change
    await drawer.getByRole("button", { name: "Save groups" }).click();
    const ask = page.getByRole("dialog", { name: "Save Juniper's groups?" });
    await expect(ask).toContainText("Juniper stops being asked for 1 requirement. Anything already signed or paid is kept.");
    await ask.getByRole("button", { name: "Keep choosing" }).click();
    await expect(ask).toBeHidden();
    await expect(box(brass)).not.toBeChecked();
    await drawer.getByRole("button", { name: "Save groups" }).click();
    await ask.getByRole("button", { name: "Save groups" }).click();
    await expect(drawer.getByText(`Juniper Fernwood removed from ${brass}. Juniper stops being asked for 1 requirement.`)).toBeVisible();
    await expect(ask).toBeHidden();
    await expect(drawer.locator(".notice")).toBeFocused();
    await drawer.getByRole("link", { name: "Close" }).click();
    await expect(drawer).toBeHidden();
    await expect(named).toContainText(guard);
    await expect(named).not.toContainText(brass);

    // A choice left unsaved is gone once the Drawer is closed, and so is the old answer.
    await openGroups();
    await expect(drawer.locator(".notice")).toHaveCount(0);
    await box(guard).uncheck();
    await drawer.getByRole("link", { name: "Close" }).click();
    await expect(drawer).toBeHidden();
    await openGroups();
    await expect(box(guard)).toBeChecked();
  } finally {
    await sql`DELETE FROM club_group_member WHERE student_id = ${ids.student}`;
    await sql`DELETE FROM requirement WHERE id = ${ids.asked}`;
    await sql`DELETE FROM club_group WHERE id IN (${ids.brass}, ${ids.guard})`;
    await sql`DELETE FROM student WHERE id = ${ids.student}`;
    await sql`DELETE FROM family WHERE id = ${ids.family}`;
  }
});
