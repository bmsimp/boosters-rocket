import { test, expect } from "@playwright/test";
import postgres from "postgres";
import { staffSessionCookie } from "./staff-session";
import { parentSessionCookie } from "./parent-session";
import { E2E_FILES, E2E_GROUP_FILES } from "./club-files-seed";
import { menuButton, menuEntry, pick } from "./row-menu";

const SEEDED = E2E_FILES.length + Object.keys(E2E_GROUP_FILES).length;

/**
 * Club files in a browser (issue #342): a staff member adds a file, whose name starts as the file's own, a parent opens
 * it from Home, staff put a new copy in its place and remove it. The file is titled with its pass and removed after, so
 * the seeded files are left as they were. A row's button is read "Change this file : Its name": the words after the
 * colon are drawn for a screen reader alone, in a box of their own, which a browser reads with a space before it.
 */
const sql = postgres(process.env.DATABASE_URL!);
const nameIn = (project: string) => `Trip notes ${project}`;
// After each and not in a finally: a test that ran out of time then says which step it was on.
test.afterEach(async ({}, info) => { const name = nameIn(info.project.name); await sql`DELETE FROM club_file WHERE name IN ${sql([name, `${name} B`, `${name} ours`, `${name} theirs`])}`; });
test.afterAll(async () => { await sql.end(); });
const pdf = (words: string) => Buffer.from(`%PDF-1.4\n% ${words}\n%%EOF\n`);

test("staff add, replace and remove a file, and a parent opens it from Home", async ({ browser }, info) => {
  test.setTimeout(120_000);
  const name = nameIn(info.project.name);
  const viewport = info.project.use.viewport ?? { width: 1440, height: 900 };
  const forStaff = await browser.newContext({ viewport }), forParent = await browser.newContext({ viewport });
  await forStaff.addCookies([staffSessionCookie()]);
  await forParent.addCookies([parentSessionCookie()]);
  for (const c of [forStaff, forParent]) c.setDefaultTimeout(10_000); // a press that can't be made says so at once
  const staff = await forStaff.newPage(), parent = await forParent.newPage();
  try {
    await staff.goto("/staff/files");
    await staff.getByRole("link", { name: "Add a file" }).click();
    const add = staff.getByRole("dialog", { name: "Add a file" });
    await add.getByRole("button", { name: "Add this file" }).click();
    await expect(add.getByText("Choose a file first.")).toBeVisible();
    // Something the server refuses: what was typed stays.
    await add.getByLabel("File", { exact: true }).setInputFiles({ name: "Not a paper.pdf", mimeType: "application/pdf", buffer: Buffer.from("plain words") });
    await expect(add.getByLabel("Name families will see")).toHaveValue("Not a paper");
    await add.getByLabel("Name families will see").fill(name);
    await add.getByRole("button", { name: "Add this file" }).click();
    await expect(add.getByText("Not a paper.pdf isn't a picture")).toBeVisible();
    await expect(add.getByLabel("Name families will see")).toHaveValue(name);
    await add.getByLabel("File", { exact: true }).setInputFiles({ name: "notes.pdf", mimeType: "application/pdf", buffer: pdf("first") });
    await expect(add.getByLabel("Name families will see")).toHaveValue(name); // typed, so kept
    await add.getByRole("button", { name: "Add this file" }).click();
    await expect(add.getByText(`Added ${name}. Every family can open it now.`)).toBeVisible();
    await add.getByRole("link", { name: "Close" }).click();
    await expect(staff.getByRole("link", { name, exact: true })).toBeVisible();

    await parent.goto("/");
    await parent.getByRole("link", { name: "See club files" }).click();
    await expect(parent.getByRole("heading", { name: "Club files", level: 1 })).toBeVisible();
    const [download] = await Promise.all([parent.waitForEvent("download"), parent.getByRole("link", { name: `Download ${name}` }).click()]);
    expect(download.suggestedFilename()).toBe("attachment.pdf");
    const address = download.url();

    const fileRow = (named: string) => staff.getByRole("row").filter({ has: staff.getByRole("link", { name: named, exact: true }) });
    await pick(fileRow(name), "Replace this file");
    const again = staff.getByRole("dialog", { name: `Replace ${name}` });
    await again.getByLabel("New copy").setInputFiles({ name: "notes-2.pdf", mimeType: "application/pdf", buffer: pdf("second") });
    await again.getByRole("button", { name: "Replace this file" }).click();
    await expect(again.getByText(`Replaced ${name}.`)).toBeVisible();
    await again.getByRole("link", { name: "Close" }).click();
    expect(await (await forParent.request.get(address)).body()).toEqual(pdf("second"));

    // Someone else changes the name, and this page reads it again after a move: the form starts from the new name.
    await sql`UPDATE club_file SET name = ${`${name} B`}, revision = revision + 1 WHERE name = ${name}`;
    await pick(fileRow(name), "Move down");
    // The focus stays with its file's button, whose menu moves it on; where it is now is read out. At the end of the list
    // Move down is gray and does nothing.
    const moved = fileRow(`${name} B`);
    await expect(menuButton(moved)).toBeFocused();
    await expect(moved.getByRole("status")).toContainText(`2 of ${SEEDED + 1} now`);
    for (let i = 0; i < SEEDED - 1; i++) {
      await expect(menuButton(moved)).toHaveText(/^Change this file/); // no longer busy with the last press
      await pick(moved, "Move down");
      await expect(staff.getByRole("row").nth(3 + i)).toContainText(`${name} B`);
    }
    await menuButton(moved).click();
    await expect(menuEntry(moved, "Move down")).toHaveAttribute("aria-disabled", "true");
    await menuEntry(moved, "Move down").click({ force: true });
    await expect(staff.getByRole("row").nth(1 + SEEDED)).toContainText(`${name} B`);
    await staff.keyboard.press("Escape");
    await expect(menuButton(moved)).toBeFocused();
    await pick(moved, "Change the name");
    const rename = staff.getByRole("dialog", { name: `Change the name of ${name} B` });
    await expect(rename.getByLabel("Name families will see")).toHaveValue(`${name} B`);
    await rename.getByLabel("Name families will see").fill(name);
    await rename.getByRole("button", { name: "Save the name" }).click();
    await expect(staff.getByText(`Saved. Families see it as ${name}.`)).toBeVisible();
    await staff.getByRole("dialog", { name: `Change the name of ${name}` }).getByRole("link", { name: "Close" }).click();

    await pick(fileRow(name), "Remove this file");
    await staff.getByRole("dialog", { name: `Remove ${name}?` }).getByRole("button", { name: "Remove this file" }).click();
    await expect(staff.getByText(`Removed ${name}.`)).toBeVisible();
    expect((await forParent.request.get(address)).status()).toBe(404);
  } finally {
    await forStaff.close(); await forParent.close();
  }
});

