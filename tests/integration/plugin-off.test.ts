import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";

const stubBase = vi.hoisted(() => ({ url: "" }));
vi.mock("@/plugins/quickbooks/connection/endpoints", async (original) => {
  const m = await original<typeof import("@/plugins/quickbooks/connection/endpoints")>();
  return { ...m, qboEndpoints: () => ({ authorize: `${stubBase.url}/authorize`, token: `${stubBase.url}/token`, revoke: `${stubBase.url}/revoke`,
    api: { sandbox: stubBase.url, production: stubBase.url } }) };
});

/** Outside calendars' one way out of the portal (tests/unit/outside-calendars-only-fetch.test.ts holds that it is). */
const outside = vi.hoisted(() => ({ asked: [] as string[] }));
vi.mock("@/plugins/outside-calendars/fetch", () => ({ fetchCalendar: async (a: string) => { outside.asked.push(a); return { ok: false, code: "unreachable" }; } }));

import { createHmac } from "node:crypto";
/** The Stripe store's one way out: counted, and leading nowhere. */
const stripeAsked = vi.hoisted(() => ({ times: 0 }));
vi.mock("@/plugins/stripe/api-base", () => ({ stripeApiBase: () => { stripeAsked.times++; return "http://127.0.0.1:9"; } }));

import { asParent, asStaff, pageOutcome, renderPage, type Page } from "../helpers/signed-in";
import { db } from "@/lib/db/client";
import { eq } from "drizzle-orm";
import { formWithdrawal, jobRun, outsideCalendar, qboConnection, requirement, setting, stripeConnection } from "@/lib/db/schema";
import { DUES_SERVICE_KEY } from "@/lib/dues/rules";
import { duesTakenOn } from "@/lib/dues/service";
import { STRIPE_AAD } from "@/plugins/stripe/keys";
import PayPage from "@/app/(parent)/season/pay/page";
import { POST as storeWebhook } from "@/app/api/store/webhook/[key]/route";
import { BUYOUT_CHECK_MARK } from "@/lib/jobs/marks";
import { runDueJobs } from "@/lib/jobs/runner";
import { runEvidenceJob } from "@/lib/signed-forms/evidence-job";
import { healthReport } from "@/lib/health/report";
import { TOKEN_JOB } from "@/plugins/quickbooks/worker-jobs";
import { ROSTER_JOB } from "@/plugins/quickbooks/books/refresh";
import { INSTALLED, PLUGINS_ON_KEY, settingsOff } from "@/plugins";
import { secretBox } from "@/lib/crypto/secret-box";
import { addressLabel, OUTSIDE_CALENDARS_JOB } from "@/plugins/outside-calendars/job";
import StaffHome from "@/app/staff/(app)/page";
import IntegrationsPage from "@/app/staff/(app)/settings/integrations/page";
import { integrationItems } from "@/app/staff/(app)/settings/sections";
import SettingsPage from "@/app/staff/(app)/settings/page";
import BalancesPage from "@/app/staff/(app)/balances/page";
import FamilyBalancePage from "@/app/staff/(app)/balances/[familyId]/page";
import ReconciliationPage from "@/app/staff/(app)/reconciliation/page";
import LinksPage from "@/app/staff/(app)/links/page";
import BillsPage from "@/app/staff/(app)/bills/[requirementId]/page";
import FamilyBuyoutsPage from "@/app/staff/(app)/roster/[id]/buyouts/page";
import QuickBooksSettingsPage from "@/app/staff/(app)/settings/quickbooks/page";
import QuickBooksSetupPage from "@/app/staff/(app)/settings/quickbooks/setup/page";
import QuickBooksCheckPage from "@/app/staff/(app)/settings/quickbooks/check/page";
import OutsideCalendarsPage from "@/app/staff/(app)/settings/outside-calendars/page";
import OutsideCalendarPage from "@/app/staff/(app)/settings/outside-calendars/[id]/page";
import * as calendarActions from "@/app/staff/(app)/settings/outside-calendars/actions";
import { AccessDenied } from "@/lib/guards";
import { turnOffStripeTaxAction, turnOnStripeTaxAction } from "@/app/staff/(app)/store/stripe/actions";
import { installedPlugin } from "@/plugins";
import QuickBooksSwitchPage from "@/app/staff/(app)/settings/quickbooks/switch/page";
import CalendarPage from "@/app/(parent)/calendar/page";
import OutsideEventPage from "@/app/(parent)/calendar/outside/[key]/page";
import { calendarSources } from "@/plugins";
import { HIDDEN_WORDS, pluginsAre, seedOutsideCalendars, SHOWN } from "../helpers/outside-calendars";
import { accountingOff, resetDb, seedStaff } from "../helpers/db";
import { FAMILY_A, seedTwoFamilies } from "../helpers/parent";
import { startDocumensoStub } from "../helpers/documenso-stub";
import { connectForms, documensoOn } from "../helpers/forms";
import { seedQueued } from "../helpers/roster-writes";
import { recordOfCustomer } from "../helpers/app-records";
import { startQboStub, seedConnected, fznCompany, type QboStub } from "../helpers/qbo-stub";

