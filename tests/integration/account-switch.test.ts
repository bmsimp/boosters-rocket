import { beforeEach, describe, expect, it } from "vitest";
import { asParent, asStaff, pageOutcome, renderPage, signedOut } from "../helpers/signed-in";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { auditLog, authProvider, parent, parentAuthSession, parentConnectedAccount, rateLimitEvent, setting } from "@/lib/db/schema";
import { removeProvider } from "@/lib/auth/providers";
import { accountCountChanged, accountUnreadable, switchAccounts, usingOnly } from "@/lib/parents/account-switch";
import { ACCOUNTS_ON_KEY, accountsOn } from "@/lib/parents/accounts-on";
import { ACCOUNT_CANCELLED, ACCOUNT_REFUSED, SIGNIN_LEDE, SIGNIN_LEDE_ACCOUNTS, TOO_MANY_TRIES } from "@/lib/parents/signin-copy";
import { ACCOUNT_COPY } from "@/lib/parents/signin-settings-copy";
import { healthReport } from "@/lib/health/report";
import { switchParentProviderAction } from "@/app/staff/(app)/settings/parent-provider-actions";
import { SavedAnswer } from "@/app/staff/(app)/settings/parent-provider-form";
import GooglePage from "@/app/staff/(app)/settings/parent-google/page";
import GoogleSetupPage from "@/app/staff/(app)/settings/parent-google/setup/page";
import MicrosoftPage from "@/app/staff/(app)/settings/parent-microsoft/page";
import IntegrationsPage from "@/app/staff/(app)/settings/integrations/page";
import SignInPage from "@/app/sign-in/page";
import FamilyPage from "@/app/(parent)/family/page";
import SigninSettingsPage from "@/app/(parent)/family/sign-in/page";
import { parentProviderRow } from "@/app/staff/(app)/settings/statuses";
import { resetDb, seedGuardianInFamily, seedParent, seedStaff, seedWorkingMail } from "../helpers/db";
import { SIGNINS_ON, seedParentSettings } from "../helpers/roster-cache";
import { proveRecently, seedSignedInParent } from "../helpers/parent";
import { seedPassword } from "../helpers/signin-links";
import { seedPasskey } from "../helpers/passkey";
import { providersOn, seedConnectedAccount, switchProviders } from "../helpers/connected-accounts";

/** The club's switch for parents' Google and Microsoft sign-in (the spec of 2026-12-21, slice 3; issue #423), and what each page then says. */
const textOf = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").replace(/&#x27;/g, "'");
const audits = async (action: string) => db.select().from(auditLog).where(eq(auditLog.action, action));
const CHANGE = "settings.parent_accounts.change";
let admin: Awaited<ReturnType<typeof seedStaff>>, op: Parameters<typeof switchAccounts>[3];

/** Someone who can sign in, with these ways in. */
let n = 0;
async function someone(ways: { password?: boolean; passkey?: boolean; accounts?: ("google" | "microsoft")[] }) {
  const p = await seedParent({ name: `P${++n}`, email: `p${n}@example.com` });
  await seedGuardianInFamily({ parentId: p.id, familyQboId: `F${n}` });
  if (ways.password) await seedPassword(p.authUserId, "a long enough password here");
  if (ways.passkey) await seedPasskey(p.id);
  for (const provider of ways.accounts ?? []) await seedConnectedAccount(p.id, { provider });
  return p;
}

beforeEach(async () => {
  await resetDb();
  await seedWorkingMail(); await seedParentSettings(SIGNINS_ON);
  await providersOn("google", "microsoft"); await switchProviders();
  admin = await seedStaff({ email: "admin@example.org", name: "Ada Admin", admin: true });
  op = { actor: { door: "staff", id: admin.id, label: admin.email }, ip: null, permission: "Settings.SignIn.ReadWrite" };
  asStaff(admin);
});

