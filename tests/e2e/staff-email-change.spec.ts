import { test, expect } from "@playwright/test";
import postgres from "postgres";
import { staffSessionCookie } from "./staff-session";
import { MOVER, makeMover, mintMoverLink, removeMover } from "./email-link-seed";
import { NO_SUCH_LINK } from "./signin-links";

/**
 * Staff change a parent's sign-in email (issue #192) in the browser, on a person of this spec's own: at once on the
 * parent's page for someone who has never set up their sign-in, and by the link a visitor with no session confirms. The
 * mail, the refusals and the books are proved in tests/integration/staff-email-change.test.ts.
 */
const sql = postgres(process.env.DATABASE_URL!);
test.afterEach(async () => { await removeMover(sql); });
test.afterAll(async () => { await sql.end(); });
const emailOf = async (id: string) => (await sql<{ email: string }[]>`SELECT email FROM parent WHERE id = ${id}`)[0]!.email;

test("staff change the email of someone who has never set up their sign-in, at once", async ({ page, context }) => {
  await context.addCookies([staffSessionCookie()]);
  const id = await makeMover(sql, { setUp: false });
  await page.goto(`/staff/parents/${id}`);
  const card = page.getByRole("region", { name: "Sign-in email" });
  await card.getByLabel("New email").fill(MOVER.newEmail);
  await card.getByRole("button", { name: "Change sign-in email" }).click();
  await expect(card.getByText(`Changed. ${MOVER.name}'s sign-in email is now ${MOVER.newEmail}.`)).toBeVisible();
  expect(await emailOf(id)).toBe(MOVER.newEmail);
});

test("staff cancel a change that waits, and its link is dead", async ({ page, context }) => {
  await context.addCookies([staffSessionCookie()]);
  const id = await makeMover(sql, { setUp: true });
  const token = await mintMoverLink(sql, id);
  await page.goto(`/staff/parents/${id}`);
  const card = page.getByRole("region", { name: "Sign-in email" });
  await expect(card).toContainText(`Waiting for ${MOVER.newEmail} to confirm`);
  await card.getByRole("button", { name: "Cancel this change" }).click();
  await expect(card.getByText(`Canceled. ${MOVER.name} still signs in with ${MOVER.email}.`)).toBeVisible();
  await expect(card.getByRole("button", { name: "Email the confirmation link" })).toBeVisible();
  await page.goto(`/sign-in/email/${token}`);
  await expect(page.getByText("This link has expired or has already been used.")).toBeVisible();
});

test("the new address confirms with no session, once, and nobody is signed in", async ({ page, context }) => {
  const id = await makeMover(sql, { setUp: true });
  const token = await mintMoverLink(sql, id);
  const res = await page.goto(`/sign-in/email/${token}`);
  expect(res?.headers()["cache-control"]).toContain("no-store");
  expect(res?.headers()["referrer-policy"]).toBe("no-referrer");
  await expect(page.locator('meta[name="referrer"]')).toHaveAttribute("content", "no-referrer");
  for (const text of [MOVER.name, MOVER.email, MOVER.newEmail, "Second Family"]) expect(await page.content()).not.toContain(text);
  expect(await emailOf(id)).toBe(MOVER.email); // opening it changed nothing
  await page.getByRole("button", { name: "Yes, use this address" }).click();
  await expect(page.getByText("Done. From now on, sign in with your new email.")).toBeVisible();
  expect(await emailOf(id)).toBe(MOVER.newEmail);
  expect((await context.cookies()).filter((c) => c.name.includes("session"))).toEqual([]);
  await page.reload();
  await expect(page.getByText("This link has expired or has already been used.")).toBeVisible();
  await expect(page.getByRole("button")).toHaveCount(0);
});

test("a link that names nothing says so, and is sent no-store and with no referrer", async ({ page }) => {
  for (const path of [`/sign-in/email/${NO_SUCH_LINK}`, "/sign-in/email/not-a-token"]) {
    const res = await page.goto(path);
    expect(res?.status(), path).toBe(200);
    expect(res?.headers()["cache-control"], path).toContain("no-store");
    expect(res?.headers()["referrer-policy"], path).toBe("no-referrer");
    await expect(page.getByText("This link has expired or has already been used.")).toBeVisible();
    await expect(page.getByRole("button")).toHaveCount(0);
  }
});