// QuickBooks' staff screens, jobs and Health lines come from its manifest (docs/superpowers/specs/2026-11-28-accounting-
// plugin-design.md, slice P3): while it is off, its pages answer Not found, even to an Admin; the staff home, Health and
// Settings leave out what is its; and the worker runs none of its jobs, asking QuickBooks nothing. With it on, as before.

let stub: QboStub;
beforeAll(async () => { stub = await startQboStub(); stubBase.url = stub.base; });
afterAll(() => stub.close());

let familyId: string, billedId: string, parentIdentity: Parameters<typeof asParent>[0];
beforeEach(async () => {
  await resetDb();
  stub.reset();
  Object.assign(stub, fznCompany());
  const { a } = await seedTwoFamilies();
  parentIdentity = a.identity;
  billedId = a.bill!.requirementId;
  familyId = String(await recordOfCustomer(FAMILY_A.family.qboId, "family"));
  await seedConnected(stub);
  // A change stuck on its way to QuickBooks, and the token refresh failing: the staff home and Health would name both.
  await seedQueued({ op: "deactivate", role: "parent", qboId: "23", syncToken: "0" }, { state: "stuck", tries: 8, familyQboId: FAMILY_A.family.qboId });
  await db.update(qboConnection).set({ lastError: "Intuit refused the request. (invalid_grant)" });
  asStaff(await seedStaff({ email: "admin@club.org", name: "Ada Admin", admin: true }));
});

/** Every staff page QuickBooks brings, with the params a dynamic one takes. */
const PAGES: [path: string, page: Page, params: () => Record<string, string>][] = [
  ["/staff/balances", BalancesPage as Page, () => ({})],
  ["/staff/balances/[familyId]", FamilyBalancePage as Page, () => ({ familyId })],
  ["/staff/reconciliation", ReconciliationPage as Page, () => ({})],
  ["/staff/links", LinksPage as Page, () => ({})],
  ["/staff/bills/[requirementId]", BillsPage as Page, () => ({ requirementId: billedId })],
  ["/staff/roster/[id]/buyouts", FamilyBuyoutsPage as Page, () => ({ id: familyId })],
  ["/staff/settings/quickbooks", QuickBooksSettingsPage as Page, () => ({})],
  ["/staff/settings/quickbooks/setup", QuickBooksSetupPage as Page, () => ({})],
  ["/staff/settings/quickbooks/check", QuickBooksCheckPage as Page, () => ({})],
  ["/staff/settings/quickbooks/switch", QuickBooksSwitchPage as Page, () => ({})],
];

describe("QuickBooks' staff pages", () => {
  it("are every staff page its manifest names", () => {
    const named = INSTALLED.find((p) => p.key === "quickbooks")!.pages.filter((p) => p.door === "staff").map((p) => p.path);
    expect(PAGES.map(([p]) => p).sort()).toEqual([...named].sort());
  });

  it("answer Not found while it is off, even to an Admin, and open while it is on", async () => {
    for (const [path, page, params] of PAGES) {
      const on = await pageOutcome(page, { params: params() });
      expect("notFound" in on, `${path} with QuickBooks on`).toBe(false);
    }
    await accountingOff();
    for (const [path, page, params] of PAGES) expect(await pageOutcome(page, { params: params() }), path).toEqual({ notFound: true });
  });
});

describe("the staff home", () => {
  it("has QuickBooks' Today lines and warning while it is on, and neither while it is off", async () => {
    const on = await renderPage(StaffHome);
    expect(on).toContain('data-today="stuck"');
    expect(on).toContain("QuickBooks needs attention");
    expect(on).toContain('id="qbo-warn-h"');
    await accountingOff();
    const off = await renderPage(StaffHome);
    expect(off).not.toContain("data-today=\"stuck\"");
    expect(off).not.toContain("QuickBooks");
    expect(off).not.toContain("/staff/reconciliation");
  });
});

