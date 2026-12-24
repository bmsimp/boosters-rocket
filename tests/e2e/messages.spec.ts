import { test, expect, type Browser, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import postgres from "postgres";
import { PARENT_SESSION_TOKEN, parentSessionCookie } from "./parent-session";
import { staffSessionCookie } from "./staff-session";
import { stopEmailsToken } from "./stop-emails-seed";
import { E2E_MESSAGE, E2E_OTHER_FAMILY_MESSAGE, E2E_SCHEDULED } from "./messages-seed";

/**
 * Club messages end to end (docs/superpowers/specs/2026-11-23-club-messages-design.md, section 13), on a phone and on a
 * laptop: the seeded Admin (scripts/seed-e2e.ts, also E2E_MESSAGE's poster) posts a message with "Also email families"
 * ticked; Zelda sees it on Home, opens it (it is read for her), and opens the poster's profile; the Admin edits it and
 * Zelda sees "Edited" and its earlier version; the Admin deletes it and Zelda's link to it is "not found". Each page is
 * checked with axe (WCAG 2.0 to 2.2, A and AA; contrast is parent-a11y.spec.ts's, in every display mode) and for
 * sideways scrolling. Then a message for a group (issue #400): the counts follow the ticks, Zelda reads the one for her
 * student's group, and the one for another family's group is nowhere for her. And a message to one family (issue #277):
 * from the family's page, for Zelda's own to read, while the seeded one to another family is nowhere for her.
 * And a scheduled one (issue #278): refused for a time that has passed, listed for staff and nowhere for Zelda, changed,
 * and then posted from its edit with Now, or deleted. And the last of messages next (issue #279): one pinned in place of
 * another, found by its words, with who has opened it, and its emails stopped on Display and from an email's own link.
 *
 * Both passes read one seed, so each posts a message of its own, by a title naming its pass, and leaves the seed as it
 * found it: the club's email switch is turned on for the spec and put back, and the message, deleted by the journey
 * itself, is removed with anything a pass cut off midway left. The seeded message is never opened, so Zelda's read of
 * it is as the seed left it: Home is checked only for this pass's message.
 */
const sql = postgres(process.env.DATABASE_URL!);
const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22a", "wcag22aa"];
const SWITCH = "messages.email_allowed";

let switchBefore: unknown;
let made: string[] = [];
let scheduled: string[] = [];
let madeGroup: string | null = null;
test.beforeAll(async () => {
  const [row] = await sql<{ value: unknown }[]>`SELECT value FROM setting WHERE key = ${SWITCH}`;
  switchBefore = row?.value;
  await sql`INSERT INTO setting (key, value) VALUES (${SWITCH}, ${sql.json({ emailAllowed: true })})
            ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
});
test.afterEach(async () => {
  for (const id of made) await removeMessage(id);
  made = [];
  for (const id of scheduled) await sql`DELETE FROM message_scheduled WHERE id = ${id}`;
  scheduled = [];
  if (madeGroup) {
    await sql`DELETE FROM club_group_member WHERE group_id = ${madeGroup}`;
    await sql`DELETE FROM club_group WHERE id = ${madeGroup}`;
    madeGroup = null;
  }
});
test.afterAll(async () => {
  if (switchBefore === undefined) await sql`DELETE FROM setting WHERE key = ${SWITCH}`;
  else await sql`UPDATE setting SET value = ${sql.json(switchBefore as Parameters<typeof sql.json>[0])} WHERE key = ${SWITCH}`;
  await sql.end();
});

/** Everything of one message, whatever state a pass left it in: its reads and mail go with it (on delete cascade). */
async function removeMessage(id: string) {
  await sql`DELETE FROM message_version WHERE message_id = ${id}`;
  await sql`DELETE FROM message_file WHERE message_id = ${id}`;
  await sql`DELETE FROM message_group WHERE message_id = ${id}`;
  await sql`DELETE FROM message WHERE id = ${id}`;
}

async function signedIn(browser: Browser, who: "staff" | "parent", baseURL: string | undefined, viewport: { width: number; height: number } | null): Promise<Page> {
  const context = await browser.newContext({ baseURL, viewport: viewport ?? undefined });
  await context.addCookies([who === "staff" ? staffSessionCookie() : parentSessionCookie()]);
  return context.newPage();
}

async function checked(page: Page, where: string) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth), `${where} scrolls sideways`).toBe(false);
  const results = await new AxeBuilder({ page }).withTags(AXE_TAGS).disableRules(["color-contrast"]).analyze();
  expect(results.violations.flatMap((v) => v.nodes.map((n) => `${where} · ${n.target.join(" ")}: ${v.id} (${v.help})`))).toEqual([]);
}

/** A one-pixel PNG: a picture the upload route takes by its bytes. */
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

/**
 * A picture added through the toolbar's image button (the template's upload box, its file sent to the staff upload
 * route), then described in the field shown while it is selected. Its description starts empty, not as the file's name.
 */
async function addPicture(page: Page, alt: string) {
  await page.getByRole("toolbar", { name: "Formatting" }).getByRole("button", { name: "Add image" }).click();
  await page.locator(".tiptap-image-upload input[type=file]").setInputFiles({ name: "IMG_2041.png", mimeType: "image/png", buffer: PNG });
  const picture = editorOf(page).locator("img");
  await expect(picture).toHaveCount(1);
  await picture.click();
  const description = page.getByLabel("What the picture shows", { exact: true });
  await expect(description).toHaveValue("");
  await description.fill(alt);
  await expect(page.getByRole("list", { name: "Files in this message" })).toContainText("IMG_2041.png");
}

/** The body editor, there once the form has drawn it in the browser: typing before then could be lost. */
const editorOf = (page: Page) => page.getByRole("textbox", { name: "Message", exact: true });

test("staff post a message with its email, a parent reads it and its poster's profile, the poster edits it, and an Admin deletes it", async ({ browser, baseURL, viewport }, info) => {
  const title = `Bus times for the away game (${info.project.name})`;
  const edited = `Bus times for the away game, changed (${info.project.name})`;
  const staff = await signedIn(browser, "staff", baseURL, viewport);
  const parent = await signedIn(browser, "parent", baseURL, viewport);

  // --- staff post it, the box ticked ---------------------------------------------------------------------------------
  expect((await staff.goto("/staff/messages/new"))?.status()).toBe(200);
  await expect(editorOf(staff)).toBeVisible();
  await staff.getByLabel("Title", { exact: true }).fill(title);
  // A title alone isn't a message: the body needs some words or a picture.
  await staff.getByRole("button", { name: "Post", exact: true }).click();
  await expect(staff.getByText("Add a few words or a picture to the message.")).toBeVisible();
  await expect(staff).toHaveURL(/\/staff\/messages\/new$/);
  await editorOf(staff).click();
  await staff.keyboard.type("The bus leaves the school at 3:15.");
  // The template's toolbar works on what is written: its list menu, and the tools it keeps (none body.ts refuses).
  await staff.keyboard.press("Enter");
  const toolbar = staff.getByRole("toolbar", { name: "Formatting" });
  for (const gone of ["Strike", "Code", "Blockquote", "Highlight", "Superscript", "Subscript", "Align left"]) {
    await expect(toolbar.getByRole("button", { name: gone, exact: true })).toHaveCount(0);
  }
  await toolbar.getByRole("button", { name: "List options" }).click();
  await expect(staff.getByRole("menuitem", { name: /Task List/ })).toHaveCount(0);
  await staff.getByRole("menuitem", { name: /Bullet List/ }).click();
  // The menu hands the focus back to the writing area as it closes: type once the list is there and it has the focus.
  await expect(editorOf(staff).locator("li")).toHaveCount(1);
  await expect(editorOf(staff)).toBeFocused();
  await staff.keyboard.type("Bring water.");
  // Out of the list, a picture, uploaded and described.
  await staff.keyboard.press("Enter");
  await staff.keyboard.press("Enter");
  await addPicture(staff, "The team at the bus");
  const box = staff.getByRole("checkbox", { name: "Also email families" });
  await expect(box).toBeChecked();
  // The editor is what staff see (no Preview): beside the box, how many addresses the email goes to.
  await expect(staff.getByText(/^Goes to \d+ address(es)?\./)).toBeVisible();
  await expect(staff.getByText(/^This goes to \d+ famil(y|ies)\.$/)).toBeVisible();
  await expect(staff.getByRole("toolbar", { name: "Formatting" })).toBeVisible();
  await checked(staff, "/staff/messages/new");
  await staff.getByRole("button", { name: "Post", exact: true }).click();
  await expect(staff).toHaveURL(/\/staff\/messages\/[0-9a-f-]{36}$/);
  const id = new URL(staff.url()).pathname.split("/").pop()!;
  made.push(id);
  await expect(staff.getByRole("heading", { level: 1 })).toHaveText(title);
  await expect(staff.locator(".msg-body li").first()).toHaveText("Bring water.");
  // Its email is queued for every parent who can sign in, Zelda among them; staff see how far it has got.
  const [queued] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM message_mail m JOIN message_version v ON v.id = m.version_id
                                               WHERE v.message_id = ${id} AND m.address = 'zelda@example.com'`;
  expect(queued!.n).toBe(1);
  await expect(staff.getByRole("heading", { name: /^Version 1: (Emailing|Emailed)/ })).toBeVisible();
  await checked(staff, "/staff/messages/[id]");

  // --- a parent sees it on Home, opens it, and it is read --------------------------------------------------------
  expect((await parent.goto("/"))?.status()).toBe(200);
  const card = parent.locator(".home-messages");
  await expect(card.getByRole("heading", { name: /^\d+ new messages? from the club$/ })).toBeVisible();
  await expect(card.getByRole("link", { name: title })).toBeVisible();
  await checked(parent, "/ (Home), a new message");
  await card.getByRole("link", { name: /^Read (it|them) in Messages$/ }).click();
  await expect(parent).toHaveURL(/\/messages$/);
  const row = parent.locator(".list-row").filter({ hasText: title });
  await expect(row).toContainText("New");
  await expect(row).toContainText("Posted by E2E Admin");
  await checked(parent, "/messages");
  await row.getByRole("link").click();
  await expect(parent).toHaveURL(new RegExp(`/messages/${id}$`));
  await expect(parent.getByRole("heading", { level: 1 })).toHaveText(title);
  await expect(parent.locator("main")).toContainText("The bus leaves the school at 3:15.");
  await expect(parent.locator("main")).toContainText("Posted by E2E Admin");
  await expect(parent.locator("main")).not.toContainText("Edited");
  // The picture, from the parent's file route, with the words its poster gave it.
  const shown = parent.locator(".msg-body img");
  await expect(shown).toHaveAttribute("alt", "The team at the bus");
  await expect(shown).toHaveAttribute("src", /^\/messages\/files\/[0-9a-f-]{36}$/);
  await shown.scrollIntoViewIfNeeded();
  await expect.poll(() => shown.evaluate((img: HTMLImageElement) => img.complete ? img.naturalWidth : 0)).toBe(1);
  await checked(parent, "/messages/[id]");
  await parent.goto("/messages");
  await expect(parent.locator(".list-row").filter({ hasText: title })).not.toContainText("New");
  await parent.goto("/");
  await expect(parent.locator("main")).not.toContainText(title);

  // --- the poster's profile ----------------------------------------------------------------------------------------
  await parent.goto(`/messages/${id}`);
  await parent.getByRole("link", { name: "E2E Admin", exact: true }).click();
  await expect(parent).toHaveURL(new RegExp(`/messages/from/${E2E_MESSAGE.posterId}$`));
  await expect(parent.getByRole("heading", { level: 1 })).toHaveText("E2E Admin");
  await expect(parent.getByRole("link", { name: "e2e-admin@example.org" })).toHaveAttribute("href", "mailto:e2e-admin@example.org");
  await expect(parent.locator(".list-row").filter({ hasText: title })).toBeVisible();
  await checked(parent, "/messages/from/[staffId]");

  // --- the poster edits it ---------------------------------------------------------------------------------------
  await staff.goto(`/staff/messages/${id}`);
  await staff.getByRole("link", { name: "Edit", exact: true }).click();
  await expect(staff).toHaveURL(new RegExp(`/staff/messages/${id}/edit$`));
  await expect(editorOf(staff)).toContainText("The bus leaves the school at 3:15.");
  await staff.getByLabel("Title", { exact: true }).fill(edited);
  await editorOf(staff).click();
  await staff.keyboard.press("ControlOrMeta+A");
  await staff.keyboard.type("The bus now leaves the school at 2:45.");
  await expect(staff.getByRole("checkbox", { name: "Email families about this change" })).toBeChecked();
  await checked(staff, "/staff/messages/[id]/edit");
  await staff.getByRole("button", { name: "Save changes" }).click();
  await expect(staff).toHaveURL(new RegExp(`/staff/messages/${id}$`));
  await expect(staff.getByRole("heading", { level: 1 })).toHaveText(edited);
  await expect(staff.getByRole("heading", { name: "Earlier versions" })).toBeVisible();

  // --- the parent sees "Edited" and the earlier version ------------------------------------------------------------
  await parent.goto("/messages");
  // An emailed edit makes it new again.
  await expect(parent.locator(".list-row").filter({ hasText: edited })).toContainText("New");
  await parent.goto(`/messages/${id}`);
  await expect(parent.getByRole("heading", { level: 1 })).toHaveText(edited);
  await expect(parent.locator("main")).toContainText("The bus now leaves the school at 2:45.");
  await expect(parent.locator("main")).toContainText("Edited");
  await expect(parent.getByRole("heading", { name: "Earlier versions" })).toBeVisible();
  await parent.getByRole("link", { name: /^Version 1 · / }).click();
  await expect(parent).toHaveURL(new RegExp(`/messages/${id}\\?version=1$`));
  const earlier = parent.locator("main");
  await expect(earlier.getByRole("heading", { name: "Version 1", exact: true })).toBeVisible();
  await expect(earlier.getByRole("heading", { name: title, exact: true })).toBeVisible();
  await expect(earlier).toContainText("The bus leaves the school at 3:15.");
  await checked(parent, "/messages/[id], edited");

  // --- an Admin deletes it; the parent's link finds nothing --------------------------------------------------------
  await staff.goto(`/staff/messages/${id}`);
  await staff.getByRole("button", { name: "Delete message" }).click();
  await expect(staff.getByText(/^Delete this message\?/)).toBeVisible();
  await checked(staff, "/staff/messages/[id], asking to delete");
  await staff.getByRole("button", { name: "Yes, delete it" }).click();
  // The page is drawn again as the deleted message's: its line is a Notice, which starts with its tone's word ("Note").
  await expect(staff.getByRole("heading", { level: 1 })).toHaveText("Deleted message");
  await expect(staff.locator(".notice").filter({ hasText: /Deleted by E2E Admin on / })).toBeVisible();
  const [left] = await sql<{ versions: number; mail: number }[]>`SELECT
      (SELECT count(*)::int FROM message_version WHERE message_id = ${id}) AS versions,
      (SELECT count(*)::int FROM message_mail m JOIN message_version v ON v.id = m.version_id WHERE v.message_id = ${id}) AS mail`;
  expect(left).toEqual({ versions: 0, mail: 0 });
  expect((await parent.goto(`/messages/${id}`))?.status()).toBe(404);
  await parent.goto("/messages");
  await expect(parent.locator("main")).not.toContainText("Bus times for the away game");

  // --- a message that is a picture alone posts, and families see it -------------------------------------------------
  await staff.goto("/staff/messages/new");
  await expect(editorOf(staff)).toBeVisible();
  await staff.getByLabel("Title", { exact: true }).fill(`Team photo (${info.project.name})`);
  await addPicture(staff, "The whole team");
  await staff.getByRole("checkbox", { name: "Also email families" }).uncheck();
  await staff.getByRole("button", { name: "Post", exact: true }).click();
  await expect(staff).toHaveURL(/\/staff\/messages\/[0-9a-f-]{36}$/);
  const photo = new URL(staff.url()).pathname.split("/").pop()!;
  made.push(photo);
  await expect(staff.locator(".msg-body img")).toHaveAttribute("alt", "The whole team");
  await parent.goto(`/messages/${photo}`);
  await expect(parent.locator(".msg-body img")).toHaveAttribute("alt", "The whole team");

  await staff.context().close();
  await parent.context().close();
});

test("staff post a message for a group, and only its families can find it", async ({ browser, baseURL, viewport }, info) => {
  const staff = await signedIn(browser, "staff", baseURL, viewport);
  const parent = await signedIn(browser, "parent", baseURL, viewport);

  /** Posts to one group, checking on the way that the counts follow the tick. Returns the message's id. */
  async function postTo(group: string, title: string): Promise<string> {
    await staff.goto("/staff/messages/new");
    await expect(editorOf(staff)).toBeVisible();
    await staff.getByLabel("Title", { exact: true }).fill(title);
    await editorOf(staff).click();
    await staff.keyboard.type("Bring your sticks on Friday.");
    await staff.getByRole("radio", { name: /^Chosen groups/ }).check();
    await expect(staff.getByText("This goes to 0 families.", { exact: true })).toBeVisible();
    await staff.getByRole("checkbox", { name: new RegExp(group) }).check();
    await expect(staff.getByText("This goes to 1 family.", { exact: true })).toBeVisible();
    // An inactive group isn't offered.
    await expect(staff.getByRole("checkbox", { name: /Jazz band/ })).toHaveCount(0);
    await checked(staff, "/staff/messages/new, for a group");
    await staff.getByRole("button", { name: "Post", exact: true }).click();
    await expect(staff).toHaveURL(/\/staff\/messages\/[0-9a-f-]{36}$/);
    const id = new URL(staff.url()).pathname.split("/").pop()!;
    made.push(id);
    return id;
  }

  // A group of one student in a family Zelda is no guardian of. The seed's Zephyr group won't do: she guards its family
  // too, and a message is read by the person, whichever family is showing.
  const theirGroup = `Oboes (${info.project.name})`;
  const [group] = await sql<{ id: string }[]>`INSERT INTO club_group (name) VALUES (${theirGroup}) RETURNING id`;
  madeGroup = group!.id;
  const joined = await sql`INSERT INTO club_group_member (group_id, student_id)
    SELECT ${madeGroup}, s.id FROM student s JOIN family f ON f.id = s.family_id AND f.active
    WHERE s.active AND s.family_id NOT IN (SELECT g.family_id FROM guardian g JOIN parent p ON p.id = g.parent_id WHERE p.email = 'zelda@example.com')
    ORDER BY s.id LIMIT 1 RETURNING student_id`;
  expect(joined).toHaveLength(1);

  const ours = `Drumline on Friday (${info.project.name})`, theirs = `Sectional on Friday (${info.project.name})`;
  const own = await postTo("Drumline", ours);
  const other = await postTo("Oboes", theirs);

  await staff.goto("/staff/messages");
  await expect(staff.getByRole("row").filter({ hasText: ours })).toContainText("Drumline");
  await checked(staff, "/staff/messages, with For");
  await staff.goto(`/staff/messages/${own}/edit`);
  await expect(staff.getByText("This message is for Drumline. You can't change who it's for.")).toBeVisible();
  await expect(staff.getByRole("radio", { name: /^Chosen groups/ })).toHaveCount(0);

  await parent.goto("/messages");
  await expect(parent.locator(".list-row").filter({ hasText: ours })).toBeVisible();
  await expect(parent.locator("main")).not.toContainText(theirs);
  await parent.goto(`/messages/${own}`);
  await expect(parent.locator("main")).toContainText("For Drumline");
  await checked(parent, "/messages/[id], for a group");
  expect((await parent.goto(`/messages/${other}`))?.status()).toBe(404);

  await staff.context().close();
  await parent.context().close();
});

test("staff message one family from its page, and no other family can find it", async ({ browser, baseURL, viewport }, info) => {
  const staff = await signedIn(browser, "staff", baseURL, viewport);
  const parent = await signedIn(browser, "parent", baseURL, viewport);
  const title = `About your deposit (${info.project.name})`;
  // The family Zelda guards that her session shows.
  const [mine] = await sql<{ id: string }[]>`SELECT g.family_id AS id FROM guardian g JOIN parent p ON p.id = g.parent_id JOIN family f ON f.id = g.family_id AND f.active
    WHERE p.email = 'zelda@example.com' AND g.status = 'active' ORDER BY f.name LIMIT 1`;

  await staff.goto(`/staff/roster/${mine!.id}`);
  await staff.getByRole("link", { name: "Message this family", exact: true }).click();
  await expect(staff).toHaveURL(new RegExp(`/staff/messages/new\\?family=${mine!.id}$`));
  await expect(editorOf(staff)).toBeVisible();
  await expect(staff.getByText(/^For the .+$/)).toBeVisible();
  // Who it is for is fixed: the one choice left is when it posts.
  await expect(staff.getByRole("group", { name: "Who it's for" })).toHaveCount(0);
  await expect(staff.getByRole("radio")).toHaveCount(2);
  await expect(staff.getByRole("group", { name: "When to post" }).getByRole("radio")).toHaveCount(2);
  await expect(staff.getByText(/^This goes to \d+ parents? in the .+\.$/)).toBeVisible();
  await expect(staff.getByRole("checkbox", { name: "Also email this family" })).toBeChecked();
  await checked(staff, "/staff/messages/new, for one family");
  await staff.getByLabel("Title", { exact: true }).fill(title);
  await editorOf(staff).click();
  await staff.keyboard.type("The deposit came back to us.");
  await staff.getByRole("button", { name: "Post", exact: true }).click();
  await expect(staff).toHaveURL(/\/staff\/messages\/[0-9a-f-]{36}$/);
  const id = new URL(staff.url()).pathname.split("/").pop()!;
  made.push(id);
  await expect(staff.locator("main")).toContainText("For the ");
  await checked(staff, "/staff/messages/[id], to one family");
  await staff.goto("/staff/messages");
  await expect(staff.getByRole("row").filter({ hasText: title })).toContainText("The ");
  await checked(staff, "/staff/messages, with one family");

  await parent.goto("/messages");
  await expect(parent.locator(".list-row").filter({ hasText: title })).toBeVisible();
  await expect(parent.locator("main")).not.toContainText(E2E_OTHER_FAMILY_MESSAGE.title);
  await parent.goto(`/messages/${id}`);
  await expect(parent.locator("main")).toContainText("For the ");
  await checked(parent, "/messages/[id], to one family");
  expect((await parent.goto(`/messages/${E2E_OTHER_FAMILY_MESSAGE.id}`))?.status()).toBe(404);

  await staff.goto(`/staff/messages/${id}`);
  await staff.getByRole("button", { name: "Delete message" }).click();
  await expect(staff.getByText(/^Delete this message\? This family stops seeing it at once/)).toBeVisible();
  await staff.getByRole("button", { name: "Yes, delete it" }).click();
  await expect(staff.getByRole("heading", { level: 1 })).toHaveText("Deleted message");
  await staff.goto("/staff/messages");
  await expect(staff.getByRole("row").filter({ hasText: "One family" }).first()).toBeVisible();

  await staff.context().close();
  await parent.context().close();
});

test("staff schedule a message, no parent can find it, and it posts from its edit or is deleted", async ({ browser, baseURL, viewport }, info) => {
  test.setTimeout(90_000); // six pages checked with axe, one after another
  const staff = await signedIn(browser, "staff", baseURL, viewport);
  const parent = await signedIn(browser, "parent", baseURL, viewport);
  const title = `Call time on Saturday (${info.project.name})`;
  const day = (ahead: number) => new Date(Date.now() + ahead * 86_400_000).toISOString().slice(0, 10);
  const idOf = () => new URL(staff.url()).pathname.split("/").pop()!;

  await staff.goto("/staff/messages/new");
  await expect(editorOf(staff)).toBeVisible();
  await expect(staff.getByRole("radio", { name: "Now", exact: true })).toBeChecked();
  await staff.getByLabel("Title", { exact: true }).fill(title);
  await editorOf(staff).click();
  await staff.keyboard.type("Be in the band room by 7.");
  await staff.getByRole("radio", { name: "At a day and time", exact: true }).check();
  await staff.getByLabel("Day", { exact: true }).fill(day(-2));
  await staff.getByLabel("Time", { exact: true }).fill("08:00");
  const send = staff.getByRole("button", { name: "Schedule message", exact: true });
  await send.click();
  await expect(staff.getByText("That time has passed. Choose a later one.")).toBeVisible();
  await expect(staff.getByLabel("Title", { exact: true })).toHaveValue(title);
  await expect(editorOf(staff)).toContainText("Be in the band room by 7.");
  await checked(staff, "/staff/messages/new, scheduled");
  await staff.getByLabel("Day", { exact: true }).fill(day(20));
  await send.click();
  await expect(staff).toHaveURL(/\/staff\/messages\/scheduled\/[0-9a-f-]{36}$/);
  const id = idOf();
  scheduled.push(id);
  await expect(staff.locator("main")).toContainText(/Posts \w+, .+, 8:00 am/);
  await checked(staff, "/staff/messages/scheduled/[id]");
  await staff.goto("/staff/messages");
  await expect(staff.getByRole("list", { name: "Scheduled messages" }).locator(".list-row").filter({ hasText: title })).toContainText("Posts ");
  await checked(staff, "/staff/messages, with Scheduled");

  await parent.goto("/messages");
  for (const words of [title, E2E_SCHEDULED.title]) await expect(parent.locator("main")).not.toContainText(words);
  expect((await parent.goto(`/messages/${id}`))?.status()).toBe(404);

  await staff.goto(`/staff/messages/scheduled/${id}/edit`);
  await expect(editorOf(staff)).toContainText("Be in the band room by 7.");
  await expect(staff.getByLabel("Day", { exact: true })).toHaveValue(day(20));
  await staff.getByLabel("Time", { exact: true }).fill("09:30");
  await checked(staff, "/staff/messages/scheduled/[id]/edit");
  await staff.getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(staff.locator("main")).toContainText("9:30 am");

  await staff.getByRole("link", { name: "Edit", exact: true }).click();
  await expect(editorOf(staff)).toBeVisible();
  await staff.getByRole("radio", { name: "Now", exact: true }).check();
  await staff.getByRole("button", { name: "Post", exact: true }).click();
  await expect(staff).toHaveURL(/\/staff\/messages\/[0-9a-f-]{36}$/);
  made.push(idOf());
  expect((await staff.goto(`/staff/messages/scheduled/${id}`))?.status()).toBe(404);
  await parent.goto("/messages");
  await expect(parent.locator(".list-row").filter({ hasText: title })).toBeVisible();

  // One of its own to delete, put in as a schedule leaves it.
  const [other] = await sql<{ id: string }[]>`INSERT INTO message_scheduled (written_by, title, body, audience, email, file_ids, post_at)
    VALUES (${E2E_MESSAGE.posterId}, ${`Not after all (${info.project.name})`}, ${sql.json({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Hold on." }] }] })}, 'everyone', false, '{}', now() + interval '9 days') RETURNING id`;
  scheduled.push(other!.id);
  await staff.goto(`/staff/messages/scheduled/${other!.id}`);
  await staff.getByRole("button", { name: "Delete this scheduled message" }).click();
  const dialog = staff.getByRole("dialog");
  await expect(dialog).toContainText("It won't post, and it can't be brought back.");
  await checked(staff, "/staff/messages/scheduled/[id], asking to delete");
  await dialog.getByRole("button", { name: "Delete this scheduled message" }).click();
  await expect(staff).toHaveURL(/\/staff\/messages$/);
  await expect(staff.locator("main")).not.toContainText(`Not after all (${info.project.name})`);

  await staff.context().close();
  await parent.context().close();
});

test("staff pin a message in place of another and see who has opened it, a parent finds one, and stops the emails and starts them again", async ({ browser, baseURL, viewport }, info) => {
  const word = `Glockenspiel${info.project.name}`;
  const body = sql.json({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "It is in the band room." }] }] });
  const put = async (title: string, pinned: boolean) => {
    const id = crypto.randomUUID();
    made.push(id);
    await sql`INSERT INTO message (id, posted_by, pinned_at, pinned_by) VALUES (${id}, ${E2E_MESSAGE.posterId}, ${pinned ? sql`now()` : null}, ${pinned ? E2E_MESSAGE.posterId : null})`;
    await sql`INSERT INTO message_version (message_id, n, title, body, search_text) VALUES (${id}, 1, ${title}, ${body}, ${`${title.toLowerCase()} it is in the band room.`})`;
    return id;
  };
  await put(`${word} old`, true);
  const id = await put(`${word} new`, false);
  const staff = await signedIn(browser, "staff", baseURL, viewport), parent = await signedIn(browser, "parent", baseURL, viewport);
  const emailed = async () => (await sql`SELECT p.message_emails FROM parent p JOIN parent_auth_user u ON u.parent_id = p.id JOIN parent_auth_session s ON s.user_id = u.id WHERE s.token = ${PARENT_SESSION_TOKEN}`)[0]!.message_emails as boolean;
  try {
    await staff.goto(`/staff/messages/${id}`);
    await staff.getByRole("button", { name: "Pin to the top" }).click();
    const dialog = staff.getByRole("dialog");
    await expect(dialog).toContainText(`This replaces "${word} old" at the top.`);
    await checked(staff, "/staff/messages/[id], asking to pin");
    await dialog.getByRole("button", { name: "Pin to the top" }).click();
    // Under the page's head, with the focus: the button pressed is another by now.
    await expect(staff.getByRole("status").filter({ hasText: "Pinned to the top of Messages." })).toBeFocused();
    await expect(staff.getByRole("button", { name: "Take down from the top" })).toBeVisible();

    await parent.goto("/messages");
    await expect(parent.locator(".list-row").first()).toContainText(`${word} new`);
    await expect(parent.locator(".list-row").first()).toContainText("Pinned");
    // Its address opens the box, however few messages there are.
    await parent.goto("/messages?q=");
    await parent.getByRole("searchbox", { name: "Find a message" }).fill(`${word.toUpperCase()} old`);
    await parent.getByRole("button", { name: "Find", exact: true }).click();
    await expect(parent.locator(".list-row")).toHaveCount(1);
    await expect(parent.locator(".list-row")).toContainText(`${word} old`);
    await checked(parent, "/messages, something found");
    await parent.getByRole("searchbox", { name: "Find a message" }).fill("zzzz");
    await parent.keyboard.press("Enter");
    await expect(parent.getByText('No messages with "zzzz".')).toBeVisible();
    await checked(parent, "/messages, nothing found");
    await parent.getByRole("link", { name: "Show all messages" }).click();
    await parent.getByRole("link", { name: new RegExp(`${word} new`) }).click();
    await expect(parent.getByText("The club can see that you've opened this message.")).toBeVisible();

    await staff.goto(`/staff/messages/${id}`);
    await staff.getByRole("link", { name: "See who has opened it" }).click();
    await expect(staff.getByRole("heading", { name: "Who has opened it" })).toBeVisible();
    await expect(staff.getByRole("row", { name: /Zelda/ })).toContainText("Opened");
    await checked(staff, "/staff/messages/[id]/readers");

    await parent.goto("/display");
    await parent.getByRole("checkbox", { name: "Email me club messages" }).uncheck();
    const card = parent.getByRole("region", { name: "Emails" });
    await card.getByRole("button", { name: "Save", exact: true }).click();
    await expect(card.getByText("Saved. We won't email you club messages anymore.")).toBeVisible();
    // The box says what was saved, beside the answer.
    await expect(parent.getByRole("checkbox", { name: "Email me club messages" })).not.toBeChecked();
    await checked(parent, "/display, the emails stopped");
    expect(await emailed()).toBe(false);
    await parent.getByRole("checkbox", { name: "Email me club messages" }).check();
    await card.getByRole("button", { name: "Save", exact: true }).click();
    await expect(card.getByText("Saved. We'll email you club messages.")).toBeVisible();
    await expect(parent.getByRole("checkbox", { name: "Email me club messages" })).toBeChecked();
    expect(await emailed()).toBe(true);

    // The link in an email, on a browser with no session: opening it changes nothing, the press does.
    const stranger = await (await browser.newContext({ baseURL, viewport: viewport ?? undefined })).newPage();
    await stranger.goto(`/sign-in/stop-emails/${await stopEmailsToken(sql)}`);
    await expect(stranger.getByText("You'll still find every message in the portal.")).toBeVisible();
    expect(await emailed()).toBe(true);
    await stranger.getByRole("button", { name: "Stop these emails" }).click();
    await expect(stranger.getByRole("status").filter({ hasText: "We won't email you club messages anymore." })).toBeFocused();
    await checked(stranger, "/sign-in/stop-emails/[token], done");
    expect(await emailed()).toBe(false);
    await stranger.context().close();
  } finally {
    await sql`UPDATE parent SET message_emails = true WHERE NOT message_emails`;
    await sql`DELETE FROM rate_limit_event WHERE kind LIKE 'stop_emails%'`;
    await staff.context().close();
    await parent.context().close();
  }
});
