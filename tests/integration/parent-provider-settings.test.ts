import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { asParent, asStaff, pageOutcome, renderPage } from "../helpers/signed-in";

import { desc, eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { auditLog, authProvider, providerCertificate, role, roleAssignment, roleRule } from "@/lib/db/schema";
import { loadProviders, parentProviderSummaries, parseProviderForm, providerSummaries, providersVersion, removeProvider, saveProvider, workingWays } from "@/lib/auth/providers";
import { certificateRows, getOrCreatePendingCertificate } from "@/lib/auth/certificates";
import { secretBox } from "@/lib/crypto/secret-box";
import { AccessDenied } from "@/lib/guards";
import GooglePage from "@/app/staff/(app)/settings/parent-google/page";
import GoogleSetupPage from "@/app/staff/(app)/settings/parent-google/setup/page";
import MicrosoftPage from "@/app/staff/(app)/settings/parent-microsoft/page";
import MicrosoftSetupPage from "@/app/staff/(app)/settings/parent-microsoft/setup/page";
import IntegrationsPage from "@/app/staff/(app)/settings/integrations/page";
import {
  discardParentCertificateReplacementAction, removeParentProviderAction, saveParentProviderAction, startParentCertificateReplacementAction,
} from "@/app/staff/(app)/settings/parent-provider-actions";
import { parentProviderRow, systemStatuses } from "@/app/staff/(app)/settings/statuses";
import { settingsItems } from "@/app/staff/(app)/settings/sections";
import { PERMISSIONS } from "@/lib/permissions/registry";
import { SecretExpiryWarning } from "@/app/staff/(app)/secret-expiry";
import { resetDb, seedProvider, seedStaff } from "../helpers/db";
import { seedSignedInParent } from "../helpers/parent";

/** The club's Google and Microsoft apps for parents (issue 311, slice 1 of the design of 2026-12-21): Settings only. */
const T = "0f8fad5b-d9cb-469f-a165-70867728950e";
const C = "11111111-2222-3333-4444-555555555555";
const G = "parents.apps.googleusercontent.com";
const SECRET = "google-secret-do-not-show";
const PAGES = [GooglePage, GoogleSetupPage, MicrosoftPage, MicrosoftSetupPage];
const DAY = 86_400_000;

const form = (fields: Record<string, string>) => { const f = new FormData(); for (const [k, v] of Object.entries(fields)) f.set(k, v); return f; };
const textOf = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").replace(/&#x27;/g, "'");
const audits = () => db.select().from(auditLog).orderBy(auditLog.id);
const actionsWritten = async () => (await audits()).map((a) => a.action);

/** What Google or Microsoft answers, and what they were sent. */
let answer: () => Response;
const asked: { url: string; body: URLSearchParams }[] = [];
const googleTakesIt = () => Response.json({ error: "invalid_grant" }, { status: 400 });
let admin: Awaited<ReturnType<typeof seedStaff>>;

beforeEach(async () => {
  await resetDb();
  asked.length = 0; answer = googleTakesIt;
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => { asked.push({ url, body: new URLSearchParams(String(init?.body)) }); return answer(); });
  admin = await seedStaff({ email: "admin@example.org", name: "Ada Admin", admin: true });
  asStaff(admin);
});
afterEach(() => { vi.unstubAllGlobals(); });

