import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";

const stubBase = vi.hoisted(() => ({ url: "" }));
vi.mock("@/plugins/quickbooks/connection/endpoints", async (original) => {
  const m = await original<typeof import("@/plugins/quickbooks/connection/endpoints")>();
  return { ...m, qboEndpoints: () => ({ authorize: `${stubBase.url}/authorize`, token: `${stubBase.url}/token`, revoke: `${stubBase.url}/revoke`,
    api: { sandbox: stubBase.url, production: stubBase.url } }) };
});

import { asParent, asStaff, pageOutcome, renderPage } from "../helpers/signed-in";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { accountingLink, auditLog, buyout, familyMoney, qboConnection, requirement, requirementProgress, setting, writeQueue } from "@/lib/db/schema";
import { loadMySeason } from "@/lib/seasons/my-season";
import { paymentsByHand } from "@/lib/settings/payments";
import { CARRIED_NOTE, turnOffAccounting } from "@/lib/settings/turn-off";
import { accountingOn, pluginsOn } from "@/plugins";
import { PLUGINS_ON_KEY } from "@/plugins/types";
import { SWITCH_KEY } from "@/plugins/quickbooks/books/source";
import { beginConnect, completeConnect, DISCONNECT_ACK_NEEDED } from "@/plugins/quickbooks/connection/connection";
import { turnOffAccountingAction, turnOnAccountingAction } from "@/app/staff/(app)/settings/integrations/actions";
import { disconnectAction } from "@/app/staff/(app)/settings/quickbooks/actions";
import { confirmBuyoutAction } from "@/app/(parent)/volunteer/pay-instead/actions";
import QuickBooksSettingsPage from "@/app/staff/(app)/settings/quickbooks/page";
import IntegrationsPage from "@/app/staff/(app)/settings/integrations/page";
import { GET as intuitCallback } from "@/app/api/quickbooks/callback/route";
import { GET as relayCallback } from "@/app/api/quickbooks/relay/callback/route";
import { resetDb, seedStaff, untilALockIsAwaited } from "../helpers/db";
import { MONEY_REALM, seedTwoFamilies, type SeededParent } from "../helpers/parent";
import { TRIP_DEPOSIT } from "../helpers/season";
import { familyRecord } from "../helpers/volunteer";
import { lockBooksAs } from "@/plugins/quickbooks/books/lock";
import { lockRosterAs, rosterTagOf } from "@/lib/seasons/roster-lock";
import { startQboStub, seedConnected, type QboStub } from "../helpers/qbo-stub";

/**
 * Turning QuickBooks off, and on again (stage 5's slice P9, docs/superpowers/specs/2026-11-28-accounting-plugin-design.md,
 * section 5). Refused while something is half done, said with where to settle it. Off, in one transaction: QuickBooks
 * disconnected (its revoke asked once that has committed), `plugins.on` without it, the payments choice, and by hand the
 * carry-over of every family the books last showed as paid. Every link and figure is kept, so on again with the same
 * company shows the same figures; another company still needs the switch. While off, QuickBooks' actions and its OAuth
 * returns are refused.
 */
vi.setConfig({ testTimeout: 60_000 });

let stub: QboStub;
beforeAll(async () => { stub = await startQboStub(); stubBase.url = stub.base; });
afterAll(() => stub.close());

let a: SeededParent, b: SeededParent, admin: Awaited<ReturnType<typeof seedStaff>>;
let depositId: string;
const audits = async (action: string) => (await db.select().from(auditLog).orderBy(auditLog.id)).filter((x) => x.action === action);
const depositOf = async (who: SeededParent) => (await loadMySeason(who.identity))!.steps.flatMap((s) => s.family).find((l) => l.title === TRIP_DEPOSIT);
const actor = () => ({ door: "staff" as const, id: admin.id, label: admin.email });
const byHand = { payments: "byHand" as const, acknowledged: false, drawnFor: "own_app" };

