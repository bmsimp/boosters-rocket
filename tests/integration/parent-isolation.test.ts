import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";

// A payment service for tests (tests/helpers/dues.ts), handed to the core from outside: no installed plugin takes dues
// yet, and /season/pay is Not found without one. It is there only while a test turns it on (duesOnTestService()).
const held = vi.hoisted(() => ({ dues: null as null | import("../helpers/dues").TestDues }));
vi.mock("@/plugins/index", async (original) => {
  const real = await original<typeof import("@/plugins/index")>();
  return { ...real, duesProvider: async () => (await import("../helpers/dues")).testDuesProvider(held.dues) };
});

import { asParent, asParentChoosing, asParentEnrolling, asRefusedParent, pageOutcome, type Page, type PageOutcome } from "../helpers/signed-in";
import { readdirSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { auditLog, clubEvent, clubMessage, messageRead, parentAuthAccount, parentAuthenticator, parentAuthSession, parentAuthUser, setting } from "@/lib/db/schema";
import { clubToday } from "@/lib/settings/club";
import { PAYMENTS_SETTING } from "@/lib/settings/payments";
import { theFamily } from "@/lib/messages/family-words";
import { PLUGINS_ON_KEY } from "@/plugins/types";
import { BAND_CAMP, TRIP_DEPOSIT } from "../helpers/season";
import { ENROL_WINDOW_MS } from "@/lib/parents/enrolment-rule";
import OneMoreStep from "@/app/one-more-step/page";
import { confirmEnrolmentAppAction, startEnrolmentAppAction } from "@/app/one-more-step/actions";
import { accountingOff, resetDb } from "../helpers/db";
import { seedParentSettings } from "../helpers/roster-cache";
import { seedPassword } from "../helpers/signin-links";
import { moneyMarkers, seedTwoFamilies, type SeededParent } from "../helpers/parent";
import { familyRecord, studentRecord } from "../helpers/volunteer";
import { relinkFamily, unlinkThroughThePress } from "../helpers/links";
import { staffWith } from "../helpers/roster-writes";
import { duesOnTestService, makeTestDues } from "../helpers/dues";
import { HIDDEN_WORDS, pluginsAre, seedOutsideCalendars, SHOWN } from "../helpers/outside-calendars";
import { DUES_SERVICE_KEY } from "@/lib/dues/rules";

/**
 * The gate every parent page passes through: one family never sees another's data.
 *
 * Every page.tsx (and layout.tsx) under src/app/(parent)/ is found on disk and rendered as family A's parent, then as
 * family B's. The output must hold none of the other family's markers (names, QuickBooks ids, email addresses, phone
 * numbers, the portal's own ids: see tests/helpers/parent.ts) and must show something of the family it was rendered
 * for, so a page that renders an empty state can't pass by showing nothing. Each page is also asked for with no
 * session, with no family chosen and (since the sign-in release's slice SI-10a) by a session still enrolling under
 * Strict, and must send the visitor away itself, with its own address to come back to. And Strict's enrolment page,
 * /one-more-step, shows an enrolling parent nothing of any family, and its actions change nothing of another's.
 *
 * A new page needs nothing here unless:
 *  - it has a dynamic segment: give its params in PARAMS (the test says so when one is missing);
 *  - it shows nothing about the family: say why in NO_FAMILY_DATA;
 *  - it shows data the two families don't have yet (invoices, forms): seed it for both in seedTwoFamilies() and add
 *    its recognizable strings to each family's markers.
 */
const root = path.resolve(__dirname, "../..");
const PARENT_DIR = "src/app/(parent)";

/** "src/app/(parent)/students/[id]/page.tsx" is the route "/students/[id]": route groups in (parentheses) are not part of the address. */
const routeOf = (file: string) => {
  const segments = file.slice(PARENT_DIR.length + 1).split("/").slice(0, -1).filter((s) => !/^\(.*\)$/.test(s));
  return `/${segments.join("/")}`;
};
const found = readdirSync(path.join(root, PARENT_DIR), { recursive: true }).map((f) => `${PARENT_DIR}/${String(f).replaceAll("\\", "/")}`);
const pages = found.filter((f) => /\/page\.(tsx|ts|jsx|js)$/.test(f)).map((file) => ({ file, route: routeOf(file) })).sort((a, b) => a.route.localeCompare(b.route));
const layouts = found.filter((f) => /\/layout\.(tsx|ts|jsx|js)$/.test(f)).map((file) => ({ file, route: routeOf(file) }));
const isDynamic = (route: string) => route.includes("[");

/**
 * For a page with a dynamic segment: the params that ask for something belonging to this family. The test renders the
 * page with the viewer's own params (it must show the family's data) and with the other family's (it must not).
 *   "/students/[id]": (family) => ({ id: family.spec.students[0]!.qboId }),
 */
const PARAMS: Record<string, (family: SeededParent) => Record<string, string | string[]>> = {
  // The item each family ordered: the catalog is the club's, the same for both, so its page shows neither family's order.
  "/store/[itemId]": (family) => ({ itemId: family.store!.itemId }),
  // The family's own paid order: asked for by the other family, it is Not found.
  "/store/orders/[orderId]": (family) => ({ orderId: family.store!.orderId }),
  // The family's own dues payment: asked for by the other family, it is Not found.
  "/season/pay/[paymentId]": (family) => ({ paymentId: family.dues!.paymentId }),
  // The shift both families are signed up for: the page shows its count and the viewer's own sign-up, never the other's.
  "/volunteer/shifts/[id]": (family) => ({ id: family.volunteer!.shiftId }),
  // The check-in code of the shift both families are on: the page shows the family's own people on it, never the other's.
  "/volunteer/check-in/[code]": (family) => ({ code: family.volunteer!.code }),
  // The family's own request for a form that is signed and finished: its page shows what is stored, and asks Documenso nothing.
  "/forms/[id]": (family) => ({ id: family.forms!.ids.complete }),
  "/forms/[id]/record": (family) => ({ id: family.forms!.portal.id }),
  // The link mailed to the address the parent asked to change to: their own pending request. Opening it changes nothing.
  "/family/email/[token]": (family) => ({ token: family.emailChange!.token }),
  // The family's own volunteer requirement with a buy-out: its page shows the buy-out's state and amount, never the other's.
  "/volunteer/pay-instead/[requirementId]/[choice]": (family) => ({ requirementId: family.buyout!.requirementId, choice: family.buyout!.key }),
  // The message for a group only this family's student is in (issue #400): the other family's is Not found.
  "/messages/[id]": (family) => ({ id: family.groupMessage!.messageId }),
  // Its poster, who posted nothing else: Not found for the other family.
  "/messages/from/[staffId]": (family) => ({ staffId: family.groupMessage!.staffId }),
  // The club event for a group only this family's student is in: the other family's is Not found.
  "/calendar/[id]": (family) => ({ id: family.calendar!.groupEventId }),
  // An event of a calendar outside the portal, the same for every family.
  "/calendar/outside/[key]": () => ({ key: SHOWN.key }),
  // The family's own student's health details: another family's student is Not found.
  "/family/health/[studentId]": (family) => ({ studentId: family.health!.studentId }),
};

/** Pages that show nothing about the family, and why. Everything else must show at least one of its own family's markers. */
const NO_FAMILY_DATA: Record<string, string> = {
  "/display": "Display settings kept on the device, and the sign-out button.",
  "/more": "Where each area is, with counts alone and no name. That another family's never count: tests/integration/parent-more.test.ts.",
  "/calendar/outside/[key]": "An event of a calendar outside the portal, the same for every family.",
};

/** Pages that are there only while families pay their dues online: rendered with no books on and the test's payment service. */
const WITH_DUES_ONLINE = new Set(["/season/pay"]);
const duesOnline = async () => { held.dues = makeTestDues(); await duesOnTestService(); };
const duesBack = async () => {
  held.dues = null;
  await db.delete(setting).where(eq(setting.key, DUES_SERVICE_KEY));
  await db.update(setting).set({ value: ["quickbooks"] }).where(eq(setting.key, PLUGINS_ON_KEY));
};

/** Pages that are there only while outside calendars are on. The calendars are seeded; the plugin is off but for these. */
const WITH_OUTSIDE_CALENDARS = new Set(["/calendar/outside/[key]"]);

/** What a page must show its own family, beyond "something": the exact words. */
const MUST_SHOW: Record<string, (family: SeededParent) => string[]> = {
  // The greeting, the roster, and what the family owes now (what it has paid is on the Payments page).
  // And the season ruler with the step the family is on, and what that step asks of it.
  // And the club's messages: A has read neither the club's, its own group's nor the one to it alone (a card, with the newest's title), B both (the quiet line alone).
  // And Coming up (the calendar's slice C2): the family's next dates, the club's Everyone event among them, and the way to Calendar.
  "/": (family) => [`${family.spec.family.name}</h1>`, ...rosterOf(family), ...moneyMarkers(family.spec, "open"), ...family.season!.home, ...family.messages!.home,
    "Coming up", family.calendar!.page[0]!, 'href="/calendar"', family.groupFile!.name, 'href="/files"'],
  // The message for everyone, the one for the family's own group and the one to it alone.
  "/messages": (family) => [family.messages!.title, family.groupMessage!.title, family.familyMessage!.title],
  // "For" its group, its words and its file.
  "/messages/[id]": (family) => family.groupMessage!.page,
  "/messages/from/[staffId]": (family) => [family.groupMessage!.poster, family.groupMessage!.title],
  // The file for everyone and the one for the family's own group, which it names, each with the way to open it.
  "/files": (family) => [family.clubFile!.name, `href="/files/${family.clubFile!.id}"`, family.groupFile!.name, `href="/files/${family.groupFile!.id}"`, `For ${family.groupFile!.group}`],
  // The Everyone event and the family's own group's event, each a link to its page, and the family's name.
  "/calendar": (family) => [family.spec.family.name, ...family.calendar!.page, `href="/calendar/${family.calendar!.groupEventId}"`],
  // The family's own group's event: its title and its group, by name.
  "/calendar/[id]": (family) => [...family.calendar!.markers],
  // And the parent's own requests for another guardian: the waiting one and how the declined one was answered.
  // And what its first student was lent, the item and its number.
  // While the club keeps health details, each student has the way to theirs, and nothing of what they hold.
  "/family": (family) => [...rosterOf(family), ...family.requests!.page, `href="/family/health/${family.health!.studentId}"`, "Lent by the club", `${family.lent!.markers[0]!} 114`],
  "/family/health/[studentId]": (family) => family.health!.page,
  "/calendar/outside/[key]": () => [`${SHOWN.title}</h1>`, `From ${SHOWN.calendar}`],
  // The family's name, every invoice's number and amount, the total, and the address behind the Pay button.
  "/payments": (family) => [family.spec.family.name, ...moneyMarkers(family.spec)],
  // Every step of the current season, the family's own requirements among them, and its students by name.
  "/season": (family) => [family.spec.family.name, ...family.spec.students.map((s) => s.name), ...family.season!.page],
  // What is left on the family's own fee, by name; and what its own payment was for, with what is left after it.
  "/season/pay": (family) => family.dues!.payPage,
  "/season/pay/[paymentId]": (family) => family.dues!.paymentPage,
  // The question asked of the family's own student alone, with its answer.
  "/season/questions": (family) => family.season!.questions,
  // The event both families signed up for, the one count every family sees, and the family's own sign-up.
  "/volunteer": (family) => [family.spec.family.name, ...family.volunteer!.page, ...family.buyout!.page],
  // The family's own buy-out: the requirement and where it stands, A's invoiced and B's paid.
  "/volunteer/pay-instead/[requirementId]/[choice]": (family) => family.buyout!.page,
  // The shift, the one count every family sees, and who from the family is on it (found by the app's own records).
  "/volunteer/shifts/[id]": (family) => ["2 of 4 places filled", "Rinse crew", ...family.volunteer!.shift],
  // The shift, the family's name, and its own person on it, checked in or not.
  "/volunteer/check-in/[code]": (family) => ["Rinse crew", family.spec.family.name, ...family.volunteer!.checkIn],
  // Every form the season asks of the family and of each student, each with its state in words.
  // And the way to each of its own requests that can be opened, in every state a document has reached, and the download
  // of its signed one: found by the family's own app records, so a page that found none fails here.
  "/forms": (family) => [family.spec.family.name, ...family.spec.students.map((s) => s.name), ...family.forms!.page,
    ...(["waiting", "signed", "complete", "declined", "waitingOther"] as const).map((s) => `href="/forms/${family.forms!.ids[s]}"`), `href="/forms/${family.forms!.ids.complete}/signed"`],
  // One form: its title, the student it is for, and that it is signed.
  // The question a link puts, with the address it would change to, and the address the parent signs in with now.
  "/family/email/[token]": (family) => [`Use ${family.emailChange!.newEmail} to sign in from now on?`, family.spec.parent.email],
  // The address the parent signs in with now, and, since the sign-in release's slice SI-5a, what comes before the new
  // address: the seeded parents have no password yet, so the offer of a link to choose one.
  // The family's own order, what shipping it cost and where it goes.
  "/store/orders/[orderId]": (family) => ["Shipping to", "$5.00", ...family.store!.markers.filter((m) => m.includes("Shipping Way") || m.startsWith("Parcel for"))],
  "/family/email": (family) => [family.spec.parent.email, "Email me a link to choose a password"],
  "/forms/[id]/record": (family) => ["Band room rules", "We will leave the band room as we found it.", family.spec.parent.name, family.forms!.portal.typedName, "Print the signed form"],
  "/forms/[id]": (family) => ["Uniform agreement", family.spec.students[1]!.name, "nothing more to do for this form", `${family.spec.parent.name} (you)`],
};
/** The family as the roster cache has it: its name, its students, and the parent's own name, address and number. */
function rosterOf(family: SeededParent): string[] {
  const { spec } = family;
  return [spec.family.name, ...spec.students.map((s) => s.name), spec.parent.name, spec.parent.email, spec.parent.phone];
}

const load = async (file: string): Promise<Page> => ((await import(path.join(root, file))) as { default: Page }).default;
const missingParams = (route: string) => `The parent page ${route} has a dynamic segment and no params to render it with. `
  + `Add it to PARAMS in tests/integration/parent-isolation.test.ts, for example "/students/[id]": (family) => ({ id: family.spec.students[0]!.qboId }).`;
const paramsFor = (route: string, family: SeededParent) => {
  if (!isDynamic(route)) return undefined;
  const params = PARAMS[route];
  if (!params) expect.fail(missingParams(route));
  return params(family);
};
/** The page's address as a browser asks for it: "/students/[id]" with { id: "12" } is "/students/12". */
const addressOf = (route: string, params: Record<string, string | string[]> = {}) =>
  route.replace(/\[(?:\.\.\.)?([^\]]+)\]/g, (_all, name: string) => [params[name] ?? ""].flat().join("/"));