describe("who may set up the parents' apps", () => {
  it("refuses everyone but an Admin, however wide their role, on every page and action", async () => {
    const helper = await seedStaff({ email: "helper@example.org" });
    const [r] = await db.insert(role).values({ key: "helper", name: "Helper" }).returning();
    await db.insert(roleRule).values({ roleId: r!.id, kind: "include", pattern: "*" });
    await db.insert(roleAssignment).values({ roleId: r!.id, staffUserId: helper.id });
    asStaff(helper);
    for (const p of PAGES) expect(await pageOutcome(p)).toEqual({ redirect: "/refused" });
    // Each press is made as it is looked at: one refused before anyone awaits it is an unhandled rejection.
    const presses = [() => saveParentProviderAction("parent-google", form({ clientId: G, secret: SECRET })), () => removeParentProviderAction("parent-google"),
      () => startParentCertificateReplacementAction("parent-microsoft"), () => discardParentCertificateReplacementAction("parent-microsoft")];
    for (const press of presses) await expect(press()).rejects.toBeInstanceOf(AccessDenied);
    expect(asked).toEqual([]);
    expect(await db.select().from(authProvider)).toHaveLength(0);
  });

  it("sends a parent to the staff door, and refuses their press", async () => {
    asStaff(admin);
    const { identity } = await seedSignedInParent();
    const { signedOut } = await import("../helpers/signed-in");
    signedOut(); asParent(identity);
    for (const p of PAGES) expect(await pageOutcome(p)).toEqual({ redirect: "/staff/sign-in" });
    await expect(saveParentProviderAction("parent-google", form({ clientId: G, secret: SECRET }))).rejects.toBeInstanceOf(AccessDenied);
  });

  it("takes only the parents' keys, and refuses values of the wrong type or size before asking anyone", async () => {
    await seedProvider("staff-google", { clientId: "staff.apps.googleusercontent.com" });
    for (const key of ["staff-google", "staff-microsoft", "nope", 7 as unknown as string]) {
      expect(await saveParentProviderAction(key, form({ clientId: G, secret: SECRET }))).toEqual({ ok: false, errors: ["Unknown sign-in."] });
      expect(await removeParentProviderAction(key)).toEqual({ ok: false, errors: ["Unknown sign-in."] });
      expect(await startParentCertificateReplacementAction(key)).toEqual({ ok: false, errors: ["Unknown sign-in."] });
      expect(await discardParentCertificateReplacementAction(key)).toEqual({ ok: false, errors: ["Unknown sign-in."] });
    }
    expect(await saveParentProviderAction("parent-google", { clientId: G } as unknown as FormData)).toMatchObject({ ok: false });
    expect(await saveParentProviderAction("parent-google", form({ clientId: G, secret: "x".repeat(1025) }))).toMatchObject({ ok: false });
    expect(asked).toEqual([]);
    expect((await providerSummaries()).map((s) => s.key)).toEqual(["staff-google"]);
  });
});