beforeEach(async () => {
  await resetDb(); stub.reset();
  ({ a, b } = await seedTwoFamilies());
  admin = await seedStaff({ email: "admin@club.org", admin: true });
  await seedConnected(stub, { realmId: MONEY_REALM });
  [{ id: depositId }] = (await db.select({ id: requirement.id }).from(requirement).where(eq(requirement.title, TRIP_DEPOSIT))) as [{ id: string }];
});

describe("refused while something is half done", () => {
  it("names a change on its way, a buy-out half made and a change of company, each with where to settle it, and changes nothing", async () => {
    const familyA = await familyRecord(a.spec.family.qboId);
    await db.insert(writeQueue).values({ realmId: MONEY_REALM, request: { op: "rename" } as never, sent: false, state: "waiting" });
    await db.insert(writeQueue).values({ realmId: MONEY_REALM, request: { op: "rename" } as never, sent: false, state: "stuck" });
    // Refused and given up ones block nothing; nor does one of another company, which the worker gives up.
    await db.insert(writeQueue).values({ realmId: MONEY_REALM, request: { op: "rename" } as never, sent: true, state: "refused" });
    await db.insert(writeQueue).values({ realmId: "123", request: { op: "rename" } as never, sent: false, state: "waiting" });
    await db.insert(buyout).values({ requirementId: depositId, familyId: familyA, customerQboId: a.spec.family.qboId, itemQboId: "1", unitCents: 100, units: 1, amountCents: 100,
      state: "being_invoiced", realmId: MONEY_REALM, chosenBy: a.identity.parentId });
    await db.insert(setting).values({ key: SWITCH_KEY, value: { stored: { fromRealmId: MONEY_REALM, toRealmId: "999", staffUserId: admin.id, at: new Date().toISOString() } } });
    const r = await turnOffAccounting("quickbooks", byHand, { actor: actor(), ip: null });
    expect(r).toEqual({ ok: false, errors: [
      "2 changes are still being sent to QuickBooks. Wait for them, or give them up on Reconciliation, then try again.",
      "1 volunteer buy-out is still being invoiced or cancelled in QuickBooks. Wait for it, or settle it on Reconciliation, then try again.",
      "A change to a different QuickBooks company is under way. Finish connecting it in QuickBooks setup, then try again.",
    ], blockers: expect.any(Array) });
    expect((await accountingOn())?.key).toBe("quickbooks");
    expect((await db.select().from(qboConnection))[0]!.refreshTokenCiphertext).not.toBeNull();
    expect(await audits("plugins.accounting.off")).toEqual([]);
    expect(stub.calls.filter((c) => c.path === "/revoke")).toEqual([]);

    // Decided before: the page says so in place of the button.
    asStaff(admin);
    const html = await renderPage(QuickBooksSettingsPage);
    expect(html).toContain("qbo-off-blocked-h");
    expect(html).toContain("2 changes are still being sent to QuickBooks.");
    expect(html).toContain('href="/staff/reconciliation"');
    expect(html).not.toContain("Turn off QuickBooks Online");
  });

  it("is offered once nothing is half done, with the dialog's button", async () => {
    asStaff(admin);
    const html = await renderPage(QuickBooksSettingsPage);
    expect(html).toContain("Turn off QuickBooks Online");
    expect(html).not.toContain("qbo-off-blocked-h");
  });
});