describe("Settings", () => {
  it("has no QuickBooks row on Integrations, in the rail's Find a setting or on the Overview while it is off", async () => {
    await documensoOn();
    const on = await renderPage(IntegrationsPage);
    expect(on).toContain('data-integration="quickbooks"');
    expect(on).toContain('data-kind="accounting"');
    expect(on).toContain("The accounting system, forms service, mail service");
    await accountingOff();
    const off = await renderPage(IntegrationsPage);
    expect(off).not.toContain('data-integration="quickbooks"');
    // Its kind holds only the payments choice then (slice P5b; the spec's section 2a, mock screen 2b).
    expect(off).toContain("No accounting system is connected.");
    expect(off).toContain("Track payments by hand");
    expect(on).not.toContain("Track payments by hand");
    expect(off).toContain('data-kind="forms"');
    // The page's lede still names the accounting system: its kind is drawn, to turn one on (slice P8).
    expect(off).toContain("The accounting system, forms service, mail service and sign-in providers");
    // Find a setting is given the integrations the layout reads this way (the rail draws them only once something is typed).
    // Square's too: the club's store isn't in Square here (the store spec's slice P1).
    expect(await settingsOff()).toEqual(["quickbooks", "square", "outside-calendars"]);
    expect(integrationItems({ isAdmin: true, permissions: new Set() }, await settingsOff()).map((i) => i.key)).toEqual(["forms", "mail", "sign-in", "parent-google", "parent-microsoft", "connect"]);
    expect(await renderPage(SettingsPage)).not.toContain("QuickBooks");
  });
});

describe("Health", () => {
  const QUICKBOOKS_LINES = ["quickbooks", "quickbooks_relay", "money", "buyout_check", "quickbooks_calls"];

  it("has QuickBooks' lines after the clean-up while it is on, and none of them while it is off", async () => {
    const on = (await healthReport()).map((l) => l.key);
    expect(on.slice(0, 7)).toEqual(["database", "worker", "cleanup", "quickbooks", "money", "buyout_check", "quickbooks_calls"]);
    await accountingOff();
    const off = (await healthReport()).map((l) => l.key);
    for (const k of QUICKBOOKS_LINES) expect(off, k).not.toContain(k);
    expect(off.slice(0, 4)).toEqual(["database", "worker", "cleanup", "mail"]);
    expect(stub.calls).toEqual([]); // the page calls nothing outside the portal either way
  });
});

describe("Stripe Tax, with a connection kept from before", () => {
  it("has no Health line, takes no press and asks Stripe nothing while Stripe is off", async () => {
    const sealed = secretBox().seal("a-key-kept", "stripe:key");
    await db.insert(stripeConnection).values({ way: "own", accountId: "acct_1Kept", livemode: true, keyCiphertext: sealed.ciphertext, keyKeyId: sealed.keyId, salesTax: true });
    await accountingOff();
    stripeAsked.times = 0;
    expect((await healthReport()).map((l) => l.key)).not.toContain("stripe");
    for (const press of [turnOnStripeTaxAction, turnOffStripeTaxAction]) await expect(press()).rejects.toBeInstanceOf(AccessDenied);
    // On for dues alone, with the store elsewhere, its line asks nothing either.
    expect(await installedPlugin("stripe")!.health(new Date())).toEqual([]);
    expect(stripeAsked.times).toBe(0);
    expect((await db.select().from(stripeConnection))[0]!.salesTax).toBe(true);
  });
});

describe("the worker", () => {
  const ranOf = async () => (await db.select({ job: jobRun.job }).from(jobRun)).map((r) => r.job);

  it("runs none of QuickBooks' jobs while it is off, asking QuickBooks nothing, and runs them again once it is on", async () => {
    await db.update(qboConnection).set({ lastError: null });
    await accountingOff();
    const ran = (await runDueJobs()).ran.map((r) => r.job);
    const QUICKBOOKS_JOBS = INSTALLED.find((p) => p.key === "quickbooks")!.jobs.map((j) => j.name);
    expect(QUICKBOOKS_JOBS).toContain(TOKEN_JOB);
    for (const job of [...QUICKBOOKS_JOBS, "buyouts.check"]) {
      expect(ran, job).not.toContain(job);
      expect(await ranOf(), job).not.toContain(job);
    }
    expect(await db.select().from(setting).where(eq(setting.key, BUYOUT_CHECK_MARK))).toEqual([]);
    expect(stub.calls).toEqual([]);
    await resetDb(); // QuickBooks on again, as every test's club starts
    await seedConnected(stub);
    expect((await runDueJobs()).ran).toEqual([{ job: TOKEN_JOB, ok: true }, { job: ROSTER_JOB, ok: true }]);
    expect(stub.tokenCalls()).toHaveLength(1);
  });
});

