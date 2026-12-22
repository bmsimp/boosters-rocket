import { expect, type Locator, type Page, type Request, type TestType, type PlaywrightTestArgs, type PlaywrightTestOptions, type PlaywrightWorkerArgs, type PlaywrightWorkerOptions } from "@playwright/test";
import postgres from "postgres";
import { staffSessionCookie } from "./staff-session";
import { E2E_STORE } from "./store-seed";
import { withoutQuickBooksTokens } from "./no-quickbooks-tokens";
import { watchOutside } from "./only-this-portal";

/**
 * What the specs of the page that moves the portal's store share (store-move.spec.ts, store-move-tick.spec.ts).
 *
 * Every press runs inside `movable()`, with no QuickBooks token it could use, so nothing can reach Intuit or Boosters
 * Rocket Connect (./no-quickbooks-tokens.ts, which also checks that nothing was sent), and the browser asks only this
 * portal (./only-this-portal.ts, `start()`): a press is stopped by the read's limits, refused for want of the token, or
 * finds that the store is in QuickBooks already. What each test changes is put back after, also when it fails, but for
 * `token_mode` (there).
 */
/** Each spec's own connection: one worker may run both, and the first to end would close a shared one. */
export let sql: postgres.Sql;
const REALM = "9130000000000001";
const PACE = "store.catalog.pace.quickbooks";
export const LIST = "quickbooks.items.read";
export const TOO_SOON = "Nothing moved, as QuickBooks was read less than a minute ago.";
export const MOVE = "/staff/store/items/move";
/** Where the press is sent. */
export const CONFIRM = `${MOVE}/confirm`;

/** Each test of the spec asks only this portal, signed in as staff, and fails if its browser tried anything else. */
export function start(test: TestType<PlaywrightTestArgs & PlaywrightTestOptions, PlaywrightWorkerArgs & PlaywrightWorkerOptions>) {
  let outside: string[];
  test.beforeAll(() => { sql = postgres(process.env.DATABASE_URL!); });
  test.afterAll(async () => { await sql.end(); });
  test.beforeEach(async ({ context, baseURL }) => {
    outside = await watchOutside(context, baseURL!);
    await context.addCookies([staffSessionCookie()]);
  });
  test.afterEach(async ({ context }) => {
    for (const page of context.pages()) await page.close(); // what the last click asked for is kept by now
    expect(outside, "asked of anything but the portal").toEqual([]);
  });
}

