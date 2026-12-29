import { describe, it, expect } from "vitest";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { isPermission } from "@/lib/permissions/registry";
import { INSTALLED } from "@/plugins";

/**
 * Every page and route handler is guarded, found from disk: nobody registers a new page here. A page guards itself.
 * A layout is not a guard in this Next.js version: layouts do not re-run when the browser navigates between pages
 * (node_modules/next/dist/docs/01-app/02-guides/authentication.md), so a page that leans on its layout is open.
 *
 * This is a scan of the source. tests/integration/parent-isolation.test.ts then runs every parent page and proves the
 * guard is really reached: no session goes to /sign-in, no chosen family goes to /choose-family.
 */
const root = path.resolve(__dirname, "../..");
const filesUnder = (dir: string): string[] =>
  readdirSync(path.join(root, dir), { recursive: true }).map((f) => `${dir}/${String(f).replaceAll("\\", "/")}`);
const app = filesUnder("src/app");
const isPage = (f: string) => /\/page\.(tsx|ts|jsx|js)$/.test(f);
const isRoute = (f: string) => /\/route\.(tsx|ts|jsx|js)$/.test(f);

const PARENT_PAGES = "src/app/(parent)/";
const STAFF_PAGES = "src/app/staff/(app)/";
const STAFF_HOME = "src/app/staff/(app)/page.tsx";
/**
 * The pages every signed-in staff member may open, which ask for no permission: the staff home, the staff member's
 * own account page (their name, display and sign out: it takes no id and shows nobody else's data), and the phone's
 * group hubs (Families, Season, Money: each lists only the pages of its group the person may open, reads nothing else,
 * and refuses someone with none; tests/integration/staff-menu.test.ts).
 */
const STAFF_OWN_PAGES = new Set([STAFF_HOME, "src/app/staff/(app)/account/page.tsx", "src/app/staff/(app)/families/page.tsx",
  "src/app/staff/(app)/season/page.tsx", "src/app/staff/(app)/money/page.tsx"]);

const read = (file: string) => readFileSync(path.join(root, file), "utf8");
/** The code without comments, so a guard that is only mentioned, or commented out, doesn't count. */
const code = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/[^\n]*/g, "$1");
/** The part of the file from its default export on: the page itself, not a helper declared above it. */
const pageBody = (source: string): string => {
  const at = code(source).search(/\bexport\s+default\b/);
  return at < 0 ? "" : code(source).slice(at);
};
const importsFromGuards = (source: string, name: string) =>
  new RegExp(`import\\s*\\{[^}]*\\b${name}\\b[^}]*\\}\\s*from\\s*["']@/lib/guards["']`).test(code(source));

/** "src/app/(parent)/students/[id]/page.tsx" is the route "/students/[id]": route groups in (parentheses) are not part of the address. */
const parentRouteOf = (file: string) =>
  `/${file.slice(PARENT_PAGES.length).split("/").slice(0, -1).filter((s) => !/^\(.*\)$/.test(s)).join("/")}`;

/**
 * What is wrong with a parent page's guard, in words that say what to add; null when it is right. The guard is given
 * the page's own address, so a visitor who has to sign in first is brought back to it: that address must be written
 * out where this scan can read it, and must be this page's, not another's. Only the home page may leave it out:
 * everyone lands there anyway.
 */