/**
 * Where a page's guard sends a visitor: the sign-in page (or the chooser), carrying this page's own address so the
 * parent is brought back to it afterward (requireParentPage(returnTo) in src/lib/guards.ts). Never another page's.
 * The home page carries none: everyone lands there anyway.
 */
const awayTo = (to: "/sign-in" | "/choose-family" | "/one-more-step", address: string) => (address === "/" ? to : `${to}?next=${encodeURIComponent(address)}`);
const markersIn = (html: string, markers: string[]) => { const text = html.toLowerCase(); return markers.filter((m) => text.includes(m.toLowerCase())); };
const describeOutcome = (o: PageOutcome) => ("html" in o ? "rendered" : "redirect" in o ? `redirected to ${o.redirect}` : "answered 404");

describe("one family never sees another's data on a parent page", () => {
  let a: SeededParent, b: SeededParent;
  beforeAll(async () => { await resetDb(); ({ a, b } = await seedTwoFamilies()); await seedOutsideCalendars(); });

  it("finds the parent pages on disk", () => {
    expect(pages.map((p) => p.route)).toEqual(expect.arrayContaining(["/", "/display"]));
    expect(layouts.map((l) => l.file)).toContain(`${PARENT_DIR}/layout.tsx`);
  });

  it("has params for every page with a dynamic segment, and no entry for a page that is gone", () => {
    const missing = pages.filter((p) => isDynamic(p.route) && !PARAMS[p.route]).map((p) => p.route);
    expect(missing, missing.map(missingParams).join(" ")).toEqual([]);
    const routes = pages.map((p) => p.route);
    for (const [name, map] of [["PARAMS", PARAMS], ["NO_FAMILY_DATA", NO_FAMILY_DATA], ["MUST_SHOW", MUST_SHOW]] as const) {
      const gone = Object.keys(map).filter((route) => !routes.includes(route));
      expect(gone, `${name} names pages that no longer exist: ${gone.join(", ")}. Remove them.`).toEqual([]);
    }
  });

  describe.each(pages)("$route ($file)", ({ file, route }) => {
    if (WITH_DUES_ONLINE.has(route)) { beforeAll(duesOnline); afterAll(duesBack); }
    if (WITH_OUTSIDE_CALENDARS.has(route)) { beforeAll(() => pluginsAre("quickbooks", "outside-calendars")); afterAll(() => pluginsAre("quickbooks")); }
    it.each([["family A's parent sees nothing of family B", "a"], ["family B's parent sees nothing of family A", "b"]] as const)("%s, and sees their own family", async (_name, who) => {
      const [viewer, other] = who === "a" ? [a, b] : [b, a];
      const page = await load(file);
      asParent(viewer.identity);
      const outcome = await pageOutcome(page, { params: paramsFor(route, viewer) });
      if (!("html" in outcome)) {
        expect.fail(`${file} ${describeOutcome(outcome)} for a signed-in parent asking for their own family${isDynamic(route) ? " (check its params in PARAMS)" : ""}; it must render.`);
      }
      const leaked = markersIn(outcome.html, other.markers);
      expect(leaked, `${file}, rendered for ${viewer.spec.family.name}, contains data of ${other.spec.family.name}: ${leaked.join(", ")}. `
        + `Every query on a parent page takes the family from ctx.familyId (the session), never from the URL or a form.`).toEqual([]);

      const own = markersIn(outcome.html, viewer.markers);
      if (route in NO_FAMILY_DATA) {
        expect(own, `${file} is listed in NO_FAMILY_DATA but shows ${own.join(", ")}. Remove it from NO_FAMILY_DATA so the test checks what it shows.`).toEqual([]);
      } else if (own.length === 0) {
        expect.fail(`${file}, rendered for ${viewer.spec.family.name}, shows nothing that belongs to that family, so this test can't tell whether it would show another family's. `
          + `If the page shows data the fixture doesn't have yet, seed it for both families in seedTwoFamilies() (tests/helpers/parent.ts) and add its strings to the markers. `
          + `If the page shows nothing about the family, add it to NO_FAMILY_DATA with the reason.`);
      }
      for (const words of MUST_SHOW[route]?.(viewer) ?? []) expect(outcome.html, `${file} for ${viewer.spec.family.name}`).toContain(words);
      // What staff wrote for staff (a waiver's reason) reaches no parent page, the family's own included.
      for (const words of viewer.season!.staffOnly) expect(outcome.html, `${file} shows ${viewer.spec.family.name} a note that is for staff only`).not.toContain(words);
      // A message that hasn't posted (issue #278) reaches no parent page, its own family's included.
      expect(markersIn(outcome.html, viewer.scheduled!.markers), `${file} shows ${viewer.spec.family.name} a scheduled message`).toEqual([]);
      // What a family wrote about a student's health is on that student's own page, and on no other.
      const here = route === "/family/health/[studentId]" ? viewer.health!.page : [];
      expect(markersIn(outcome.html, viewer.health!.words.filter((w) => !here.includes(w))), `${file} shows a student's health details`).toEqual([]);
    });

    it.runIf(isDynamic(route))("shows nothing when asked for the other family's ids in the address", async () => {
      const page = await load(file);
      for (const [viewer, other] of [[a, b], [b, a]] as const) {
        asParent(viewer.identity);
        const outcome = await pageOutcome(page, { params: paramsFor(route, other) });
        if (!("html" in outcome)) continue; // a 404 or a redirect: nothing shown
        const leaked = markersIn(outcome.html, other.markers);
        expect(leaked, `${file}, asked by ${viewer.spec.family.name} for ${other.spec.family.name}'s ids in the address, shows: ${leaked.join(", ")}. `
          + `An id from the URL is untrusted: look it up within ctx.familyId and answer notFound() when it isn't there.`).toEqual([]);
      }
    });

    it("sends a visitor with no session to /sign-in, one with no family chosen to /choose-family, and one enrolling to /one-more-step", async () => {
      const page = await load(file);
      const props = { params: paramsFor(route, a) };
      // Every test starts signed out (tests/helpers/signed-in.ts).
      const address = addressOf(route, props.params);
      const anonymous = await pageOutcome(page, props);
      expect(anonymous, `${file} ${describeOutcome(anonymous)} for a visitor with no session; it must call requireParentPage() itself, before anything else, with its own address (${address}).`).toEqual({ redirect: awayTo("/sign-in", address) });
      asParentChoosing(a.identity);
      const choosing = await pageOutcome(page, props);
      expect(choosing, `${file} ${describeOutcome(choosing)} for a parent who has not chosen a family; it must call requireParentPage() itself, before anything else, with its own address (${address}).`).toEqual({ redirect: awayTo("/choose-family", address) });
      // Strict's enrolment (slice SI-10a): a session a password alone made reaches no family page, its own family's included.
      asParentEnrolling(a.identity);
      const enrolling = await pageOutcome(page, props);
      expect(enrolling, `${file} ${describeOutcome(enrolling)} for a session still enrolling under Strict; it must call requireParentPage() itself, before anything else, with its own address (${address}).`).toEqual({ redirect: awayTo("/one-more-step", address) });
      asRefusedParent();
      const refused = await pageOutcome(page, props);
      expect(refused, `${file} ${describeOutcome(refused)} for a session the portal refuses; it must call requireParentPage() itself, before anything else.`).toEqual({ redirect: "/refused" });
    });
  });

  // Payments by hand (stage 5's slice P5b): with no accounting system on and payments tracked by hand, every parent
  // page, for A and for B, still shows nothing of the other family, and no mark's staff note, the family's own included;
  // the season reads each family's own mark as "Paid". Then, with "Don't track payments", the payment is gone from the
  // season page, title and all. QuickBooks is put back on after it.
  it("shows no mark's staff note and nothing of the other family with payments by hand, and hides payments not tracked", async () => {
    await accountingOff();
    try {
      for (const [viewer, other] of [[a, b], [b, a]] as const) {
        asParent(viewer.identity);
        for (const { file, route } of pages) {
          const outcome = await pageOutcome(await load(file), { params: paramsFor(route, viewer) });
          if (!("html" in outcome)) continue;
          expect(markersIn(outcome.html, other.markers), `${file} with payments by hand, for ${viewer.spec.family.name}`).toEqual([]);
          for (const words of [...a.season!.staffOnly, ...b.season!.staffOnly]) expect(outcome.html, `${file} with payments by hand shows a staff note`).not.toContain(words);
        }
        const season = await pageOutcome(await load(`${PARENT_DIR}/season/page.tsx`), {});
        if (!("html" in season)) expect.fail("/season must render with payments by hand");
        expect(season.html).toContain(BAND_CAMP);
        expect(season.html).toContain("Paid");
        // Its own fundraising credit: its balance, and what came off its own payment (docs/agents/fundraising.md).
        for (const words of viewer.credit!.page) expect(season.html).toContain(words);
        // What it was asked for a piece its student lost: a payment like any other, which never says "lost".
        for (const words of [viewer.lost!.title, viewer.lost!.owed]) expect(season.html).toContain(words);
        expect(season.html).not.toMatch(/\blost\b/i);
      }
      await db.insert(setting).values({ key: PAYMENTS_SETTING, value: { byHand: false } }).onConflictDoUpdate({ target: setting.key, set: { value: { byHand: false } } });
      for (const [viewer, other] of [[a, b], [b, a]] as const) {
        asParent(viewer.identity);
        for (const { file, route } of pages) {
          const outcome = await pageOutcome(await load(file), { params: paramsFor(route, viewer) });
          if (!("html" in outcome)) continue;
          expect(markersIn(outcome.html, other.markers), `${file} with payments not tracked, for ${viewer.spec.family.name}`).toEqual([]);
          for (const words of [...a.season!.staffOnly, ...b.season!.staffOnly, BAND_CAMP, TRIP_DEPOSIT]) expect(outcome.html, `${file} with payments not tracked`).not.toContain(words);
        }
      }
    } finally {
      await db.delete(setting).where(eq(setting.key, PAYMENTS_SETTING));
      await db.update(setting).set({ value: ["quickbooks"] }).where(eq(setting.key, PLUGINS_ON_KEY));
    }
  });

  // Dues paid online (docs/superpowers/specs/2026-12-21-online-dues-payment-design.md): with a payment service taking
  // them, every parent page still shows nothing of the other family, and Home and Season have the one way to pay.
  it("shows nothing of the other family while dues are paid online, with one button to pay on Home and on Season", async () => {
    await duesOnline();
    try {
      for (const [viewer, other] of [[a, b], [b, a]] as const) {
        asParent(viewer.identity);
        for (const { file, route } of pages) {
          const outcome = await pageOutcome(await load(file), { params: paramsFor(route, viewer) });
          if (!("html" in outcome)) continue;
          expect(markersIn(outcome.html, other.markers), `${file} with dues paid online, for ${viewer.spec.family.name}`).toEqual([]);
          expect(outcome.html.split('href="/season/pay"').length - 1, `${file}: ways to pay`).toBe(["/", "/season"].includes(route) ? 1 : 0);
        }
      }
    } finally {
      await duesBack();
    }
  });

  // Outside calendars (docs/superpowers/specs/2026-12-21-outside-calendars-design.md, slice 3): on and off, every parent page
  // still shows nothing of the other family. A shown calendar's event is on Calendar and its own page alone, and what
  // staff don't show, or leave out, is on none.
  it("shows nothing of the other family with outside calendars on, and their events on Calendar and their own page alone", { timeout: 60_000 }, async () => {
    try {
      for (const on of [true, false]) {
        await pluginsAre("quickbooks", ...(on ? ["outside-calendars"] : []));
        for (const [viewer, other] of [[a, b], [b, a]] as const) {
          asParent(viewer.identity);
          for (const { file, route } of pages) {
            const outcome = await pageOutcome(await load(file), { params: paramsFor(route, viewer) });
            if (WITH_OUTSIDE_CALENDARS.has(route) && !on) expect(outcome, file).toEqual({ notFound: true });
            if (!("html" in outcome)) continue;
            const where = `${file} with outside calendars ${on ? "on" : "off"}, for ${viewer.spec.family.name}`;
            expect(markersIn(outcome.html, other.markers), where).toEqual([]);
            expect(markersIn(outcome.html, HIDDEN_WORDS), where).toEqual([]);
            expect(outcome.html.includes(SHOWN.title), where).toBe(on && ["/calendar", "/calendar/outside/[key]"].includes(route));
          }
        }
      }
    } finally {
      await pluginsAre("quickbooks");
    }
  });

  // A message to one family (issue #277): its page, its poster's profile and its file, for the family it is for and for
  // the other, by the real ids. The pages above show the group's; this is the third branch of seenByParent().
  it("opens a message to one family for that family alone: its page, its poster's profile and its file, with no read row for the other", async () => {
    const page = await load(`${PARENT_DIR}/messages/[id]/page.tsx`), profile = await load(`${PARENT_DIR}/messages/from/[staffId]/page.tsx`);
    const { GET } = await import("@/app/(parent)/messages/files/[id]/route");
    const file = (id: string) => GET(new Request(`http://localhost/messages/files/${id}`), { params: Promise.resolve({ id }) });
    const readers = async (messageId: string) => (await db.select({ parentId: messageRead.parentId }).from(messageRead).where(eq(messageRead.messageId, messageId))).map((r) => r.parentId);
    for (const [viewer, other] of [[a, b], [b, a]] as const) {
      const theirs = other.familyMessage!, before = await readers(theirs.messageId);
      asParent(viewer.identity);
      expect(await pageOutcome(page, { params: { id: theirs.messageId } }), `${other.spec.family.name}'s message, for ${viewer.spec.family.name}`).toEqual({ notFound: true });
      expect(await pageOutcome(profile, { params: { staffId: theirs.staffId } }), "its poster's profile").toEqual({ notFound: true });
      const refused = await file(theirs.fileId);
      expect([refused.status, (await refused.text()).includes("%PDF")]).toEqual([404, false]);
      expect(await readers(theirs.messageId)).toEqual(before);

      const mine = viewer.familyMessage!, outcome = await pageOutcome(page, { params: { id: mine.messageId } });
      if (!("html" in outcome)) expect.fail(`/messages/[id] ${describeOutcome(outcome)} for ${viewer.spec.family.name}'s own message; it must render.`);
      for (const words of [`For ${theFamily(viewer.spec.family.name)} · `, ...mine.page]) expect(outcome.html).toContain(words);
      expect(markersIn(outcome.html, other.markers)).toEqual([]);
      const from = await pageOutcome(profile, { params: { staffId: mine.staffId } });
      expect("html" in from && from.html).toContain(mine.title);
      expect((await file(mine.fileId)).status).toBe(200);
      expect(await readers(mine.messageId)).toEqual([viewer.identity.parentId]);
    }
  });

  // Find a message and the pinned one (issues #279 and #280): looking for the other family's own words finds nothing and
  // reads as any words nobody wrote, and a message pinned for the other family's group is on their list alone.
  it("finds and pins nothing of the other family's messages for a parent looking for them", async () => {
    const page = await load(`${PARENT_DIR}/messages/page.tsx`);
    const list = async (q?: string) => {
      const outcome = await pageOutcome(page, { searchParams: q === undefined ? {} : { q } });
      if (!("html" in outcome)) expect.fail(`/messages ${describeOutcome(outcome)}`);
      return outcome.html;
    };
    for (const [viewer, other] of [[a, b], [b, a]] as const) {
      asParent(viewer.identity);
      const nothing = await list("qqqqqq");
      for (const theirs of [other.groupMessage!, other.familyMessage!]) {
        const word = theirs.title.split(" ")[0]!;
        const looked = await list(word);
        expect(looked.replaceAll(word, "qqqqqq"), `${other.spec.family.name}'s "${word}", for ${viewer.spec.family.name}`).toBe(nothing);
      }
      for (const mine of [viewer.groupMessage!, viewer.familyMessage!]) {
        const looked = await list(mine.title.split(" ")[0]!);
        expect(looked).toContain(mine.title);
        expect(markersIn(looked, other.markers)).toEqual([]);
      }
      const mine = viewer.groupMessage!;
      await db.update(clubMessage).set({ pinnedAt: new Date(), pinnedBy: mine.staffId }).where(eq(clubMessage.id, mine.messageId));
      try {
        const pinned = await list();
        expect(pinned).toContain("Pinned</span>");
        expect(markersIn(pinned, other.markers)).toEqual([]);
        asParent(other.identity);
        const elsewhere = await list();
        expect(elsewhere).not.toContain("Pinned</span>");
        expect(markersIn(elsewhere, viewer.markers)).toEqual([]);
      } finally { await db.update(clubMessage).set({ pinnedAt: null, pinnedBy: null }); }
    }
  });

  // A scheduled message (issue #278) is no message yet: its id, its writer's and its file's open nothing for any parent.
  it("opens nothing of a scheduled message, for its own family or the other: no page, no writer's profile, no file", async () => {
    const page = await load(`${PARENT_DIR}/messages/[id]/page.tsx`), profile = await load(`${PARENT_DIR}/messages/from/[staffId]/page.tsx`);
    const { GET } = await import("@/app/(parent)/messages/files/[id]/route");
    for (const viewer of [a, b]) {
      asParent(viewer.identity);
      for (const s of [a.scheduled!, b.scheduled!]) {
        for (const id of s.ids) expect(await pageOutcome(page, { params: { id } })).toEqual({ notFound: true });
        for (const staffId of s.staffIds) expect(await pageOutcome(profile, { params: { staffId } })).toEqual({ notFound: true });
        for (const id of s.fileIds) {
          const refused = await GET(new Request(`http://localhost/messages/files/${id}`), { params: Promise.resolve({ id }) });
          expect([refused.status, (await refused.text()).includes("%PDF")]).toEqual([404, false]);
        }
      }
    }
  });

  // An event for both families' groups (issue #471): each is told of its own group alone, never that the other exists.
  it("names only the family's own group on the page of an event for both families' groups", async () => {
    const page = await load(`${PARENT_DIR}/calendar/[id]/page.tsx`);
    for (const [viewer, other, group] of [[a, b, "Quillfeather ensemble"], [b, a, "Wrenhallow ensemble"]] as const) {
      asParent(viewer.identity);
      const outcome = await pageOutcome(page, { params: { id: viewer.calendar!.sharedEventId } });
      if (!("html" in outcome)) expect.fail(`the event for both groups ${describeOutcome(outcome)} for ${viewer.spec.family.name}; it must render.`);
      expect(outcome.html).toContain(group);
      expect(markersIn(outcome.html, other.markers), `the event for both groups, for ${viewer.spec.family.name}`).toEqual([]);
    }
  });

  // The Calendar's Month (slice C2): the same page with ?view=month, drawn by FullCalendar's dayGrid on the server. For
  // each family it shows the Everyone event and its own group's event, each a link to its page, and nothing of the
  // other family's group, its event or any note for staff. Whatever else the address says, it names no family.
  it("shows each family its own Month on /calendar?view=month, and nothing of the other family's", async () => {
    const page = await load(`${PARENT_DIR}/calendar/page.tsx`);
    // The Month opens on this month, whose grid may end before the seeded days: the four seeded events are moved to
    // days every month's grid holds (the 10th, 12th, 14th and 16th), and put back after.
    const month = (await clubToday()).slice(0, 8);
    const ids = await db.select({ id: clubEvent.id, startsOn: clubEvent.startsOn, endsOn: clubEvent.endsOn, title: clubEvent.title }).from(clubEvent);
    const seeded = [a.calendar!.page[0]!, a.calendar!.markers[0]!, b.calendar!.markers[0]!, a.calendar!.page[2]!].map((title) => ids.find((e) => e.title === title)!);
    for (const [n, e] of seeded.entries()) await db.update(clubEvent).set({ startsOn: `${month}${10 + 2 * n}`, endsOn: `${month}${10 + 2 * n}` }).where(eq(clubEvent.id, e.id));
    try {
      for (const [viewer, other] of [[a, b], [b, a]] as const) {
        asParent(viewer.identity);
        for (const searchParams of [{ view: "month" }, { view: "month", family: String(other.identity.familyId), id: other.calendar!.groupEventId }]) {
          const outcome = await pageOutcome(page, { searchParams });
          if (!("html" in outcome)) expect.fail(`/calendar?view=month ${describeOutcome(outcome)} for ${viewer.spec.family.name}; it must render.`);
          expect(markersIn(outcome.html, other.markers), `/calendar?view=month for ${viewer.spec.family.name}`).toEqual([]);
          expect(outcome.html).toMatch(/<a(?=[^>]*aria-current="page")(?=[^>]*href="\/calendar\?view=month")[^>]*>Month<\/a>/);
          for (const words of [...viewer.calendar!.page, `href="/calendar/${viewer.calendar!.groupEventId}"`]) expect(outcome.html).toContain(words);
          for (const words of [...viewer.season!.staffOnly, ...a.calendar!.staffOnly, ...b.calendar!.staffOnly]) expect(outcome.html).not.toContain(words);
        }
      }
    } finally {
      for (const e of seeded) await db.update(clubEvent).set({ startsOn: e.startsOn, endsOn: e.endsOn }).where(eq(clubEvent.id, e.id));
    }
  });

  // A form's page for each of the family's own requests, in every state, found by the family's own app records: it
  // renders, shows its form, and nothing of the other family; asked for the other family's request in any state, or its
  // app family or student ids, it shows nothing of theirs.
  it("shows each of the family's own forms in every state, and nothing of the other family's in any", async () => {
    const page = await load(`${PARENT_DIR}/forms/[id]/page.tsx`);
    for (const [viewer, other] of [[a, b], [b, a]] as const) {
      asParent(viewer.identity);
      for (const [state, id] of Object.entries(viewer.forms!.ids)) {
        const outcome = await pageOutcome(page, { params: { id } });
        if (!("html" in outcome)) expect.fail(`/forms/${state} ${describeOutcome(outcome)} for ${viewer.spec.family.name}'s own request; it must render.`);
        expect(markersIn(outcome.html, other.markers), `/forms/[id] (${state}) for ${viewer.spec.family.name}`).toEqual([]);
        expect(markersIn(outcome.html, [id]).length + markersIn(outcome.html, viewer.markers).length, `/forms/[id] (${state}) shows nothing of its own family`).toBeGreaterThan(0);
        for (const words of viewer.season!.staffOnly) expect(outcome.html).not.toContain(words);
      }
      const theirRecords = [String(await familyRecord(other.spec.family.qboId)), ...(await Promise.all(other.spec.students.map(async (s) => String(await studentRecord(s.qboId)))))];
      for (const id of [...Object.values(other.forms!.ids), ...theirRecords]) {
        const outcome = await pageOutcome(page, { params: { id } });
        if ("html" in outcome) expect(markersIn(outcome.html, other.markers), `/forms/${id} for ${viewer.spec.family.name}`).toEqual([]);
      }
    }
  });

  // Strict's enrolment (slice SI-10a): family A's parent, enrolling, sees on /one-more-step nothing of any family, A's
  // own included (no name, no student, no marker of A's or B's), and the page's actions, which take no id, change
  // nothing of B's whatever they are sent. Strict is stored for the test alone, and Standard put back after it.
  it("shows an enrolling parent nothing of any family on /one-more-step, and its actions touch nothing of another family's", async () => {
    await seedParentSettings({ level: "strict" });
    // A password for A for this test alone (the set-up asks for one): the seeded parents have none, which /family/email shows.
    const [user] = await db.select({ id: parentAuthUser.id }).from(parentAuthUser).where(eq(parentAuthUser.parentId, a.identity.parentId));
    await seedPassword(user!.id, "the enrolling parent's long password");
    try {
      await db.update(parentAuthSession).set({ enrolUntil: new Date(Date.now() + ENROL_WINDOW_MS) }).where(eq(parentAuthSession.id, a.identity.sessionId));
      asParentEnrolling(a.identity);
      const outcome = await pageOutcome(OneMoreStep, { searchParams: { next: "/payments" } });
      if (!("html" in outcome)) expect.fail(`/one-more-step ${describeOutcome(outcome)} for an enrolling parent; it must render.`);
      expect(markersIn(outcome.html, [...a.markers, ...b.markers]), "/one-more-step shows an enrolling parent family data").toEqual([]);
      for (const words of [...a.season!.staffOnly, ...b.season!.staffOnly]) expect(outcome.html).not.toContain(words);
      // Its actions, as A, with B's ids in every field: they take none, so B's sign-in is untouched.
      const before = { app: await db.select().from(parentAuthenticator).where(eq(parentAuthenticator.parentId, b.identity.parentId)),
        session: await db.select().from(parentAuthSession).where(eq(parentAuthSession.id, b.identity.sessionId)) };
      const call = startEnrolmentAppAction as unknown as (...args: unknown[]) => Promise<unknown>;
      await call(b.identity.parentId, b.identity.sessionId, b.identity.familyId);
      await confirmEnrolmentAppAction(b.identity.parentId, b.identity.sessionId);
      expect({ app: await db.select().from(parentAuthenticator).where(eq(parentAuthenticator.parentId, b.identity.parentId)),
        session: await db.select().from(parentAuthSession).where(eq(parentAuthSession.id, b.identity.sessionId)) }).toEqual(before);
      // What A's own start began is A's, and no audit row names B.
      const rows = await db.select().from(auditLog).where(eq(auditLog.action, "parent.authenticator.setup_started"));
      expect(rows.map((r) => r.targetId)).toEqual([a.identity.parentId]);
    } finally {
      await db.delete(parentAuthenticator).where(eq(parentAuthenticator.parentId, a.identity.parentId));
      await db.delete(parentAuthAccount).where(and(eq(parentAuthAccount.userId, user!.id), eq(parentAuthAccount.providerId, "credential")));
      await db.update(parentAuthSession).set({ enrolUntil: null }).where(eq(parentAuthSession.id, a.identity.sessionId));
      await seedParentSettings({ level: "standard" });
    }
  });

  // What surrounds every parent page is sent to the same browser, so it passes the same gate.
  describe.each(layouts)("the layout $file", ({ file }) => {
    it.each([["family A's parent sees nothing of family B", "a"], ["family B's parent sees nothing of family A", "b"]] as const)("%s", async (_name, who) => {
      const [viewer, other] = who === "a" ? [a, b] : [b, a];
      asParent(viewer.identity);
      const outcome = await pageOutcome(await load(file), { children: createElement("main", null, "the page") });
      if (!("html" in outcome)) expect.fail(`${file} ${describeOutcome(outcome)} for a signed-in parent; it must render.`);
      expect(outcome.html).toContain("the page");
      const leaked = markersIn(outcome.html, other.markers);
      expect(leaked, `${file}, rendered for ${viewer.spec.family.name}, contains data of ${other.spec.family.name}: ${leaked.join(", ")}.`).toEqual([]);
    });
  });
});

