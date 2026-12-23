import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import postgres from "postgres";
import { ACCOUNT_COPY as WORDS, accountOutcomeWords } from "../../src/lib/parents/signin-settings-copy";
import { E2E_ACCOUNT, connectZelda, googleOnForParents } from "./accounts-seed";
import { clearZeldaCounts, keepZeldaProof, setZeldaProof } from "./authenticator-steps";
import { parentSessionCookie } from "./parent-session";

/**
 * Connecting a Google account on Sign-in settings, in the browser (issue #406): the press leaves for Google with the round
 * trip's cookie set, a Cancel there comes back from another site with that cookie and says so, and Disconnect. Google is
 * played by the page itself: no request reaches it. The return with a code needs Google's answer to the server, so it is
 * tests/integration/connected-accounts.test.ts's, against a stand-in. Everything is put back.
 */
const sql = postgres(process.env.DATABASE_URL!);
const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
let restore: () => Promise<void> = async () => undefined, putProofBack: () => Promise<void> = async () => undefined;
test.describe.configure({ mode: "serial" });
test.beforeAll(async () => {
  putProofBack = await keepZeldaProof(sql);
  ({ restore } = await googleOnForParents(sql));
  await clearZeldaCounts(sql);
});
test.afterAll(async () => { await restore(); await putProofBack(); await clearZeldaCounts(sql); await sql.end(); });

test("a parent leaves for Google, cancels there and is told; then disconnects an account", async ({ context, page }) => {
  await context.addCookies([parentSessionCookie()]);
  await setZeldaProof(sql, true);
  const asked: URL[] = [];
  await page.route("https://accounts.google.com/**", async (route) => {
    const u = new URL(route.request().url());
    asked.push(u);
    const back = new URL(u.searchParams.get("redirect_uri")!);
    back.searchParams.set("state", u.searchParams.get("state")!);
    back.searchParams.set("error", "access_denied");
    await route.fulfill({ contentType: "text/html", body: `<!doctype html><title>Google</title><a href="${back.href.replaceAll("&", "&amp;")}">Cancel</a>` });
  });
  await page.goto("/family/sign-in");
  const card = page.getByRole("region", { name: WORDS.title(["Google"]), exact: true });
  await expect(card.getByText(WORDS.notConnected)).toBeVisible();
  await card.getByRole("button", { name: WORDS.connect("Google") }).click();
  await expect(page).toHaveURL(/^https:\/\/accounts\.google\.com\//);
  expect(asked[0]!.searchParams.get("scope")!.split(" ").sort()).toEqual(["email", "openid", "profile"]);
  expect(asked[0]!.searchParams.get("prompt")).toBe("select_account");
  await page.getByRole("link", { name: "Cancel" }).click();
  await expect(card.getByText(accountOutcomeWords("Google").cancelled)).toBeVisible();
  expect((await context.cookies()).some((c) => c.name.includes("account_trip"))).toBe(false);

  await connectZelda(sql);
  await page.goto("/family/sign-in?google=connected");
  await expect(card.getByText(accountOutcomeWords("Google").connected)).toBeVisible();
  await expect(card).toContainText(E2E_ACCOUNT.shown);
  const results = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
  expect(results.violations.map((v) => v.id)).toEqual([]);
  await card.getByRole("button", { name: WORDS.disconnect("Google") }).click();
  await expect(card.getByText(WORDS.disconnected("Google"))).toBeVisible();
  await expect(card.getByText(WORDS.notConnected)).toBeVisible();
  await setZeldaProof(sql, false);
  await page.goto("/family/sign-in");
  await expect(card.getByRole("button", { name: WORDS.connect("Google") })).toHaveCount(0);
  await expect(card.getByLabel("Your password")).toBeVisible();
});