describe("the switch", () => {
  it("turns each on and off, audited with before and after, and records nothing for a press that changes nothing", async () => {
    expect(await switchParentProviderAction("parent-google", true, null)).toEqual({ ok: true, message: "Google for parents is on." });
    expect(await switchParentProviderAction("parent-microsoft", true, null)).toEqual({ ok: true, message: "Microsoft for parents is on." });
    expect(await switchParentProviderAction("parent-microsoft", true, null)).toMatchObject({ ok: true });
    expect(await accountsOn()).toEqual({ google: true, microsoft: true });
    expect(await switchParentProviderAction("parent-google", false, 0)).toEqual({ ok: true, message: "Google for parents is off." });
    expect(await accountsOn()).toEqual({ google: false, microsoft: true });
    const rows = await db.select().from(auditLog).where(eq(auditLog.action, CHANGE)).orderBy(auditLog.id);
    expect(rows.map((r) => [r.before, r.after])).toEqual([
      [{ google: false, microsoft: false }, { google: true, microsoft: false }],
      [{ google: true, microsoft: false }, { google: true, microsoft: true }],
      [{ google: true, microsoft: true }, { google: false, microsoft: true, usedOnlyThis: 0 }],
    ]);
    expect(rows[0]).toMatchObject({ actorId: admin.id, permission: "Settings.SignIn.ReadWrite", targetId: ACCOUNTS_ON_KEY });
  });

  it("takes only the parents' keys, a yes or a no, and a count", async () => {
    for (const [key, on, shown] of [["staff-google", true, null], [7, true, null], ["parent-google", "yes", null], ["parent-google", false, "0"], ["parent-google", false, 1.5]]) {
      expect(await switchParentProviderAction(key as string, on as boolean, shown as number)).toEqual({ ok: false, errors: ["Unknown sign-in."] });
    }
    expect(await audits(CHANGE)).toEqual([]);
  });

  it("turns on only an app that is saved and that this server can read", async () => {
    await db.update(authProvider).set({ secretKeyId: "deadbeef" }).where(eq(authProvider.key, "parent-google"));
    expect(await switchAccounts("google", true, null, op)).toEqual({ ok: false, errors: [accountUnreadable("Google")] });
    await db.delete(authProvider);
    expect(await switchAccounts("microsoft", true, null, op)).toEqual({ ok: false, errors: [accountUnreadable("Microsoft")] });
    expect(await accountsOn()).toEqual({ google: false, microsoft: false });
    expect(await audits(CHANGE)).toEqual([]);
  });

  it("two at once lose neither", async () => {
    expect(await Promise.all([switchAccounts("google", true, null, op), switchAccounts("microsoft", true, null, op)])).toEqual([{ ok: true }, { ok: true }]);
    expect(await accountsOn()).toEqual({ google: true, microsoft: true });
    await Promise.all([switchAccounts("google", false, 0, op), switchAccounts("microsoft", false, 0, op)]);
    expect(await accountsOn()).toEqual({ google: false, microsoft: false });
    expect(await audits(CHANGE)).toHaveLength(4);
  });

  it("changes nothing when its audit row can't be written", async () => {
    const { sql } = await import("drizzle-orm");
    await db.execute(sql`ALTER TABLE audit_log ADD CONSTRAINT no_more CHECK (action <> ${sql.raw(`'${CHANGE}'`)}) NOT VALID`);
    try { await expect(switchAccounts("google", true, null, op)).rejects.toThrow(); }
    finally { await db.execute(sql`ALTER TABLE audit_log DROP CONSTRAINT no_more`); }
    expect(await accountsOn()).toEqual({ google: false, microsoft: false });
  });

  it("turning off keeps every connection and session, and refuses when the count it was shown has changed", async () => {
    await switchProviders("google", "microsoft");
    const p = await someone({ accounts: ["google"] });
    await db.insert(parentAuthSession).values({ id: crypto.randomUUID(), userId: p.authUserId, token: "t", expiresAt: new Date(Date.now() + 86_400_000) });
    for (const shown of [0, 2, null]) expect(await switchAccounts("google", false, shown, op)).toEqual({ ok: false, errors: [accountCountChanged("Google")] });
    expect(await accountsOn()).toEqual({ google: true, microsoft: true });
    expect(await audits(CHANGE)).toEqual([]);
    expect(await switchAccounts("google", false, 1, op)).toEqual({ ok: true });
    expect((await audits(CHANGE))[0]!.after).toMatchObject({ usedOnlyThis: 1 });
    expect(await db.select().from(parentConnectedAccount)).toHaveLength(1);
    expect(await db.select().from(parentAuthSession)).toHaveLength(1);
  });

  it("an app that is on can't be removed until it is turned off", async () => {
    await switchProviders("google");
    expect(await removeProvider("parent-google", op)).toEqual({ ok: false, errors: ["Turn off Google for parents first."] });
    expect(await db.select().from(authProvider).where(eq(authProvider.key, "parent-google"))).toHaveLength(1);
    expect((await audits("setup.provider.remove.refused")).map((r) => r.after)).toEqual([{ reason: "on_for_parents" }]);
    await switchProviders();
    expect(await removeProvider("parent-google", op)).toMatchObject({ ok: true });
  });
});

