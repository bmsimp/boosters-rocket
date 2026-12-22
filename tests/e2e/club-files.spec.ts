import { test, expect } from "@playwright/test";
import postgres from "postgres";
import { staffSessionCookie } from "./staff-session";
import { parentSessionCookie } from "./parent-session";

/**
 * Club files in a browser (issue #342): a staff member adds a file, whose name starts as the file's own, a parent opens
 * it from Home, staff put a new copy in its place and remove it. The file is titled with its pass and removed after, so
 * the seeded files are left as they were. A row's button is read "Replace this file : Its name": the words after the
 * colon are drawn for a screen reader alone, in a box of their own, which a browser reads with a space before it.
 */
const sql = postgres(process.env.DATABASE_URL!);
const nameIn = (project: string) => `Trip notes ${project}`;
// After each and not in a finally: a test that ran out of time then says which step it was on.
test.afterEach(async ({}, info) => { const name = nameIn(info.project.name); await sql`DELETE FROM club_file WHERE name IN (${name}, ${`${name} B`})`; });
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

    await staff.getByRole("link", { name: `Replace this file : ${name}` }).click();
    const again = staff.getByRole("dialog", { name: `Replace ${name}` });
    await again.getByLabel("New copy").setInputFiles({ name: "notes-2.pdf", mimeType: "application/pdf", buffer: pdf("second") });
    await again.getByRole("button", { name: "Replace this file" }).click();
    await expect(again.getByText(`Replaced ${name}.`)).toBeVisible();
    await again.getByRole("link", { name: "Close" }).click();
    expect(await (await forParent.request.get(address)).body()).toEqual(pdf("second"));

    // Someone else changes the name, and this page reads it again after a move: the form starts from the new name.
    await sql`UPDATE club_file SET name = ${`${name} B`}, revision = revision + 1 WHERE name = ${name}`;
    await staff.getByRole("button", { name: `Move down : ${name}` }).click();
    // It stays with its file, to be pressed again; at the end of the list the file's other button has the focus.
    await expect(staff.getByRole("button", { name: `Move down : ${name} B` })).toBeFocused();
    for (let i = 0; i < 2; i++) {
      await expect(staff.locator(":focus")).toHaveText(/^Move down/); // no longer busy with the last press
      await staff.locator(":focus").press("Enter");
      await expect(staff.getByRole("row").nth(3 + i)).toContainText(`${name} B`);
    }
    await expect(staff.getByRole("button", { name: `Move up : ${name} B` })).toBeFocused();
    await staff.getByRole("link", { name: `Change the name : ${name} B` }).click();
    const rename = staff.getByRole("dialog", { name: `Change the name of ${name} B` });
    await expect(rename.getByLabel("Name families will see")).toHaveValue(`${name} B`);
    await rename.getByLabel("Name families will see").fill(name);
    await rename.getByRole("button", { name: "Save the name" }).click();
    await expect(staff.getByText(`Saved. Families see it as ${name}.`)).toBeVisible();
    await staff.getByRole("dialog", { name: `Change the name of ${name}` }).getByRole("link", { name: "Close" }).click();

    await staff.getByRole("button", { name: `Remove this file : ${name}` }).click();
    await staff.getByRole("dialog", { name: `Remove ${name}?` }).getByRole("button", { name: "Remove this file" }).click();
    await expect(staff.getByText(`Removed ${name}.`)).toBeVisible();
    expect((await forParent.request.get(address)).status()).toBe(404);
  } finally {
    await forStaff.close(); await forParent.close();
  }
});