describe("Google for parents", () => {
  it("checks, seals and saves, audited in words that hold no secret, and sends the secret to no page", async () => {
    expect(await saveParentProviderAction("parent-google", form({ clientId: G, secret: SECRET, secretExpiresAt: "2028-11-08" }))).toEqual({ ok: true });
    expect(asked.map((a) => a.url)).toEqual(["https://oauth2.googleapis.com/token"]);
    const [row] = await db.select().from(authProvider);
    expect(row).toMatchObject({ key: "parent-google", config: { clientId: G }, updatedBy: admin.id });
    expect(JSON.stringify(row)).not.toContain(SECRET);
    // Sealed to its own key: the staff app's name can't open it.
    const sealed = { ciphertext: row!.secretCiphertext!, keyId: row!.secretKeyId! };
    expect(secretBox().open(sealed, "parent-google")).toBe(SECRET);
    expect(() => secretBox().open(sealed, "staff-google")).toThrow();
    const written = await audits();
    expect(written).toHaveLength(1);
    expect(written[0]).toMatchObject({ action: "setup.provider.save", permission: "Settings.SignIn.ReadWrite", actorId: admin.id, targetId: "parent-google",
      after: { clientId: G, secretChanged: true, secretExpiresAt: "2028-11-08T00:00:00.000Z" } });
    expect(JSON.stringify(written)).not.toContain(SECRET);
    for (const p of [GooglePage, GoogleSetupPage, IntegrationsPage]) expect(await renderPage(p)).not.toContain(SECRET);
    expect(JSON.stringify(await parentProviderSummaries())).not.toContain(SECRET);
  });

  it("saves nothing Google refuses, and records the refusal without the secret", async () => {
    answer = () => Response.json({ error: "invalid_client", error_description: "Unauthorized" }, { status: 401 });
    expect(await saveParentProviderAction("parent-google", form({ clientId: G, secret: SECRET })))
      .toEqual({ ok: false, errors: ["Google refused the client secret. Copy it again, or add a new one on the client's page. Nothing was saved."] });
    expect(await db.select().from(authProvider)).toHaveLength(0);
    const written = await audits();
    expect(written).toMatchObject([{ action: "setup.provider.save.refused", targetId: "parent-google", after: { reason: "check_failed" } }]);
    expect(JSON.stringify(written)).not.toContain(SECRET);
  });

  it("keeps the saved secret when it is left blank, checking with it", async () => {
    await saveParentProviderAction("parent-google", form({ clientId: G, secret: SECRET }));
    expect(await saveParentProviderAction("parent-google", form({ clientId: `new-${G}`, secret: "" }))).toEqual({ ok: true });
    expect(asked[1]!.body.get("client_secret")).toBe(SECRET);
    expect((await db.select().from(auditLog).orderBy(desc(auditLog.id)))[0]!.after).toMatchObject({ clientId: `new-${G}`, secretChanged: false });
  });

  it("refuses the staff sign-in app, before asking Google", async () => {
    await seedProvider("staff-google", { clientId: G });
    expect(await saveParentProviderAction("parent-google", form({ clientId: G, secret: SECRET })))
      .toEqual({ ok: false, errors: ["That is the staff sign-in app. Make a separate app for parents, then enter its values here."] });
    expect(asked).toEqual([]);
    expect(await parentProviderSummaries()).toEqual([]);
  });

  it("refuses to keep a secret someone replaced during the check, since it was never checked with this client ID", async () => {
    await seedProvider("parent-google", { clientId: G }, "first");
    const parsed = parseProviderForm("parent-google", { clientId: `new-${G}`, secret: "" });
    if (!parsed.ok) throw new Error("parse");
    const opts = { actor: { door: "staff" as const, id: admin.id, label: admin.email }, ip: null, updatedBy: admin.id };
    const other = parseProviderForm("parent-google", { clientId: G, secret: "second" });
    if (!other.ok) throw new Error("parse");
    expect(await saveProvider(parsed.draft, { ...opts, check: async () => { await saveProvider(other.draft, { ...opts, check: async () => ({ ok: true }) }); return { ok: true }; } }))
      .toEqual({ ok: false, errors: ["The client secret changed while this was being checked. Try again."] });
    expect((await parentProviderSummaries())[0]!.config).toEqual({ clientId: G });
  });
});

