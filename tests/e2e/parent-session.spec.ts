import { test, expect } from "@playwright/test";
import postgres from "postgres";
import { PARENT_SESSION_FAMILY, parentSessionCookie } from "./parent-session";
import { addressOf, isDynamic, NOT_FOUND_IN_THE_SEED, paramsProblems, parentRoutes } from "./parent-routes";
import { PARAMS } from "./parent-params";
import { E2E_OUTSIDE, openOutsideCalendars, OUTSIDE_HIDDEN } from "./outside-calendars-seed";

const sql = postgres(process.env.DATABASE_URL!);
test.afterAll(async () => { await sql.end(); });

// The seeded session (scripts/seed-e2e.ts) is Zelda's, with the Quetzalcoatl family chosen. Nothing here changes it,
// so both passes of the run, and a run without a new seed, find it as it was.

test("the seeded parent session opens the parent home, not the sign-in page", async ({ context, page, baseURL }) => {
  await context.addCookies([parentSessionCookie()]);
  const res = await page.goto("/");
  expect(res?.status()).toBe(200);
  await expect(page).toHaveURL(`${baseURL}/`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Quetzalcoatl Family");
  await expect(page.getByText("Viewing Quetzalcoatl Family.")).toBeVisible();
  await page.goto("/display");
  await expect(page).toHaveURL(/\/display$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Display");
});

test("a cookie signed with another secret, or for a session that doesn't exist, is sent to sign in", async ({ browser }) => {
  const real = parentSessionCookie();
  const [token] = decodeURIComponent(real.value).split(".");
  const forged = { ...real, value: encodeURIComponent(`${token}.${Buffer.from("not the signature").toString("base64")}`) };
  for (const cookie of [forged, parentSessionCookie("no-such-session-token")]) {
    const context = await browser.newContext();
    await context.addCookies([cookie]);
    const page = await context.newPage();
    await page.goto("/");
    await expect(page).toHaveURL(/\/sign-in$/);
    await context.close();
  }
});

test("the public shop sends a signed-in parent nothing of theirs, even in the not-found page Next.js sends with every page", async ({ context }) => {
  await context.addCookies([parentSessionCookie()]);
  const theirs = ["Your account and display settings", "Zelda", "Quetzalcoatl"];
  const found = async (address: string) => { const body = await (await context.request.get(address)).text(); return theirs.filter((t) => body.includes(t)); };
  // An address of no page keeps the parent's frame, so what is looked for would be found.
  expect(await found("/no-such-page")).toContain("Your account and display settings");
  for (const address of ["/shop", "/shop/00000000-0000-4000-8000-000000000000", "/shop/bag", "/shop/order/no-such-link", "/shop/no/such/page"]) expect(await found(address), address).toEqual([]);
});

// Every parent page, found on disk: a new page is covered without being listed here.
const routes = parentRoutes();

// The params each parent page with a dynamic segment is asked for with: PARAMS, in tests/e2e/parent-params.ts, which
// tests/e2e/parent-a11y.spec.ts reads too (a spec can't import another spec).

// Everything scripts/seed-e2e.ts gives a family that is not the Quetzalcoatl family, Zelda's second family included:
// strings that would give that family away, in the HTML or in the data sent with it. When the seed gives another
// family something new (a customer, an invoice, a form), add its recognizable strings here.
const OTHER_FAMILIES = [
  // The message to the Rivera family alone: its id, title and words (tests/e2e/messages-seed.ts).
  "7c1d2f0e-5e2e-4000-8000-00000000e2f7", "Marimba deposit", "marimba deposit",
  // A scheduled message, for everyone but not posted yet: its id, title and words (issue #278).
  "7c1d2f0e-5e2e-4000-8000-00000000e2f8", "Kazoo",
  // The second family's form signed in the portal: its id and the name typed (tests/e2e/portal-form-seed.ts).
  "e2e00000-0000-4000-8000-000000000012", "Hallsigner",
  // The Rivera family's store order: its id and its total (tests/e2e/store-seed.ts).
  "57a0e000-0000-4000-8000-0000000000c3", "$72.00",
  // The Rivera family's dues payment: its id and what it paid (tests/e2e/dues-seed.ts).
  "d0e50000-0000-4000-8000-0000000000a2", "$43.21",
  // Its fundraising credit: the use's id, what was used and what is left (tests/e2e/fundraising-seed.ts); and the
  // fundraisers' names and the club's totals, which no family reads.
  "f0c40000-0000-4000-8000-0000000000b1", "$17.29", "$82.71", "Marigold flower sale", "Snowcap car wash", "$1,234.56", "$987.65",
  // Its order still to ship: its id, and where it goes.
  "57a0e000-0000-4000-8000-0000000000c4", "Larkspur Parcel",
  // What the club lent the second family's student, and its note for staff (tests/e2e/lent-seed.ts).
  "Zephyr trombone", "Slide sticks", "1e470000-0000-4000-8000-0000000000b1", "YSL-354",
  // The requirement to bring it back, asked of him alone (scripts/seed-e2e.ts).
  "Slide polish and case",
  // The note for staff and the serial number of the tuba Zelda's own family has, which no parent page shows.
  "Second valve is slow", "YBB-201",
  // The second family's student's health details: his id and what his family wrote (tests/e2e/health-seed.ts).
  "4ea17000-0000-4000-8000-0000000000b3", "Wolfsbane", "Waldemar Neighborly",
  "Rivera", "Okafor", "Lee Family", "Lincoln High", "onerror=alert", "Second Family", "Wolfgang", "Secondborn",
  "ana@example.com", "sam@example.com", "555-0101", "E2E-FAMILY-2", "E2E-P2", "E2E-S3",
  // What the second family owes: its invoice numbers, each amount, its total and the address behind its Pay button.
  "SF-2051", "SF-2052", "SF-2009", "Harbor cruise deposit", "$312.47", "$64.19", "$273.58", "$376.66", "scs-v1-e2e-second",
  // QuickBooks' own balance for the second family's student, which staff see under "Worth a look".
  "$362.47",
  // What the season asks of other families alone, and why one of them was let off.
  "Tuba locker key", "Percussion truck crew", "Zephyr mouthpiece", "Cast on his arm",
  // Forms: the one asked of the second family alone, and the second family's own request: its document and its other guardian.
  "Trailer towing", "envelope_e2esecond", "Wilhelmina", "wilhelmina@second.example",
  // The address Zelda asked to change to under her second family.
  "second-moving.example",
  // Ana Rivera's request for another guardian (tests/e2e/guardian-request-seed.ts): its id, the name and the address.
  "9a4d0000-0000-4000-8000-0000000000a1", "Quillon", "e2e-asked.example",
  // A new family's registration (tests/e2e/registration-seed.ts): its id, the names and the addresses.
  "9a4d0000-0000-4000-8000-0000000000b1", "Farrow", "e2e-registered.example",
  // Staff changes to other families waiting to reach QuickBooks (the write queue): a new student's name.
  "Pat Lee",
  // The Rivera family's refused buy-out (E2E_BUYOUT.refused, tests/e2e/buyout-seed.ts): its id; its requirement's title is above.
  "8d2e3f1a-6f3f-4000-8000-00000000b0b5",
  // The club file for the second family's group (tests/e2e/club-files-seed.ts): its id and its name.
  "f11e0000-0000-4000-8000-000000000005", "Zephyr valve oil guide",
  // The club calendar (tests/e2e/calendar-seed.ts): the event for a group only the second family is in, and its group,
  // and the same for the Rivera family;
  // and the note for staff on the Everyone game, which no parent page shows.
  "Tuba sectional", "Zephyr", "Bassoon", "Bus 14 is confirmed"];

test("every parent page with a dynamic segment has params to ask for it with", () => {
  const problems = paramsProblems(routes, PARAMS);
  expect(problems, problems.join(" ")).toEqual([]);
});

test("every customer the seed gives another family is searched for", async () => {
  // The list above is kept by hand; this keeps it honest for the roster. A customer outside the Quetzalcoatl family
  // must hold at least one of the strings, in its name, id, email address or phone number.
  const others = await sql`SELECT qbo_id, display_name, email, phone FROM qbo_customer
    WHERE qbo_id <> ${PARENT_SESSION_FAMILY} AND parent_qbo_id IS DISTINCT FROM ${PARENT_SESSION_FAMILY}`;
  expect(others.length).toBeGreaterThan(5);
  const unsearched = others.filter((c) => !OTHER_FAMILIES.some((s) => [c.qbo_id, c.display_name, c.email, c.phone].some((v) => typeof v === "string" && v.includes(s))))
    .map((c) => `${c.qbo_id} (${c.display_name})`);
  expect(unsearched, `These customers in scripts/seed-e2e.ts belong to another family, and nothing in OTHER_FAMILIES (tests/e2e/parent-session.spec.ts) `
    + `would find them on a parent page: ${unsearched.join(", ")}. Add a recognizable string of each: a name, an email address, an id that isn't a short number.`).toEqual([]);
});

test("every invoice the seed gives another family is searched for", async () => {
  // As above, for money: each invoice stored for a family other than the Quetzalcoatl family must be findable by its
  // number and its amount, and by its pay link when it has one. The figures are kept by the app's own family (stage 2
  // of the app-owned families spec): another family's are those whose family isn't the one the Quetzalcoatl family's
  // customer is linked to, named here by the customer their family's link names.
  type Stored = { number: string; totalCents: number; payLink: string | null };
  const family = sql`SELECT family_id FROM accounting_link WHERE customer_id = ${PARENT_SESSION_FAMILY} AND family_id IS NOT NULL`;
  const rows = await sql`SELECT l.customer_id AS family_customer, m.invoices, m.total_cents FROM family_money m
    LEFT JOIN accounting_link l ON l.family_id = m.family_id WHERE m.family_id NOT IN (${family})`;
  const invoices = rows.flatMap((r) => (r.invoices as Stored[]).map((i) => ({ family: r.family_customer as string, ...i })));
  expect(invoices.length).toBeGreaterThanOrEqual(3);
  const dollars = (cents: number) => `$${(cents / 100).toFixed(2)}`;
  const searched = (value: string) => OTHER_FAMILIES.some((s) => value.includes(s));
  const unsearched = [
    ...invoices.flatMap((i) => [i.number, dollars(i.totalCents), ...(i.payLink ? [i.payLink] : [])].filter((v) => !searched(v)).map((v) => `${v} (an invoice of ${i.family})`)),
    ...rows.map((r) => dollars(Number(r.total_cents))).filter((v) => !searched(v)).map((v) => `${v} (a family's total)`),
  ];
  expect(unsearched, `scripts/seed-e2e.ts gives another family these, and nothing in OTHER_FAMILIES (tests/e2e/parent-session.spec.ts) `
    + `would find them on a parent page: ${unsearched.join(", ")}. Add each.`).toEqual([]);
});

test("every requirement and waiver the seed gives another family alone is searched for", async () => {
  // As above, for the season: a requirement whose chosen list, or groups, name nobody of the Quetzalcoatl family must be findable
  // by its title, and a waiver recorded for anyone outside that family by its reason. The season names the app's own
  // family and students (stage 2 of the app-owned families spec): the family's is the one its customer's link names.
  const family = sql`SELECT family_id FROM accounting_link WHERE customer_id = ${PARENT_SESSION_FAMILY} AND family_id IS NOT NULL`;
  const students = sql`SELECT id FROM student WHERE family_id IN (${family})`;
  const ours = (t: string) => sql`(coalesce(${sql(t)}.family_id IN (${family}), false) OR coalesce(${sql(t)}.student_id IN (${students}), false))`;
  const titles = await sql`SELECT r.title FROM requirement r WHERE (r.covers = 'chosen'
    AND NOT EXISTS (SELECT 1 FROM requirement_cover c WHERE c.requirement_id = r.id AND ${ours("c")}))
    OR (r.covers = 'groups' AND NOT EXISTS (SELECT 1 FROM requirement_cover_group g JOIN club_group_member m ON m.group_id = g.group_id
      WHERE g.requirement_id = r.id AND m.student_id IN (${students})))`;
  const reasons = await sql`SELECT p.waived_reason FROM requirement_progress p WHERE p.waived_reason IS NOT NULL AND NOT ${ours("p")}`;
  expect(titles.length).toBeGreaterThanOrEqual(4);
  expect(reasons.length).toBeGreaterThanOrEqual(1);
  const unsearched = [...titles.map((r) => r.title as string), ...reasons.map((r) => r.waived_reason as string)].filter((v) => !OTHER_FAMILIES.some((s) => v.includes(s)));
  expect(unsearched, `scripts/seed-e2e.ts gives another family these in the season, and nothing in OTHER_FAMILIES (tests/e2e/parent-session.spec.ts) `
    + `would find them on a parent page: ${unsearched.join(", ")}. Add a recognizable part of each.`).toEqual([]);
});

test("every club file the seed gives another family's groups alone is searched for", async () => {
  // As above, for club files: one for groups that hold nobody of the Quetzalcoatl family must be findable by its id and its name.
  const students = sql`SELECT id FROM student WHERE family_id IN (SELECT family_id FROM accounting_link WHERE customer_id = ${PARENT_SESSION_FAMILY} AND family_id IS NOT NULL)`;
  const rows = await sql`SELECT f.id, f.name FROM club_file f WHERE f.audience = 'groups' AND NOT EXISTS (SELECT 1 FROM club_file_group g
    JOIN club_group_member m ON m.group_id = g.group_id WHERE g.file_id = f.id AND m.student_id IN (${students}))`;
  expect(rows.length).toBeGreaterThanOrEqual(1);
  const unsearched = rows.flatMap((r) => [r.id as string, r.name as string]).filter((v) => !OTHER_FAMILIES.some((s) => v.includes(s)));
  expect(unsearched, `scripts/seed-e2e.ts gives another family's groups these club files, and nothing in OTHER_FAMILIES (tests/e2e/parent-session.spec.ts) `
    + `would find them on a parent page: ${unsearched.join(", ")}. Add each.`).toEqual([]);
});

test("every buy-out the seed gives another family is searched for", async () => {
  // As above, for buy-outs: another family's must be findable by its id and by its requirement's title. Buy-outs name
  // the app's own family (stage 2 of the app-owned families spec): another family's is one whose family isn't the one
  // the Quetzalcoatl family's customer is linked to. Every state counts, so both passes of a run (the close spec ends
  // the Rivera family's refused one, and Zelda's own choices are her family's) find the same rows.
  const family = sql`SELECT family_id FROM accounting_link WHERE customer_id = ${PARENT_SESSION_FAMILY} AND family_id IS NOT NULL`;
  const rows = await sql`SELECT b.id, b.state, r.title, l.customer_id AS family_customer FROM buyout b JOIN requirement r ON r.id = b.requirement_id
    LEFT JOIN accounting_link l ON l.family_id = b.family_id WHERE b.family_id NOT IN (${family})`;
  expect(rows.length).toBeGreaterThanOrEqual(1);
  const unsearched = rows.flatMap((r) => [r.id as string, r.title as string].filter((v) => !OTHER_FAMILIES.some((s) => v.includes(s)))
    .map((v) => `${v} (a buy-out of ${r.family_customer}, ${r.state})`));
  expect(unsearched, `scripts/seed-e2e.ts gives another family these buy-outs, and nothing in OTHER_FAMILIES (tests/e2e/parent-session.spec.ts) `
    + `would find them on a parent page: ${unsearched.join(", ")}. Add its id and a recognizable part of its requirement's title.`).toEqual([]);
});

test("every volunteer sign-up the seed gives another family is searched for", async () => {
  // As above, for volunteering: a sign-up of another family must be findable by its student's customer id or the name of
  // whoever fills it. Sign-ups name the app's own family and student (stage 2 of the app-owned families spec): another
  // family's is one whose family isn't the one the Quetzalcoatl family's customer is linked to, read back as the
  // customers their links name.
  const family = sql`SELECT family_id FROM accounting_link WHERE customer_id = ${PARENT_SESSION_FAMILY} AND family_id IS NOT NULL`;
  const rows = await sql`SELECT fl.customer_id AS family_customer, sl.customer_id AS student_customer, s.filler_name FROM volunteer_signup s
    JOIN accounting_link fl ON fl.family_id = s.family_id LEFT JOIN accounting_link sl ON sl.student_id = s.student_id
    WHERE s.family_id NOT IN (${family})`;
  expect(rows.length).toBeGreaterThanOrEqual(1);
  const unsearched = rows.filter((r) => !OTHER_FAMILIES.some((s) => (r.filler_name as string).includes(s) || (typeof r.student_customer === "string" && r.student_customer.includes(s))))
    .map((r) => `${r.filler_name} (a sign-up of ${r.family_customer})`);
  expect(unsearched, `scripts/seed-e2e.ts gives another family these volunteer sign-ups, and nothing in OTHER_FAMILIES (tests/e2e/parent-session.spec.ts) `
    + `would find them on a parent page: ${unsearched.join(", ")}. Add a recognizable part of each.`).toEqual([]);
});

test("every form request the seed gives another family is searched for", async () => {
  // As above, for forms: the form page sends its signers' names to the browser, so each value of another family's
  // request (its document's id, the name it was made for, each signer's name and address) must be findable.
  // A request names the app's own family (stage 2): another family's is any not the session family's record. Every
  // such request is scanned, said by the customer its family's link names, or by the record's own id with no link.
  const family = sql`SELECT family_id FROM accounting_link WHERE customer_id = ${PARENT_SESSION_FAMILY} AND family_id IS NOT NULL`;
  const rows = await sql`SELECT coalesce(fl.customer_id, r.family_id::text) AS family_label, r.document_id, r.subject_name, r.signers FROM signature_request r
    LEFT JOIN accounting_link fl ON fl.family_id = r.family_id WHERE r.family_id NOT IN (${family})`;
  expect(rows.length).toBeGreaterThanOrEqual(1);
  const values = rows.flatMap((r) => [r.document_id, r.subject_name, ...((r.signers as { name: string; email: string }[]) ?? []).flatMap((s) => [s.name, s.email])]
    .filter((v): v is string => typeof v === "string" && v.length > 0).map((v) => ({ v, family: r.family_label as string })));
  const unsearched = values.filter(({ v }) => !OTHER_FAMILIES.some((s) => v.includes(s))).map(({ v, family }) => `${v} (a form request of ${family})`);
  expect(unsearched, `scripts/seed-e2e.ts gives another family these in its forms, and nothing in OTHER_FAMILIES (tests/e2e/parent-session.spec.ts) `
    + `would find them on a parent page: ${unsearched.join(", ")}. Add a recognizable part of each.`).toEqual([]);
});

// What a page may name of Zelda's second family because it is hers: the Family page names a person's other families,
// by name alone, from their own open guardian rows (issue #216). Nothing else of that family is allowed anywhere.
const HER_OTHER_FAMILY: Record<string, readonly string[]> = { "/family": ["Second Family"] };

test("no parent page sends the browser anything of another family, in the HTML or in the data sent with it", async ({ context, page }) => {
  // tests/integration/parent-isolation.test.ts searches each page's HTML. This reads the whole response, which also
  // carries every prop a server component passes to a client component, rendered or not.
  expect(routes).toEqual(expect.arrayContaining(["/", "/display", "/calendar"]));
  await context.addCookies([parentSessionCookie()]);
  const closeOutside = await openOutsideCalendars(sql);
  try {
    // A page's other views by their query string: the Calendar's Month hands the browser fourteen months of items.
    for (const own of ["/calendar?view=month"]) {
      const res = await page.goto(own);
      expect(res?.status(), own).toBe(200);
      const sent = await res!.text();
      expect(sent, own).toContain("Zelda");
      for (const theirs of [...OTHER_FAMILIES, ...OUTSIDE_HIDDEN]) expect(sent, `${own} sent "${theirs}" to a parent of the Quetzalcoatl family`).not.toContain(theirs);
      expect(sent, own).toContain(E2E_OUTSIDE.playTitle);
    }
    for (const route of routes) {
      const params = PARAMS[route];
      if (isDynamic(route) && !params) continue; // the test above fails and says what to add
      const own = addressOf(route, params?.own);
      const res = await page.goto(own);
      const there = !(route in NOT_FOUND_IN_THE_SEED);
      expect(res?.status(), own).toBe(there ? 200 : 404);
      const sent = await res!.text();
      if (there) expect(sent, own).toContain("Zelda"); // the signed-in parent's own page, not the sign-in page
      const hers = HER_OTHER_FAMILY[route] ?? [];
      for (const theirs of OTHER_FAMILIES.filter((s) => !hers.includes(s))) expect(sent, `${own} sent "${theirs}" to a parent of the Quetzalcoatl family`).not.toContain(theirs);

      // Outside calendars: never what staff don't show or leave out, and on Calendar and an event's own page alone.
      for (const hidden of OUTSIDE_HIDDEN) expect(sent, `${own} sent "${hidden}", which families aren't shown`).not.toContain(hidden);
      expect(sent.includes(E2E_OUTSIDE.playTitle), `${own}: an outside event`).toBe(["/calendar", "/calendar/outside/[key]"].includes(route));

      if (!params) continue;
      // Asked for another family's ids: a 404 or a page, but nothing of theirs. The address is echoed in what Next.js
      // sends, so a string that is in the address itself is not searched for.
      const other = addressOf(route, params.other);
      const asked = decodeURIComponent(other);
      const answer = await page.goto(other);
      expect(answer?.status(), `${other} must answer 404 or a page, not fail`).toBeLessThan(500);
      const answered = await answer!.text();
      if (route === "/calendar/outside/[key]") expect(answer?.status(), other).toBe(404);
      for (const theirs of OTHER_FAMILIES.filter((s) => !asked.includes(s))) {
        expect(answered, `${other}, asked for by a parent of the Quetzalcoatl family with another family's ids, sent "${theirs}"`).not.toContain(theirs);
      }
    }
  } finally { await closeOutside(); }
});
