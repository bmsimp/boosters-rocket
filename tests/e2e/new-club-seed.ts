import { execFileSync } from "node:child_process";
import { expect, type Page } from "@playwright/test";
import type postgres from "postgres";
import { finishSetup, removeStaffSignin } from "./staff-signin-seed";

/**
 * A new club for a browser spec (the staff sign-in spec, slice 5, issue #452): the seed's settings and roles are taken
 * away, so setup starts at its first step with nobody an Admin, and are put back as they were by what this answers.
 * Call it before the first press and put it back in a `finally`. The first Admin made is the newcomer (NEWCOMER),
 * whom `removeStaffSignin()` takes away.
 */
export async function newClub(sql: postgres.Sql): Promise<() => Promise<void>> {
  await finishSetup(sql);
  await removeStaffSignin(sql);
  const settings = await sql`SELECT * FROM setting`;
  const roles = await sql`SELECT * FROM role_assignment`;
  const restore = async () => {
    await removeStaffSignin(sql);
    await sql.begin(async (tx) => {
      await tx`DELETE FROM setting`;
      for (const s of settings) await tx`INSERT INTO setting ${tx({ ...s, value: tx.json(s.value as never) })}`;
      for (const r of roles) await tx`INSERT INTO role_assignment ${tx(r)} ON CONFLICT DO NOTHING`;
    });
  };
  try {
    await sql.begin(async (tx) => { await tx`DELETE FROM setting`; await tx`DELETE FROM role_assignment`; });
  } catch (e) { await restore(); throw e; }
  return restore;
}

/** A setup code made on the server as an installer makes the first one, and this browser let in with it. */
export async function unlockSetup(page: Page): Promise<void> {
  const out = execFileSync("node", ["scripts/setup-code.mjs"], { encoding: "utf8", env: process.env });
  await page.goto("/setup");
  await page.getByLabel("Setup code").fill(/Setup code: (\S+)/.exec(out)![1]!);
  await page.getByRole("button", { name: "Unlock" }).click();
  await page.getByRole("heading", { level: 2, name: /^Step \d: / }).waitFor();
}

export const step = (page: Page, name: string) => expect(page.getByRole("heading", { level: 2, name })).toBeVisible();
export const press = (page: Page, name: string) => page.getByRole("button", { name, exact: true }).click();

/** Step 1, the club, up to step 2. */
export async function nameTheClub(page: Page): Promise<void> {
  await step(page, "Step 1: Your club");
  await page.getByLabel("Club name").fill("Lakeside Band Boosters");
  await page.getByLabel(/^Short name/).fill("LBB");
  await press(page, "Save");
  await expect(page.getByRole("button", { name: "Next: staff sign-in" })).toBeEnabled();
  await press(page, "Next: staff sign-in");
  await step(page, "Step 2: Staff sign-in");
}

/** Steps 3 and 4: mail through the sink on `port`, tested, and no accounting system, up to step 5. */
export async function mailAndBooks(page: Page, port: number): Promise<void> {
  await step(page, "Step 3: Outgoing mail");
  // By field name: "Port" as a label is also in every "portal" on the page.
  const field = (name: string) => page.locator(`main [name="${name}"]`);
  await field("host").fill("127.0.0.1");
  await field("port").fill(String(port));
  await field("security").selectOption("tls");
  await field("username").fill("sender");
  await field("password").fill("sink-password");
  await field("from").fill("boosters@e2e.example.org");
  await press(page, "Save");
  await field("to").fill("someone@example.org");
  await press(page, "Send test email");
  const next = page.getByRole("button", { name: "Next: your books" });
  await expect(next).toBeEnabled({ timeout: 20_000 });
  await next.click();
  await step(page, "Step 4: Your books");
  await page.locator('main input[name="books"][value="none"]').check();
  await press(page, "Next: first Admin");
  await step(page, "Step 5: First Admin");
}