describe("Microsoft for parents", () => {
  const token = () => Response.json({ access_token: "t" });
  const values = () => form({ tenantId: T, clientId: C });

  it("needs its certificate first, then checks with it and puts it in use", async () => {
    answer = token;
    expect(await saveParentProviderAction("parent-microsoft", values())).toMatchObject({ ok: false });
    expect(asked).toEqual([]);
    const pending = await getOrCreatePendingCertificate("parent-microsoft", { actor: { door: "staff", id: admin.id, label: admin.email }, ip: null, createdBy: admin.id });
    expect(await saveParentProviderAction("parent-microsoft", values())).toEqual({ ok: true });
    expect(asked[0]!.url).toBe(`https://login.microsoftonline.com/${T}/oauth2/v2.0/token`);
    expect((await certificateRows("parent-microsoft")).active!.thumbprintSha1).toBe(pending.thumbprintSha1);
    expect(await actionsWritten()).toEqual(["certificate.create", "certificate.activate", "setup.provider.save"]);
    const html = await renderPage(MicrosoftPage) + await renderPage(MicrosoftSetupPage);
    expect(html).not.toContain("PRIVATE KEY");
    expect(html).not.toContain(pending.privateKeyCiphertext);
  });

  it("refuses the staff sign-in app, before the check and if it is saved during one", async () => {
    await getOrCreatePendingCertificate("parent-microsoft", { actor: { door: "staff", id: admin.id, label: admin.email }, ip: null, createdBy: admin.id });
    const refused = { ok: false, errors: ["That is the staff sign-in app. Make a separate app for parents, then enter its values here."] };
    const parsed = parseProviderForm("parent-microsoft", { tenantId: T, clientId: C });
    if (!parsed.ok) throw new Error("parse");
    const during = async () => { await seedProvider("staff-microsoft", { tenantId: T, clientId: C }); return { ok: true as const }; };
    expect(await saveProvider(parsed.draft, { actor: { door: "staff", id: admin.id, label: admin.email }, ip: null, updatedBy: admin.id, check: during })).toEqual(refused);
    expect(await saveParentProviderAction("parent-microsoft", values())).toEqual(refused);
    expect(asked).toEqual([]);
    expect(await parentProviderSummaries()).toEqual([]);
  });

  it("replaces the certificate from its page, the old one in use until the new one is checked", async () => {
    await seedProvider("parent-microsoft", { tenantId: T, clientId: C });
    await seedProvider("staff-microsoft", { tenantId: T, clientId: "99999999-2222-3333-4444-555555555555" });
    const staff = (await certificateRows("staff-microsoft")).active!.id;
    const old = (await certificateRows("parent-microsoft")).active!;
    expect(await startParentCertificateReplacementAction("parent-microsoft")).toEqual({ ok: true });
    expect((await certificateRows("parent-microsoft")).active!.id).toBe(old.id);
    expect(await discardParentCertificateReplacementAction("parent-microsoft")).toEqual({ ok: true });
    expect(await startParentCertificateReplacementAction("parent-microsoft")).toEqual({ ok: true });
    answer = token;
    expect(await saveParentProviderAction("parent-microsoft", values())).toEqual({ ok: true, replaced: true });
    expect((await certificateRows("parent-microsoft")).active!.id).not.toBe(old.id);
    expect(await certificateRows("staff-microsoft")).toMatchObject({ active: { id: staff }, pending: null });
  });
});

describe("staff sign-in beside the parents' apps", () => {
  it("never counts one as a way for staff to sign in, and isn't rebuilt when one changes", async () => {
    await seedProvider("staff-google", { clientId: "staff.apps.googleusercontent.com" });
    const before = providersVersion();
    await saveParentProviderAction("parent-google", form({ clientId: G, secret: SECRET }));
    expect(providersVersion()).toBe(before);
    expect((await providerSummaries()).map((s) => s.key)).toEqual(["staff-google"]);
    await db.delete(authProvider).where(eq(authProvider.key, "staff-google"));
    const { invalidateProviders } = await import("@/lib/auth/providers");
    invalidateProviders();
    expect(await loadProviders()).toMatchObject({ staffMicrosoft: null, staffGoogle: null });
    expect(await workingWays()).toEqual([]);
  });

  it("still refuses to remove the last way staff sign in while a parents' app is saved", async () => {
    await seedProvider("staff-google", { clientId: "staff.apps.googleusercontent.com" });
    await seedProvider("parent-google", { clientId: G });
    await seedProvider("parent-microsoft", { tenantId: T, clientId: C });
    expect(await removeProvider("staff-google", { actor: { door: "staff", id: admin.id, label: admin.email }, ip: null }))
      .toEqual({ ok: false, errors: ["This would leave no way for staff to sign in."] });
  });

  it("removes a parents' app with its certificate, audited, though it is the only app there is", async () => {
    await seedProvider("parent-microsoft", { tenantId: T, clientId: C });
    expect(await removeParentProviderAction("parent-microsoft")).toEqual({ ok: true, message: "The Microsoft app is removed." });
    expect(await db.select().from(authProvider)).toHaveLength(0);
    expect((await certificateRows("parent-microsoft")).active).toBeNull();
    expect((await db.select().from(providerCertificate)).every((c) => c.status === "retired" && c.privateKeyCiphertext === null)).toBe(true);
    expect(await actionsWritten()).toContain("setup.provider.remove");
  });
});

