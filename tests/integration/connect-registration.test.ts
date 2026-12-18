import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { asc, eq } from "drizzle-orm";

// Settings, Boosters Rocket Connect: the portal's one registration with the relay, moved from QuickBooks' setup into
// the core so a club with no QuickBooks can use the shared Square app (Stripe connects only with the club's own key,
// issue #236). Against the Square stub, which stands in for Square and for Boosters Rocket Connect (its Square routes and the registration's check): a club with
// Square on and QuickBooks off registers here, then connects Square through the relay, and while it is connected the
// key and the id stay as they are. Nothing here reaches the real relay: its address is replaced from outside.
const stubBase = vi.hoisted(() => ({ url: "" }));
vi.mock("@/plugins/square/hosts", () => ({ squareHosts: () => ({ api: stubBase.url, authorize: `${stubBase.url}/oauth2/authorize` }) }));
vi.mock("@/lib/connect/address", () => ({ connectRelayUrl: () => stubBase.url }));

import { asStaff, pageOutcome, redirectOf, renderPage, signedOut } from "../helpers/signed-in";
import { db } from "@/lib/db/client";
import { auditLog, qboRelay, setting, squareConnection, stripeConnection } from "@/lib/db/schema";
import { secretBox } from "@/lib/crypto/secret-box";
import { AccessDenied } from "@/lib/guards";
import { CONNECT_KEY_AAD, signedRelayPost } from "@/lib/connect/relay";
import { registrationHolds } from "@/lib/connect/registration";
import { connectHolders, pluginOn, settingsOff } from "@/plugins";
import { checkConnectAction, makeConnectKeyAction, saveConnectPortalIdAction } from "@/app/staff/(app)/settings/connect/actions";
import ConnectSettingsPage from "@/app/staff/(app)/settings/connect/page";
import IntegrationsPage from "@/app/staff/(app)/settings/integrations/page";
import QuickBooksSetupPage from "@/app/staff/(app)/settings/quickbooks/setup/page";
import SquareSettingsPage from "@/app/staff/(app)/settings/square/page";
import { beginSquareConnectAction } from "@/plugins/square/actions";
import { GET as squareCallback } from "@/app/api/square/callback/route";
import { resetDb, seedStaff } from "../helpers/db";
import { startSquareStub, STUB_MERCHANT, STUB_PORTAL_ID, type SquareStub } from "../helpers/square-stub";

let stub: SquareStub;
beforeAll(async () => { stub = await startSquareStub(); stubBase.url = stub.base; });
afterAll(() => stub.close());

let admin: Awaited<ReturnType<typeof seedStaff>>;
const form = (o: Record<string, string> = {}) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.append(k, v); return f; };
const row = async () => (await db.select().from(qboRelay))[0];
const audits = (action: string) => db.select().from(auditLog).where(eq(auditLog.action, action)).orderBy(asc(auditLog.id));
const privateKey = async () => { const r = (await row())!; return secretBox().open({ ciphertext: r.privateKeyCiphertext, keyId: r.privateKeyKeyId }, CONNECT_KEY_AAD); };

/** The club's store in Square, Square on and QuickBooks off: a club with no books. */
async function squareOnly(): Promise<void> {
  await db.insert(setting).values({ key: "store.where", value: { where: "square" } }).onConflictDoUpdate({ target: setting.key, set: { value: { where: "square" } } });
  await db.insert(setting).values({ key: "plugins.on", value: ["square"] }).onConflictDoUpdate({ target: setting.key, set: { value: ["square"] } });
}

beforeEach(async () => {
  await resetDb();
  signedOut();
  stub.reset();
  admin = await seedStaff({ email: "admin@club.org", name: "Dana Lee", admin: true });
  await squareOnly();
  asStaff(admin);
});

