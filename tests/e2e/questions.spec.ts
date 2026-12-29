import { test, expect } from "@playwright/test";
import postgres from "postgres";
import { parentSessionCookie } from "./parent-session";
import { pick } from "./row-menu";
import { staffSessionCookie } from "./staff-session";
import { QUESTIONS, removeQuestions, seedQuestions, type SeededQuestions } from "./questions-seed";

/**
 * Questions for families in a browser (docs/superpowers/specs/2026-12-22-questions-for-families-design.md): a parent
 * answers from Home, some now and some later, and changes one; staff read the counts and answer for the family once the
 * due date has passed. The questions are put in and taken away (questions-seed.ts).
 */
const sql = postgres(process.env.DATABASE_URL!);
let q: SeededQuestions;
test.beforeEach(async () => { q = await seedQuestions(sql); });
test.afterEach(async () => { await removeQuestions(sql, q); });
test.afterAll(async () => { await sql.end(); });

test("a parent answers from Home, is told what is left, and changes an answer", async ({ page, context }) => {
  await context.addCookies([parentSessionCookie()]);
  await page.goto("/");
  const todo = page.getByRole("region", { name: "To do" });
  await todo.getByRole("link", { name: new RegExp(`^Answer ?: ${QUESTIONS.size}, Yaretzi`) }).click();
  await expect(page).toHaveURL(/\/season\/questions$/);
  const card = page.getByRole("region", { name: /^Yaretzi/ });
  const save = page.getByRole("button", { name: "Save answers" });
  await save.click();
  const outcome = page.locator("form.questions > .notice");
  await expect(outcome).toContainText("Choose an answer first.");
  await expect(outcome).toBeFocused();
  // Reached and set from the keyboard, each control with its label.
  await card.getByLabel(QUESTIONS.size).selectOption({ label: "Adult M" });
  await card.getByRole("group", { name: QUESTIONS.lunch }).getByLabel("Turkey sandwich").focus();
  await page.keyboard.press("ArrowDown");
  await expect(card.getByLabel("Veggie wrap")).toBeChecked();
  await save.click();
  await expect(outcome).toContainText(/Saved\. You have \d questions? left\./);
  await expect(outcome).toBeFocused();
  // Changed in the same visit, which the page then knows it saved, and again after a reload.
  await card.getByLabel(QUESTIONS.size).selectOption({ label: "Adult L" });
  await save.click();
  // The words are the first save's too, so the reload waits for what is stored.
  await expect.poll(async () => (await sql`SELECT choice_id FROM requirement_answer WHERE requirement_id = ${q.size.id}`).map((r) => r.choice_id)).toEqual([q.size.choice("Adult L")]);
  await page.reload();
  await expect(card.getByLabel(QUESTIONS.size)).toHaveValue(q.size.choice("Adult L"));
  await page.goto("/");
  await expect(todo.getByRole("link", { name: new RegExp(`^Answer ?: ${QUESTIONS.size}, Yaretzi`) })).toHaveCount(0);
});

test("staff answer for a student after the due date, and the parent reads that the club did", async ({ page, context }) => {
  await context.addCookies([staffSessionCookie(), parentSessionCookie()]);
  await page.goto(`/staff/seasons/progress/${q.hat.id}`);
  const row = page.locator(".progress-rows tbody tr").filter({ hasText: "Yaretzi" });
  await pick(row, "Answer for them");
  const drawer = page.getByRole("dialog", { name: /^(Answer|Change the answer) for Yaretzi/ });
  await drawer.getByLabel("Answer").selectOption({ label: "Medium" });
  await drawer.getByRole("button", { name: "Save this answer" }).click();
  await expect(drawer).toContainText("Saved. The family sees that the club chose it.");
  // Changed again without closing it: the form knows what it saved.
  await drawer.getByLabel("Answer").selectOption({ label: "Large" });
  await drawer.getByRole("button", { name: "Save this answer" }).click();
  await expect.poll(async () => (await sql`SELECT choice_id FROM requirement_answer WHERE requirement_id = ${q.hat.id}`).map((r) => r.choice_id)).toEqual([q.hat.choice("Large")]);
  await page.keyboard.press("Escape");
  await expect(row).toContainText("Large");
  await page.getByLabel("Choice", { exact: true }).selectOption({ label: "Large" });
  await page.getByRole("button", { name: "Find", exact: true }).click();
  await expect(page.locator(".progress-rows tbody tr")).toHaveCount(1);
  await page.goto("/season/questions");
  await expect(page.getByRole("region", { name: /^Yaretzi/ })).toContainText("The club chose Large for you");
});

test("staff write a question with its choices one on each line, then rename and add one", async ({ page, context }) => {
  await context.addCookies([staffSessionCookie()]);
  const title = `Jacket size ${Date.now()}`;
  try {
    await page.goto(`/staff/seasons/${q.seasonId}`);
    await page.getByRole("region", { name: "4. Wrap-up" }).getByRole("link", { name: "Add a requirement to Wrap-up" }).click();
    const drawer = page.getByRole("dialog");
    await drawer.getByLabel("Kind").selectOption("question");
    await drawer.getByLabel("What it is, in your club's words").fill(title);
    await drawer.getByLabel("Choices, one on each line").fill("Small\nMedium\nLarge");
    await drawer.getByRole("button", { name: "Add requirement" }).click();
    await expect(drawer).toContainText("Added.");
    const [made] = await sql`SELECT id, question FROM requirement WHERE title = ${title}`;
    await page.goto(`/staff/seasons/${q.seasonId}/requirements/${made!.id}`);
    const settings = page.getByRole("region", { name: "Settings" });
    await settings.getByLabel("Choice 2").fill("Mid");
    await settings.getByRole("button", { name: "Move up Large" }).click();
    await settings.getByRole("button", { name: "Add a choice" }).click();
    await settings.getByLabel("Choice 4").fill("Extra large");
    await settings.getByRole("button", { name: "Save requirement" }).click();
    await expect(settings).toContainText("Saved.");
    await settings.getByRole("button", { name: "Save requirement" }).click(); // a second save keeps the new one's id
    const [after] = await sql`SELECT question FROM requirement WHERE id = ${made!.id}`;
    const labels = (after!.question.choices as { id: string; label: string }[]).map((c) => c.label);
    expect(labels).toEqual(["Small", "Large", "Mid", "Extra large"]);
    expect(after!.question.choices[2].id).toBe(made!.question.choices[1].id);
  } finally {
    await sql`DELETE FROM requirement WHERE title = ${title}`;
  }
});