describe("turning QuickBooks off", () => {
  it("with payments by hand: disconnects, keeps every link and figure, and marks paid each family QuickBooks last showed as paid", async () => {
    const familyA = await familyRecord(a.spec.family.qboId), familyB = await familyRecord(b.spec.family.qboId);
    expect((await depositOf(a))?.words).toBe("Paid");
    const owedB = (await depositOf(b))?.words;
    expect(owedB).toMatch(/^Not paid yet/);
    const links = await db.select().from(accountingLink);
    const money = await db.select().from(familyMoney);
    asStaff(admin);
    expect(await turnOffAccountingAction("quickbooks", "byHand", "no", "own_app")).toEqual({ ok: true, message: "QuickBooks Online is off.",
      next: "/staff/settings/integrations?off=byHand&was=quickbooks" });
    expect(await pluginsOn()).toEqual([]);
    expect(await paymentsByHand()).toBe(true);
    // Disconnected as Disconnect does, keeping the keys; revoked at Intuit once the turn-off had committed.
    expect((await db.select().from(qboConnection))[0]).toMatchObject({ clientId: "stub-client-id", realmId: null, refreshTokenCiphertext: null, accessTokenCiphertext: null });
    expect(stub.calls.filter((c) => c.path === "/revoke")).toHaveLength(1);
    expect(await audits("quickbooks.turn_off.revoked")).toEqual([expect.objectContaining({ after: { revoked: true, through: "own_app" } })]);
    expect(await audits("quickbooks.disconnect")).toEqual([expect.objectContaining({ after: { revoke: "after", turnedOff: true } })]);
    // Every link and figure is kept.
    expect(await db.select().from(accountingLink)).toEqual(links);
    expect(await db.select().from(familyMoney)).toEqual(money);
    // The carry-over: family A paid in QuickBooks and reads paid at once; B did not and still owes.
    const marks = await db.select().from(requirementProgress).where(eq(requirementProgress.requirementId, depositId));
    expect(marks).toEqual([expect.objectContaining({ familyId: familyA, paidCents: 717311, paidNote: CARRIED_NOTE, metBy: admin.id })]);
    expect(marks.some((m) => m.familyId === familyB)).toBe(false);
    expect(await depositOf(a)).toMatchObject({ state: "done", words: "Paid" });
    expect((await depositOf(b))?.words).toBe("Not paid yet");
    expect(await audits("season.payment.carried_over")).toEqual([expect.objectContaining({ permission: "Settings.Integrations.ReadWrite",
      after: expect.objectContaining({ marked: 1, alreadyRecorded: 0, note: CARRIED_NOTE }) })]);
    expect(await audits("plugins.accounting.off")).toEqual([expect.objectContaining({ actorId: admin.id, permission: "Settings.Integrations.ReadWrite",
      before: { on: ["quickbooks"], company: { companyName: stub.companyName, realmId: MONEY_REALM } }, after: { on: [], payments: "byHand", marked: 1 } })]);
    // Integrations says it is off, in fixed words.
    const page = await renderPage(IntegrationsPage, { searchParams: { off: "byHand", was: "quickbooks" } });
    expect(page).toContain("QuickBooks Online is off. Families QuickBooks showed as paid are marked paid, and staff mark the rest by hand.");
    expect(await renderPage(IntegrationsPage, { searchParams: { off: "<b>x</b>", was: "quickbooks" } })).not.toContain("is off.");
  });

  it("with payments not tracked: marks nothing, and hides payments from parents", async () => {
    asStaff(admin);
    expect(await turnOffAccountingAction("quickbooks", "none", "no", "own_app")).toMatchObject({ ok: true });
    expect(await paymentsByHand()).toBe(false);
    expect(await db.select().from(requirementProgress).where(eq(requirementProgress.requirementId, depositId))).toEqual([]);
    expect(await depositOf(a)).toBeUndefined();
    expect(await audits("season.payment.carried_over")).toEqual([]);
  });

  it("keeps a mark made by hand, and counts it as marked already", async () => {
    const familyA = await familyRecord(a.spec.family.qboId);
    await db.insert(requirementProgress).values({ requirementId: depositId, familyId: familyA, metAt: new Date(), metBy: admin.id, paidCents: 5000, paidOn: "2026-09-01", paidNote: "Cash" });
    await turnOffAccounting("quickbooks", byHand, { actor: actor(), ip: null });
    expect(await db.select().from(requirementProgress).where(eq(requirementProgress.requirementId, depositId))).toEqual([expect.objectContaining({ paidCents: 5000, paidNote: "Cash" })]);
    expect((await audits("season.payment.carried_over"))[0]!.after).toMatchObject({ marked: 0, alreadyRecorded: 1 });
  });

  it("leaves a waiver as it is, and gives no amount for an invoice that bills other things too", async () => {
    const familyA = await familyRecord(a.spec.family.qboId);
    await db.insert(requirementProgress).values({ requirementId: depositId, familyId: familyA, waivedAt: new Date(), waivedBy: admin.id, waivedReason: "Hardship" });
    await turnOffAccounting("quickbooks", byHand, { actor: actor(), ip: null });
    expect(await db.select().from(requirementProgress).where(eq(requirementProgress.requirementId, depositId))).toEqual([expect.objectContaining({ metAt: null, waivedReason: "Hardship" })]);
    expect((await audits("season.payment.carried_over"))[0]!.after).toMatchObject({ marked: 0, alreadyRecorded: 1 });
  });

  it("marks one paid with no amount when its invoice bills other things too", async () => {
    const familyA = await familyRecord(a.spec.family.qboId);
    const [row] = await db.select().from(familyMoney).where(eq(familyMoney.familyId, familyA));
    await db.update(familyMoney).set({ invoices: (row!.invoices ?? []).map((i) => (i.itemQboIds?.length ? { ...i, itemQboIds: [...i.itemQboIds, "77"] } : i)) }).where(eq(familyMoney.familyId, familyA));
    await turnOffAccounting("quickbooks", byHand, { actor: actor(), ip: null });
    expect(await db.select().from(requirementProgress).where(eq(requirementProgress.requirementId, depositId))).toEqual([
      expect.objectContaining({ familyId: familyA, paidCents: null, paidOn: null, paidNote: null, metBy: admin.id })]);
    expect(await depositOf(a)).toMatchObject({ state: "done", words: "Paid" });
  });

  it("marks nothing paid by an invoice dated before the day the payment counts from (issue #283)", async () => {
    await db.update(requirement).set({ countInvoicesFrom: "2999-01-01" }).where(eq(requirement.id, depositId));
    await turnOffAccounting("quickbooks", byHand, { actor: actor(), ip: null });
    expect(await db.select().from(requirementProgress).where(eq(requirementProgress.requirementId, depositId))).toEqual([]);
  });

  it("through Boosters Rocket, needs the box ticked on a page drawn for it, and changes nothing without", async () => {
    await db.update(qboConnection).set({ tokenMode: "relay", connectMode: "relay", relayEnvironment: "sandbox" });
    expect(await turnOffAccounting("quickbooks", { ...byHand, drawnFor: "relay" }, { actor: actor(), ip: null })).toEqual({ ok: false, errors: [DISCONNECT_ACK_NEEDED] });
    expect(await turnOffAccounting("quickbooks", { ...byHand, acknowledged: true, drawnFor: "own_app" }, { actor: actor(), ip: null })).toMatchObject({ ok: false });
    expect((await accountingOn())?.key).toBe("quickbooks");
    expect((await db.select().from(qboConnection))[0]!.refreshTokenCiphertext).not.toBeNull();
    expect(await db.select().from(requirementProgress).where(eq(requirementProgress.requirementId, depositId))).toEqual([]);
  });

  it("refuses anything the dialog doesn't send, staff who aren't Admins, and a second press", async () => {
    asStaff(admin);
    const NOT = { ok: false, errors: ["That didn't go through. Reload the page and try again."] };
    expect(await turnOffAccountingAction("xero", "byHand", "no", "own_app")).toEqual(NOT);
    expect(await turnOffAccountingAction("quickbooks", "maybe", "no", "own_app")).toEqual(NOT);
    expect(await turnOffAccountingAction("quickbooks", "byHand", true, "own_app")).toEqual(NOT);
    expect(await turnOffAccountingAction("quickbooks", "byHand", "no", "elsewhere")).toEqual(NOT);
    const treasurer = await seedStaff({ email: "treasurer@club.org" });
    asStaff(treasurer);
    await expect(turnOffAccountingAction("quickbooks", "byHand", "no", "own_app")).rejects.toThrow();
    asStaff(admin);
    expect(await turnOffAccountingAction("quickbooks", "byHand", "no", "own_app")).toMatchObject({ ok: true });
    expect(await turnOffAccountingAction("quickbooks", "byHand", "no", "own_app")).toEqual({ ok: false, errors: ["No accounting system is on."] });
  });

  it("waits for a save that is queueing a send to the books, then counts what it queued", async () => {
    // A parent's save holds the setting's row while it queues (events.ts); the turn-off, begun meanwhile, waits for it.
    let release!: () => void, queued!: () => void;
    const ready = new Promise<void>((r) => { queued = r; });
    const held = db.transaction(async (tx) => {
      expect((await accountingOn(tx, { hold: true }))?.key).toBe("quickbooks");
      await tx.insert(writeQueue).values({ realmId: MONEY_REALM, request: { op: "rename" } as never, sent: false, state: "waiting" });
      queued();
      await new Promise<void>((r) => { release = r; });
    });
    await ready;
    const off = turnOffAccounting("quickbooks", byHand, { actor: actor(), ip: null });
    await untilALockIsAwaited();
    release();
    await held;
    expect(await off).toMatchObject({ ok: false, errors: [expect.stringContaining("still being sent to QuickBooks")] });
  });
});