describe("Boosters Rocket Connect with Square on and QuickBooks off", () => {
  it("registers here, then connects Square through the relay", async () => {
    expect(await pluginOn("quickbooks")).toBe(false);
    // QuickBooks' setup, where the registration was made before, isn't there for this club.
    expect(await pageOutcome(QuickBooksSetupPage, { searchParams: { step: "app" } })).toEqual({ notFound: true });
    // The core's item is: a row of Integrations, and its own page.
    expect(await settingsOff()).toContain("quickbooks");
    const integrations = await renderPage(IntegrationsPage);
    expect(integrations).toContain('data-integration="connect"');
    expect(integrations).toContain("Not registered");
    // It names QuickBooks and Square, the services that connect through it: Stripe connects only with the club's own key (issue #236).
    expect(integrations).toContain("Lets QuickBooks and Square connect through Boosters Rocket");
    let page = await renderPage(ConnectSettingsPage);
    expect(page).toContain("Boosters Rocket Connect");
    expect(page).toContain("Register this portal once, and QuickBooks and Square can connect through Boosters Rocket");
    expect(page).toContain("Boosters Rocket connects the portal to QuickBooks and Square once it knows this portal.");
    expect(page).not.toContain("Stripe");
    expect(page).toContain("Not registered yet");
    expect(page).toContain("Make this portal&#x27;s key");
    // Square, before the registration: it says where to register.
    expect(await renderPage(SquareSettingsPage)).toContain('href="/staff/settings/connect"');

    expect(await makeConnectKeyAction(form())).toEqual({ ok: true, message: "This portal's key is made." });
    const made = (await row())!;
    expect(made).toMatchObject({ keyMadeBy: admin.id, portalId: null });
    page = await renderPage(ConnectSettingsPage);
    expect(page).toContain("Waiting for the id");
    expect(page).toContain(made.publicKey);
    expect(page).not.toContain(await privateKey());

    // Boosters Rocket's owner registers the public key and emails back the id.
    stub.relay.publicKey = made.publicKey;
    expect(await saveConnectPortalIdAction(form({ portalId: STUB_PORTAL_ID }))).toEqual({
      ok: true, message: "The portal id is saved.", check: { answer: "registered", name: "Stub Band Boosters", environments: ["production"] },
    });
    expect(await checkConnectAction()).toEqual({ ok: true, check: { answer: "registered", name: "Stub Band Boosters", environments: ["production"] } });
    page = await renderPage(ConnectSettingsPage);
    expect(page).toContain("Ready to connect");
    // The next step is a button: Square is on and not connected yet, QuickBooks is off.
    expect(page).toMatch(/<a[^>]*href="\/staff\/settings\/square"[^>]*>Connect Square<\/a>/);
    expect(page).not.toContain("Connect QuickBooks");

    // Audited under the Integrations page's permission, naming the key by its first 8 characters only.
    const [key] = await audits("settings.quickbooks.relay.key_made");
    expect(key).toMatchObject({ permission: "Settings.Integrations.ReadWrite", targetType: "qbo_relay", targetId: "singleton", after: { publicKey: made.publicKey.slice(0, 8), portalId: null } });
    expect((await audits("settings.quickbooks.relay.portal_id"))[0]).toMatchObject({ permission: "Settings.Integrations.ReadWrite", after: { portalId: STUB_PORTAL_ID } });
    for (const a of await db.select().from(auditLog)) expect(JSON.stringify(a)).not.toContain(await privateKey());

    // Square connects through the relay, signed with this registration.
    const go = await redirectOf(beginSquareConnectAction());
    expect(go?.startsWith(`${stub.base}/v1/square/connect/go/`)).toBe(true);
    const asked = stub.relay.started[0]!;
    stub.relay.issued.set("redemption-code-00000001", { portalState: asked.portal_state, environment: "production" });
    const back = await squareCallback(new Request(`http://localhost/api/square/callback?code=redemption-code-00000001&state=${encodeURIComponent(asked.portal_state)}`));
    expect(back.headers.get("cache-control")).toBe("no-store");
    expect((await db.select().from(squareConnection))[0]).toMatchObject({ tokenMode: "relay", merchantId: STUB_MERCHANT });
    expect(stub.calls.filter((c) => c.path.startsWith("/v1/")).every((c) => c.headers["x-brc-portal"] === STUB_PORTAL_ID)).toBe(true);

    // While Square holds tokens the relay knows by this key and id, neither changes, and the page says where to disconnect.
    expect(await registrationHolds()).toMatchObject([{ name: "Square", held: "connected", settings: { href: "/staff/settings/square" } }]);
    expect(await makeConnectKeyAction(form({ replace: "yes" }))).toEqual({
      ok: false, errors: ["Square is connected through Boosters Rocket with this key. Disconnect first, from Square settings, then make a new key."],
    });
    expect(await saveConnectPortalIdAction(form({ portalId: "brp_another0portal01" }))).toEqual({
      ok: false, errors: ["Square is connected through Boosters Rocket under this portal id. Disconnect first, from Square settings, then change the id."],
    });
    expect(await row()).toMatchObject({ publicKey: made.publicKey, portalId: STUB_PORTAL_ID });
    page = await renderPage(ConnectSettingsPage);
    expect(page).toContain("Using this registration");
    expect(page).toContain("Open Square settings");
    expect(page).not.toContain("Replace this portal&#x27;s key");
    expect(page).not.toContain(">Connect Square<");
    expect(page).toContain("The portal id and key can&#x27;t change while Square is connected, or being connected, through Boosters Rocket.");
  });

  it("stores no Square tokens redeemed under a registration replaced while the connect was under way", async () => {
    expect(await makeConnectKeyAction(form())).toMatchObject({ ok: true });
    stub.relay.publicKey = (await row())!.publicKey;
    expect(await saveConnectPortalIdAction(form({ portalId: STUB_PORTAL_ID }))).toMatchObject({ ok: true });
    await redirectOf(beginSquareConnectAction());
    const asked = stub.relay.started[0]!;
    stub.relay.issued.set("redemption-code-00000001", { portalState: asked.portal_state, environment: "production" });
    // The state is spent before the redemption, so nothing holds the key while the seller is read: it is replaced then.
    let replaced: unknown = null;
    stub.beforeSellerRead = async () => { replaced = await makeConnectKeyAction(form({ replace: "yes" })); };
    await squareCallback(new Request(`http://localhost/api/square/callback?code=redemption-code-00000001&state=${encodeURIComponent(asked.portal_state)}`));
    expect(replaced).toMatchObject({ ok: true });
    expect((await row())!.portalId).toBeNull();
    // The tokens were redeemed under the old key: kept now, the relay would know them under a registration that is gone.
    expect((await db.select().from(squareConnection))[0]).toMatchObject({ tokenMode: null, merchantId: null, accessTokenCiphertext: null });
    expect((await audits("square.connect.refused")).map((a) => (a.after as { reason: string }).reason)).toEqual(["state"]);
    expect(await audits("store.connected")).toEqual([]);
  });

  it("holds the key while a Square connect is in progress, and never for Stripe, which connects only with the club's own key (issue #236)", async () => {
    expect(await makeConnectKeyAction(form())).toMatchObject({ ok: true });
    const sealed = secretBox().seal("sk_live_stubkey0000000000", "stripe:key");
    await db.insert(stripeConnection).values({ way: "own", accountId: "acct_stub0001", livemode: true, keyCiphertext: sealed.ciphertext, keyKeyId: sealed.keyId });
    expect(connectHolders().map((h) => h.key)).not.toContain("stripe");
    expect(await makeConnectKeyAction(form({ replace: "yes" }))).toMatchObject({ ok: true });
    await db.delete(stripeConnection);
    await db.insert(squareConnection).values({ stateHash: "h".repeat(64), stateMode: "relay", stateEnvironment: "production", stateStaffUserId: admin.id, stateExpiresAt: new Date(Date.now() + 5 * 60_000) });
    const refused = await makeConnectKeyAction(form({ replace: "yes" }));
    expect(refused).toEqual({ ok: false, errors: ["A connect through Boosters Rocket is in progress. Finish it, or wait 5 minutes, then try again."] });
    // Once the connect's state has expired, the key may be replaced, and the saved id is cleared with it.
    await db.update(squareConnection).set({ stateExpiresAt: new Date(Date.now() - 1000) });
    expect(await makeConnectKeyAction(form({ replace: "yes" }))).toMatchObject({ ok: true });
    expect((await row())!.portalId).toBeNull();
  });

  it("signs only for one of the relay's own routes", async () => {
    expect(await makeConnectKeyAction(form())).toMatchObject({ ok: true });
    await db.update(qboRelay).set({ portalId: STUB_PORTAL_ID });
    // Appended to the relay's origin, anything else could name another host (`@elsewhere`) or climb out of /v1/.
    for (const path of ["@evil.example/v1/x", "/v1/../admin", "//evil.example/v1/x", "/v2/square/token/refresh", "/v1/square/connect/start?x=1", ""]) {
      await expect(signedRelayPost(path, {}, { mark: "none" }), path).rejects.toThrow("Not a Boosters Rocket Connect route.");
    }
    expect(stub.calls).toEqual([]);
  });

  it("is refused to staff who don't hold the Integrations page's permission, and reads only the form's own fields", async () => {
    expect(await makeConnectKeyAction(form({ replace: "no" }))).toEqual({ ok: false, errors: ["That didn't go through. Reload the page and try again."] });
    expect(await makeConnectKeyAction(form({ portalId: STUB_PORTAL_ID }))).toEqual({ ok: false, errors: ["That didn't go through. Reload the page and try again."] });
    expect(await makeConnectKeyAction("replace")).toEqual({ ok: false, errors: ["That didn't go through. Reload the page and try again."] });
    expect(await row()).toBeUndefined();
    const helper = await seedStaff({ email: "helper@club.org", name: "Sam Helper" });
    asStaff(helper);
    await expect(makeConnectKeyAction(form())).rejects.toBeInstanceOf(AccessDenied);
    await expect(saveConnectPortalIdAction(form({ portalId: STUB_PORTAL_ID }))).rejects.toBeInstanceOf(AccessDenied);
    await expect(checkConnectAction()).rejects.toBeInstanceOf(AccessDenied);
    expect(await row()).toBeUndefined();
    expect(await pageOutcome(ConnectSettingsPage)).toEqual({ redirect: "/refused" });
  });
});
