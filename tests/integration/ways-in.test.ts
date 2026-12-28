import { beforeEach, describe, expect, it, vi } from "vitest";
import { asParent, asStaff, renderPage } from "../helpers/signed-in";

type Msg = { to: string; subject: string; text: string; html: string };
const outbox = vi.hoisted(() => [] as Msg[]);
vi.mock("@/lib/mail/senders", () => ({ SMTP_PASSWORD_AAD: "mail:smtp-password", buildSender: async () => async (m: Msg) => { outbox.push(m); } }));

import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { auditLog, parent, parentAuthAccount, parentAuthSession, parentConnectedAccount, parentSigninToken } from "@/lib/db/schema";
import type { AccountProvider } from "@/lib/parents/account-providers";
import { switchAccounts, usingOnly } from "@/lib/parents/account-switch";
import { disconnectMyAccount, tellAccountsDisconnected } from "@/lib/parents/connected-accounts";
import { listPeople } from "@/lib/parents/directory";
import { moveSigninEmail } from "@/lib/parents/email-address";
import { removeMyPasskey } from "@/lib/parents/passkey-settings";
import { askForPasswordLink } from "@/lib/parents/password-request";
import { ACCOUNT_COPY, SIGNIN_SETTINGS_COPY as COPY, withoutPassword } from "@/lib/parents/signin-settings-copy";
import { resetSignin } from "@/lib/parents/signin-reset";
import { signinEmailState } from "@/lib/parents/staff-email-change";
import { oweSetupMails, setupMailsToOwe } from "@/lib/parents/switches";
import { waysIn, withWayIn } from "@/lib/parents/ways-in";
import { resendWelcome, sendOwedWelcomes } from "@/lib/parents/welcome";
import FamilyPage from "@/app/(parent)/family/page";
import SigninSettingsPage from "@/app/(parent)/family/sign-in/page";
import PersonPage from "@/app/staff/(app)/parents/[id]/page";
import PeoplePage from "@/app/staff/(app)/parents/page";
import { resetDb, seedGuardianInFamily, seedParent, seedParentSession, seedStaff, seedWorkingMail } from "../helpers/db";
import { SIGNINS_ON, seedParentSettings } from "../helpers/roster-cache";
import { seedSignedInParent } from "../helpers/parent";
import { seedPassword } from "../helpers/signin-links";
import { passkeyRows, seedPasskey } from "../helpers/passkey";
import { seedAuthenticator } from "../helpers/authenticator";
import { providersOn, seedConnectedAccount, switchProviders } from "../helpers/connected-accounts";

/**
 * What a person can sign in with now, the one definition of it (src/lib/parents/ways-in.ts; issue #443), and everything
 * that asks it: disconnecting an account, removing a passkey, the club's switch, the mass set-up mail, and the words
 * parents and staff read. And the way back for someone whose only account went.
 */
type Person = { id: string; email: string; authUserId: string };
let op: { actor: { door: "staff"; id: string; label: string }; ip: null; permission: string };
let n = 0;
type Ways = { password?: boolean; passkey?: "here" | "elsewhere"; app?: boolean; accounts?: AccountProvider[] };
async function someone(w: Ways = {}): Promise<Person> {
  const p = await seedParent({ name: `P${++n}`, email: `p${n}@example.com` });
  await seedGuardianInFamily({ parentId: p.id, familyQboId: `F${n}` });
  const before = new Date(Date.now() - 3_600_000);
  if (w.password) await seedPassword(p.authUserId, "a long enough password here", before);
  if (w.passkey) await seedPasskey(p.id, { createdAt: before, ...(w.passkey === "elsewhere" ? { origin: "https://old.example.org" } : {}) });
  if (w.app) await seedAuthenticator(p.id, { createdAt: before });
  for (const provider of w.accounts ?? []) await seedConnectedAccount(p.id, { provider });
  return p;
}
const proved = async (p: Person) => {
  const s = await seedParentSession(p.authUserId, { familyQboId: `F${p.email.slice(1, p.email.indexOf("@"))}`, strongAt: new Date() });
  return { parentId: p.id, sessionId: s.id, email: p.email, ip: null };
};
const keysOf = async (p: Person) => (await passkeyRows(p.id)).map((r) => r.id);
const textOf = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").replace(/&#x27;/g, "'");
const ONLY = { ok: false, errors: ["Choose a password first, so you can still sign in."] };