describe("Documenso", () => {
  it("is asked nothing about a document still to withdraw while it is off, and the document waits, no try counted", async () => {
    const documenso = await startDocumensoStub();
    try {
      await connectForms(documenso);
      await db.insert(formWithdrawal).values({ signedIn: "documenso", documentId: "envelope_waiting1", anySigned: false, reason: "signer_gone" });
      await pluginsAre("quickbooks");
      await runEvidenceJob();
      expect(documenso.calls).toEqual([]);
      expect(await db.select().from(formWithdrawal)).toMatchObject([{ documentId: "envelope_waiting1", tries: 0 }]);
      await pluginsAre("quickbooks", "documenso");
      await runEvidenceJob();
      expect(documenso.calls.length).toBeGreaterThan(0);
    } finally { await documenso.close(); }
  });
});

describe("dues on Stripe", () => {
  it("are there while Stripe is on and connected, and nowhere while it is off, though the choice and the key are kept, asking nothing", async () => {
    await accountingOff();
    const [camp] = await db.select().from(requirement).where(eq(requirement.kind, "payment"));
    await db.update(requirement).set({ owedCents: 15000 }).where(eq(requirement.id, camp!.id));
    await db.insert(setting).values({ key: DUES_SERVICE_KEY, value: { service: "stripe" } });
    const key = secretBox().seal("not-a-key", STRIPE_AAD.key), hook = secretBox().seal("whsec_off", STRIPE_AAD.webhook);
    const row = { way: "own", accountId: "acct_1Off", accountName: "Club", livemode: true, keyCiphertext: key.ciphertext, keyKeyId: key.keyId, webhookEndpointId: "we_1Off", webhookSecretCiphertext: hook.ciphertext, webhookSecretKeyId: hook.keyId };
    await db.insert(stripeConnection).values(row).onConflictDoUpdate({ target: stripeConnection.id, set: row });
    const out = vi.spyOn(globalThis, "fetch");
    // Signed as Stripe signs, about a page the portal never made.
    const body = JSON.stringify({ type: "checkout.session.completed", livemode: true, data: { object: { id: "cs_test_unknown" } } }), t = Math.floor(Date.now() / 1000);
    const signature = `t=${t},v1=${createHmac("sha256", "whsec_off").update(`${t}.${body}`).digest("hex")}`;
    const notice = () => storeWebhook(new Request("http://localhost/api/store/webhook/stripe", { method: "POST", body, headers: { "stripe-signature": signature } }), { params: Promise.resolve({ key: "stripe" }) });
    for (const on of [true, false]) {
      await pluginsAre(...(on ? ["stripe"] : []));
      asParent(parentIdentity);
      expect("notFound" in (await pageOutcome(PayPage as Page))).toBe(!on);
      expect((await notice()).status).toBe(on ? 200 : 404);
      expect((await duesTakenOn())?.key ?? null).toBe(on ? "stripe" : null);
    }
    expect(out).not.toHaveBeenCalled();
    out.mockRestore();
  });
});