describe("who uses only this", () => {
  it("counts people who can sign in, have it connected, and have no password, passkey or other account that is on", async () => {
    await switchProviders("google", "microsoft");
    await someone({ accounts: ["google"] });
    await someone({ accounts: ["google"], password: true });
    await someone({ accounts: ["google"], passkey: true });
    await someone({ accounts: ["google", "microsoft"] });
    await someone({ password: true });
    const blocked = await someone({ accounts: ["google"] });
    await db.update(parent).set({ blocked: true }).where(eq(parent.id, blocked.id));
    expect([await usingOnly("google"), await usingOnly("microsoft")]).toEqual([1, 0]);
    // With Microsoft off, the one who has both uses only Google too.
    await switchProviders("google");
    expect(await usingOnly("google")).toBe(2);
  });
});

describe("the provider's page, its row and Health", () => {
  it("off: one button turns it on, and nothing says it comes later; on: says parents see the button", async () => {
    for (const p of [GooglePage, MicrosoftPage]) {
      const html = await renderPage(p), name = p === GooglePage ? "Google" : "Microsoft";
      expect(textOf(html)).toContain(`Parents don't see a ${name} button on the sign-in page.`);
      expect(textOf(html)).toContain(`Turn on ${name} for parents`);
      expect(textOf(html)).not.toMatch(/later portal update|won't see/);
    }
    await switchProviders("google");
    const html = textOf(await renderPage(GooglePage));
    expect(html).toContain("Parents see a Google button on the sign-in page.");
    expect(html).toContain("Turn off Google for parents");
    expect((await parentProviderRow("parent-google")).status).toEqual({ tone: "done", words: "On" });
    expect((await parentProviderRow("parent-microsoft")).status).toEqual({ tone: "neutral", words: "Off" });
    expect(textOf(await renderPage(IntegrationsPage))).not.toMatch(/won't see|later portal update/);
    const steps = textOf(await renderPage(GoogleSetupPage));
    expect(steps).toContain("To remove it, turn off Google for parents first.");
    expect(steps).not.toMatch(/deletes the saved values/);
  });

  it("the confirm says how many use only this, and at Strict what to send them", async () => {
    await switchProviders("google");
    const { TurnOffParentProvider } = await import("@/app/staff/(app)/settings/parent-provider-form");
    const { ParentProviderView } = await import("@/app/staff/(app)/settings/parent-provider");
    /** What the page hands its confirm, found in what it draws. */
    const consequence = async () => {
      let found: string | undefined;
      const walk = (x: unknown): void => {
        if (Array.isArray(x)) return x.forEach(walk);
        const el = x as { type?: unknown; props?: Record<string, unknown> } | null;
        if (!el || typeof el !== "object" || !el.props) return;
        if (el.type === TurnOffParentProvider) found = el.props.consequence as string;
        walk(el.props.children);
      };
      walk(await ParentProviderView({ of: "parent-google" }));
      return found;
    };
    expect(await consequence()).toBe("Parents who use it will sign in another way.");
    await someone({ accounts: ["google"] });
    expect(await consequence()).toBe("1 parent uses only this. They'll need to set up a password.");
    for (let i = 0; i < 3; i++) await someone({ accounts: ["google"] });
    expect(await consequence()).toBe("4 parents use only this. They'll need to set up a password.");
    await seedParentSettings({ level: "strict" });
    expect(await consequence()).toBe("4 parents use only this. They'll need to set up a password. Send each of them a new welcome email.");
  });

  it("on with an app this server can't read: no button for parents, and the page, its row and Health say so", async () => {
    await switchProviders("google");
    const line = async () => (await healthReport()).find((l) => l.key === "parents")!;
    expect((await line()).says).toContain("A Google or Microsoft account they've connected works in place of the password.");
    await db.update(authProvider).set({ secretKeyId: "deadbeef" }).where(eq(authProvider.key, "parent-google"));
    expect(textOf(await renderPage(GooglePage))).toContain("Parents don't see a Google button until this server can read the app again.");
    const health = await line();
    expect(health.state).toBe("attention");
    expect(health.says).not.toMatch(/works in place/);
    expect(health.notes.join(" ")).toMatch(/^Google for parents: /);
    expect(health.fix).toEqual({ href: "/staff/settings/parent-google", label: "Open Google for parents" });
    await switchProviders();
    expect((await line()).notes).toEqual([]);
    expect((await line()).says).not.toMatch(/Google/);
  });
});

describe("/sign-in", () => {
  const page = async (query: Record<string, string | string[]> = {}) => { signedOut(); return textOf(await renderPage(SignInPage, { searchParams: query })); };

  it("has a button for each provider that is on and readable, between Sign in and the passkey, and the first line that names accounts", async () => {
    const off = await page();
    expect(off).toContain(SIGNIN_LEDE); expect(off).not.toMatch(/Sign in with (Google|Microsoft)/);
    await switchProviders("google", "microsoft");
    const on = await page();
    expect(on).toContain(SIGNIN_LEDE_ACCOUNTS); expect(on).not.toContain(SIGNIN_LEDE);
    const at = ["Password", "Sign in with Google", "Sign in with Microsoft", "Sign in with a passkey", "Set up or reset my password"].map((w) => on.indexOf(w));
    expect(at.every((x) => x > 0)).toBe(true); expect([...at].sort((x, y) => x - y)).toEqual(at);
    await db.update(authProvider).set({ secretKeyId: "deadbeef" }).where(eq(authProvider.key, "parent-google"));
    const one = await page();
    expect(one).not.toContain("Sign in with Google"); expect(one).toContain("Sign in with Microsoft");
  });

  it("says a refusal once, above the form with the way to a password, a Cancel's own words, and nothing for a word it doesn't know", async () => {
    await switchProviders("google");
    const refused = await page({ account: "refused" });
    expect(refused.split(ACCOUNT_REFUSED)).toHaveLength(2);
    expect(refused.indexOf(ACCOUNT_REFUSED)).toBeLessThan(refused.indexOf("Email"));
    expect(refused.indexOf("Set up or reset my password")).toBeLessThan(refused.indexOf("Sign in with Google"));
    expect(refused).not.toContain(SIGNIN_LEDE_ACCOUNTS);
    expect(await page({ account: "cancelled" })).toContain(ACCOUNT_CANCELLED);
    expect(await page({ account: "busy" })).toContain(TOO_MANY_TRIES);
    for (const account of ["blocked", "<script>", "", ["refused", "refused"]]) expect(await page({ account })).toBe(await page());
  });

  it("writes nothing when it is opened, whatever its address says", async () => {
    await switchProviders("google");
    await db.delete(auditLog);
    for (const account of ["refused", "app", "passkey"]) await page({ account, next: "/forms" });
    expect(await db.select().from(auditLog)).toEqual([]);
    expect(await db.select().from(rateLimitEvent)).toEqual([]);
    expect(await db.select().from(parentAuthSession)).toEqual([]);
  });
});

describe("the answer to saving an app", () => {
  it("says it is still off, with the way to turn it on, and nothing more once it is on", () => {
    const said = (on: boolean) => renderToStaticMarkup(createElement(SavedAnswer, { providerKey: "parent-google", on, replaced: false }));
    expect(textOf(said(false))).toContain("Checked and saved. Parents can't use it until you turn it on.");
    expect(said(false)).toContain('href="/staff/settings/parent-google"'); expect(textOf(said(false))).toContain("Go to Google for parents");
    expect(textOf(said(true))).toContain("Checked and saved."); expect(said(true)).not.toMatch(/until you turn it on|href/);
  });
});

describe("a parent's own pages", () => {
  it("say a connected account works too only while it does, and that the club turned it off while it doesn't", async () => {
    const { identity } = await seedSignedInParent();
    const { parentId } = identity;
    await proveRecently(identity); // gives them a password
    await seedConnectedAccount(parentId); await switchProviders("google");
    signedOut(); asParent(identity);
    const says = "You sign in with this address and your password, or with your Google account.";
    for (const p of [FamilyPage, SigninSettingsPage]) {
      const html = textOf(await renderPage(p));
      expect(html).toContain(says); expect(html).not.toContain(ACCOUNT_COPY.offForNow("Google"));
    }
    // On, with an app this server can't read: the card offers nothing the sign-in page hasn't got.
    const [saved] = await db.select().from(authProvider).where(eq(authProvider.key, "parent-google"));
    await db.update(authProvider).set({ secretKeyId: "deadbeef" }).where(eq(authProvider.key, "parent-google"));
    const broken = textOf(await renderPage(SigninSettingsPage));
    expect(broken).toContain("Google sign-in isn't working right now."); expect(broken).not.toContain("instead of your password"); expect(broken).not.toContain(says);
    await db.update(authProvider).set({ secretKeyId: saved!.secretKeyId }).where(eq(authProvider.key, "parent-google"));
    await db.delete(setting).where(eq(setting.key, ACCOUNTS_ON_KEY));
    expect(textOf(await renderPage(FamilyPage))).not.toContain(says);
    const off = textOf(await renderPage(SigninSettingsPage));
    expect(off).not.toContain(says); expect(off).toContain("The club has turned Google sign-in off for now.");
    expect(await pageOutcome(SigninSettingsPage)).toHaveProperty("html");
  });
});