beforeEach(async () => {
  await resetDb(); outbox.length = 0; n = 0;
  await seedWorkingMail(); await seedParentSettings({ ...SIGNINS_ON, welcome: true });
  await providersOn("google", "microsoft");
  const admin = await seedStaff({ email: "admin@example.org", name: "Dana", admin: true });
  op = { actor: { door: "staff", id: admin.id, label: "Dana" }, ip: null, permission: "Settings.Parents.ReadWrite" };
  asStaff(admin);
});

/** Each case's ways, with Microsoft off, and whether anything is left to sign in with. */
const CASES: [string, Ways, boolean][] = [
  ["nothing", {}, false],
  ["a password", { password: true }, true],
  ["a passkey made here", { passkey: "here" }, true],
  ["a passkey made at an earlier address", { passkey: "elsewhere" }, false],
  ["an authenticator app alone", { app: true }, false],
  ["an account of a provider that is on", { accounts: ["google"] }, true],
  ["an account of a provider that is off", { accounts: ["microsoft"] }, false],
];

describe("the one definition", () => {
  it.each(CASES)("%s", async (_what, ways, works) => {
    await switchProviders("google");
    const p = await someone(ways);
    expect((await withWayIn([p.id])).has(p.id)).toBe(works);
    const w = await waysIn(p.id);
    expect(w.password || w.passkey || w.accounts.length > 0).toBe(works);
    // The mass mail's count and staff's words agree with it.
    expect(await setupMailsToOwe()).toBe(works ? 0 : 1);
    expect((await listPeople("")).map((x) => [x.wayIn, x.families[0]!.words])).toEqual([[works, works ? expect.stringMatching(/^Can sign in/) : "Hasn't chosen a password yet"]]);
  });
});

describe("the last way in is never taken away", () => {
  it.each([
    ["nothing else", {}, false], ["an app alone", { app: true }, false], ["a passkey from an earlier address", { passkey: "elsewhere" }, false],
    ["an account whose provider is off", { accounts: ["microsoft"] }, false],
    ["a password", { password: true }, true], ["a passkey made here", { passkey: "here" }, true],
  ] as [string, Ways, boolean][])("disconnecting Google beside %s", async (_what, ways, goes) => {
    await switchProviders("google");
    const p = await someone({ ...ways, accounts: ["google", ...(ways.accounts ?? [])] });
    const r = await disconnectMyAccount(await proved(p), "google");
    if (goes) expect(r.ok).toBe(true); else expect(r).toEqual(ONLY);
    expect((await db.select().from(parentConnectedAccount)).filter((c) => c.provider === "google")).toHaveLength(goes ? 0 : 1);
  });

  it("disconnecting beside the other account, while that one is on; two at once leave one", async () => {
    const p = await someone({ accounts: ["google", "microsoft"] });
    const ctx = await proved(p);
    const both = await Promise.all([disconnectMyAccount(ctx, "google"), disconnectMyAccount(ctx, "microsoft")]);
    expect(both.filter((r) => r.ok)).toHaveLength(1);
    expect(await db.select().from(parentConnectedAccount)).toHaveLength(1);
  });

  it("removing the last passkey, with no password and no account that works, is refused in the same words, on the page too", async () => {
    await switchProviders("google");
    const p = await someone({ accounts: ["microsoft"] });
    await seedPasskey(p.id, { createdAt: new Date(Date.now() - 3_600_000) });
    const id = (await keysOf(p))[0]!, ctx = await proved(p);
    expect(await removeMyPasskey(ctx, id)).toEqual(ONLY);
    expect(await keysOf(p)).toHaveLength(1);
    // Another passkey made at an earlier address is no other way in.
    await seedPasskey(p.id, { origin: "https://old.example.org", createdAt: new Date(Date.now() - 3_600_000) });
    expect(await removeMyPasskey(ctx, id)).toEqual(ONLY);
    // The account's provider on again, it goes.
    await switchProviders("google", "microsoft");
    expect((await removeMyPasskey(ctx, id)).ok).toBe(true);
    expect(await keysOf(p)).toHaveLength(1);
  });

  it("removing the last passkey beside an account and no password speaks of no emailed code, before the press and after", async () => {
    const { identity } = await seedSignedInParent(); await db.delete(parentAuthAccount);
    await seedConnectedAccount(identity.parentId, { provider: "google" });
    const { rowId } = await seedPasskey(identity.parentId, { createdAt: new Date(Date.now() - 3_600_000) });
    await db.update(parentAuthSession).set({ strongAt: new Date() }).where(eq(parentAuthSession.id, identity.sessionId));
    asParent(identity);
    const page = textOf(await renderPage(SigninSettingsPage));
    expect(page).toContain(COPY.passkeyRemoveLastWordsAccount); expect(page).not.toContain("email you a code again");
    expect(await removeMyPasskey({ parentId: identity.parentId, sessionId: identity.sessionId, email: identity.email, ip: null }, rowId)).toEqual({ ok: true, message: COPY.passkeyRemovedLastAccount });
  });

  it("the club's switch counts a parent whose only other way is a passkey from an earlier address", async () => {
    await someone({ accounts: ["google"], passkey: "elsewhere" });
    await someone({ accounts: ["google"], passkey: "here" });
    await someone({ accounts: ["google"], app: true });
    expect(await usingOnly("google")).toBe(2);
  });
});