describe("outside calendars", () => {
  it("runs no job, asks nothing outside the portal and has no Health line while it is off, though a calendar is due", async () => {
    const id = "0b5e4d1c-0000-4000-8000-000000000001", { id: addedBy } = await seedStaff({ email: "second@club.org", admin: true });
    const sealed = secretBox().seal("https://calendar.example.org/school.ics", addressLabel(id));
    await db.insert(outsideCalendar).values({ id, name: "School", host: "calendar.example.org", addressCiphertext: sealed.ciphertext, addressKeyId: sealed.keyId, shownAt: new Date(), addedBy });
    outside.asked = [];
    expect((await runDueJobs()).ran.map((r) => r.job)).not.toContain(OUTSIDE_CALENDARS_JOB);
    expect(outside.asked).toEqual([]);
    expect((await db.select().from(outsideCalendar))[0]).toMatchObject({ triedAt: null, failures: 0 });
    expect((await healthReport()).map((l) => l.key)).not.toContain("outside_calendars");
    await db.update(setting).set({ value: ["outside-calendars"] }).where(eq(setting.key, PLUGINS_ON_KEY));
    expect((await runDueJobs()).ran).toContainEqual({ job: OUTSIDE_CALENDARS_JOB, ok: false });
    expect(outside.asked).toEqual(["https://calendar.example.org/school.ics"]);
    expect((await healthReport()).map((l) => l.key)).toContain("outside_calendars");
  });

  it("has its pages, actions, Settings item and row while it is on, and none of them while it is off, even for an Admin, asking nothing", async () => {
    const id = "0b5e4d1c-0000-4000-8000-000000000002", { id: addedBy } = await seedStaff({ email: "third@club.org", admin: true });
    const sealed = secretBox().seal("https://calendar.example.org/school.ics", addressLabel(id));
    await db.insert(outsideCalendar).values({ id, name: "School", host: "calendar.example.org", addressCiphertext: sealed.ciphertext, addressKeyId: sealed.keyId, addedBy });
    const pages = [[OutsideCalendarsPage as Page, {}], [OutsideCalendarPage as Page, { id }]] as const;
    expect(INSTALLED.find((p) => p.key === "outside-calendars")!.pages.map((p) => p.path)).toEqual(["/staff/settings/outside-calendars", "/staff/settings/outside-calendars/[id]"]);
    outside.asked = [];
    for (const [page, params] of pages) expect(await pageOutcome(page, { params })).toEqual({ notFound: true });
    const typed = { name: "New", address: "https://calendar.example.org/new.ics" };
    const presses: Record<keyof typeof calendarActions, () => Promise<unknown>> = {
      addCalendarAction: () => calendarActions.addCalendarAction(typed), changeCalendarAction: () => calendarActions.changeCalendarAction(id, typed), readAgainAction: () => calendarActions.readAgainAction(id),
      showCalendarAction: () => calendarActions.showCalendarAction(id), stopCalendarAction: () => calendarActions.stopCalendarAction(id), leaveOutAction: () => calendarActions.leaveOutAction(id, "x"),
      putBackAction: () => calendarActions.putBackAction(id, "x"), removeCalendarAction: () => calendarActions.removeCalendarAction(id),
    };
    expect(Object.keys(presses).sort()).toEqual(Object.keys(calendarActions).sort());
    for (const [name, press] of Object.entries(presses)) await expect(press(), name).rejects.toBeInstanceOf(AccessDenied);
    expect(outside.asked).toEqual([]);
    expect(await settingsOff()).toContain("outside-calendars");
    const off = await renderPage(IntegrationsPage);
    expect(off).toContain("Turn on outside calendars");
    expect(off).not.toContain('data-integration="outside-calendars"');

    await db.update(setting).set({ value: ["quickbooks", "outside-calendars"] }).where(eq(setting.key, PLUGINS_ON_KEY));
    for (const [page, params] of pages) expect("notFound" in (await pageOutcome(page, { params }))).toBe(false);
    expect(await settingsOff()).not.toContain("outside-calendars");
    const on = await renderPage(IntegrationsPage);
    expect(on).toContain('data-integration="outside-calendars"');
    expect(on).not.toContain("Turn on outside calendars");
    for (const press of Object.values(presses)) expect(await press()).toHaveProperty("ok");
  });

  it("fills its slot, and shows families its events in both views and on their page, while it is on alone, asking nothing", async () => {
    await seedOutsideCalendars();
    asParent(parentIdentity);
    outside.asked = [];
    const views = async () => [await renderPage(CalendarPage), await renderPage(CalendarPage, { searchParams: { view: "month" } })];
    const event = () => pageOutcome(OutsideEventPage as Page, { params: { key: SHOWN.key } });
    for (const on of [false, true, false]) {
      await pluginsAre("quickbooks", ...(on ? ["outside-calendars"] : []));
      expect((await calendarSources()).map((s) => s.plugin)).toEqual(on ? ["outside-calendars"] : []);
      for (const html of await views()) {
        expect(html.includes(SHOWN.title)).toBe(on);
        for (const words of [...HIDDEN_WORDS, "Other calendars can"]) expect(html).not.toContain(words);
      }
      expect("notFound" in (await event())).toBe(!on);
    }
    expect(outside.asked).toEqual([]);
  });
});