describe("while QuickBooks is off", () => {
  beforeEach(async () => { await turnOffAccounting("quickbooks", byHand, { actor: actor(), ip: null }); });

  it("refuses QuickBooks' own actions, a parent's buy-out press and its OAuth returns, and its page isn't there", async () => {
    asStaff(admin);
    await expect(disconnectAction(new FormData())).rejects.toThrow("Not allowed");
    asParent(a.identity);
    await expect(confirmBuyoutAction(depositId, "k", "s", "t")).rejects.toThrow("Not allowed");
    for (const callback of [intuitCallback, relayCallback]) {
      const res = await callback(new Request("http://localhost/api/quickbooks/callback?code=c&state=s&realmId=1"));
      expect(res.status).toBe(404);
      expect(res.headers.get("cache-control")).toBe("no-store");
    }
    asStaff(admin);
    expect(await pageOutcome(QuickBooksSettingsPage)).toEqual({ notFound: true });
  });

  it("on again with the same company picks up where it left off: the same links and the same figures", async () => {
    const owedB = await db.select().from(familyMoney);
    asStaff(admin);
    expect(await turnOnAccountingAction("quickbooks")).toMatchObject({ ok: true });
    const r = await beginConnect(admin.id);
    if (!r.ok) throw new Error("the keys were kept, so it connects");
    stub.codes.add("code-1");
    const state = new URL(r.url).searchParams.get("state");
    expect(await completeConnect({ code: "code-1", realmId: MONEY_REALM, error: null, state },
      { staffUserId: admin.id, actor: actor(), ip: null, permission: "Settings.QuickBooks.ReadWrite" })).toEqual({ ok: true });
    expect(await db.select().from(familyMoney)).toEqual(owedB);
    expect((await depositOf(b))?.words).toMatch(/^Not paid yet \(/);
    // The carry-over's mark is kept and still counts.
    expect(await depositOf(a)).toMatchObject({ state: "done", words: "Paid" });
  });

  it("on again with another company is refused without the switch, as today", async () => {
    asStaff(admin);
    await turnOnAccountingAction("quickbooks");
    const r = await beginConnect(admin.id);
    if (!r.ok) throw new Error("the keys were kept, so it connects");
    stub.codes.add("code-1");
    expect(await completeConnect({ code: "code-1", realmId: "9130000000000999", error: null, state: new URL(r.url).searchParams.get("state") },
      { staffUserId: admin.id, actor: actor(), ip: null, permission: "Settings.QuickBooks.ReadWrite" })).toEqual({ ok: false, reason: "roster_company" });
    expect((await db.select().from(accountingLink)).length).toBeGreaterThan(0);
  });

  it("answers a QuickBooks press that waited on the lock as from a page to reload, queueing nothing", async () => {
    expect(await db.transaction((tx) => lockBooksAs(tx, rosterTagOf(MONEY_REALM)))).toBe(false);
    expect(await db.transaction((tx) => lockRosterAs(tx, rosterTagOf(MONEY_REALM)))).toBe(true); // the core's own writes go on
  });

  it("keeps the setting's row as a list without the key", async () => {
    expect((await db.select().from(setting).where(eq(setting.key, PLUGINS_ON_KEY)))[0]!.value).toEqual([]);
  });
});