test("a file for a group is there only for a family with a student in it", async ({ browser }, info) => {
  test.setTimeout(120_000);
  const name = nameIn(info.project.name), viewport = info.project.use.viewport ?? { width: 1440, height: 900 };
  const forStaff = await browser.newContext({ viewport }), forParent = await browser.newContext({ viewport });
  await forStaff.addCookies([staffSessionCookie()]);
  await forParent.addCookies([parentSessionCookie()]);
  for (const c of [forStaff, forParent]) c.setDefaultTimeout(10_000);
  const staff = await forStaff.newPage(), parent = await forParent.newPage();
  try {
    await staff.goto("/staff/files?add=file");
    const add = staff.getByRole("dialog", { name: "Add a file" });
    for (const [group, title] of [[E2E_GROUP_FILES.own.group, `${name} ours`], [E2E_GROUP_FILES.other.group, `${name} theirs`]] as const) {
      await add.getByLabel("File", { exact: true }).setInputFiles({ name: "notes.pdf", mimeType: "application/pdf", buffer: pdf(title) });
      await add.getByLabel("Name families will see").fill(title);
      // Each add starts at Everyone again. With no group ticked nothing is sent, and what was chosen stays.
      await expect(add.getByRole("radio", { name: /^Everyone/ })).toBeChecked();
      await add.getByRole("radio", { name: /^Chosen groups/ }).check();
      await expect(add.getByText("This goes to 0 families.")).toBeVisible();
      await add.getByRole("button", { name: "Add this file" }).click();
      await expect(add.getByText("Tick at least one group, or choose Everyone.")).toBeVisible();
      await add.getByRole("checkbox", { name: new RegExp(`^${group} \\(`) }).check();
      await expect(add.getByText("This goes to 1 family.")).toBeVisible();
      await add.getByRole("button", { name: "Add this file" }).click();
      await expect(add.getByText(`Added ${title}. Families in the groups you chose can open it now.`)).toBeVisible();
    }
    await add.getByRole("link", { name: "Close" }).click();
    await expect(staff.getByRole("row").filter({ hasText: `${name} theirs` })).toContainText(E2E_GROUP_FILES.other.group);

    const [theirs] = await sql<{ id: string }[]>`SELECT id FROM club_file WHERE name = ${`${name} theirs`}`;
    await parent.goto("/files");
    await expect(parent.locator(".list-row").filter({ hasText: `${name} ours` })).toContainText(`For ${E2E_GROUP_FILES.own.group}`);
    await expect(parent.locator("main")).not.toContainText(`${name} theirs`);
    await parent.goto("/");
    await expect(parent.locator(".home-files")).toContainText(`${name} ours`); // the newest it may see, though the other is newer
    const refused = await forParent.request.get(`/files/${theirs!.id}`), unknown = await forParent.request.get("/files/00000000-0000-4000-8000-000000000000");
    expect([refused.status(), await refused.text()]).toEqual([404, await unknown.text()]);
  } finally {
    await forStaff.close(); await forParent.close();
  }
});