describe("the pages", () => {
  it("say what the club needs first, and Google's says a home page and a privacy policy of its own", async () => {
    const google = textOf(await renderPage(GooglePage));
    expect(google).toContain("Google asks for two pages on the club's own website: a home page and a privacy policy.");
    expect(google).toContain("Not set up");
    expect(textOf(await renderPage(MicrosoftPage))).toContain("You'll need an admin of the club's Microsoft 365 or Entra directory.");
    const steps = await renderPage(GoogleSetupPage);
    expect(textOf(steps)).toContain("Add the club's own home page and privacy policy addresses.");
    expect(steps).toContain("/api/auth/parent/portal-account/google");
    expect(await renderPage(MicrosoftSetupPage)).toContain("/api/auth/parent/portal-account/microsoft");
  });

  it("say Off once an app is saved, with one button that turns it on (account-switch.test.ts presses it)", async () => {
    await seedProvider("parent-google", { clientId: G }, SECRET);
    await seedProvider("parent-microsoft", { tenantId: T, clientId: C });
    for (const p of [GooglePage, MicrosoftPage]) {
      const html = await renderPage(p);
      expect(textOf(html)).toMatch(/ Off Parents don't see a (Google|Microsoft) button on the sign-in page\. Turn on \1 for parents/);
      expect(html.match(/<button/g)).toHaveLength(1);
    }
  });

  it("say when a credential is about to expire or can't be read, there and on the staff home; Off alone needs no attention", async () => {
    await seedProvider("parent-google", { clientId: G }, SECRET, new Date(Date.now() + 10 * DAY));
    expect((await parentProviderRow("parent-google")).status).toEqual({ tone: "due", words: "Secret expires soon" });
    expect(textOf(await renderPage(GooglePage))).toContain("The client secret expires");
    const warned = await renderPage(SecretExpiryWarning);
    expect(textOf(warned)).toContain("Google for parents: the client secret expires");
    expect(warned).toMatch(/href="\/staff\/settings\/parent-google\/setup#pp-values-h"[^>]*>Enter a new Google secret/);
    expect(warned).not.toContain('href="/staff/settings/sign-in"');
    // A certificate near its end: its steps open on Replace, with no file to upload until a new one is made.
    await seedProvider("parent-microsoft", { tenantId: T, clientId: C });
    expect(textOf(await renderPage(MicrosoftSetupPage))).toContain("Done: Microsoft accepted this certificate");
    for (const [left, says] of [[10, "The certificate expires"], [-1, "The certificate expired"]] as const) {
      await db.update(providerCertificate).set({ notAfter: new Date(Date.now() + left * DAY) });
      const steps = textOf(await renderPage(MicrosoftSetupPage));
      expect(steps).toContain(says);
      expect(await renderPage(MicrosoftSetupPage)).toContain('id="pp-cert-h"');
      expect(steps).toContain("Replace certificate");
      expect(steps).not.toMatch(/Done: Microsoft|choose this file|Manage the certificate/);
    }
    expect(await renderPage(SecretExpiryWarning)).toMatch(/href="\/staff\/settings\/parent-microsoft\/setup#pp-cert-h"[^>]*>Replace the Microsoft certificate/);
    await startParentCertificateReplacementAction("parent-microsoft");
    expect(textOf(await renderPage(MicrosoftSetupPage))).toContain("choose this file");
    await removeParentProviderAction("parent-microsoft");
    await db.update(authProvider).set({ secretKeyId: "deadbeef", secretExpiresAt: null });
    expect(textOf(await renderPage(GooglePage))).toContain("This server can't read the saved secret any more.");
    await db.delete(authProvider);
    await seedProvider("parent-google", { clientId: G });
    expect((await parentProviderRow("parent-google")).status).toEqual({ tone: "neutral", words: "Off" });
    const items = settingsItems({ isAdmin: true, permissions: new Set(PERMISSIONS) }, []).filter((i) => i.key.startsWith("parent-"));
    expect(await systemStatuses(items as Parameters<typeof systemStatuses>[0])).toEqual([]);
  });
});