describe("disconnecting Google says when signing in with it would connect it again", () => {
  it("only for a Gmail address that is the sign-in address, at Standard", async () => {
    const said = async (email: string, shownEmail: string) => {
      const p = await someone({ password: true });
      const ctx = { ...await proved(p), email };
      await db.update(parent).set({ email }).where(eq(parent.id, p.id));
      await seedConnectedAccount(p.id, { accountId: `g-${p.id}`, shownEmail });
      return disconnectMyAccount(ctx, "google");
    };
    expect(await said("pat.one@gmail.com", "Pat.One@Gmail.com")).toEqual({ ok: true, message: `Google is disconnected. ${ACCOUNT_COPY.connectsAgain}` });
    expect(await said("pat.two@gmail.com", "other@gmail.com")).toEqual({ ok: true, message: "Google is disconnected." });
    // Whether Google keeps any other address isn't stored, so nothing is promised of one.
    expect(await said("pat.three@example.com", "pat.three@example.com")).toEqual({ ok: true, message: "Google is disconnected." });
  });
});

describe("the way back for a parent whose only account went", () => {
  const linkIn = () => outbox.filter((m) => /\/sign-in\/set-up\/[\w-]{43}/.test(m.text));
  const went: [string, (p: Person) => Promise<string>][] = [
    ["a change of sign-in email", async (p) => {
      const to = `new.${p.email}`;
      await db.transaction((tx) => moveSigninEmail(tx, { parentId: p.id, from: p.email, to }, { actor: op.actor, ip: null }));
      return to;
    }],
    ["an Admin's reset", async (p) => {
      expect(await resetSignin(p.id, { reason: "Lost phone", calledBack: true }, op)).toMatchObject({ ok: true });
      await db.delete(parentSigninToken); // the reset's own link, never opened and run out
      return p.email;
    }],
    ["the provider turned off", async (p) => { expect(await switchAccounts("google", false, 1, op)).toEqual({ ok: true }); return p.email; }],
  ];

  it.each(went)("after %s, at Standard, is Set up or reset my password", async (_what, goes) => {
    const p = await someone({ accounts: ["google"] });
    const to = await goes(p);
    expect((await withWayIn([p.id])).size).toBe(0);
    outbox.length = 0;
    await (await askForPasswordLink(to, null)).delivery;
    expect(linkIn().map((m) => m.to)).toEqual([to]);
  });

  it.each(went)("after %s, at Strict, is Resend welcome email", async (_what, goes) => {
    await seedParentSettings({ ...SIGNINS_ON, level: "strict" });
    const p = await someone({ accounts: ["google"] });
    const to = await goes(p);
    outbox.length = 0;
    // At Strict no first link is mailed on request.
    await (await askForPasswordLink(to, null)).delivery;
    expect(linkIn()).toEqual([]);
    expect(await resendWelcome(p.id, op)).toEqual({ ok: true, link: "setup" });
    expect(linkIn().map((m) => m.to)).toEqual([to]);
  });

  it("the email after a change of address tells a parent with no password to set one up first", async () => {
    const send = async (ways: Ways) => {
      outbox.length = 0;
      const p = await someone(ways);
      tellAccountsDisconnected(p.id, p.email, ["google"], null);
      await vi.waitFor(() => expect(outbox).toHaveLength(1));
      return outbox[0]!.text;
    };
    expect(await send({ password: true })).not.toContain("You haven't chosen a password yet");
    expect(await send({})).toMatch(/You haven't chosen a password yet, so do that first, from "Set up or reset my password" at \S+\/sign-in\/password\./);
    await seedParentSettings({ ...SIGNINS_ON, level: "strict" });
    expect(await send({})).toContain("You haven't chosen a password yet, so ask the club for a link to choose one first.");
  });
});

describe("the mass set-up mail", () => {
  it("leaves out a parent who signs in with an account or a passkey, at the press and when the mail's turn comes", async () => {
    await someone({ accounts: ["google"] }); await someone({ passkey: "here" });
    const p = await someone(), later = await someone();
    expect(await setupMailsToOwe()).toBe(2);
    expect(await oweSetupMails(op)).toEqual({ ok: true, owed: 2 });
    // One signs in with Google between the press and the mail: that mail isn't sent.
    await db.update(parent).set({ welcomedAt: new Date("2026-01-01T00:00:00Z") });
    await seedConnectedAccount(later.id);
    expect(await sendOwedWelcomes()).toMatchObject({ sent: 1, failed: 0 });
    expect(outbox.map((m) => m.to)).toEqual([p.email]);
    const [skipped] = await db.select().from(auditLog).where(eq(auditLog.action, "parent.welcome.skipped"));
    expect(skipped).toMatchObject({ targetId: later.id, after: { reason: "has_way_in" } });
  });
});

describe("whether someone ever set up their sign-in", () => {
  it("counts connecting an account, though the sign-in after it failed and the account is gone", async () => {
    const p = await someone();
    expect((await signinEmailState(p.id)).setUp).toBe(false);
    await db.insert(auditLog).values({ door: "parent", actorId: p.id, actorLabel: p.email, action: "parent.account.connected", targetType: "parent", targetId: p.id, after: { provider: "google", how: "set_up_link" } });
    expect((await signinEmailState(p.id)).setUp).toBe(true);
  });
});

describe("the words a parent with no password reads", () => {
  it("say what they sign in with while it works, and that they need a password once it doesn't", async () => {
    const { identity } = await seedSignedInParent();
    await db.delete(parentAuthAccount); await db.update(parentAuthSession).set({ strongAt: new Date() });
    await seedConnectedAccount(identity.parentId);
    asParent(identity);
    const words = withoutPassword({ app: false, passkey: false, strict: false, accounts: ["Google"] })!;
    expect(words.how).toBe("You sign in with your Google account. You haven't chosen a password.");
    for (const p of [FamilyPage, SigninSettingsPage]) {
      const html = textOf(await renderPage(p));
      if (p === SigninSettingsPage) expect(html).toContain(words.how);
      expect(html).not.toContain(COPY.howNoPassword);
    }
    const page = textOf(await renderPage(SigninSettingsPage));
    expect(page).toContain("Then you sign in again with your Google account.");
    expect(page).not.toContain(COPY.everywhereThenNoPassword); expect(page).toContain(COPY.setupButton);
    await switchProviders("microsoft");
    for (const p of [FamilyPage, SigninSettingsPage]) {
      const html = textOf(await renderPage(p));
      expect(html).toContain(COPY.howNoPassword); expect(html).not.toContain(words.how);
    }
    expect(textOf(await renderPage(SigninSettingsPage))).toContain(COPY.everywhereThenNoPassword);
  });
});

describe("the words staff read", () => {
  it("say such a parent can sign in, and with what, and that they haven't chosen a password once it doesn't work", async () => {
    const p = await someone({ accounts: ["google", "microsoft"] });
    const person = async () => textOf(await renderPage(PersonPage, { params: { id: p.id } }));
    expect(await person()).toContain("Not chosen. Signs in with Google or Microsoft.");
    expect(textOf(await renderPage(PeoplePage))).toContain("Can sign in");
    await switchProviders("microsoft");
    expect(await person()).toContain("Not chosen. Signs in with Microsoft.");
    await switchProviders();
    expect(await person()).toContain("Not chosen yet");
    expect(textOf(await renderPage(PeoplePage))).toContain("Hasn't chosen a password yet");
  });

  it("say a blocked one signs in with it again once unblocked", async () => {
    const p = await someone({ accounts: ["google"] });
    await db.update(parent).set({ blocked: true, blockedReason: "Custody order on file." }).where(eq(parent.id, p.id));
    expect(textOf(await renderPage(PersonPage, { params: { id: p.id } }))).toMatch(/They can sign in again\. (?!Then resend)/);
    // Once Google is off, nothing they have works: the welcome is how they get a link.
    await switchProviders();
    expect(textOf(await renderPage(PersonPage, { params: { id: p.id } }))).toContain("They can sign in again. Then resend the welcome, as earlier links don't work.");
  });
});