/** The state of QuickBooks' reads, by the database's clock: staff's last began just now, or one is under way. */
export const limited = (why: "too_soon" | "reading") => sql`INSERT INTO setting (key, value) SELECT ${PACE}, jsonb_build_object('scope', ${REALM}::text, 'triedAt', t, 'failures', 0, 'failed', false, 'okAt', t,
    'staffAt', CASE WHEN ${why === "too_soon"} THEN t END,
    'reading', CASE WHEN ${why === "reading"} THEN jsonb_build_object('id', 'e2e', 'until', to_char((clock_timestamp() + interval '4 minutes') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) END)
  FROM (SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS t) AS now
  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;

/** A read of QuickBooks under way that ends in `minutes`, by the database's clock: a confirmed press's, or any other's. */
export const underWay = (whose: "press" | "read", minutes = 4) => sql`INSERT INTO setting (key, value) SELECT ${PACE}, jsonb_build_object('scope', ${`${REALM} move`}::text, 'triedAt', t, 'failures', 1, 'failed', false, 'okAt', NULL, 'staffAt', t,
    'reading', jsonb_build_object('id', 'e2e', 'until', to_char((clock_timestamp() + make_interval(mins => ${minutes})) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) || ${whose === "press" ? sql.json({ press: true }) : sql.json({})}::jsonb)
  FROM (SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS t) AS now
  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
/** That read has ended. */
export const ended = () => sql`DELETE FROM setting WHERE key = ${PACE}`;
/** A move that worked takes no click for a second, so a double click opens nothing: past that, a press is one of its own. */
export const aSecondLater = (page: Page) => page.evaluate(() => new Promise<void>((r) => { setTimeout(r, 1000); }));

/** The shirt tied to a priced product and a whole list read, so there is a move to confirm: one item moves and two are hidden. */
export async function movable(work: () => Promise<void>, o: { triesReads?: boolean } = {}) {
  const [hoodie] = await sql`SELECT name FROM store_item WHERE id = ${E2E_STORE.hoodie}`;
  const [where] = await sql`SELECT value FROM setting WHERE key = 'store.where'`;
  try {
    await sql`INSERT INTO qbo_item (qbo_id, name, type, active, unit_price_cents, realm_id) VALUES ('9301', 'Shirt sales', 'NonInventory', true, 1800, ${REALM})`;
    await sql`INSERT INTO setting (key, value) VALUES (${LIST}, ${sql.json({ realmId: REALM, at: new Date().toISOString() })}) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
    await sql`INSERT INTO qbo_store_item (item_id, item_qbo_id, realm_id) VALUES (${E2E_STORE.shirt}, '9301', ${REALM})`;
    await withoutQuickBooksTokens(sql, work, o);
  } finally {
    await sql`UPDATE setting SET value = ${sql.json(where!.value as never)} WHERE key = 'store.where'`;
    await sql`UPDATE store_item SET name = ${hoodie!.name as string} WHERE id = ${E2E_STORE.hoodie}`;
    await sql`DELETE FROM qbo_store_item WHERE item_id = ${E2E_STORE.shirt}`;
    await sql`DELETE FROM qbo_item WHERE qbo_id = '9301' AND realm_id = ${REALM}`;
    await sql`DELETE FROM setting WHERE key IN (${PACE}, ${LIST})`;
  }
}

export const on = (page: Page) => ({
  go: page.getByRole("button", { name: "Move this store and hide 2 items" }),
  moving: page.getByRole("button", { name: "Moving…" }),
  changed: page.getByText("This list has changed"),
  /** Said of a press that runs, to anyone but the one waiting for its answer. Not `exact`: a notice's text starts with its own word, "Note". */
  mayBeMoving: page.getByText("This store may be moving right now. Reload the page in a minute to check, though it can take a few minutes."),
  box: page.getByRole("checkbox", { name: "I've checked everything this move will change" }),
  words: page.locator("label", { hasText: "I've checked everything this move will change" }),
  back: page.getByRole("link", { name: "Back to Store items" }),
  /** The answer, where the focus is. */
  answer: page.locator("main .notice:focus"),
});
export const rename = (name: string) => sql`UPDATE store_item SET name = ${name} WHERE id = ${E2E_STORE.hoodie}`;

/** Store items, then its own way to the page, as staff come to it. */
export async function openMove(page: Page) {
  await page.goto("/staff/store/items");
  await page.getByRole("link", { name: "Review moving this store" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Move this store to QuickBooks" })).toBeVisible();
}

/**
 * Holds what the server answered on this page, so a press has run there and only its answer waits: each press's, or
 * each refresh of the page's data. `asked` settles once one is held; `letGo` lets all of them go, now and later.
 */
export async function hold(page: Page, what: "answers" | "page data") {
  let asked!: () => void, letGo!: () => void;
  const isAsked = new Promise<void>((r) => { asked = r; }), gone = new Promise<void>((r) => { letGo = r; });
  await page.route((u) => u.pathname === MOVE || u.pathname === CONFIRM, async (route) => {
    const r = route.request();
    const mine = what === "answers" ? r.method() === "POST" : r.method() === "GET" && r.headers()["rsc"] === "1";
    if (!mine) return route.fallback();
    const response = await route.fetch();
    asked();
    await gone;
    await route.fulfill({ response }).catch(() => undefined); // its page may be gone
  });
  return { asked: isAsked, letGo };
}
/** A refresh of the page's data, asked of Next's own router, as nothing on this page starts one by itself. */
export const refresh = (page: Page) => page.evaluate(() => { (window as unknown as { next: { router: { refresh(): void } } }).next.router.refresh(); });

/** Staff's two steps: the tick for the list on the page, then the press. */
export async function confirm(page: Page) {
  await on(page).box.check();
  await on(page).go.click();
}
/** A colleague's move, just before. */
export const done = () => sql`UPDATE setting SET value = ${sql.json({ where: "quickbooks" })} WHERE key = 'store.where'`;
/** The answer of a press stopped by the limit, with the focus or without. */
export const answerOf = (page: Page) => page.locator("main .notice", { hasText: TOO_SOON });
/**
 * Counts the presses, until `stop`: whatever the page asks for that isn't a GET, at any address, a server action's
 * too, as nothing else on the page asks for any. `to` says where each went. It is what the page asked the browser for:
 * not when the browser sent it on, nor what reached the server.
 */
export function presses(page: Page) {
  const count = (r: Request) => { if (r.method() !== "GET") { sent.n += 1; sent.to.push(`${r.method()} ${new URL(r.url()).pathname}${r.headers()["next-action"] ? " as a server action" : ""}`); } };
  const sent = { n: 0, to: [] as string[], stop: () => { page.off("request", count); } };
  page.on("request", count);
  return sent;
}
export const TEXTS = ["standard", "large", "larger"];
export const widths = (project: string) => (project === "desktop" ? [840, 1440, 1920] : [320, 390]);
export const textSize = (page: Page, text: string) => page.evaluate((t) => { document.documentElement.dataset.text = t; }, text);
export const toBottom = (page: Page) => page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" }));
/** The page at its bottom, as an answer left it: with a list that changed, not yet checked. */
export async function changedList(page: Page, name = "Hoodie, renamed") {
  await openMove(page);
  await limited("too_soon");
  await rename(name);
  await confirm(page);
  await expect(on(page).answer).toContainText(TOO_SOON);
  await expect(on(page).changed).toBeVisible();
  await toBottom(page);
}
/** The middle of something, on the screen. */
export async function middle(of: Locator) {
  const r = (await of.boundingBox())!;
  return [r.x + r.width / 2, r.y + r.height / 2] as const;
}
/** What can be pressed within `r`, as it was on the screen, but the running press: what a second click there could hit. */
export const pressable = (page: Page, r: { x: number; y: number; width: number; height: number }) => page.evaluate((r) => {
  const found = new Set<string>();
  for (let x = r.x + 1; x < r.x + r.width; x += 4) for (let y = r.y + 1; y < r.y + r.height; y += 4) {
    const el = document.elementFromPoint(x, y)?.closest("a, button, input, label, [tabindex='0'], [role=button]");
    if (el && el.textContent?.trim() !== "Moving…") found.add(`${el.tagName} ${el.textContent?.trim()}`);
  }
  return [...found];
}, r);

/** The whole page at each text size, and at 1920 wide as well as 1440 (a name that says its width is taken at that one alone). */
export async function pictures(page: Page, name: string, project: string) {
  const size = page.viewportSize()!;
  for (const width of project === "desktop" && !/-\d+$/.test(name) ? [1440, 1920] : [size.width]) {
    await page.setViewportSize({ width, height: size.height });
    for (const text of TEXTS) {
      await textSize(page, text);
      await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations !== Infinity).map((a) => a.finished.catch(() => undefined))));
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" })); // or a phone's tab bar is drawn over the answer
      await page.screenshot({ path: `test-results/screenshots/store-q1-movepage-${name}${width === 1920 && !name.endsWith("-1920") ? "-1920" : ""}-${text}-${project}.png`, fullPage: true });
    }
  }
  await textSize(page, "standard");
  await page.setViewportSize(size);
}