// Stage 4's slice M3b: a family unlinked from its customer and linked to another (relinkFamily(), tests/helpers/links.ts)
// sees nothing of the other family on any parent page, nor any invoice of its own stored before; and the other family
// sees nothing of it. Family B is the one relinked: its buy-out is paid, so its unlink goes through (A's is invoiced, which
// refuses one). Nothing after the relink runs the import, which would make a second family for B's old customer.
describe("a relinked family never sees another family's data, nor its own figures from before", () => {
  let a: SeededParent, b: SeededParent;
  beforeAll(async () => {
    await resetDb();
    ({ a, b } = await seedTwoFamilies());
    await relinkFamily(b.identity.familyId, { qboId: "QBO-THIRD-9901", name: "Third Family", typeQboId: "F" });
  }, 60_000);

  it.each(pages.map((p) => [p.route, p.file] as const))("%s", async (route, file) => {
    const page = await load(file);
    const bOldInvoices = (b.spec.invoices ?? []).map((i) => i.number);
    for (const [viewer, other] of [[a, b], [b, a]] as const) {
      asParent(viewer.identity);
      const outcome = await pageOutcome(page, { params: paramsFor(route, viewer) });
      if (!("html" in outcome)) {
        if (!isDynamic(route) && !WITH_DUES_ONLINE.has(route)) expect.fail(`${file} ${describeOutcome(outcome)} for ${viewer.spec.family.name}'s parent after B's relink; it must render.`);
        continue;
      }
      expect(markersIn(outcome.html, other.markers), `${file} for ${viewer.spec.family.name} after B's relink`).toEqual([]);
      if (viewer === b) expect(markersIn(outcome.html, bOldInvoices), `${file} shows B an invoice stored before its relink`).toEqual([]);
    }
  });
});