function parentPageProblem(file: string, source = read(file)): string | null {
  const call = /\brequireParentPage\(\s*([^)]*?)\s*\)/.exec(pageBody(source));
  if (!importsFromGuards(source, "requireParentPage") || !call) {
    return `${file}: a parent page must call requireParentPage() itself; the layout guards nothing, and does not run again on client navigation. `
      + `Add \`import { requireParentPage } from "@/lib/guards";\` and make \`const ctx = await requireParentPage("/this-page");\` (the page's own address) the first line of the page's default export (an async function).`;
  }
  const argument = call[1]!;
  const route = parentRouteOf(file);
  const fixedPart = route.split("[")[0]!;
  const own = route.includes("[") ? `a template that starts with \`${fixedPart}\${...}\` for the route ${route}.` : `"${route}".`;
  if (argument === "") {
    return route === "/" ? null
      : `${file}: requireParentPage() is called with no address, which only the home page may do. Pass this page's own address, written out, so a parent who signs in is brought back here: ${own}`;
  }
  const literal = /^(["'])([^"'`]*)\1$/.exec(argument)?.[2];
  const ok = route.includes("[") ? argument.startsWith(`\`${fixedPart}\${`) : literal === route;
  if (ok) return null;
  return `${file}: requireParentPage(${argument}) must be given this page's own address, written out, so a parent who signs in is brought back here and not somewhere else: ${own}`;
}

/**
 * The staff pages a plugin brings (its manifest's `pages`, src/plugins/<key>/plugin.ts), by file: each is guarded by
 * requirePluginPage() with the plugin's key and the manifest's permission, so it answers Not found while the plugin is
 * off (stage 5's slice P3). "/staff/links" is src/app/staff/(app)/links/page.tsx.
 */
const PLUGIN_PAGES = new Map(INSTALLED.flatMap((p) => p.pages.filter((g) => g.door === "staff").map((g) => {
  const file = `${STAFF_PAGES}${g.path.slice("/staff/".length)}/page.tsx`;
  return [file, { key: p.key, permission: g.permission }] as const;
})));

/**
 * The pages accounting plugins share (the Xero spec, section 5), by address: thin, drawn by a slot of the plugin that is
 * on, so guarded by requireBooksPage() with the address and the permission every manifest that names it gives.
 */
const BOOKS_PAGES = ["/staff/balances", "/staff/links"];
const booksPageOf = (file: string) => BOOKS_PAGES.find((p) => file === `${STAFF_PAGES}${p.slice("/staff/".length)}/page.tsx`);

/** The arguments of a guard's call written out as strings, or null for one the scan can't read. */
const literals = (argument: string): string[] | null => {
  const parts = argument.split(",").map((a) => a.trim()).filter((a) => a !== "");
  const out = parts.map((a) => /^(["'])([^"'`]+)\1$/.exec(a)?.[2]);
  return out.every((a) => a !== undefined) ? (out as string[]) : null;
};

/** The pages only a named reader opens (docs/agents/student-health.md), each with its guard: the list alone stays while a printed sheet waits. Adding one is a decision named in a brief. */
const HEALTH_READER_PAGES: Record<string, string> = {
  "src/app/staff/(app)/student-health/page.tsx": "requireHealthReaderPage({ sheets: true })",
  "src/app/staff/(app)/student-health/[studentId]/page.tsx": "requireHealthReaderPage()",
  "src/app/staff/(app)/student-health/sheets/[sheetId]/page.tsx": "requireHealthReaderPage()",
};

/** A plugin's page: requirePluginPage(key, permission) itself, with the manifest's key and permission written out. */
function pluginPageProblem(file: string, source: string, plugin: { key: string; permission: string | null }): string | null {
  const shared = booksPageOf(file), guard = shared ? "requireBooksPage" : "requirePluginPage";
  const want = [shared ?? plugin.key, ...(plugin.permission === null ? [] : [plugin.permission])];
  const written = want.map((w) => `"${w}"`).join(", ");
  const call = new RegExp(`\\b${guard}\\(\\s*([^)]*?)\\s*\\)`).exec(pageBody(source));
  if (!importsFromGuards(source, guard) || !call) {
    return `${file}: a page the ${plugin.key} plugin brings must call ${guard}(${written}) itself, so it answers Not found while the plugin is off. `
      + `Add \`import { ${guard} } from "@/lib/guards";\` and make \`const ctx = await ${guard}(${written});\` the first line of the page's default export.`;
  }
  const args = literals(call[1]!);
  if (!args || args.join("\u0000") !== want.join("\u0000")) {
    return `${file}: ${guard}(${call[1]}) must be given ${shared ? "the page's own address" : "the plugin's key"} and the permission its manifest names for this page, written out: ${guard}(${written}).`;
  }
  return null;
}

/**
 * The same for a staff page: the guard, with a permission from src/lib/permissions/registry.ts on every page but the
 * staff home; a plugin's page, requirePluginPage() as its manifest says.
 */
function staffPageProblem(file: string, source = read(file)): string | null {
  const plugin = PLUGIN_PAGES.get(file);
  if (plugin) return pluginPageProblem(file, source, plugin);
  if (/\brequire(?:Plugin|Books)Page\(/.test(pageBody(source))) {
    return `${file}: requirePluginPage() and requireBooksPage() guard a plugin's own pages, the ones its manifest names (src/plugins/<key>/plugin.ts). Add this page to the manifest's \`pages\`, or guard it with requireStaffPage(...).`;
  }
  // Students' health details: for the readers an Admin named, whatever permission anyone holds.
  if (HEALTH_READER_PAGES[file]) {
    return importsFromGuards(source, "requireHealthReaderPage") && pageBody(source).includes(`const ctx = await ${HEALTH_READER_PAGES[file]};`) ? null
      : `${file}: a page of students' health details must make \`const ctx = await ${HEALTH_READER_PAGES[file]};\` the first line of its default export: a permission, an Admin's included, isn't enough.`;
  }
  const call = /\brequireStaffPage\(\s*([^)]*?)\s*\)/.exec(pageBody(source));
  if (!importsFromGuards(source, "requireStaffPage") || !call) {
    return `${file}: a staff page must call requireStaffPage(...) itself; the guard in the layout does not run on client navigation. `
      + `Add \`import { requireStaffPage } from "@/lib/guards";\` and make \`const ctx = await requireStaffPage("Area.Object.Level");\` the first line of the page's default export (an async function).`;
  }
  const argument = call[1]!;
  if (argument === "") {
    return STAFF_OWN_PAGES.has(file) ? null
      : `${file}: requireStaffPage() is called with no permission, which only the staff home and the staff account page may do. Pass the permission this page needs, as a string from src/lib/permissions/registry.ts: \`await requireStaffPage("Area.Object.Level")\`.`;
  }
  const literal = /^(["'])([^"']+)\1$/.exec(argument)?.[2];
  if (!literal || !isPermission(literal)) {
    return `${file}: requireStaffPage(${argument}) must be given a permission written out as a string that is listed in src/lib/permissions/registry.ts, so the page's permission can be read from its source.`;
  }
  return null;
}

/**
 * Pages outside the two guarded trees, each with how it is protected. A new page belongs under src/app/(parent)/ or
 * src/app/staff/(app)/; adding one here is a decision that it may be seen without that guard.
 */
const OTHER_PAGES: Record<string, string> = {
  "src/app/sign-in/page.tsx": "Public: the parent sign-in form. Shows no family data (tests/e2e/public-pages.spec.ts).",
  "src/app/sign-in/set-up/[token]/page.tsx": "No session: the set-up link in its address is the guard (linkVerdict(), src/lib/parents/signin-links.ts). Opening it writes nothing; it shows the form or one message, the same for every refusal, and nothing of a person or family. Its action (beforeSignInAction, src/app/sign-in/password-actions.ts) checks the link again under the person's lock (tests/integration/password-links.test.ts).",
  "src/app/sign-in/password/page.tsx": "No session and no token: its guard is its limits and its one answer. The page asks for an email address and its action (askPasswordLinkAction, a beforeSignInAction in src/app/sign-in/password-actions.ts) answers the same words for every address and every outcome, limited per address (counted under a keyed hash) and per IP address, and mails a set-up or reset link only to a person the portal may mail; opening the page writes nothing, and it shows nothing of a person or family (tests/integration/password-request.test.ts).",
  "src/app/sign-in/reset/[token]/page.tsx": "No session: the reset link in its address is the guard, as the set-up page's (linkVerdict(), src/lib/parents/signin-links.ts). Opening it writes nothing; it shows the form or one message, the same for every refusal, and nothing of a person or family (tests/integration/password-links.test.ts).",
  "src/app/sign-in/email/[token]/page.tsx": "No session: the link of a staff change of a sign-in email is the guard (emailLinkVerdict(), src/lib/parents/email-link.ts). Opening it writes nothing; it shows one question or one message, the same for every refusal, and nothing of a person or a family; its action (confirmEmailLinkAction, a beforeSignInAction in src/app/sign-in/password-actions.ts) checks the link again under the person's lock (tests/integration/staff-email-change.test.ts, tests/integration/doors.test.ts, tests/e2e/public-pages.spec.ts).",
  "src/app/sign-in/stop-emails/[token]/page.tsx": "No session: the link at the end of a club message's email is the guard (stopLinkWorks(), src/lib/parents/message-emails.ts: a signature only the portal can make). Opening it writes nothing; it shows one question or one message, the same for every refusal, and names nobody. Its action (stopMessageEmailsAction, a beforeSignInAction in src/app/sign-in/password-actions.ts) turns off that one person's club message emails and nothing else, limited per IP address and per link (tests/integration/message-emails.test.ts).",
  "src/app/sign-in/register/[token]/page.tsx": "No session: the club's registration link in its address is the guard (clubLinkWorks(), src/lib/registration/link.ts). Opening it writes nothing; it asks for an email address, or gives one of two messages, each the same for everyone, and reads no family, student or person. Its action (askToRegisterAction, a beforeSignInAction in src/app/sign-in/password-actions.ts) answers the same words for every address, limited per IP address, per address and per day (tests/integration/family-registration.test.ts).",
  "src/app/sign-in/register/continue/[token]/page.tsx": "No session: the link mailed to an address someone typed is the guard (askedAddress(), src/lib/registration/send.ts). Opening it writes nothing; it shows the form with the one address the link was mailed to, or one message, the same for every refusal. Its action (sendRegistrationAction, there too) keeps what was typed for staff and makes and reads no family, student or person (tests/integration/family-registration.test.ts).",
  "src/app/staff/sign-in/page.tsx": "Public: the staff sign-in buttons, and the email and password while portal sign-in is on, one answer for every address (tests/integration/staff-password.test.ts). Shows no family data (tests/e2e/public-pages.spec.ts).",
  "src/app/staff/sign-in/set-up/[token]/page.tsx": "No session: the staff set-up link in its address is the guard (staffLinkVerdict(), src/lib/staff/signin/links.ts). Opening it writes nothing; it shows the two ways to set up or one message, the same for every refusal, and names nobody. Its actions (beforeSignInAction ones in src/app/staff/sign-in/actions.ts) check the link again under the person's row (tests/integration/staff-passkey.test.ts, tests/integration/staff-password.test.ts).",
  "src/app/staff/sign-in/password/page.tsx": "No session and no token: its guard is its limits and its one answer, and while portal sign-in is off it goes to Staff sign in. Its action (askStaffResetAction, a beforeSignInAction in src/app/staff/sign-in/actions.ts) answers the same words for every address and every outcome, limited per IP address and per address (counted under a keyed hash), and mails a link only to an active person with a portal password; opening the page writes nothing, and it shows nothing of anyone (tests/integration/staff-reset-password.test.ts).",
  "src/app/staff/sign-in/reset/[token]/page.tsx": "No session: the staff reset link in its address is the guard (staffResetVerdict(), src/lib/staff/signin/links.ts). Opening it writes nothing; it shows the form or one message, the same for every refusal, and names nobody. Its action checks the link again under the person's row (tests/integration/staff-reset-password.test.ts).",
  "src/app/refused/page.tsx": "Public: one fixed message, the same whoever is refused and whatever the reason.",
  "src/app/choose-family/page.tsx": "Reads getParentState() itself and redirects to /sign-in without a session; it lists only the signed-in parent's own families (tests/integration/choose-family-action.test.ts).",
  "src/app/one-more-step/page.tsx": "requireEnrolmentPage() (src/lib/guards.ts), its first line: only an enrolling session under Strict (the gate's `enrol`) sees it; a whole session goes home and none to /sign-in. It shows nothing of a person or a family, and its actions (enrolmentAction, src/app/one-more-step/actions.ts) only set up the session's own person's first second factor (tests/integration/enrolment.test.ts, tests/integration/parent-isolation.test.ts).",
  "src/app/shop/page.tsx": "Public on purpose: the public shop (docs/superpowers/specs/2026-12-22-public-shop-design.md), for anyone with no sign-in. While it is closed, one fixed line; while open, only the items staff chose for it (publicItems()). It reads no session, family, student or guardian, and writes nothing (tests/integration/public-shop.test.ts, tests/integration/doors.test.ts).",
  "src/app/shop/[itemId]/page.tsx": "Public on purpose, as the shop: the id is looked for only among the items staff chose for the open shop (publicItem()); a hidden or unchosen item's and an unknown one are the same Not found, and while the shop is closed every id gets the same line (tests/integration/public-shop.test.ts, tests/integration/doors.test.ts).",
  "src/app/shop/bag/page.tsx": "Public on purpose, as the shop: the same page for everyone, whose bag is the browser's own. It reads whether the shop is open and no more; its actions (beforeSignInAction ones in src/app/shop/actions.ts) price the bag from the items staff chose, and check it out, limited per IP address and to 30 buyers' orders waiting. No session, family, student or guardian is read, whatever is typed (tests/integration/public-shop-checkout.test.ts).",
  "src/app/shop/order/[link]/page.tsx": "No session: the order's signed link in its address is the guard (shopOrderAt(), src/lib/store/shop-order.ts), for the page and for Check again. A forged link, an unknown order's, a family's and one whose buyer's details are removed are the same Not found. Opening it writes nothing and asks no service; it shows no name or email, and marks nothing paid (tests/integration/public-shop-checkout.test.ts).",
  "src/app/setup/page.tsx": "Answers 404 once setup is finished; while it is open, everything past the unlock form needs the setup session cookie (tests/integration/setup-state.test.ts, tests/e2e/setup.spec.ts).",
  "src/app/setup/back-in/page.tsx": "Setup's own guard: 404 once setup is finished, and to /setup without the setup session cookie, or while portal sign-in is off or there is no Admin. It names nobody; its actions (setupAction, src/app/setup/back-in/actions.ts) are bound to that session and one Admin (tests/integration/staff-back-in.test.ts).",
};

/**
 * Every route handler, each with how it is guarded. A route handler has no page guard and no server-action wrapper, so
 * each one is a decision: add the file here with a sentence saying what stops a stranger, and a test that proves it.
 * Nothing lives under src/app/(parent)/ or src/app/staff/ today. Machine-facing endpoints live under /api/, which
 * src/proxy.ts leaves alone while setup is open; anything else is redirected to /setup.
 */
const ROUTE_HANDLERS: Record<string, string> = {
  "src/app/api/auth/parent/[...all]/route.ts": "Better Auth's own handler for the parent door; the routes a parent doesn't need answer 404, and the return from Google or Microsoft acts only for the session its signed cookie names, tests/integration/connected-accounts.test.ts (PARENT_DISABLED_PATHS in src/lib/auth/parent-auth.ts, tests/integration/parent-door.test.ts).",
  "src/app/api/auth/staff/[...all]/route.ts": "Better Auth's own handler for the staff door (src/lib/auth/staff-auth.ts); the routes staff don't need answer 404 (STAFF_DISABLED_PATHS there), and portal sign-in's five do while it is off (tests/integration/staff-passkey.test.ts).",
  "src/app/api/documenso/webhook/route.ts": "The secret Documenso sends in X-Documenso-Secret, compared in constant time; without it, a bare 404. A message is only a hint: the handler stores what Documenso's API says about the portal's own request, never what the body says, and answers with no data (tests/integration/forms-webhook.test.ts).",
  "src/app/staff/(app)/calendar/[id]/who-came/download/route.ts": "The staff session and Calendar.Attendance.ReadWrite, checked in the handler first; anyone else is redirected with no rows, and an event with no list is Not found (tests/integration/calendar-absence.test.ts)",
  "src/app/api/calendar/[file]/route.ts": "A family's private calendar link, fetched by a calendar service with no session: its guard is its token, 32 random bytes looked up by its keyed hash alone (answerFeed(), src/lib/calendar/feed.ts), answered only while its row stands, the club's switch is on, parent sign-ins are on, the person isn't blocked, the family's record is active and the person's guardian row in it counts at the gate, each read at every fetch, and only with that family's items from the one reader. 60 fetches an hour per link, and misses limited per IP address. Every refusal the same 404, byte for byte; text/calendar, no-store, no-referrer, noindex, nosniff and a fixed file name (tests/integration/calendar-feed.test.ts).",
  "src/app/api/store/webhook/[key]/route.ts": "A payment service's notice that store orders or dues payments changed (the store spec, section 5; the online dues spec, section 4): a bare 404 unless that plugin is on and is the club's store or takes its dues, then the plugin's own check of the service's signature on the raw body (`store.webhook`), before anything is read; the notice only names what to read again, each reader passes over ids that aren't its own, and each is read back from the plugin before a row changes (readOrdersAgain(), readDuesAgain()), so a forged one changes nothing. It returns no data, no-store (tests/integration/store.test.ts, tests/integration/dues.test.ts).",
  "src/app/api/health/route.ts": "Public on purpose: answers only {ok: true} or {ok: false} (tests/integration/health.test.ts).",
  "src/app/api/internal/worker/route.ts": "The worker's token (isWorkerRequest); without it, a bare 404 (tests/integration/jobs-runner.test.ts).",
  "src/app/api/square/callback/route.ts": "Not found while Square is off, then a staff session with Settings.Store.ReadWrite, checked in the handler, and the single-use state the Admin's own connect made, spent before anything else (tests/integration/square.test.ts). Its answer is only a redirect, no-store.",
  "src/app/api/quickbooks/callback/route.ts": "Not found while QuickBooks is off (tests/integration/turn-off.test.ts), then a staff session with Settings.QuickBooks.ReadWrite, checked in the handler, and the state value from the connect step (tests/integration/quickbooks-connection.test.ts).",
  "src/app/api/quickbooks/relay/callback/route.ts": "Not found while QuickBooks is off (tests/integration/turn-off.test.ts), then a staff session with Settings.QuickBooks.ReadWrite, checked in the handler, the state value from the connect step and its mode, and the relay's redemption, signed (tests/integration/quickbooks-relay.test.ts).",
  "src/app/icons/[name]/route.ts": "Public on purpose: the club's app icons, which a phone fetches before anyone signs in. It answers a fixed list of names with a picture of the club's logo, or its short name on the club's color, and the logo itself for the club bar, and reads no family data (tests/integration/pwa-icons.test.ts, club-logo.test.ts).",
  "src/app/staff/(app)/settings/club/logo/route.ts": "The club's logo, uploaded and saved (POST): a staff session with Settings.Club.ReadWrite, checked in the handler before the body is read, anyone else refused in the same words; then the portal's own Origin; a Content-Length of at most 5 MB, the bytes counted as they arrive and dropped past it; then saveLogo()'s checks (PNG or JPEG by its bytes, its stated width and height, its camera data stripped), audited. JSON, no-store (tests/integration/club-logo.test.ts).",
  "src/app/staff/(app)/settings/backups/download/route.ts": "A staff session with Admin.Backups.ReadWrite, which only an Admin holds, checked in the handler first; anyone else gets a bare 404. The id in the query is found only among the asker's own ready downloads under 15 minutes old and not yet taken (takeDownload()), taken once with its audit row, sent no-store with a fixed file name and removed once sent; any other id answers the same 404 (tests/integration/backups-staff.test.ts).",
  "src/app/staff/(app)/settings/audit/export/route.ts": "A staff session with Audit.Log.Read, which only an Admin holds, checked in the handler before anything is read; anyone else is redirected with no rows. Each export is audited and sent no-store (tests/integration/audit-log.test.ts).",
  "src/app/(parent)/forms/[id]/signed/route.ts": "The parent session, checked first in the handler by requireParentPage() (signed out: to sign-in and back; refused: /refused). The request id is looked up within the session's app family (activeFamilyOf()) and its evidence by request, by that app family and by the roster's company, never an earlier company's (findMySignedPdf); an id that isn't a uuid, nobody's, another family's or one with no kept evidence all answer the same 404 with no bytes. Sent no-store with a fixed file name (tests/integration/signed-forms-downloads.test.ts).",
  "src/app/(parent)/store/photos/[id]/route.ts": "A store item's photo for a parent: the parent session (a family chosen), checked first in the handler by parentLayoutCtx(); without one, a staff session among them, the same 404 as for anything else, with no bytes. Only the photo of an item shown now in the club's store (shownPhoto()); a photo a staff member's form holds, a hidden item's, an unknown id: that 404. No-store, nosniff, the type read from the bytes and a fixed file name (tests/integration/store-portal.test.ts).",
  "src/app/shop/photos/[id]/route.ts": "Public on purpose: a photo for the public shop, with no session. Only the photo of an item the open shop shows now (publicPhoto()); a hidden or unchosen item's, one a staff member's form holds, an unknown id, and every photo while the shop is closed: the same 404, with no bytes. No-store, nosniff, noindex, the type read from the bytes and a fixed file name (tests/integration/public-shop.test.ts).",
  "src/app/staff/(app)/store/photos/route.ts": "A store item form's photo upload (POST): a staff session with Store.Items.ReadWrite, checked in the handler before the body is read, anyone else refused in the same words; then the portal's own Origin; a Content-Length of at most 5 MB, the bytes counted as they arrive and dropped past it; then uploadPhoto()'s checks (JPEG or PNG by its bytes, its camera data stripped, ten held at most), held by the uploader, audited. JSON, no-store (tests/integration/store-portal.test.ts).",
  "src/app/staff/(app)/store/items/move/confirm/route.ts": "The confirmed move of the portal's store into the books (POST alone), the only way to it (tests/unit/store-move-press.test.ts): a 404 with no books to move into; refused while setup is open; then the portal's own Origin, and Sec-Fetch-Site same-origin where it is sent, and JSON alone, with no CORS headers; then staffAction() itself with Store.Items.ReadWrite, as a server action has it; then at most 256 bytes, counted as they arrive, that are one digest, worked out again under the locks. Every refusal answers the same words, none redirects, and every answer is JSON, no-store (tests/integration/store-move-route.test.ts).",
  "src/app/staff/(app)/store/photos/[id]/route.ts": "A staff session with Store.Items.ReadWrite, checked in the handler before anything is read; anyone else is redirected with no bytes. A photo an item shows, to anyone who may change items; a held one to the staff member whose form holds it alone; anything else the same 404. No-store, nosniff, the type read from the bytes and a fixed file name (tests/integration/store-portal.test.ts).",
  "src/app/staff/(app)/store/orders/addresses/route.ts": "A staff session with Store.Orders.Read, checked in the handler before anything is read; anyone else is redirected with no rows. It holds where every order to ship goes, so each download is audited (store.orders.addresses_downloaded, a count) before a line is sent; cells that a spreadsheet would run are made text (csvLine()); no-store, with a fixed file name (tests/integration/store-sending.test.ts).",
  "src/app/staff/(app)/payments/download/route.ts": "A staff session with Finance.Dues.Read, checked in the handler before anything is read; anyone else is redirected with no rows. Each download is audited (dues.payments.read) before a line is sent; cells that a spreadsheet would run are made text (csvLine()); no-store, with a fixed file name (tests/integration/dues-staff.test.ts).",
  "src/app/staff/(app)/store/orders/download/route.ts": "A staff session with Store.Orders.Read, checked in the handler before anything is read; anyone else is redirected with no rows. Each download is audited (store.orders.downloaded) before a line is sent; cells that a spreadsheet would run are made text (csvLine()); no-store, with a fixed file name (tests/integration/store-portal.test.ts).",
  "src/app/staff/(app)/roster/download/route.ts": "A staff session with Roster.Read, checked first in the handler (staffForList()); anyone else is redirected with no rows. Each download is audited (roster.list.downloaded) before a line is sent, with counts and no name; every cell through csvLine(); no-store, with a fixed file name (tests/integration/list-downloads.test.ts).",
  "src/app/staff/(app)/groups/[id]/download/route.ts": "A staff session with Roster.Read, checked first in the handler (staffForList()); anyone else is redirected with no rows. An unknown id is a 404 with no download audited. Each download is audited (calendar.group.downloaded) before a line is sent, with counts and no name; every cell through csvLine(); no-store, with a fixed file name (tests/integration/list-downloads.test.ts).",
  "src/app/staff/(app)/seasons/progress/[requirementId]/download/route.ts": "A staff session with Season.Progress.Read, checked first in the handler (staffForList()); anyone else is redirected with no rows. An unknown id is a 404 with no download audited. Guardians are in it only with Roster.Read too, phones only with Parents.ReadWrite. Each download is audited (season.progress.downloaded) before a line is sent, with counts and no name; every cell through csvLine(); no-store, with a fixed file name (tests/integration/list-downloads.test.ts).",
  "src/app/(parent)/files/[id]/route.ts": "A club file for a parent: the parent session (a family chosen), checked first in the handler by parentLayoutCtx(), then that the session's family is active, then the file, only while it is for that family (fileIsFor()); without a session, a staff one among them, for an inactive family, a file for groups none of its students is in and an unknown id, the same 404 with no bytes. No-store, a fixed file name, not audited (tests/integration/club-files.test.ts, club-file-groups.test.ts).",
  "src/app/staff/(app)/files/upload/route.ts": "A club file staff add, or a new copy of one (POST): a staff session with Files.Club.ReadWrite, checked in the handler before the body is read, anyone else refused in the same words; then the portal's own Origin; a Content-Length of at most 10 MB, the bytes counted as they arrive; an add that doesn't say who it is for is refused, and its groups are read again; saved with its audit row in one transaction (tests/integration/club-files.test.ts, club-file-groups.test.ts).",
  "src/app/staff/(app)/files/[id]/route.ts": "A staff session with Files.Club.ReadWrite, checked in the handler before anything is read; anyone else is redirected with no bytes. Any club file, whoever it is for; an unknown id the same 404. No-store, a fixed file name, not audited (tests/integration/club-files.test.ts).",
  "src/app/(parent)/messages/files/[id]/route.ts": "A club message's picture or file for a parent: the parent session (a family chosen), checked first in the handler by parentLayoutCtx(); without one, a staff session among them, the same 404 as for anything else, with no bytes. Only a file a version of a message this parent may see, and that isn't deleted, lists (parentFile(), seenByParent()); a held file, a deleted message's, one for groups none of their students is in, one to another family (tests/integration/message-family.test.ts), an unknown id: that 404. No-store, nosniff, the type read from the bytes and a fixed file name (tests/integration/messages-parent.test.ts).",
  "src/app/staff/(app)/messages/files/route.ts": "A message form's upload (POST): a staff session with Messages.Post.ReadWrite, checked in the handler before the body is read, anyone else refused in the same words; then the portal's own Origin; a Content-Length of at most 10 MB, the bytes counted as they arrive and dropped past it; then uploadFile()'s checks (the type by its bytes, the size, ten files), held by the uploader, audited. For an edit of a message to one family, someone who may not message one family is answered as for an unknown id (tests/integration/message-family.test.ts). JSON, no-store (tests/integration/messages-staff.test.ts).",
  "src/app/staff/(app)/messages/files/[id]/route.ts": "A staff session with Messages.Post.ReadWrite, checked in the handler before anything is read; anyone else is redirected with no bytes. A posted file of a message that isn't deleted, to anyone who may see messages; a held one to the staff member whose form holds it alone; anything else the same 404, a file of a message to one family among them, held or posted, for someone who may not message one family (tests/integration/message-family.test.ts). No-store, nosniff, the type read from the bytes and a fixed file name (tests/integration/messages-staff.test.ts).",
  "src/app/staff/(app)/forms/evidence/[id]/[file]/route.ts": "A staff session with Forms.Signature.Read, checked in the handler before anything is read; anyone else is redirected with no bytes. Each download is audited (forms.evidence.download) before a byte is sent, no-store, with a fixed file name (tests/integration/signed-forms-downloads.test.ts).",
  "src/app/setup/certificates/[name]/route.ts": "downloadAccess(): the setup session while setup is open, or an Admin afterward; otherwise 404 (tests/integration/setup-certificates-route.test.ts).",
  "src/app/setup/finish/route.ts": "Setup open, the setup session cookie, and the named Admin signed in; otherwise a redirect that changes nothing (tests/integration/setup-finish.test.ts).",
  "src/app/setup/scripts/[name]/route.ts": "downloadAccess(), as the certificate download; otherwise 404 (tests/integration/setup-scripts-route.test.ts).",
};

/**
 * Modules that read across families, for staff pages only: never imported by anything under src/app/(parent)/.
 * A parent page reads through a query that takes ctx.familyId and returns that family alone.
 */
const STAFF_ONLY_IMPORTS: { module: string; names: string[] | "all"; why: string }[] = [
  { module: "@/lib/push/queue", names: "all", why: "Web Push's queue and its sending read every device's subscription, of every family" },
  { module: "@/lib/auth/certificate-mail", names: "all", why: "it reads every Admin's sign-in address; only the worker sends" },
  { module: "@/lib/push/sender", names: "all", why: "it posts to push services; only the worker's queue sends" },
  { module: "@/plugins/quickbooks/calls-line", names: "all", why: "the estimate of the whole club's calls to QuickBooks is for Admins, on the Health page" },
  { module: "@/plugins/quickbooks/books/queries", names: "all", why: "loadRosterPage(), rosterFamilies() and rosterEntry() load every family in the club" },
  { module: "@/lib/parents/directory", names: ["listPeople", "getPerson", "familySignins"], why: "they return other families' names, a family's guardians, or a block reason (see the note at the top of the module)" },
  { module: "@/lib/families/download", names: "all", why: "Download this list (issue #341): every family's students with their guardians' names, sign-in addresses and phones" },
  { module: "@/lib/seasons/setup", names: "all", why: "a requirement's chosen list names other families and students" },
  { module: "@/lib/seasons/subjects", names: "all", why: "loadSeasonFamilies() loads every family in the club" },
  { module: "@/lib/seasons/staff-progress", names: "all", why: "it reads every family's ticks and waivers, with the reasons" },
  { module: "@/lib/seasons/everyone", names: "all", why: "the season's reads for every family at once: every chosen list, tick and waiver with its reason" },
  { module: "@/plugins/quickbooks/money/balances", names: "all", why: "loadBalances() loads every family's money" },
  { module: "@/plugins/quickbooks/money/sweep", names: "all", why: "the worker's run reads every family's invoices" },
  { module: "@/plugins/quickbooks/money/items", names: "all", why: "it is the staff choice of what a payment requirement is met by" },
  { module: "@/lib/volunteer/setup", names: "all", why: "a shift's sign-up list names people of every family" },
  { module: "@/lib/store/staff", names: "all", why: "every family's store orders with their families' names, and the store's settings (the store spec, section 3)" },
  { module: "@/lib/store/sending", names: "all", why: "every family's shipping addresses, and Mark as sent, its undo and Change the address for any order (the shipping spec, slice H2)" },
  { module: "@/lib/store/sent-mail", names: "all", why: "the email that an order was sent: any family's order, its address and the sign-in address it goes to (the shipping spec, slice H2)" },
  { module: "@/lib/store/receipt-mail", names: "all", why: "a buyer's receipt: the name and address of anyone who bought in the public shop, and staff's Send the receipt again (the public shop spec, slice S3)" },
  { module: "@/lib/store/buyers", names: "all", why: "the clean-up's removal of buyers' details, for any order of the public shop" },
  { module: "@/lib/store/public-shop-staff", names: "all", why: "opening and closing the public shop, an Admin's alone (the public shop spec, slice S3)" },
  { module: "@/lib/store/shipping-off", names: "all", why: "shipping turned off as the store or its books change (the shipping spec, slice H4)" },
  { module: "@/plugins/quickbooks/store/shipping-product", names: "all", why: "staff choose the QuickBooks product shipping is billed as (the shipping spec, slice H4)" },
  { module: "@/lib/store/shipping-staff", names: "all", why: "whether the club ships store orders, what it charges, and which items can go (the shipping spec, slice H1)" },
  { module: "@/lib/store/sync", names: "all", why: "the copy of a store plugin's whole catalog into the core's tables, for the worker and staff" },
  { module: "@/lib/store/photo-copy", names: "all", why: "the copy of a store plugin's item photos, hidden items' too, for the worker (issue #334)" },
  { module: "@/lib/store/read-back", names: "all", why: "the read-back of every family's orders from the plugins they were paid through, for the webhook and the worker" },
  { module: "@/lib/store/books-move", names: "all", why: "the move of the portal's store into the books, for the worker and staff (section 9.5)" },
  { module: "@/lib/store/pace", names: "all", why: "when a store plugin's catalog is read, for the worker and staff (section 9.8)" },
  { module: "@/lib/store/groups", names: "all", why: "Group as sizes and Ungroup: they change what every family can buy (the store spec, slice Q1)" },
  { module: "@/plugins/quickbooks/store/catalog", names: "all", why: "the read of the club's whole QuickBooks item list and its accounts, for the worker and staff (slice Q1)" },
  { module: "@/plugins/quickbooks/store/close", names: "all", why: "staff cancel any family's store order that QuickBooks holds no invoice for (issue #188)" },
  { module: "@/plugins/quickbooks/store/item-create", names: "all", why: "Create an item in QuickBooks: a write to the books, through the queue (slice Q1)" },
  { module: "@/plugins/quickbooks/store/item-change", names: "all", why: "Change in QuickBooks: a write to the books, through the queue (the item changes spec's slice I1)" },
  { module: "@/plugins/quickbooks/store/item-retire", names: "all", why: "Retire and Bring back: a write to the books, through the queue (the item changes spec's slice I2)" },
  { module: "@/plugins/stripe/connection", names: "all", why: "the Stripe store's connection opens the club's sealed Stripe key and its webhook secret (the store spec's slice P2)" },
  { module: "@/plugins/stripe/stock", names: "all", why: "staff set the stock of the Stripe store's sizes" },
  { module: "@/plugins/stripe/health", names: "all", why: "the Stripe store's Health line is for Admins" },
  { module: "@/lib/store/job", names: "all", why: "the worker's store job: the catalog read and every family's waiting orders read back" },
  { module: "@/lib/dues/set-service", names: "all", why: "which payment service takes dues, a setting (the online dues spec, slice D1)" },
  { module: "@/lib/dues/paid-mail", names: "all", why: "the email that a dues payment is in: any family's payment and the sign-in address it goes to (slice D2)" },
  { module: "@/plugins/stripe/use", names: "all", why: "what the club uses Stripe for, for its Connect step: a setting" },
  { module: "@/lib/dues/under-way", names: "all", why: "it counts every family's dues payments under way" },
  { module: "@/lib/dues/read-back", names: "all", why: "the read-back of every family's dues payments, for the webhook and the worker" },
  { module: "@/lib/dues/job", names: "all", why: "the worker's dues job: every family's payments read back" },
  { module: "@/lib/dues/staff", names: "all", why: "Dues payments: every family's, with their names, and the download (slice D4)" },
  { module: "@/lib/dues/looks", names: "all", why: "which of every family's payments need a person, and why" },
  { module: "@/lib/dues/settle", names: "all", why: "staff settle any family's payment by its id" },
  { module: "@/lib/dues/close-for-mark", names: "all", why: "Mark paid closes any family's open payment by its id" },
  { module: "@/lib/dues/on-lines", names: "all", why: "a requirement's online payments, every family's" },
  { module: "@/lib/dues/menu", names: "all", why: "whether the staff page is there: any family's payment counts" },
  { module: "@/plugins/outside-calendars/fetch", names: "all", why: "the requests to the outside addresses an Admin gave: a parent's page asks the outside nothing (the outside calendars spec, section 8)" },
  { module: "@/plugins/outside-calendars/parse", names: "all", why: "the reading of an outside calendar's file, for the worker" },
  { module: "@/plugins/outside-calendars/job", names: "all", why: "the worker's read of every outside calendar: it opens their sealed addresses" },
  { module: "@/plugins/outside-calendars/staff", names: "all", why: "staff add, change, show, stop and remove outside calendars: calendars families aren't shown, and the presses that send the server to an address" },
  { module: "@/plugins/outside-calendars/health", names: "all", why: "the Health line: every outside calendar, shown or not, with its host" },
  { module: "@/plugins/documenso/settings", names: "all", why: "Documenso's connection: it opens the club's sealed API token, which can read every signed form, and its webhook secret (the signing spec, section 7)" },
  { module: "@/plugins/documenso/service", names: "all", why: "Documenso behind the slot signing.service: it calls with the club's token. The forms code reaches it only through the slot" },
  { module: "@/plugins/documenso/webhook", names: "all", why: "Documenso's notices, for its webhook route: it finds any family's request by its id" },
  { module: "@/plugins/documenso/health", names: "all", why: "Documenso's Health line and settings status: every family's forms, counted" },
  { module: "@/plugins/square/connection", names: "all", why: "the club's Square connection: it opens the seller's sealed tokens and the club's own app's secret (the store spec's slice P1)" },
  { module: "@/plugins/square/relay", names: "all", why: "Square's signed calls to Boosters Rocket Connect: they open the portal's private key and carry the club's refresh token" },
  { module: "@/plugins/square/orders", names: "all", why: "the read-back of every family's Square orders, for the webhook and the worker" },
  { module: "@/plugins/square/dues", names: "all", why: "dues on Square: any family's payment by Square's id, reached only through the plugin's slots (the online dues spec's slice D3)" },
  { module: "@/lib/dues/service-use", names: "all", why: "what the club uses a payment service for, in the words staff read (the online dues spec's slice D3)" },
  { module: "@/plugins/square/catalog", names: "all", why: "the read of the club's whole Square catalog, for the worker and staff" },
  { module: "@/plugins/square/webhook", names: "all", why: "the check of Square's notices, for the store's webhook route" },
  { module: "@/lib/store/catalog", names: "all", why: "the portal's own store's item form: photos still held by a staff member's form, and the items every family can buy (the store spec, slice C2)" },
  { module: "@/lib/store/staff-codes", names: "all", why: "the club's discount codes, with how many orders of any family used each (the discount codes spec, section 3)" },
  { module: "@/lib/store/table", names: "all", why: "orders paid at the booster table: every family's orders, their staff notes and the orders' CSV (the store spec, slice C2)" },
  { module: "@/lib/calendar/staff", names: "all", why: "the club's events with their notes for staff, and how many families each reaches, counted across every family" },
  { module: "@/lib/calendar/attendance", names: "all", why: "who can't make an event and who came: the students of every family it is for, with the reasons their families wrote" },
  { module: "@/lib/calendar/absence-mail", names: "all", why: "the mail about who can't make an event reads a staff member's address and a guardian's, and clears every family's answers when the day moves" },
  { module: "@/lib/lent/items", names: "all", why: "what the club lends: students of every family who have or had a piece, and staff notes" },
  { module: "@/lib/lent/hand-out", names: "all", why: "Hand out: it lends to students of every family, and names who has a piece" },
  { module: "@/lib/lent/take-back", names: "all", why: "Take back: every piece that is out with the student who has it, of every family, and what staff took back" },
  { module: "@/lib/lent/lost", names: "all", why: "a lost piece: who had it last, of every family, and the press that asks that family to pay" },
  { module: "@/lib/lent/on-records", names: "all", why: "what any family's students have from the club, for its staff page" },
  { module: "@/lib/lent/rules", names: "all", why: "the staff words and rules of the lent items pages" },
  { module: "@/lib/lent/due-back", names: "all", why: "the reminders' read of every piece that goes back on a day, of students of every family" },
  { module: "@/lib/lent/menu", names: "all", why: "the staff menu's entry for lent items" },
  { module: "@/lib/fundraising/fundraisers", names: "all", why: "every fundraiser and its total, and every family's share and balance (the fundraising credit spec, slice F1)" },
  { module: "@/lib/fundraising/using", names: "all", why: "it reads every family's balance and what each owes, and uses or returns it" },
  { module: "@/lib/fundraising/setting", names: "all", why: "whether the club gives fundraising credit, and the locks of its writes" },
  { module: "@/lib/fundraising/menu", names: "all", why: "the staff menu's entry for Fundraising" },
  { module: "@/lib/groups/requirements", names: "all", why: "which requirements every group is on, and what each of its students, of any family, is asked for only through it" },
  { module: "@/lib/groups/student-groups", names: "all", why: "it reads which requirements every group is on, and changes any student's groups by id" },
  { module: "@/lib/groups/groups", names: "all", why: "a group lists students of every family with their families' names, and every active student who may be added" },
  { module: "@/lib/calendar/mail", names: "all", why: "the mail about a cancelled or changed club event reads the sign-in address of every guardian in the families it is for" },
  { module: "@/lib/student-health/staff", names: "all", why: "it opens any student's health details, for the readers an Admin named" },
  { module: "@/lib/student-health/sheets", names: "all", why: "trip sheets: the health details of students of every family" },
  { module: "@/lib/student-health/readers", names: "all", why: "which staff may read students' health details" },
  { module: "@/lib/student-health/setting", names: "all", why: "the club's switch for health details: turning it off deletes every family's" },
  { module: "@/lib/student-health/admin-mail", names: "all", why: "it reads every Admin's address" },
  { module: "@/lib/student-health/job", names: "all", why: "the worker deletes and seals again every family's health details" },
  { module: "@/lib/signed-forms/matrix", names: "all", why: "the matrix lists every family's forms and who has signed them" },
  { module: "@/lib/signed-forms/evidence", names: "all", why: "it opens any family's signed form, its evidence and the earlier company's archive" },
  { module: "@/lib/signed-forms/evidence-job", names: "all", why: "the worker fetches every family's completed forms" },
  { module: "@/lib/signed-forms/copies", names: "all", why: "it reads every family's kept forms to send their copies" },
  { module: "@/lib/signed-forms/reminders", names: "all", why: "the reminder sweep reads every family's forms and guardians" },
  { module: "@/lib/signed-forms/start-again", names: "all", why: "it starts any family's form again, by its id" },
  { module: "@/lib/signed-forms/worker", names: "all", why: "the worker's call into all of the above" },
  { module: "@/lib/signed-forms/rules", names: "all", why: "the staff words and rules of the signed forms pages; parents read src/lib/forms/states.ts" },
  { module: "@/lib/volunteer/staff-credit", names: "all", why: "it reads staff notes and removal reasons, and loads every family for the credit pages" },
  { module: "@/lib/volunteer/reminders", names: "all", why: "the worker's reminders read every family's sign-ups and standings" },
  { module: "@/lib/volunteer/inactive", names: "all", why: "the worker's step frees the places of any inactive family or student, and emails their guardians" },
  { module: "@/lib/volunteer/waitlist", names: "all", why: "the worker's step gives places to, and emails, people of every family" },
  { module: "@/lib/seasons/due-reminders", names: "all", why: "the worker's due-date reminders read every family's standings, figures and guardians" },
  { module: "@/lib/volunteer/moved-student", names: "all", why: "it is a roster write's, and reads the sign-up list of staff" },
  { module: "@/plugins/quickbooks/writes/writes", names: "all", why: "staff changes to the roster in QuickBooks: it reads every family, and sends writes" },
  { module: "@/plugins/quickbooks/writes/queue", names: "all", why: "the write queue names every family's waiting changes" },
  { module: "@/plugins/quickbooks/buyouts/staff", names: "all", why: "the Reconciliation list of every family's buy-outs that need a look, and one family's buy-outs for staff" },
  { module: "@/plugins/quickbooks/buyouts/close", names: "all", why: "staff close any family's buy-out by its id, and give up its queue item" },
  { module: "@/plugins/quickbooks/buyouts/daily-check", names: "all", why: "the worker's check of every family's buy-out invoices" },
  { module: "@/plugins/quickbooks/buyouts/setup", names: "all", why: "the staff choice of a requirement's buy-out price and item" },
  { module: "@/plugins/quickbooks/buyouts/moved", names: "all", why: "it is a roster write's: a moved student's buy-outs" },
  { module: "@/plugins/quickbooks/bills/who", names: "all", why: "everyone a payment is asked of, with their customers and the addresses their invoices would carry (issue #468)" },
  { module: "@/plugins/quickbooks/bills/check", names: "all", why: "staff's check who to bill: it reads every family's invoices from QuickBooks" },
  { module: "@/plugins/quickbooks/bills/press", names: "all", why: "staff's Bill: it queues an invoice for any family or student a payment is asked of" },
  { module: "@/plugins/quickbooks/bills/view", names: "all", why: "the Bill families page: every family's bills and links" },
  { module: "@/plugins/quickbooks/bills/writes", names: "all", why: "the worker's sends of any family's bill, and what staff do about a stuck one" },
  { module: "@/plugins/quickbooks/bills/waive-notes", names: "all", why: "the progress page's words on every billed family's invoice" },
  { module: "@/plugins/quickbooks/bills/company-change", names: "all", why: "the change of company ends every family's bills" },
  { module: "@/lib/staff-home/today", names: "all", why: "the staff home's counts read every family's forms and every shift's sign-ups" },
  { module: "@/plugins/quickbooks/sandbox-check/run", names: "all", why: "the Admin's check of the portal's requests reads every customer and some families' invoices" },
  { module: "@/plugins/quickbooks/sandbox-check/writes", names: "all", why: "the check's writes to QuickBooks, for an Intuit sandbox company only" },
  { module: "@/plugins/quickbooks/links/roster-import", names: "all", why: "the import of the app's own records from the roster: it reads every family's customers, sign-ins and records (its one caller under src/ is src/plugins/quickbooks/books/no-family.ts, since stage 3's slice 10)" },
  { module: "@/lib/families/list", names: "all", why: "the Families pages with no books (stage 5's slice P2): listFamilies() reads every family, and moveTargetsHere() every active one" },
  { module: "@/lib/families/active-again", names: "all", why: "it makes any family or student active again, and names any family's guardians (issue #254)" },
  { module: "@/lib/families/by-hand", names: "all", why: "staff's changes to the records with no books (stage 5's slice P2): they add, rename, move and make inactive any family or student by its id" },
  { module: "@/lib/families/import-file", names: "all", why: "the reader of staff's spreadsheet of families (issue #259)" },
  { module: "@/lib/families/import-review", names: "all", why: "the spreadsheet's review names any person who holds an address in the file and their families, and its save makes families and gives addresses a sign-in (issue #259)" },
  { module: "@/lib/families/how-to-add", names: "all", why: "how staff add a family or a student (stage 5's slice P2): to any family, by its id, through the books or by hand" },
  { module: "@/plugins/quickbooks/books/no-family", names: "all", why: "the customers no family is linked to read every customer of the roster cache, and 'Create a family from this' makes a family of any of them" },
  { module: "@/lib/parents/guardians", names: "all", why: "staff add, remove and reinstate guardians: it gives any address a sign-in for any family" },
  { module: "@/lib/families/guardian-events", names: "all", why: "a guardian's save's event (records.events, slice P6): its handler queues writes to the books for any guardian row of any family" },
  { module: "@/lib/parents/guardian-request-answers", names: "all", why: "staff answer a parent's request for another guardian: it reads every family's requests, whoever has the address asked for and the staff note, and its add gives an address a family's sign-in" },
  { module: "@/lib/registration/staff", names: "all", why: "staff answer a new family's registration (issue #284): it compares what was typed with every family, student and guardian, and its add makes a family and gives addresses its sign-in" },
  { module: "@/lib/registration/link-settings", names: "all", why: "staff turn registration on and off (issue #284): it opens the club's sealed registration link" },
  { module: "@/lib/parents/people", names: "all", why: "staff block and rename people: a rename starts sends to QuickBooks for each membership's Parent customer (stage 3's slice 9h)" },
  ...["links", "setup", "passkey-signin", "state", "switch", "ways-in", "last-admin", "list", "release", "copy", "webauthn-input", "authenticator", "password-signin", "setup-cookie", "setup-password", "signin-stands", "proof", "account", "account-app", "account-copy", "new-password", "reset-request", "reset-password", "admin-reset", "back-in", "first-admin", "old-passkeys", "old-passkeys-copy"].map((m) => (
    { module: `@/lib/staff/signin/${m}`, names: "all" as const, why: "staff portal sign-in: the staff door's own, never the parents' (issue #312)" })),
  ...["staff-passkey-check", "staff-passkey-plugin", "staff-signin-finish", "staff-signin-step"].map((m) => (
    { module: `@/lib/auth/${m}`, names: "all" as const, why: "the staff door's own checks, waiting step and finish, never the parents' (issues #312 and #405)" })),
  { module: "@/lib/parents/signin-reset", names: "all", why: "an Admin's reset of a parent's sign-in reads and removes any person's sign-in, and the staff home's line reads every recent reset (the sign-in release, slice SI-9a)" },
  { module: "@/lib/parents/account-switch", names: "all", why: "the club's switch for parents' Google and Microsoft sign-in: its count is of every parent (issue #423)" },
  { module: "@/lib/parents/staff-email-change", names: "all", why: "staff change any parent's sign-in email, and are told who else holds an address (issue #192)" },
  { module: "@/plugins/quickbooks/links/mapping", names: "all", why: "the accounting links screen reads every family's guardians' sign-in addresses and every customer of the roster cache (stage 4's slice M1)" },
  { module: "@/plugins/quickbooks/links/link-writes", names: "all", why: "the accounting links screen's presses link any family to any customer, reading every family's guardians and every customer of the roster cache to check it (stage 4's slice M3a)" },
  { module: "@/plugins/quickbooks/links/link-details", names: "all", why: "the accounting links screen's Show details reads any family's guardians' sign-in addresses and phones beside its customer's in the roster cache (the links redesign of 2026-11-27)" },
  { module: "@/plugins/quickbooks/links/contacts", names: "all", why: "the accounting links screen's contact differences read every person's and family's phone and mailing address beside every cached customer's (issue #191)" },
  { module: "@/plugins/quickbooks/links/contact-writes", names: "all", why: "Show details' contact presses send or take any family's or person's email, phone and mailing address (issue #191)" },
  { module: "@/plugins/quickbooks/links/guardian-links", names: "all", why: "the accounting links screen's guardian presses link any guardian row to any Parent customer and end any row's link, reading every family's guardians and every customer of the roster cache to check it (stage 4's slice M3c)" },
  { module: "@/plugins/quickbooks/links/import-writes", names: "all", why: "the reviewed import's press makes families of any customers and gives their addresses a family's sign-in, reading every customer of the roster cache, every family's guardians and the persons who hold the proposed addresses (stage 4's slice M6)" },
  { module: "@/plugins/quickbooks/links/import-guardian", names: "all", why: "the import's link of any guardian row to any Parent customer, reading every link of the company and the queue (slice P7 moved it out of src/lib/parents/guardians.ts)" },
  { module: "@/plugins/quickbooks/families/families-page", names: "all", why: "the Families list with QuickBooks loads every family and every customer of the roster cache" },
  { module: "@/plugins/quickbooks/families/balances-page", names: "all", why: "the Balances page with QuickBooks: every family's money (issue #355 moved it from its route)" },
  { module: "@/plugins/quickbooks/links/links-page", names: "all", why: "the Accounting links page with QuickBooks: every family beside every customer of the roster cache (issue #355)" },
  { module: "@/plugins/quickbooks/families/family-page", names: "all", why: "a family's page with QuickBooks loads the roster cache and lists every active family to move a student to" },
  { module: "@/plugins", names: ["recordSends"], why: "the books' side of a saved guardian: any family's standings and kept details, and the sends for any guardian row (slice P7)" },
  { module: "@/plugins/quickbooks/links/ended-links", names: "all", why: "the links an unlink ended whose customer is still in the books: it reads any family's, student's and guardian row's history and the roster cache (stage 4's slice M3b2)" },
  { module: "@/plugins/quickbooks/connection/relay", names: "all", why: "QuickBooks' signed calls to Boosters Rocket Connect carry the club's QuickBooks tokens (Connect through Boosters Rocket, slice 1)" },
  { module: "@/lib/connect/relay", names: "all", why: "the signed calls to Boosters Rocket Connect, for every service, open the portal's private key to sign (moved into the core with the registration)" },
  { module: "@/lib/connect/registration", names: "all", why: "the portal's registration with Boosters Rocket Connect makes and seals its private key, and asks the relay about it (Connect through Boosters Rocket, slice 2; in the core since the Boosters Rocket Connect item)" },
  { module: "@/plugins/quickbooks/turn-off", names: "all", why: "turning QuickBooks off reads the whole queue, every buy-out and every family's figures for the carry-over (stage 5's slice P9)" },
  { module: "@/lib/settings/turn-off", names: "all", why: "the turn-off marks paid every family the books last showed as paid, reading every family's figures (stage 5's slice P9)" },
  { module: "@/lib/settings/turn-signing", names: "all", why: "turning a signing service on and off counts every family's unfinished forms (the signing spec, section 5)" },
  { module: "@/plugins/quickbooks/switch/switch", names: "all", why: "the switch page counts what a change of company ends and keeps: every family's links, records, requests and buy-outs (stage 4's slice M8)" },
  { module: "@/plugins/quickbooks/books/contact-take-in", names: "all", why: "the take-in of contact details reads every person, guardian row, family and cached customer at once (stage 3's slice 11a)" },
  { module: "@/lib/files/club-staff", names: "all", why: "staff add, replace, rename, move and remove the club files, those for groups none of a parent's students is in among them (issues #342 and #426)" },
  { module: "@/lib/messages/staff", names: "all", why: "club messages for staff: every message, staff members' held files, posts, edits and an Admin's delete (club messages, slices 2 and 4)" },
  { module: "@/lib/messages/scheduled", names: "all", why: "scheduled messages: written by staff and in no parent read until they post, one family's among them (issue #278)" },
  { module: "@/lib/messages/mail", names: "all", why: "club messages' mail: it reads every parent's sign-in address to queue a message's email, and its results list other families' failed addresses (club messages, slice 4)" },
  { module: "@/lib/messages/readers", names: "all", why: "who has opened a message: it names parents of every family (issue #279)" },
  { module: "@/lib/backups/download", names: "all", why: "a prepared backup holds every family's records, staff-only notes, the audit log and sealed secrets" },
  { module: "@/lib/backups/requests", names: "all", why: "asking the backup service for a backup, a download or a restore of every family's records" },
  { module: "@/lib/backups/offsite", names: "all", why: "off-site copies of backups: the storage's sealed key and the copies' passphrase" },
];

describe("every page guards itself", () => {
  const parentPages = app.filter((f) => f.startsWith(PARENT_PAGES) && isPage(f));
  const staffPages = app.filter((f) => f.startsWith(STAFF_PAGES) && isPage(f));

  it("finds the pages on disk", () => {
    expect(parentPages).toContain("src/app/(parent)/page.tsx");
    expect(staffPages).toContain(STAFF_HOME);
    expect(staffPages.length).toBeGreaterThan(10);
  });

  it.each(parentPages)("%s calls requireParentPage() in the page", (file) => {
    const problem = parentPageProblem(file);
    if (problem) expect.fail(problem);
  });

  it.each(staffPages)("%s calls requireStaffPage() in the page, with a permission (requirePluginPage() for a plugin's)", (file) => {
    const problem = staffPageProblem(file);
    if (problem) expect.fail(problem);
  });

  it("finds every staff page a plugin's manifest names, and only those are guarded as a plugin's", () => {
    expect(PLUGIN_PAGES.size).toBeGreaterThan(5);
    for (const file of PLUGIN_PAGES.keys()) expect(existsSync(path.join(root, file)), file).toBe(true);
    expect(PLUGIN_PAGES.get("src/app/staff/(app)/balances/page.tsx")).toEqual({ key: "quickbooks", permission: "Finance.Balance.Read" });
    // The Money hub is the core's, as the other hubs are: Fundraising is on it with no books at all.
    expect(PLUGIN_PAGES.has("src/app/staff/(app)/money/page.tsx")).toBe(false);
  });

  // The scan itself, on sources written here: what it accepts and what it catches.
  const PARENT_IMPORT = `import { requireParentPage } from "@/lib/guards";\n`;
  const STAFF_IMPORT = `import { requireStaffPage } from "@/lib/guards";\n`;
  const HOME = "src/app/(parent)/page.tsx", NEW = "src/app/(parent)/new/page.tsx", NEW_STAFF = "src/app/staff/(app)/new/page.tsx";

  it("accepts a parent page that calls the guard, alone or beside other loads", () => {
    expect(parentPageProblem(NEW, `${PARENT_IMPORT}export default async function P() {\n  const ctx = await requireParentPage("/new");\n  return <p>{ctx.name}</p>;\n}`)).toBeNull();
    expect(parentPageProblem(NEW, `${PARENT_IMPORT}export default async function P() {\n  const [ctx, club] = await Promise.all([requireParentPage("/new"), getClubSettings()]);\n  return null;\n}`)).toBeNull();
  });

  it("lets the home page, and no other, call the guard with no address", () => {
    const bare = `${PARENT_IMPORT}export default async function P() {\n  const ctx = await requireParentPage();\n  return <p>{ctx.name}</p>;\n}`;
    expect(parentPageProblem(HOME, bare)).toBeNull();
    expect(parentPageProblem(NEW, bare)).toContain(`${NEW}: requireParentPage() is called with no address, which only the home page may do`);
    expect(parentPageProblem(NEW, bare)).toContain(`"/new".`);
    expect(parentPageProblem("src/app/(parent)/forms/[id]/page.tsx", bare)).toContain("a template that starts with `/forms/${...}`");
  });

  // The guard may be told the page's own address (src/lib/guards.ts): a visitor who signs in is brought back to it.
  const NEW_DYNAMIC = "src/app/(parent)/forms/[id]/page.tsx";
  const withGuard = (call: string) => `${PARENT_IMPORT}export default async function P({ params }) {\n  const { id } = await params;\n  const ctx = await ${call};\n  return null;\n}`;

  it("accepts a parent page that gives the guard its own address", () => {
    expect(parentPageProblem(NEW, withGuard(`requireParentPage("/new")`))).toBeNull();
    expect(parentPageProblem(NEW, withGuard(`requireParentPage('/new')`))).toBeNull();
    expect(parentPageProblem(HOME, withGuard(`requireParentPage("/")`))).toBeNull();
    expect(parentPageProblem("src/app/(parent)/(money)/payments/page.tsx", withGuard(`requireParentPage("/payments")`))).toBeNull();
    expect(parentPageProblem(NEW_DYNAMIC, withGuard("requireParentPage(`/forms/${id}`)"))).toBeNull();
    expect(parentPageProblem(NEW_DYNAMIC, withGuard("requireParentPage(`/forms/${encodeURIComponent(id)}`)"))).toBeNull();
  });

  it.each([
    ["gives the guard another page's address", NEW, `requireParentPage("/payments")`],
    ["gives the guard an address this scan can't read", NEW, `requireParentPage(HERE)`],
    ["gives the guard an address on another site", NEW, `requireParentPage("https://evil.example/new")`],
    ["has a dynamic segment and gives the guard a fixed address", NEW_DYNAMIC, `requireParentPage("/forms")`],
    ["has a dynamic segment and gives the guard another page's template", NEW_DYNAMIC, "requireParentPage(`/students/${id}`)"],
    ["has a dynamic segment and gives the guard only what it was asked for", NEW_DYNAMIC, "requireParentPage(id)"],
  ])("catches a parent page that %s", (_what, file, call) => {
    expect(parentPageProblem(file, withGuard(call))).toContain(`${file}: ${call.split("(")[0]}(`);
    expect(parentPageProblem(file, withGuard(call))).toContain("must be given this page's own address");
  });

  it.each([
    ["has no guard and leans on the layout", `export default function P() { return <p>Display</p>; }`],
    ["only mentions the guard in a comment", `${PARENT_IMPORT}export default async function P() {\n  // const ctx = await requireParentPage();\n  /* await requireParentPage() */\n  return null;\n}`],
    ["calls the guard only in a helper above the page", `${PARENT_IMPORT}async function load() { return requireParentPage(); }\nexport default function P() { return null; }`],
    ["calls a guard of the same name from somewhere else", `import { requireParentPage } from "./my-guard";\nexport default async function P() { await requireParentPage(); return null; }`],
  ])("catches a parent page that %s", (_what, source) => {
    expect(parentPageProblem(NEW, source)).toContain(`${NEW}: a parent page must call requireParentPage() itself`);
  });

  it("accepts a staff page with a permission, and the staff home and the staff account page with none", () => {
    expect(staffPageProblem(NEW_STAFF, `${STAFF_IMPORT}export default async function P() {\n  const ctx = await requireStaffPage("Roster.Read");\n  return null;\n}`)).toBeNull();
    expect(staffPageProblem(NEW_STAFF, `${STAFF_IMPORT}export default async function P() {\n  const [ctx] = await Promise.all([requireStaffPage('Roster.Read'), load()]);\n  return null;\n}`)).toBeNull();
    expect(staffPageProblem(STAFF_HOME, `${STAFF_IMPORT}export default async function P() { const ctx = await requireStaffPage(); return null; }`)).toBeNull();
    expect(staffPageProblem("src/app/staff/(app)/account/page.tsx", `${STAFF_IMPORT}export default async function P() { const ctx = await requireStaffPage(); return null; }`)).toBeNull();
  });

  it.each([
    ["has no guard", `export default function P() { return null; }`, "a staff page must call requireStaffPage(...) itself"],
    ["passes no permission and isn't the staff home", `${STAFF_IMPORT}export default async function P() { await requireStaffPage(); return null; }`, "called with no permission, which only the staff home and the staff account page may do"],
    ["passes a permission that doesn't exist", `${STAFF_IMPORT}export default async function P() { await requireStaffPage("Roster.Everything"); return null; }`, "must be given a permission written out as a string"],
    ["passes a permission the scan can't read", `${STAFF_IMPORT}const NEEDS = "Roster.Read";\nexport default async function P() { await requireStaffPage(NEEDS); return null; }`, "must be given a permission written out as a string"],
  ])("catches a staff page that %s", (_what, source, problem) => {
    expect(staffPageProblem(NEW_STAFF, source)).toContain(`${NEW_STAFF}: `);
    expect(staffPageProblem(NEW_STAFF, source)).toContain(problem);
  });

  it("accepts a plugin's page guarded as its manifest says, and catches one guarded any other way", () => {
    const CHECK = "src/app/staff/(app)/reconciliation/page.tsx";
    const PLUGIN_IMPORT = `import { requirePluginPage } from "@/lib/guards";\n`, BOOKS_IMPORT = `import { requireBooksPage } from "@/lib/guards";\n`;
    expect(staffPageProblem(CHECK, `${PLUGIN_IMPORT}export default async function P() { const ctx = await requirePluginPage("quickbooks", "Roster.Read"); return null; }`)).toBeNull();
    // The core's guard alone, though the permission is right: the page would be there while the plugin is off.
    expect(staffPageProblem(CHECK, `${STAFF_IMPORT}export default async function P() { const ctx = await requireStaffPage("Roster.Read"); return null; }`))
      .toContain(`must call requirePluginPage("quickbooks", "Roster.Read") itself`);
    for (const call of [`requirePluginPage("quickbooks")`, `requirePluginPage("quickbooks", "Finance.Balance.Read")`, `requirePluginPage("other", "Roster.Read")`, `requirePluginPage(KEY, "Roster.Read")`]) {
      expect(staffPageProblem(CHECK, `${PLUGIN_IMPORT}export default async function P() { await ${call}; return null; }`), call).toContain("must be given the plugin's key and the permission its manifest names");
    }
    // A page accounting plugins share is guarded by its own address: another page's, another permission or one plugin's guard is caught.
    const BALANCES = "src/app/staff/(app)/balances/page.tsx";
    expect(staffPageProblem(BALANCES, `${BOOKS_IMPORT}export default async function P() { const ctx = await requireBooksPage("/staff/balances", "Finance.Balance.Read"); return null; }`)).toBeNull();
    expect(staffPageProblem(BALANCES, `${PLUGIN_IMPORT}export default async function P() { await requirePluginPage("quickbooks", "Finance.Balance.Read"); return null; }`)).toContain(`must call requireBooksPage("/staff/balances", "Finance.Balance.Read") itself`);
    expect(staffPageProblem(BALANCES, `${STAFF_IMPORT}export default async function P() { await requireStaffPage("Finance.Balance.Read"); return null; }`)).toContain("must call requireBooksPage(");
    for (const call of [`requireBooksPage("/staff/balances")`, `requireBooksPage("/staff/balances", "Roster.Read")`, `requireBooksPage("/staff/links", "Finance.Balance.Read")`]) {
      expect(staffPageProblem(BALANCES, `${BOOKS_IMPORT}export default async function P() { await ${call}; return null; }`), call).toContain("must be given the page's own address and the permission its manifest names");
    }
    // A page of the core can't borrow a plugin's guard.
    expect(staffPageProblem(NEW_STAFF, `${PLUGIN_IMPORT}export default async function P() { await requirePluginPage("quickbooks", "Roster.Read"); return null; }`)).toContain("guard a plugin's own pages");
    expect(staffPageProblem(NEW_STAFF, `${BOOKS_IMPORT}export default async function P() { await requireBooksPage("/staff/new", "Roster.Read"); return null; }`)).toContain("guard a plugin's own pages");
  });

  it("has no page outside the two guarded trees that isn't listed here with how it is protected", () => {
    const others = app.filter((f) => isPage(f) && !f.startsWith(PARENT_PAGES) && !f.startsWith(STAFF_PAGES));
    const unlisted = others.filter((f) => !(f in OTHER_PAGES));
    expect(unlisted, `These pages are outside src/app/(parent)/ and src/app/staff/(app)/, so no page guard is checked for them: ${unlisted.join(", ")}. `
      + `Move each under one of those folders, or add it to OTHER_PAGES in tests/integration/page-guards.test.ts with a sentence saying how it is protected.`).toEqual([]);
    const gone = Object.keys(OTHER_PAGES).filter((f) => !others.includes(f));
    expect(gone, `OTHER_PAGES lists pages that no longer exist: ${gone.join(", ")}. Remove them.`).toEqual([]);
  });

  it("guards Strict's enrolment page with requireEnrolmentPage(), the first line of the page", () => {
    const file = "src/app/one-more-step/page.tsx";
    expect(importsFromGuards(read(file), "requireEnrolmentPage")).toBe(true);
    expect(pageBody(read(file))).toMatch(/^export\s+default\s+async\s+function\s+\w+\([^)]*\)[^{]*\{\s*const\s+ctx\s*=\s*await\s+requireEnrolmentPage\(\s*\);/);
  });
});

describe("every route handler is listed with its guard", () => {
  const routes = app.filter(isRoute);

  it("has no route handler that isn't listed here with how it is guarded", () => {
    const unlisted = routes.filter((f) => !(f in ROUTE_HANDLERS));
    expect(unlisted, `These route handlers are not in ROUTE_HANDLERS in tests/integration/page-guards.test.ts: ${unlisted.join(", ")}. `
      + `A route handler has no page guard and no action wrapper. Add each with a sentence saying how it is guarded and which test proves it; `
      + `one that returns a family's data must take the family from the session (getParentIdentity()), never from the URL.`).toEqual([]);
    const gone = Object.keys(ROUTE_HANDLERS).filter((f) => !routes.includes(f));
    expect(gone, `ROUTE_HANDLERS lists route handlers that no longer exist: ${gone.join(", ")}. Remove them.`).toEqual([]);
  });

  it("has none under the parent pages or the staff pages", () => {
    // Listed above or not, a handler in these trees sits beside guarded pages and looks guarded when it isn't.
    const inside = routes.filter((f) => f.startsWith(PARENT_PAGES) || f.startsWith("src/app/staff/"));
    for (const f of inside) expect(ROUTE_HANDLERS[f], `${f} is a route handler among the guarded pages: list it in ROUTE_HANDLERS with how it is guarded`).toBeTruthy();
  });
});

/** One place a source file names another module, in any of the ways JavaScript has. `module` is null when it isn't written as a plain string. */
type ModuleUse = { module: string | null; clause: string; text: string };

/**
 * Every module a file reaches for: `import ... from`, `export ... from`, a bare `import "m"`, `import("m")` and
 * `require("m")`. `clause` is what stands between the keyword and `from` (the names taken); the other forms take the
 * whole module, written here as "*".
 */
function moduleUses(source: string): ModuleUse[] {
  const src = code(source);
  const uses: ModuleUse[] = [];
  const oneLine = (text: string) => text.replace(/\s+/g, " ");
  // The clause holds no quote, semicolon, "=" or bracket and no second keyword, so it can't run on from an earlier statement.
  for (const m of src.matchAll(/\b(?:import|export)\s+(?:type\s+)?((?:(?!\b(?:import|export)\b)[^;"'`=()])*?)\s*\bfrom\s*(["'`])([^"'`]+)\2/g)) {
    uses.push({ module: m[3]!, clause: m[1]!, text: oneLine(m[0]) });
  }
  for (const m of src.matchAll(/\bimport\s*(["'`])([^"'`]+)\1/g)) uses.push({ module: m[2]!, clause: "*", text: oneLine(m[0]) });
  for (const m of src.matchAll(/\b(?:import|require)\s*\(\s*([^)]*?)\s*\)/g)) {
    const literal = /^(["'`])([^"'`$]+)\1$/.exec(m[1]!)?.[2] ?? null;
    uses.push({ module: literal, clause: "*", text: oneLine(m[0]) });
  }
  return uses;
}

/** The names a clause takes ("listPeople" in `{ listPeople as people }`), and whether it takes the module whole: a default, `* as name` or `*`. */
function taken(clause: string): { whole: boolean; names: string[] } {
  const names = (/\{([^}]*)\}/.exec(clause)?.[1] ?? "").split(",")
    .map((name) => name.trim().replace(/^type\s+/, "").split(/\s+as\s+/)[0]!.trim()).filter(Boolean);
  const outsideBraces = clause.replace(/\{[^}]*\}/, "").replace(/,/g, "").trim();
  return { whole: outsideBraces !== "" || names.includes("default"), names };
}

/** The file a module path names, without its extension: "@/lib/x", "@/lib/x.ts" and "../../../lib/x" (from a page three folders down) are one module. */
function moduleFile(module: string, importer: string): string {
  const file = module.startsWith("@/") ? `src/${module.slice(2)}`
    : module.startsWith(".") ? path.posix.join(path.posix.dirname(importer), module) : module;
  return path.posix.normalize(file).replace(/\.(tsx?|jsx?|mjs|cjs)$/, "").replace(/\/index$/, "");
}

/** Everything in a parent file that reaches a staff-only module, in words that say what to do instead; empty when there is nothing. */
function staffOnlyImportProblems(file: string, source = read(file)): string[] {
  const instead = `Read through a query that takes ctx.familyId and returns that family alone.`;
  const problems: string[] = [];
  for (const use of moduleUses(source)) {
    if (use.module === null) {
      problems.push(`${file}: \`${use.text}\` loads a module this scan can't read, so it can't tell whether it is a staff-only one. Write the module's path as a plain string.`);
      continue;
    }
    const target = moduleFile(use.module, file);
    for (const { module, names, why } of STAFF_ONLY_IMPORTS) {
      const staffOnly = moduleFile(module, file);
      // The same file, or the same path under another root: a relative path or an alias the scan resolved differently.
      if (target !== staffOnly && !target.endsWith(staffOnly.slice("src".length))) continue;
      const { whole, names: takenNames } = taken(use.clause);
      if (names === "all") {
        problems.push(`${file}: \`${use.text}\` reaches ${module}, which is for staff pages only: ${why}. ${instead}`);
      } else if (whole) {
        problems.push(`${file}: \`${use.text}\` takes the whole of ${module}, and with it ${names.join(", ")}, which are for staff pages only: ${why}. `
          + `Import by name only what the page needs (\`import { accessWords } from "${module}"\`), never the module whole. ${instead}`);
      } else {
        const bad = names.filter((n) => takenNames.includes(n));
        if (bad.length) problems.push(`${file}: \`${use.text}\` takes ${bad.join(", ")} from ${module}, which ${bad.length > 1 ? "are" : "is"} for staff pages only: ${why}. ${instead}`);
      }
    }
  }
  return problems;
}

/**
 * Parent code that lives outside src/app/(parent)/: the query modules parent pages read their family through, the
 * frame drawn around every parent page, and the not-found page, which draws that frame for a signed-in parent. They
 * pass the same scan, so they can never come to import a staff-only module.
 * A new query module for parent pages is added here, one to a line.
 */
const PARENT_CODE_ELSEWHERE = [
  // Web Push: the session's own device (mine.ts), the portal's public key (keys.ts) and the pure rules, read by the Display page.
  // The Stripe store's key and webhook secret opened to be used, its checkout and the read of where an order stands, which a
  // family's checkout and Check again reach through the store's slots (the store spec's slice P2): no family's data.
  "src/plugins/stripe/keys.ts",
  "src/plugins/stripe/checkout.ts",
  // The coupon it makes for an order with a discount code, and deletes once the order is over: it reads no family.
  "src/plugins/stripe/coupon.ts",
  "src/plugins/stripe/customer.ts",
  "src/plugins/stripe/shipping.ts",
  "src/plugins/stripe/orders.ts",
  "src/plugins/stripe/dues.ts",
  "src/plugins/stripe/api.ts",
  "src/plugins/stripe/tax-setup.ts",
  "src/lib/push/mine.ts",
  "src/lib/push/keys.ts",
  "src/lib/push/rules.ts",
  // Home's offer of notifications (issue #244): the session's own device, the public key and the device's "Not now" cookie.
  "src/lib/push/offer.ts",
  // What is behind each entry of More, and its count, for the session's own parent and family (issue #511): the frame reads it.
  "src/lib/parents/more.ts",
  "src/lib/parents/my-family.ts",
  // What the session family's students were lent, for Family and Calendar, and how it is said (the lent items spec, slice L4).
  "src/lib/lent/my-lent.ts",
  "src/lib/lent/family-words.ts",
  "src/lib/lent/out-counts.ts",
  "src/lib/lent/return-rules.ts",
  // A parent's own requests for another guardian of the session's family, and the words of an answered one (issue #275).
  "src/lib/parents/guardian-requests.ts",
  "src/lib/parents/guardian-request-words.ts",
  // A new family registers itself, with no session (issue #284): the club's link, the ask, the form's press and their words.
  "src/lib/registration/link.ts",
  "src/lib/registration/ask.ts",
  "src/lib/registration/send.ts",
  "src/lib/registration/copy.ts",
  "src/lib/registration/rules.ts",
  "src/lib/parents/contact-edits.ts",
  // Club files (issue #342): the session family's read of them, a file's answer, and the pure rules both doors share.
  "src/lib/files/club-parent.ts",
  // Which files a family may see: every one of those reads goes through its one condition, for the session's own family (issue #426).
  "src/lib/files/club-audience.ts",
  "src/lib/files/answer.ts",
  "src/lib/files/types.ts",
  // A club message's body, checked and drawn: the staff form and pages and the parent pages (club messages, slice 3) read it.
  "src/lib/messages/body.ts",
  // The club's messages for a parent, each read for the session's own parent: the list, one message, a profile, a file.
  "src/lib/messages/parent.ts",
  // Who a message is for: every one of those reads goes through its one condition, for the session's own parent (issue #400).
  "src/lib/messages/audience.ts",
  // How a page names the one family a message is for: pure (issue #277).
  "src/lib/messages/family-words.ts",
  // Find a message's words and condition, added to a list that is already the reader's own, and the pure rule for New (issue #279).
  "src/lib/messages/search.ts",
  "src/lib/messages/read-state.ts",
  // A parent's own choice of club message emails, on Display or from an email's link with no session (issue #279).
  "src/lib/parents/message-emails.ts",
  "src/lib/parents/message-emails-copy.ts",
  // The queueing of a parent's change of their details, in the save's transaction, to be sent on by the worker (stage 3's slice 11b).
  "src/plugins/quickbooks/parent/contact-queue.ts",
  // The Payments page with QuickBooks (the slot parent.payments, issue #355), for the session's family alone.
  "src/plugins/quickbooks/parent/payments-page.tsx",
  // The save's event for a person's or a family's details (records.events, slice P6), whose handler is that queueing.
  "src/lib/families/events.ts",
  "src/lib/parents/contact-fields.ts",
  "src/lib/parents/email-change.ts",
  "src/lib/parents/email-field.ts",
  // The one change of a person's sign-in address, and the link a staff change is confirmed by, with no session (issue #192).
  "src/lib/parents/email-address.ts",
  "src/lib/parents/email-link.ts",
  "src/lib/parents/email-link-copy.ts",
  // The names of the person's own families, from the app's records, for the chooser and the frame.
  "src/lib/parents/my-family-names.ts",
  "src/lib/seasons/my-season.ts",
  // The family's questions and the save of its answers, the answers for the families asked about, and the pure rules (issue #333).
  "src/lib/seasons/my-questions.ts",
  "src/lib/seasons/answers.ts",
  "src/lib/seasons/question.ts",
  "src/lib/seasons/recorded.ts",
  "src/lib/seasons/kinds.ts",
  "src/lib/seasons/progress.ts",
  // How a payment reads from the marks staff make by hand (stage 5's slice P5b): "Paid" or what is owed, never the note.
  "src/lib/seasons/by-hand.ts",
  // Whether payments are tracked by hand, not at all, or by the books (slice P5b), which a parent's season reads.
  "src/lib/settings/payments.ts",
  // A money figure, drawn one way (slice P5 moved it to the core).
  "src/lib/cents.ts",
  // The season's chosen lists and ticks for the families asked about, which volunteering reads too.
  "src/lib/seasons/season-rows.ts",
  // The lookups through a link, which a parent's season finds the session's app family by.
  "src/plugins/quickbooks/links/links.ts",
  "src/lib/families/ids.ts",
  // The session's own family and students as the app's records, which volunteering's parent pages find them by.
  "src/lib/families/session-family.ts",
  // What outside sources say of volunteer requirements (a plugin's credit sources, slice P5), by the app's own records.
  "src/lib/volunteer/bought.ts",
  "src/lib/volunteer/my-volunteer.ts",
  "src/lib/volunteer/my-waitlist.ts",
  // The line for a full shift: parent code takes numbers from it, never another family's row.
  "src/lib/volunteer/waitlist-line.ts",
  "src/lib/volunteer/signed-up.ts",
  "src/lib/volunteer/rules.ts",
  "src/lib/volunteer/clock.ts",
  "src/lib/volunteer/notices.ts",
  "src/lib/volunteer/calendar.ts",
  "src/lib/volunteer/settings.ts",
  "src/lib/volunteer/credit.ts",
  "src/lib/volunteer/allocation.ts",
  "src/lib/volunteer/check-in.ts",
  "src/plugins/quickbooks/buyouts/rules.ts",
  "src/plugins/quickbooks/buyouts/standing.ts",
  "src/plugins/quickbooks/buyouts/my-buyouts.ts",
  "src/plugins/quickbooks/buyouts/writes.ts",
  // Which invoices the portal made for a payment (issue #468): asked about the session's family, it answers ids alone.
  "src/plugins/quickbooks/bills/made-invoices.ts",
  "src/plugins/quickbooks/bills/rules.ts",
  // The portal store's QuickBooks checkout (the store spec, slice P3): reached by the parent's checkout and Check again.
  "src/plugins/quickbooks/store/writes.ts",
  // Whether QuickBooks allows discounts, as last read, for the discount code in a family's bag (issue #467): one setting, no family.
  "src/plugins/quickbooks/store/discounts.ts",
  // The product shipping is billed as and an order's ship-to, for its invoice (the shipping spec, slice H4).
  "src/plugins/quickbooks/store/shipping.ts",
  // Whether a store invoice comes to its order's total, and which of one family's Payments offers no way to pay (issues #467 and #469).
  "src/plugins/quickbooks/store/total.ts",
  "src/plugins/quickbooks/store/counts.ts",
  "src/app/components/parent-frame.tsx",
  "src/app/not-found.tsx",
  // What a set-up or reset link's page and action run for a visitor with no session (the pages and their action are
  // under src/app/sign-in, BEFORE_SIGN_IN_CODE below): they read one person from a token anyone can send.
  "src/lib/parents/signin-links.ts",
  "src/lib/parents/link-state.ts",
  "src/lib/parents/password-set.ts",
  // What the page that mails a set-up or reset link runs (slice SI-3a): it reads one person from an address anyone can
  // type. And the one finish of a sign-in, with the step that copies its cookie onto a link form's answer.
  "src/lib/parents/password-request.ts",
  "src/lib/parents/password-request-rule.ts",
  // The delivery of a held link, which that page shares with the welcome (slice SI-4).
  "src/lib/parents/link-delivery.ts",
  "src/lib/auth/parent-signin-finish.ts",
  "src/lib/auth/parent-link-signin.ts",
  "src/lib/auth/session-cookie-copy.ts",
  // What the door's password and code steps run (slice SI-3b): the password check, which reads one person from an
  // address anyone can type, the second step's rule, remembered devices, and the pending step's and device's cookies.
  "src/lib/parents/password-signin.ts",
  "src/lib/parents/second-step-rule.ts",
  "src/lib/parents/devices.ts",
  "src/lib/auth/parent-signin-step.ts",
  // What a parent's sign-in settings (/family/sign-in) and the email change's asking again run (slice SI-5a): the
  // page's loader, the password change and signing out everywhere, asking again with its window rule, and their words.
  // Each reads and changes the session's own person alone.
  "src/lib/parents/signin-settings.ts",
  "src/lib/parents/asking-again.ts",
  "src/lib/parents/reask-rule.ts",
  "src/lib/parents/signin-settings-copy.ts",
  // The authenticator app and backup codes as the second step, at the door's /portal-app/check and in asking again
  // (slice SI-6a): the time-based code, the backup codes' form and hash, and the one module that reads and writes the
  // person's app and codes. Each reads the one person a pending step or a session names.
  "src/lib/parents/totp.ts",
  "src/lib/parents/backup-codes.ts",
  "src/lib/parents/authenticator.ts",
  // Setting the app up, its backup codes shown once and made again, and turning it off, on /family/sign-in (slice
  // SI-6b): the presses, for the session's own person alone, and the QR code of the set-up, drawn on the server.
  "src/lib/parents/authenticator-settings.ts",
  "src/lib/parents/authenticator-qr.ts",
  // A passkey at the door's /portal-passkey/check (slice SI-7a): the one module on the person's passkeys (read too by
  // the settings page through sessionStrongAt()), the door's check, which reads the one person a passkey names, the
  // library's verification run in process, and the finish's scope, which the parent instance's guard asks.
  "src/lib/parents/passkeys.ts",
  "src/lib/parents/passkey-signin.ts",
  "src/lib/auth/passkey-check.ts",
  "src/lib/auth/finish-scope.ts",
  // Adding, naming and removing passkeys on /family/sign-in (slice SI-7b): the presses and the add's work at
  // /portal-passkey/add, each for the session's own person alone, a passkey's id looked for only among theirs.
  "src/lib/parents/passkey-settings.ts",
  // Connecting and disconnecting the person's own Google and Microsoft accounts (the spec of 2026-12-21, slice 2): the
  // round trip, the provider's side of it, and the rows, each for the session's own person alone.
  "src/lib/parents/connected-accounts.ts",
  "src/lib/parents/account-providers.ts",
  // Signing in with one (issue #423): the session's own person is who the account is, and which providers are on.
  "src/lib/parents/account-signin.ts",
  // The first use of one with no password (issue #443): from a set-up link, whose person the link names, or by a matching
  // Google address, for the one person whose sign-in address it is; and what one person can sign in with now.
  "src/lib/parents/account-first-time.ts",
  "src/lib/parents/ways-in.ts",
  "src/lib/parents/accounts-on.ts",
  "src/lib/auth/parent-account-trip.ts",
  "src/lib/auth/parent-account-provider.ts",
  "src/lib/auth/parent-provider-address.ts",
  // The passkey offer on Home (slice SI-8): who is offered and "Not now", for the session's own person and device
  // alone, the pure rule and the offer's words.
  "src/lib/parents/passkey-offer.ts",
  "src/lib/parents/passkey-offer-rule.ts",
  "src/lib/parents/passkey-offer-copy.ts",
  // Strict's enrolment on /one-more-step (slice SI-10a): whether a session may add a factor and its end, for the
  // session's own person alone, the pure rule of a session's standing, and the page's words.
  "src/lib/parents/enrolment.ts",
  "src/lib/parents/enrolment-rule.ts",
  "src/lib/parents/enrolment-copy.ts",
  // The family's calendar (the calendar spec, slice C1): its one reader, who each club event is for, and the pure rules
  // and kinds of an event, which read nothing.
  "src/lib/calendar/my-calendar.ts",
  // Events of the outside calendars staff show, the same for every family: the Calendar's reader, and the plugin's of its
  // stored copy (docs/superpowers/specs/2026-12-21-outside-calendars-design.md, slice 3).
  "src/lib/calendar/outside.ts",
  "src/plugins/outside-calendars/shown.ts",
  // The club store for a parent (the store spec, section 2): the items shown, the session family's bag and orders, its
  // checkout, where the club's store is, the plain rules, and "Check again" on one of its own orders.
  "src/lib/store/my-store.ts",
  // The items a store page shows, for a family or the public, and the public shop (docs/superpowers/specs/2026-12-22-public-shop-design.md).
  "src/lib/store/shown.ts",
  "src/lib/store/public-shop.ts",
  // A buyer's bag and checkout there, the order's signed link and its page, and the one placing of an order, a family's or a buyer's.
  "src/lib/store/shop-checkout.ts",
  "src/lib/store/shop-link.ts",
  "src/lib/store/shop-order.ts",
  "src/lib/store/place.ts",
  "src/lib/store/bag.ts",
  "src/lib/store/where.ts",
  "src/lib/store/rules.ts",
  // The discount code in the session family's own bag (the discount codes spec), and its words.
  "src/lib/store/codes.ts",
  "src/lib/store/code-words.ts",
  "src/lib/store/states.ts",
  "src/lib/store/apply.ts",
  "src/lib/store/shipping.ts",
  "src/lib/store/shipping-rules.ts",
  // Dues paid online (docs/superpowers/specs/2026-12-21-online-dues-payment-design.md): the session family's own lines
  // and payments, its presses, what a payment service said of one payment, what was paid for the families asked about,
  // the service's name, and the plain rules.
  "src/lib/dues/my-dues.ts",
  "src/lib/dues/mine.ts",
  "src/lib/dues/apply.ts",
  "src/lib/dues/standings.ts",
  "src/lib/dues/service.ts",
  "src/lib/dues/stored.ts",
  "src/lib/dues/rules.ts",
  // Fundraising credit (docs/superpowers/specs/2026-12-22-fundraising-credit-design.md): the session family's own
  // balance, the credit on the payments of the families and students asked about, and the pure rules.
  "src/lib/fundraising/my-credit.ts",
  "src/lib/fundraising/standings.ts",
  "src/lib/fundraising/rules.ts",
  "src/lib/calendar/audience.ts",
  // Who can't make an event (docs/superpowers/specs/2026-12-22-cant-make-it-design.md): the session family's own presses,
  // the name of the staff member an event names, and the pure rules.
  "src/lib/calendar/my-absences.ts",
  "src/lib/calendar/absence-told.ts",
  "src/lib/calendar/absence-rules.ts",
  // Who a requirement asked of groups asks: loadCovers() passes the session's family and students, and only their own places come back.
  "src/lib/groups/rule.ts",
  // Students' health details (docs/agents/student-health.md): the session family's own, read, saved and deleted; the
  // rules, the seal, whether the club keeps them, and the delete of the students it is given.
  "src/lib/student-health/my-health.ts",
  "src/lib/student-health/rules.ts",
  "src/lib/student-health/seal.ts",
  "src/lib/student-health/state.ts",
  "src/lib/student-health/delete.ts",
  "src/lib/calendar/rules.ts",
  "src/lib/calendar/kinds.ts",
  // A family's private calendar link (slice C3): its tokens, its answer and its file, for the one family and guardian
  // the session or the link's own row names, and the club's switch for links.
  "src/lib/calendar/feed.ts",
  "src/lib/calendar/ics.ts",
  "src/lib/settings/calendar.ts",
  // Documenso's side of a parent's open that holds no key: its one client (given its key by the service), what a reading
  // of a document says, and the template's rules and words.
  "src/plugins/documenso/client.ts",
  "src/plugins/documenso/reading.ts",
  "src/plugins/documenso/template.ts",
  "src/plugins/documenso/template-help.tsx",
  // Whether forms and volunteering are in use or coming soon (issue 214), and whether lending is on: read by the Forms, Volunteer and Display pages.
  "src/lib/settings/parts.ts",
];

/**
 * The pages and actions a visitor reaches before signing in (src/app/sign-in, the parent door's sign-in and a set-up
 * or reset link's pages): scanned whole as parent code, so none can come to import a module that reads across
 * families.
 */
const BEFORE_SIGN_IN_CODE = "src/app/sign-in/";
/** Strict's enrolment (/one-more-step, slice SI-10a): its page, its client parts and its actions, scanned whole as parent code. */
const ENROLMENT_CODE = "src/app/one-more-step/";
/** The public shop, for anyone with no sign-in (docs/superpowers/specs/2026-12-22-public-shop-design.md): scanned whole as parent code. */
const SHOP_CODE = "src/app/shop/";

/**
 * Parent-facing folders under src/lib/ and a plugin's (src/plugins/quickbooks/money): code that parent pages call to read one family's data. The scan reads every
 * file in them as it reads the pages, so none can reach a staff-only query either.
 */
const PARENT_FACING_LIB = ["src/plugins/quickbooks/money", "src/lib/forms"];

describe("parent code never imports the staff-only queries", () => {
  const isSource = (f: string) => /\.(tsx?|jsx?|mjs|cjs)$/.test(f);
  const parentCode = [
    ...app.filter((f) => f.startsWith(PARENT_PAGES) && isSource(f)),
    ...app.filter((f) => f.startsWith(BEFORE_SIGN_IN_CODE) && isSource(f)),
    ...app.filter((f) => f.startsWith(ENROLMENT_CODE) && isSource(f)),
    ...app.filter((f) => f.startsWith(SHOP_CODE) && isSource(f)),
    ...PARENT_CODE_ELSEWHERE,
    ...PARENT_FACING_LIB.flatMap(filesUnder).filter(isSource),
  ];

  it("finds the parent code on disk", () => {
    expect(parentCode).toEqual(expect.arrayContaining(["src/app/(parent)/page.tsx", "src/app/(parent)/layout.tsx", "src/app/(parent)/display/display-settings.tsx"]));
    expect(parentCode).toEqual(expect.arrayContaining(["src/app/(parent)/payments/page.tsx", "src/app/(parent)/payments/money-box.tsx", "src/plugins/quickbooks/money/family-money.ts"]));
    expect(parentCode).toEqual(expect.arrayContaining(["src/app/(parent)/forms/[id]/page.tsx", "src/app/(parent)/forms/actions.ts", "src/lib/forms/my-forms.ts", "src/lib/forms/signing.ts", "src/plugins/documenso/client.ts"]));
    expect(parentCode).toEqual(expect.arrayContaining(["src/app/sign-in/page.tsx", "src/app/sign-in/password-link-page.tsx", "src/app/sign-in/password-form.tsx",
      "src/app/sign-in/password-actions.ts", "src/app/sign-in/set-up/[token]/page.tsx", "src/app/sign-in/reset/[token]/page.tsx",
      "src/app/sign-in/password/page.tsx", "src/app/sign-in/password-request-form.tsx"]));
    expect(parentCode).toEqual(expect.arrayContaining(["src/app/one-more-step/page.tsx", "src/app/one-more-step/actions.ts", "src/app/one-more-step/enrolment-steps.tsx"]));
    expect(parentCode).toEqual(expect.arrayContaining(["src/app/shop/page.tsx", "src/app/shop/[itemId]/page.tsx", "src/app/shop/photos/[id]/route.ts", "src/app/shop/layout.tsx", "src/app/shop/actions.ts", "src/app/shop/bag/page.tsx", "src/app/shop/order/[link]/page.tsx"]));
    // read() throws for a file that is gone, so a module renamed or removed can't stay listed and unscanned.
    for (const file of PARENT_CODE_ELSEWHERE) expect(read(file).length, file).toBeGreaterThan(0);
  });

  it("catches a parent query module that reaches a staff-only module the way a neighbor in src/lib would", () => {
    const QUERY = "src/lib/parents/my-family.ts";
    expect(staffOnlyImportProblems(QUERY, `import { familyNames } from "./directory";\nimport { getShape } from "@/plugins/quickbooks/books/shape";`)).toEqual([]);
    expect(staffOnlyImportProblems(QUERY, `import { listPeople } from "./directory";`)).toHaveLength(1);
    expect(staffOnlyImportProblems(QUERY, `import { loadRosterPage } from "../../plugins/quickbooks/books/queries";`)).toHaveLength(1);
    expect(staffOnlyImportProblems(QUERY, `import { rosterEntry } from "@/plugins/quickbooks/books/queries";`)).toHaveLength(1);
  });

  it.each(parentCode)("%s imports nothing that reads across families", (file) => {
    const problems = staffOnlyImportProblems(file);
    if (problems.length) expect.fail(problems.join("\n"));
  });

  // The scan itself, on sources written here: what it accepts and every way of reaching a module that it catches.
  const NEW = "src/app/(parent)/students/[id]/page.tsx";
  const ROSTER = "@/plugins/quickbooks/books/queries", DIRECTORY = "@/lib/parents/directory";

  it("accepts what a parent page may import, the names of the directory that are not staff-only among them", () => {
    expect(staffOnlyImportProblems(NEW, [
      `import { requireParentPage } from "@/lib/guards";`,
      `import { accessWords, familyNames, type PersonFamily } from "${DIRECTORY}";`,
      `import type { AccessKind } from "../../../../lib/parents/directory";`,
      `import * as model from "@/plugins/quickbooks/books/model";`,
      `import Link from "next/link";`,
      `import "./students.css";`,
      `export { metadata } from "../metadata";`,
      `export const dynamic = "force-dynamic";`,
      `const Chart = lazy(() => import("./chart"));`,
      `export default async function P() { const ctx = await requireParentPage(); return <p>{accessWords(ctx).words} imports nothing from "${ROSTER}"</p>; }`,
    ].join("\n"))).toEqual([]);
  });

  it.each([
    ["a named import", `import { listPeople } from "${DIRECTORY}";`, "takes listPeople from"],
    ["a named import under another name", `import { accessWords, getPerson as person } from "${DIRECTORY}";`, "takes getPerson from"],
    ["a named import over several lines", `import {\n  accessWords,\n  getPerson,\n  familySignins,\n} from "${DIRECTORY}";`, "takes getPerson, familySignins from"],
    ["a named import after a line with no semicolon", `export const dynamic = "force-dynamic"\nimport { listPeople } from '${DIRECTORY}'`, "takes listPeople from"],
    ["a namespace import", `import * as dir from "${DIRECTORY}";\nconst people = await dir.listPeople();`, "takes the whole of"],
    ["a default import", `import dir from "${DIRECTORY}";`, "takes the whole of"],
    ["a default import beside an allowed name", `import dir, { accessWords } from "${DIRECTORY}";`, "takes the whole of"],
    ["a dynamic import", `const dir = await import("${DIRECTORY}");`, "takes the whole of"],
    ["a dynamic import in backticks", `const { listPeople } = await import(\n  \`${DIRECTORY}\`\n);`, "takes the whole of"],
    ["require", `const { listPeople } = require("${DIRECTORY}");`, "takes the whole of"],
    ["a re-export by name", `export { listPeople } from "${DIRECTORY}";`, "takes listPeople from"],
    ["a re-export of everything", `export * from "${DIRECTORY}";`, "takes the whole of"],
    ["a re-export as a namespace", `export * as dir from "${DIRECTORY}";`, "takes the whole of"],
    ["a relative path to the directory", `import { listPeople } from "../../../../lib/parents/directory";`, "takes listPeople from"],
    ["a relative path with its extension", `const dir = await import("../../../../lib/parents/directory.ts");`, "takes the whole of"],
    ["any name from the roster queries", `import { previewShape } from "${ROSTER}";`, `reaches ${ROSTER}`],
    ["a type from the roster queries", `import type { RosterPage } from "${ROSTER}";`, `reaches ${ROSTER}`],
    ["the roster queries as a namespace", `import * as roster from "${ROSTER}";`, `reaches ${ROSTER}`],
    ["the roster queries by a relative path", `import { rosterEntry } from "../../../../plugins/quickbooks/books/queries";`, `reaches ${ROSTER}`],
    ["the roster queries by a dynamic import", `const { loadRosterPage } = await import("${ROSTER}");`, `reaches ${ROSTER}`],
    ["the roster queries re-exported", `export { rosterEntry } from "${ROSTER}";`, `reaches ${ROSTER}`],
    ["the roster queries imported for nothing", `import "${ROSTER}";`, `reaches ${ROSTER}`],
  ])("catches %s", (_what, source, problem) => {
    const problems = staffOnlyImportProblems(NEW, `import { requireParentPage } from "@/lib/guards";\n${source}\nexport default async function P() { await requireParentPage(); return null; }`);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(`${NEW}: `);
    expect(problems[0]).toContain(problem);
    expect(problems[0]).toContain("for staff pages only");
  });

  it("catches a module it can't read, and says so", () => {
    const problems = staffOnlyImportProblems(NEW, "const where = `@/lib/${area}/queries`;\nconst queries = await import(where);\nconst other = await import(`@/lib/${area}/directory`);");
    expect(problems).toHaveLength(2);
    for (const problem of problems) expect(problem).toContain("loads a module this scan can't read");
  });

  it("doesn't count an import that is only mentioned in a comment", () => {
    expect(staffOnlyImportProblems(NEW, `// import { listPeople } from "${DIRECTORY}";\n/* const dir = await import("${ROSTER}"); */\nexport default function P() { return null; }`)).toEqual([]);
  });
});