// Stage 4's slice M3b, the lead's decision 8: what a family's parent sees after an unlink is what a family with no link
// sees, by the code that was there before it. Family B is the one unlinked (its buy-out is paid, so the unlink goes
// through); nothing after it runs the import, which would make a second family for B's old customer.
describe("an unlinked family's pages read as a family whose payments aren't connected", () => {
  let b: SeededParent;
  const render = async (route: string) => {
    const page = pages.find((p) => p.route === route);
    if (!page) expect.fail(`no parent page ${route}`);
    asParent(b.identity);
    const outcome = await pageOutcome(await load(page.file), { params: undefined });
    if (!("html" in outcome)) expect.fail(`${page.file} ${describeOutcome(outcome)} for the unlinked family's parent; it must render.`);
    return outcome.html;
  };
  beforeAll(async () => {
    await resetDb();
    ({ b } = await seedTwoFamilies());
    const staff = await staffWith("unlinker@club.org", ["Roster.Read", "Accounting.Link.ReadWrite"]);
    await unlinkThroughThePress(b.identity.familyId, staff);
  }, 60_000);

  it("Home and Payments say so, with no invoice, amount owed, Pay or way to Payments", async () => {
    const invoices = (b.spec.invoices ?? []).flatMap((i) => [i.number, ...(i.payLink ? [i.payLink] : [])]);
    expect(invoices.length).toBeGreaterThan(0);
    for (const route of ["/", "/payments"]) {
      const html = await render(route);
      expect(html, route).toContain("The club hasn&#x27;t connected your payments to the portal yet. Until then, the treasurer can tell you what you owe.");
      expect(markersIn(html, invoices), route).toEqual([]);
      expect(html, route).not.toContain("See your payments");
    }
  });

  it("Season reads its payment as No invoice yet; Volunteer still reads the paid buy-out as Paid instead, with no way to pay instead; the rest as before", async () => {
    const season = await render("/season");
    expect(season).toContain("No invoice yet");
    expect(season).not.toContain("Not paid yet");
    expect(markersIn(season, [b.spec.family.name, ...b.spec.students.map((s) => s.name)])).toHaveLength(1 + b.spec.students.length);
    const volunteer = await render("/volunteer");
    expect(markersIn(volunteer, b.buyout!.page)).toEqual(b.buyout!.page);
    expect(volunteer).not.toMatch(/\/volunteer\/pay-instead\//);
    for (const route of ["/family", "/forms"]) {
      const html = await render(route);
      const shown = MUST_SHOW[route]!(b);
      expect(markersIn(html, shown), route).toEqual(shown);
    }
  });
});

// Stage 5's slice P4: with no accounting system on (the spec's section 2, "Parents see"), no parent page shows money:
// Payments answers not found, and no other page holds an invoice, its Pay address or the way to Payments, nor, on Home
// and around every page, an amount owed or the "as of" line. And one family still sees nothing of the other's. A
// buy-out's own page answers 404 (slice P5: a buy-out is QuickBooks', and there is no Payments page to point to).
const BUYOUT_PAGE = "/volunteer/pay-instead/[requirementId]/[choice]";
describe("with no accounting system on, a parent sees no money and nothing of another family", () => {
  let a: SeededParent, b: SeededParent;
  beforeAll(async () => {
    await resetDb();
    ({ a, b } = await seedTwoFamilies());
    await accountingOff();
  }, 60_000);
  const invoicesOf = (f: SeededParent) => (f.spec.invoices ?? []).flatMap((i) => [i.number, ...(i.payLink ? [i.payLink] : [])]);

  it.each(pages.map((p) => [p.route, p.file] as const))("%s", async (route, file) => {
    const page = await load(file);
    for (const [viewer, other] of [[a, b], [b, a]] as const) {
      asParent(viewer.identity);
      const outcome = await pageOutcome(page, { params: paramsFor(route, viewer) });
      if (route === "/payments" || route === BUYOUT_PAGE || WITH_DUES_ONLINE.has(route) || WITH_OUTSIDE_CALENDARS.has(route)) {
        expect(outcome, `${route} while no plugin is on, and no service takes dues`).toEqual({ notFound: true });
        continue;
      }
      if (!("html" in outcome)) expect.fail(`${file} ${describeOutcome(outcome)} for ${viewer.spec.family.name}'s parent with no accounting system on; it must render.`);
      expect(markersIn(outcome.html, other.markers), `${file} for ${viewer.spec.family.name}`).toEqual([]);
      for (const words of viewer.season!.staffOnly) expect(outcome.html, `${file} shows ${viewer.spec.family.name} a note that is for staff only`).not.toContain(words);
      expect(invoicesOf(viewer).length).toBeGreaterThan(0);
      expect(markersIn(outcome.html, invoicesOf(viewer)), `${file} shows ${viewer.spec.family.name} an invoice with no accounting system on`).toEqual([]);
      expect(outcome.html, file).not.toContain('href="/payments"');
      if (route === "/") {
        expect(markersIn(outcome.html, moneyMarkers(viewer.spec)), "Home's money").toEqual([]);
        for (const words of ["Payments as of", "Total owed", "What you owe", "connected your payments"]) expect(outcome.html, "Home").not.toContain(words);
        for (const words of rosterOf(viewer)) expect(outcome.html, "Home").toContain(words);
      }
    }
  });

  it.each(layouts.map((l) => l.file))("the layout %s has no Payments tab, nor the footer's line about a charge", async (file) => {
    await db.insert(setting).values({ key: "club", value: { name: "Club", shortName: "CL", color: "#5b2a86", treasurerEmail: "treasurer@club.example" } })
      .onConflictDoUpdate({ target: setting.key, set: { value: { name: "Club", shortName: "CL", color: "#5b2a86", treasurerEmail: "treasurer@club.example" } } });
    const render = async () => {
      asParent(a.identity);
      const outcome = await pageOutcome(await load(file), { children: createElement("main", null, "the page") });
      if (!("html" in outcome)) expect.fail(`${file} ${describeOutcome(outcome)} for a signed-in parent; it must render.`);
      expect(markersIn(outcome.html, b.markers)).toEqual([]);
      return outcome.html;
    };
    const off = await render();
    expect(off).toContain('href="/more"');
    expect(off).not.toContain('href="/payments"');
    expect(off).not.toContain("Questions about a charge");
    // With QuickBooks on, both are there, so the checks above can fail.
    await db.update(setting).set({ value: ["quickbooks"] }).where(eq(setting.key, PLUGINS_ON_KEY));
    try {
      const on = await render();
      expect(on).toContain('href="/payments"');
      expect(on).toContain("Questions about a charge? Email");
    } finally {
      await accountingOff();
    }
  });
});
