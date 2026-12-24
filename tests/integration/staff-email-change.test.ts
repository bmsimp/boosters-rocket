import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import { asStaff, fromIp, renderPage, signedOut } from "../helpers/signed-in";

// Every request goes to the QuickBooks stub, never Intuit.
const stubBase = vi.hoisted(() => ({ url: "" }));
vi.mock("@/plugins/quickbooks/connection/endpoints", async (original) => {
  const m = await original<typeof import("@/plugins/quickbooks/connection/endpoints")>();
  return { ...m, qboEndpoints: () => ({ authorize: `${stubBase.url}/authorize`, token: `${stubBase.url}/token`, revoke: `${stubBase.url}/revoke`,
    api: { sandbox: stubBase.url, production: stubBase.url } }) };
});
type Msg = { to: string; subject: string; text: string; html: string };
const mail = vi.hoisted(() => ({ outbox: [] as Msg[], fail: false, breaks: false }));
vi.mock("@/lib/mail/senders", () => ({ SMTP_PASSWORD_AAD: "mail:smtp-password", buildSender: async () => async (m: Msg) => {
  if (mail.fail) throw new Error("the mail server can't be reached");
  mail.outbox.push(m);
} }));
/** Throws around the send, as a database fault would, where a mail that is refused only answers so. */
vi.mock("@/lib/mail/send", async (original) => {
  const real = await original<typeof import("@/lib/mail/send")>();
  return { ...real, currentBrand: async () => { if (mail.breaks) throw new Error("no database"); return real.currentBrand(); } };
});
/** Runs once, on its own connection, as the next change asks for its first address lock: what happens meanwhile. */
const meanwhile = vi.hoisted(() => ({ before: null as null | (() => Promise<unknown>) }));
vi.mock("@/lib/parents/sessions", async (original) => {
  const real = await original<typeof import("@/lib/parents/sessions")>();
  return { ...real, lockEmail: async (...args: Parameters<typeof real.lockEmail>) => {
    const run = meanwhile.before;
    if (run) { meanwhile.before = null; await run(); }
    return real.lockEmail(...args);
  } };
});

import { and, asc, eq, isNull } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { auditLog, guardian, parent, parentAuthSession, parentAuthUser, parentEmailChange, rateLimitEvent, signinCode, writeQueue } from "@/lib/db/schema";
import { AccessDenied, type ParentCtx } from "@/lib/guards";
import { EMAIL_COPY, confirmMyEmailChange, findMyEmailChange } from "@/lib/parents/email-change";
import { emailLinkVerdict } from "@/lib/parents/email-link";
import { EMAIL_LINK_COPY } from "@/lib/parents/email-link-copy";
import { blockPerson } from "@/lib/parents/people";
import { linkVerdict } from "@/lib/parents/signin-links";
import { factorCounts, setLevel, setSignins } from "@/lib/parents/switches";
import { resendWelcome, sendOwedWelcomes } from "@/lib/parents/welcome";
import { ACTION_NAMES } from "@/lib/audit/actions";
import { confirmEmailLinkAction } from "@/app/sign-in/password-actions";
import { askSigninEmailAction, cancelSigninEmailAction, changeSigninEmailAction } from "@/app/staff/(app)/parents/actions";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ConfirmEmailLinkPage from "@/app/sign-in/email/[token]/page";
import { EmailChanged } from "@/app/sign-in/email/[token]/email-link-form";
import { providersOn } from "../helpers/connected-accounts";
import PersonPage from "@/app/staff/(app)/parents/[id]/page";
import { accountingOff, resetDb, seedGuardian, seedParent, seedParentSession, seedStaff, seedWorkingMail } from "../helpers/db";
import { authenticatorRows, backupCodeRows, seedAuthenticator, seedBackupCodes } from "../helpers/authenticator";
import { credentialRows, deviceRows, holdLink, linkRows, mintLink, seedDevice, seedPassword, unknownToken } from "../helpers/signin-links";
import { seedEmailChange } from "../helpers/email-change";
import { passkeyRows, seedPasskey } from "../helpers/passkey";
import { startQboStub, type QboStub } from "../helpers/qbo-stub";
import { connectRoster, staffWith } from "../helpers/roster-writes";
import { SIGNINS_ON, seedParentSettings } from "../helpers/roster-cache";

/**
 * Staff change a parent's sign-in email (issue #192; open questions 8, 22 and 36 of the app-owned families spec): at once
 * for someone who has never set up their sign-in, else by a link the new address confirms with no session. Through the
 * staff actions and the link's own page and action, over the FZN-shaped stub company, where Ana Rivera's own record is
 * customer 11 under the Rivera Family, 10.
 */
let stub: QboStub;
beforeAll(async () => { stub = await startQboStub(); stubBase.url = stub.base; });
afterAll(() => stub.close());

const OLD = "ana@example.com", NEW = "ana.new@example.com", NEWER = "ana.newer@example.com";
const REASON = "Her old mailbox closed; called back on the number in the club's records.";
const WORDS = { done: (e: string) => `Changed. Ana Rivera's sign-in email is now ${e}.`, sent: (e: string) => `Sent to ${e}. The link works for 24 hours.`,
  canceled: `Canceled. Ana Rivera still signs in with ${OLD}.`, reload: "That didn't go through. Reload the page and try again.", strict: "Only an Admin can change this while the club is at Strict.",
  tick: "Tick the box to say you called them back, and say why, in a few words. Only staff see it." };
const refusal = (...errors: string[]) => ({ ok: false, errors });

let registrar: Awaited<ReturnType<typeof staffWith>>, admin: Awaited<ReturnType<typeof seedStaff>>;
let ana: Awaited<ReturnType<typeof seedParent>>, row: Awaited<ReturnType<typeof seedGuardian>>;
beforeEach(async () => {
  await resetDb(); stub.reset(); mail.outbox.length = 0; mail.fail = false; mail.breaks = false; meanwhile.before = null;
  await connectRoster(stub);
  await seedWorkingMail();
  await seedParentSettings(SIGNINS_ON);
  registrar = await staffWith("registrar@club.org", ["Roster.Read", "Roster.Family.ReadWrite", "Parents.ReadWrite"]);
  admin = await seedStaff({ email: "ada@club.org", name: "Ada Admin", admin: true });
  ana = await seedParent({ name: "Ana Rivera", email: OLD });
  row = await seedGuardian({ parentId: ana.id, familyQboId: "10", sourceQboId: "11", status: "invited" });
  fromIp("203.0.113.60");
  asStaff(registrar);
});

const person = async (id = ana.id) => (await db.select().from(parent).where(eq(parent.id, id)))[0]!;
const account = async (id = ana.id) => (await db.select().from(parentAuthUser).where(eq(parentAuthUser.parentId, id)))[0]!;
const requests = () => db.select().from(parentEmailChange).orderBy(asc(parentEmailChange.createdAt));
const live = async () => (await requests()).filter((r) => r.usedAt === null);
const audits = async (action: string) => (await db.select().from(auditLog).orderBy(asc(auditLog.id))).filter((a) => a.action === action);
const sessions = () => db.select().from(parentAuthSession).where(eq(parentAuthSession.userId, ana.authUserId));
const queue = () => db.select().from(writeQueue);
const ask = (email = NEW, reason = REASON, calledBack = true) => askSigninEmailAction(ana.id, email, reason, calledBack);
/** The token in the link last mailed to `to`. */
const linkTo = (to: string) => /\/sign-in\/email\/([A-Za-z0-9_-]{43})/.exec(mail.outbox.findLast((m) => m.to === to)!.text)![1]!;
const openLink = (token: string) => renderPage(ConfirmEmailLinkPage, { params: { token } });
const plain = (html: string) => html.replaceAll("&#x27;", "'").replaceAll("<!-- -->", "");
/** The Sign-in email card alone, as the page draws it for whoever is signed in. */
const card = async () => {
  const html = plain(await renderPage(PersonPage, { params: { id: ana.id } }));
  const at = html.indexOf('id="pe-h"');
  return html.slice(at, html.indexOf("</section>", at));
};
/** Ana has set up her sign-in: a password, and everything else a sign-in can hang on. */
async function anaSetUp() {
  await seedPassword(ana.authUserId, "a long and lovely password");
  await seedAuthenticator(ana.id);
  await seedBackupCodes(ana.id);
  await seedPasskey(ana.id);
  await seedDevice(ana.id);
  await seedParentSession(ana.authUserId, { familyId: row.familyId });
}
const factors = async () => ({ password: await credentialRows(ana.authUserId), app: await authenticatorRows(ana.id), codes: await backupCodeRows(ana.id), passkeys: await passkeyRows(ana.id) });
const toStrict = async () => {
  const r = await setLevel("strict", (await factorCounts()).neither, { actor: { door: "staff", id: admin.id, label: admin.email }, ip: null, permission: "Settings.Parents.ReadWrite" });
  expect(r.ok).toBe(true);
};

describe("someone who has never set up their sign-in: changed at once", () => {
  it("changes the person and their account, ends what the old address was sent, and keeps every record of theirs", async () => {
    const setup = await mintLink(ana.id, "setup");
    await holdLink(ana.id, "setup");
    await seedDevice(ana.id);
    await db.insert(signinCode).values({ parentId: ana.id, codeHash: "an-unused-code", expiresAt: new Date(Date.now() + 600_000) });
    await seedEmailChange({ parentId: ana.id, guardianId: row.id, familyId: row.familyId, newEmail: NEWER });
    const rows = await db.select().from(guardian).where(eq(guardian.parentId, ana.id));
    expect(await changeSigninEmailAction(ana.id, ` ${NEW.toUpperCase()} `)).toEqual({ ok: true, message: WORDS.done(NEW) });
    expect(await person()).toMatchObject({ id: ana.id, email: NEW, name: "Ana Rivera" });
    expect((await account()).email).toBe(NEW);
    expect(await db.select().from(guardian).where(eq(guardian.parentId, ana.id))).toEqual(rows);
    // The set-up link the old address holds opens nothing now; nor does a held one, a code, a device or a request.
    expect(await linkVerdict("setup", setup)).toMatchObject({ ok: false });
    expect(await linkRows(ana.id)).toEqual([]);
    expect(await deviceRows(ana.id)).toEqual([]);
    expect(await db.select().from(signinCode).where(eq(signinCode.parentId, ana.id))).toEqual([]);
    expect(await requests()).toEqual([]);
    // Neither address is mailed by the change itself: welcome emails are off, so nothing is owed either.
    expect(mail.outbox).toEqual([]);
    expect((await person()).welcomeOwed).toBe(false);
    // Sent on to her one record in the books, named as the staff member's, in the same transaction.
    const [item, ...others] = await queue();
    expect(others).toEqual([]);
    expect(item).toMatchObject({ state: "waiting", targetQboId: "11", askedBy: registrar.id, askedByLabel: registrar.email, request: { op: "email", from: OLD, to: NEW } });
    expect(await audits("parent.email.staff_change")).toMatchObject([{ door: "staff", actorId: registrar.id, permission: "Roster.Family.ReadWrite", targetId: ana.id, before: { email: OLD },
      after: { email: NEW, welcomeOwed: false, requestsDeleted: 1, linksDeleted: 2, devicesForgotten: 1, sessionsEnded: 0, queueIds: [item!.id] } }]);
  });

  it("welcomes the new address by itself while welcome emails are on, with a working link, though the old one was welcomed", async () => {
    await seedParentSettings({ ...SIGNINS_ON, welcome: true });
    expect(await resendWelcome(ana.id, { actor: { door: "staff", id: registrar.id, label: registrar.email }, ip: null })).toMatchObject({ ok: true });
    expect((await person()).welcomedAt).not.toBeNull();
    mail.outbox.length = 0;
    expect(await changeSigninEmailAction(ana.id, NEW)).toMatchObject({ ok: true });
    expect(await person()).toMatchObject({ welcomedAt: null, welcomeOwed: true, welcomeTriedAt: null });
    expect(await sendOwedWelcomes()).toEqual({ sent: 1, failed: 0 });
    expect(mail.outbox.map((m) => m.to)).toEqual([NEW]);
    expect((await audits("parent.welcome.sent")).at(-1)!.after).toMatchObject({ to: NEW, mail: "welcome", link: "setup" });
    const token = /\/sign-in\/set-up\/([A-Za-z0-9_-]{43})/.exec(mail.outbox[0]!.text)![1]!;
    expect((await linkVerdict("setup", token)).ok).toBe(true);
  });

  it("sends nothing while welcome emails are off, and works while parent sign-ins are off", async () => {
    await seedParentSettings({ signin: false });
    expect(await card()).toContain(">Change sign-in email</button>");
    expect(await changeSigninEmailAction(ana.id, NEW)).toEqual({ ok: true, message: WORDS.done(NEW) });
    await sendOwedWelcomes();
    expect(mail.outbox).toEqual([]);
    expect(await person()).toMatchObject({ email: NEW, welcomeOwed: false });
  });

  it("changes nothing at once for someone who set up between the page and the press", async () => {
    meanwhile.before = () => seedPassword(ana.authUserId, "chosen a moment ago, just now");
    expect(await changeSigninEmailAction(ana.id, NEW)).toEqual(refusal(WORDS.reload));
    expect(await person()).toMatchObject({ email: OLD });
    expect(await queue()).toEqual([]);
    expect((await audits("parent.email.staff_refused")).map((a) => a.after)).toEqual([{ reason: "stale" }]);
  });

  it.each([
    ["a password", async () => { await seedPassword(ana.authUserId, "a long and lovely password"); }],
    ["a passkey", async () => { await seedPasskey(ana.id); }],
    ["an authenticator app", async () => { await seedAuthenticator(ana.id); }],
    ["a session", async () => { await seedParentSession(ana.authUserId); }],
    ["a sign-in long ago and nothing left of it", async () => { await db.insert(auditLog).values({ door: "parent", actorId: ana.id, action: "signin", targetType: "parent", targetId: ana.id }); }],
    ["a password once chosen, reset since, with no family ever entered", async () => { await db.insert(auditLog).values({ door: "parent", actorId: ana.id, action: "parent.password.set", targetType: "parent", targetId: ana.id }); }],
  ])("%s counts as set up: the link way, never at once", async (_what, give) => {
    await give();
    expect(await card()).toContain(`We'll email a link to the new address and a notice to the old one. ${OLD} keeps working until they say yes.`);
    expect(await changeSigninEmailAction(ana.id, NEW)).toEqual(refusal(WORDS.reload));
    expect((await person()).email).toBe(OLD);
  });

  it("queues nothing with no books on", async () => {
    await accountingOff();
    expect(await changeSigninEmailAction(ana.id, NEW)).toMatchObject({ ok: true });
    expect(await queue()).toEqual([]);
  });
});

describe("someone who has set up: a link the new address confirms", () => {
  it("stores and mails nothing without the box, a reason or a whole address", async () => {
    await anaSetUp();
    expect(await ask(NEW, REASON, false)).toEqual(refusal(WORDS.tick));
    expect(await ask(NEW, "   ")).toEqual(refusal(WORDS.tick));
    expect(await ask(NEW, "x".repeat(501))).toEqual(refusal(WORDS.tick));
    expect(await ask("not an address")).toEqual(refusal("That isn't an email address the portal can send sign-in emails to. Check it and try again."));
    expect(await ask(OLD)).toEqual(refusal("Those are the details the portal holds already, so nothing was changed."));
    expect(await requests()).toEqual([]);
    expect(mail.outbox).toEqual([]);
    expect((await audits("parent.email.staff_refused")).map((a) => (a.after as { reason: string }).reason)).toEqual(["invalid", "invalid", "invalid", "invalid_email", "same"]);
  });

  it("mails the new address the link and the old one a notice, and changes nothing else; the reason is in the audit row alone", async () => {
    await anaSetUp();
    expect(await ask()).toEqual({ ok: true, message: WORDS.sent(NEW) });
    expect(mail.outbox.map((m) => m.to)).toEqual([NEW, OLD]);
    const token = linkTo(NEW);
    const [r] = await requests();
    expect(r).toMatchObject({ parentId: ana.id, askedByStaff: registrar.id, guardianId: null, familyId: null, newEmail: NEW, usedAt: null });
    expect(JSON.stringify(r)).not.toContain(token);
    expect(Math.abs(r!.expiresAt.getTime() - Date.now() - 24 * 3_600_000)).toBeLessThan(60_000);
    const notice = mail.outbox[1]!;
    expect(`${notice.text}${notice.html}`).not.toMatch(/sign-in\/email|ana\.new/);
    for (const m of mail.outbox) for (const s of [REASON, "Rivera", registrar.email]) expect(`${m.subject}${m.text}${m.html}`).not.toContain(s);
    expect((await person()).email).toBe(OLD);
    expect(await sessions()).toHaveLength(1);
    expect(await queue()).toEqual([]);
    const [log] = await audits("parent.email.staff_request");
    expect(log).toMatchObject({ actorId: registrar.id, targetId: ana.id, before: { email: OLD }, after: { email: NEW, reason: REASON, calledBack: true } });
    expect(JSON.stringify(await db.select().from(auditLog))).not.toContain(token);
    expect(JSON.stringify(await requests())).not.toContain(REASON);
  });

  it("works with no session, once: the address changes, sessions and devices end, and the password, passkeys, app and backup codes stay", async () => {
    await anaSetUp();
    await ask();
    const token = linkTo(NEW);
    const before = await factors();
    expect([before.password.length, before.app.length, before.codes.length, before.passkeys.length]).toEqual([1, 1, 10, 1]);
    await mintLink(ana.id, "reset");
    signedOut();
    expect(await openLink(token)).toContain(EMAIL_LINK_COPY.button);
    expect(await confirmEmailLinkAction(token)).toEqual({ ok: true, message: EMAIL_LINK_COPY.done });
    expect((await person()).email).toBe(NEW);
    expect((await account()).email).toBe(NEW);
    expect(await factors()).toEqual(before);
    expect(await sessions()).toEqual([]); // nor is anyone signed in by it
    expect(await deviceRows(ana.id)).toEqual([]);
    expect(await linkRows(ana.id)).toEqual([]);
    const items = await queue();
    expect(items.map((i) => [i.targetQboId, i.askedBy, i.askedByLabel])).toEqual([["11", null, "the parent"]]);
    expect(await audits("parent.email.save")).toMatchObject([{ door: "parent", actorId: ana.id, before: { email: OLD },
      after: { email: NEW, askedByStaff: registrar.id, sessionsEnded: 1, linksDeleted: 1, devicesForgotten: 1, queueIds: [items[0]!.id] } }]);
    // Once.
    expect(await confirmEmailLinkAction(token)).toEqual(refusal(EMAIL_LINK_COPY.linkNoGood));
    expect(plain(await openLink(token))).toContain(EMAIL_LINK_COPY.linkNoGood);
    expect((await audits("parent.email.link_refused")).map((a) => a.after)).toEqual([{ reason: "used" }]);
  });

  it("queues the new address once for each record of theirs, and nothing with no books on", async () => {
    await anaSetUp();
    await seedGuardian({ parentId: ana.id, familyQboId: "20", sourceQboId: "21", status: "active" });
    await ask();
    expect(await confirmEmailLinkAction(linkTo(NEW))).toMatchObject({ ok: true });
    expect((await queue()).map((i) => i.targetQboId).sort()).toEqual(["11", "21"]);
    await db.delete(writeQueue);
    await accountingOff();
    await ask(NEWER);
    expect(await confirmEmailLinkAction(linkTo(NEWER))).toMatchObject({ ok: true });
    expect((await person()).email).toBe(NEWER);
    expect(await queue()).toEqual([]);
  });

  it("opening the link writes nothing, and shows no name, address or family", async () => {
    await anaSetUp();
    await ask();
    const token = linkTo(NEW);
    const everything = async () => JSON.stringify([await requests(), await db.select().from(auditLog), await db.select().from(rateLimitEvent), await person()]);
    const before = await everything();
    signedOut();
    const html = plain(await openLink(token));
    await openLink(token);
    expect(await everything()).toBe(before);
    for (const said of [EMAIL_LINK_COPY.title, EMAIL_LINK_COPY.question, EMAIL_LINK_COPY.consequence, EMAIL_LINK_COPY.button]) expect(html).toContain(said);
    for (const s of ["Ana", "Rivera", OLD, NEW, REASON, registrar.email]) expect(html).not.toContain(s);
  });

  it("where parents use Google or Microsoft, says to everyone what someone with only an account must do, before the press and after", async () => {
    await anaSetUp(); await ask();
    await providersOn("google");
    expect(plain(await openLink(linkTo(NEW)))).toContain(EMAIL_LINK_COPY.consequenceWithAccounts);
    await seedParentSettings({ ...SIGNINS_ON, level: "strict" });
    expect(plain(await openLink(linkTo(NEW)))).toContain(EMAIL_LINK_COPY.consequenceWithAccountsStrict);
    const after = (o: { accounts: boolean; strict: boolean }) => plain(renderToStaticMarkup(createElement(EmailChanged, { message: EMAIL_LINK_COPY.done, ...o })));
    expect(after({ accounts: true, strict: false })).toContain(EMAIL_LINK_COPY.onlyAccount);
    expect(after({ accounts: true, strict: false })).toContain('href="/sign-in/password"');
    expect(after({ accounts: true, strict: true })).toContain(EMAIL_LINK_COPY.onlyAccountStrict);
    for (const o of [{ accounts: true, strict: true }, { accounts: false, strict: false }]) expect(after(o)).not.toContain("/sign-in/password");
    expect(after({ accounts: false, strict: false })).not.toContain("Google");
  });

  it("answers an unknown, used, expired, canceled, blocked and every other unusable link the same, on the page and at the press", async () => {
    await anaSetUp();
    const op = { actor: { door: "staff" as const, id: admin.id, label: admin.email }, ip: null };
    const fresh = async () => { await db.delete(rateLimitEvent); asStaff(registrar); expect(await ask()).toMatchObject({ ok: true }); return linkTo(NEW); };
    const states: [string, () => Promise<string>][] = [
      ["unknown", async () => unknownToken()],
      ["used", async () => { const t = await fresh(); await db.update(parentEmailChange).set({ usedAt: new Date() }).where(isNull(parentEmailChange.usedAt)); return t; }],
      ["expired", async () => { const t = await fresh(); await db.update(parentEmailChange).set({ expiresAt: new Date(Date.now() - 1) }).where(isNull(parentEmailChange.usedAt)); return t; }],
      // Canceled: the request is gone, as an unknown one.
      ["unknown", async () => { const t = await fresh(); expect(await cancelSigninEmailAction(ana.id)).toEqual({ ok: true, message: WORDS.canceled }); return t; }],
      // Replaced by a newer ask.
      ["unknown", async () => { const t = await fresh(); await ask(NEWER); return t; }],
      ["signins_off", async () => { const t = await fresh(); await setSignins(false, op); return t; }],
      ["no_enabled_guardian", async () => { await seedParentSettings(SIGNINS_ON); const t = await fresh(); await db.update(guardian).set({ status: "disabled" }).where(eq(guardian.id, row.id)); return t; }],
      ["address_taken", async () => { await db.update(guardian).set({ status: "active" }).where(eq(guardian.id, row.id)); const t = await fresh(); await seedParent({ name: "Bea Other", email: NEW }); return t; }],
      ["blocked", async () => { await db.delete(parent).where(eq(parent.email, NEW)); const t = await fresh(); await db.update(parent).set({ blocked: true }).where(eq(parent.id, ana.id)); return t; }],
    ];
    const pages = new Set<string>();
    for (const [reason, make] of states) {
      const token = await make();
      await db.delete(rateLimitEvent);
      await db.delete(auditLog).where(eq(auditLog.action, "parent.email.link_refused"));
      signedOut();
      pages.add((await openLink(token)).replaceAll(token, "TOKEN"));
      expect(await confirmEmailLinkAction(token), reason).toEqual(refusal(EMAIL_LINK_COPY.linkNoGood));
      expect((await audits("parent.email.link_refused")).map((a) => a.after), reason).toEqual([{ reason }]);
      expect((await person()).email, reason).toBe(OLD);
      expect(await queue(), reason).toEqual([]);
    }
    expect(pages.size).toBe(1);
    // A real block deletes the request: nothing waits to come back with an unblock.
    await db.update(parent).set({ blocked: false }).where(eq(parent.id, ana.id));
    const t = await fresh();
    expect(await blockPerson(ana.id, "why", op)).toMatchObject({ ok: true });
    expect(await live()).toEqual([]);
    expect((await emailLinkVerdict(t)).ok).toBe(false);
  });

  it("an address that comes to be another's while the confirm waits is refused under the locks, changing nothing", async () => {
    await anaSetUp();
    await ask();
    const token = linkTo(NEW);
    meanwhile.before = () => seedParent({ name: "Bea Other", email: NEW });
    expect(await confirmEmailLinkAction(token)).toEqual(refusal(EMAIL_LINK_COPY.linkNoGood));
    expect((await audits("parent.email.link_refused")).map((a) => a.after)).toEqual([{ reason: "address_taken" }]);
    expect((await person()).email).toBe(OLD);
    expect(await sessions()).toHaveLength(1);
  });

  it("refuses an address another person holds at the ask, naming them, and changes and mails nothing", async () => {
    await seedParent({ name: "Bea Other", email: NEW });
    expect(await changeSigninEmailAction(ana.id, NEW)).toEqual(refusal("This address already belongs to Bea Other, so nothing was changed."));
    await anaSetUp();
    expect(await ask()).toEqual(refusal("This address already belongs to Bea Other, so nothing was changed."));
    expect(await requests()).toEqual([]);
    expect(mail.outbox).toEqual([]);
    expect((await audits("parent.email.staff_refused")).map((a) => a.after)).toEqual([{ reason: "address_taken" }, { reason: "address_taken" }]);
  });

  it("limits the presses per link and answers as a refused link, audited once; what isn't a token is neither counted nor recorded", async () => {
    await anaSetUp();
    await ask();
    const token = linkTo(NEW);
    for (const bad of [null, 5, {}, "", "short", `${token}x`]) expect(await confirmEmailLinkAction(bad)).toEqual(refusal(EMAIL_LINK_COPY.linkNoGood));
    expect(await audits("parent.email.link_refused")).toEqual([]);
    const other = unknownToken();
    for (let i = 0; i < 12; i++) expect(await confirmEmailLinkAction(other)).toEqual(refusal(EMAIL_LINK_COPY.linkNoGood));
    const rows = await audits("parent.email.link_refused");
    expect(rows.map((a) => (a.after as { reason: string }).reason)).toEqual([...Array<string>(10).fill("unknown"), "rate_limited"]);
    expect(rows.at(-1)).toMatchObject({ targetId: null, after: { limit: "token" } });
    const counted = JSON.stringify(await db.select().from(rateLimitEvent));
    for (const t of [token, other]) expect(counted).not.toContain(t);
    expect(await confirmEmailLinkAction(token)).toMatchObject({ ok: true });
  });

  it("limits the presses per IP address first: over it, a live link gets the same sentence and is neither counted nor spent", async () => {
    await anaSetUp();
    await ask();
    const token = linkTo(NEW);
    for (let i = 0; i < 61; i++) expect(await confirmEmailLinkAction(unknownToken())).toEqual(refusal(EMAIL_LINK_COPY.linkNoGood));
    const counted = async () => (await db.select().from(rateLimitEvent)).filter((r) => r.kind === "email_link_token").length;
    const before = await counted();
    expect(await confirmEmailLinkAction(token)).toEqual(refusal(EMAIL_LINK_COPY.linkNoGood));
    expect(await counted()).toBe(before);
    expect((await audits("parent.email.link_refused")).map((a) => a.after).filter((a) => (a as { reason: string }).reason === "rate_limited")).toEqual([{ reason: "rate_limited", limit: "ip" }]);
    expect((await person()).email).toBe(OLD);
    fromIp("203.0.113.61");
    expect(await confirmEmailLinkAction(token)).toMatchObject({ ok: true });
  });

  it("drops the change when the mail can't even be written, and leaves no link live", async () => {
    await anaSetUp();
    mail.breaks = true;
    expect(await ask()).toEqual(refusal("The email couldn't be sent. Check outgoing mail under Mail."));
    expect(await requests()).toEqual([]);
    expect(await audits("parent.email.staff_unsent")).toHaveLength(1);
  });

  it("keeps the two kinds of request apart: a staff link never works on the parent's signed-in page, nor a parent's on the new one", async () => {
    await anaSetUp();
    await ask();
    const staffToken = linkTo(NEW);
    const [s] = await sessions();
    const ctx: ParentCtx = { door: "parent", parentId: ana.id, sessionId: s!.id, guardianId: row.id, familyId: row.familyId!, name: ana.name, email: OLD, families: [], ip: null };
    // Even were its row to name the session's own link and family.
    await db.update(parentEmailChange).set({ guardianId: row.id, familyId: row.familyId }).where(eq(parentEmailChange.parentId, ana.id));
    expect(await findMyEmailChange(ctx, staffToken)).toEqual({ state: "gone" });
    expect(await confirmMyEmailChange(ctx, staffToken)).toEqual(refusal(EMAIL_COPY.linkNoGood));
    await db.delete(parentEmailChange);
    const { token } = await seedEmailChange({ parentId: ana.id, guardianId: row.id, familyId: row.familyId, newEmail: NEW });
    expect(await confirmEmailLinkAction(token)).toEqual(refusal(EMAIL_LINK_COPY.linkNoGood));
    expect((await person()).email).toBe(OLD);
    // One live request a person: the staff ask takes the place of the parent's own.
    await ask(NEWER);
    expect((await live()).map((r) => [r.newEmail, r.askedByStaff])).toEqual([[NEWER, registrar.id]]);
    expect(await findMyEmailChange(ctx, token)).toEqual({ state: "gone" });
  });

  it("drops the change, tells staff and sends the old address nothing when the link can't be mailed", async () => {
    await anaSetUp();
    mail.fail = true;
    expect(await ask()).toEqual(refusal("The email couldn't be sent. Check outgoing mail under Mail."));
    expect(await requests()).toEqual([]);
    expect(await audits("parent.email.staff_unsent")).toMatchObject([{ targetId: ana.id, after: { email: NEW } }]);
    expect(mail.outbox).toEqual([]);
    expect(await card()).toContain(">Email the confirmation link</button>");
  });

  it("holds a person's changes to 5 an hour, whatever the spelling of their id, and records the refusal once", async () => {
    await anaSetUp();
    for (let i = 0; i < 5; i++) expect(await ask()).toMatchObject({ ok: true });
    for (const id of [ana.id, ana.id.toUpperCase()]) {
      expect(await askSigninEmailAction(id, NEW, REASON, true)).toEqual(refusal("This person's sign-in email has been changed a few times in the last hour. Please wait a little while before trying again."));
    }
    expect((await audits("parent.email.staff_refused")).map((a) => a.after)).toEqual([{ reason: "rate_limited" }]);
    expect(mail.outbox).toHaveLength(10);
  });

  it("refuses someone blocked, someone who can't sign in, and while sign-ins are off, on the card and at the press", async () => {
    await anaSetUp();
    const off = async (words: string, pressed: string) => {
      const c = await card();
      expect(c).toContain(words);
      expect(c).not.toContain("<button");
      expect(await ask()).toEqual(refusal(pressed));
    };
    await seedParentSettings({ signin: false });
    await off("Parent sign-ins are switched off.", "Parent sign-ins are switched off, so nothing was changed.");
    await seedParentSettings(SIGNINS_ON);
    await db.update(guardian).set({ status: "disabled", disabledReason: "removed" }).where(eq(guardian.id, row.id));
    await off("This person can't sign in to any family right now.", "This person can't sign in to any family right now, so nothing was changed.");
    await db.update(parent).set({ blocked: true }).where(eq(parent.id, ana.id));
    await off("This person is blocked. Unblock them first if they should sign in again.", "This person is blocked. Unblock them first if they should sign in again.");
    expect(await requests()).toEqual([]);
    expect((await audits("parent.email.staff_refused")).map((a) => (a.after as { reason: string }).reason)).toEqual(["signins_off", "no_access", "blocked"]);
  });
});

describe("who may change it, and the club at Strict", () => {
  it("needs the permission that changes families with the page's own: the card says so, and the actions refuse", async () => {
    asStaff(await staffWith("parents@club.org", ["Parents.ReadWrite"]));
    const c = await card();
    expect(c).toContain("Only staff who can change families can change this.");
    expect(c).not.toContain("<button");
    await expect(changeSigninEmailAction(ana.id, NEW)).rejects.toBeInstanceOf(AccessDenied);
    asStaff(await staffWith("families@club.org", ["Roster.Read", "Roster.Family.ReadWrite"]));
    await expect(changeSigninEmailAction(ana.id, NEW)).rejects.toBeInstanceOf(AccessDenied);
    await expect(ask()).rejects.toBeInstanceOf(AccessDenied);
    await expect(cancelSigninEmailAction(ana.id)).rejects.toBeInstanceOf(AccessDenied);
    expect((await person()).email).toBe(OLD);
    asStaff(registrar);
    const loose = askSigninEmailAction as unknown as (...a: unknown[]) => Promise<unknown>;
    for (const args of [[{ id: ana.id }, NEW, REASON, true], ["not-an-id", NEW, REASON, true], [ana.id, 5, REASON, true], [ana.id, NEW, null, true], [ana.id, NEW, REASON, "yes"], [ana.id, "x".repeat(321), REASON, true]]) {
      expect(await loose(...args)).toEqual(refusal(WORDS.reload));
    }
  });

  it("at Strict leaves someone who never set up to the same staff, and someone who has to an Admin, at the press too", async () => {
    await toStrict();
    expect(await card()).toContain("Ana Rivera hasn't set up their sign-in yet, so a new email counts at once.");
    expect(await changeSigninEmailAction(ana.id, NEWER)).toEqual({ ok: true, message: WORDS.done(NEWER) });
    await anaSetUp();
    const c = await card();
    expect(c).toContain(WORDS.strict);
    expect(c).not.toContain("<button");
    expect(await ask()).toEqual(refusal(WORDS.strict));
    expect(await requests()).toEqual([]);
    expect(mail.outbox).toEqual([]);
    asStaff(admin);
    expect(await ask(NEW, REASON, false)).toEqual(refusal(WORDS.tick));
    expect(await ask()).toEqual({ ok: true, message: WORDS.sent(NEW) });
    asStaff(registrar);
    expect(await cancelSigninEmailAction(ana.id)).toEqual(refusal(WORDS.strict));
    expect(await live()).toHaveLength(1);
    expect(await confirmEmailLinkAction(linkTo(NEW))).toMatchObject({ ok: true });
  });

  it("a switch to Strict ends a change staff asked for that waits, and leaves a parent's own", async () => {
    await anaSetUp();
    const bea = await seedParent({ name: "Bea Other", email: "bea@example.com" });
    const hers = await seedGuardian({ parentId: bea.id, familyQboId: "20", sourceQboId: "21", status: "active" });
    await seedEmailChange({ parentId: bea.id, guardianId: hers.id, familyId: hers.familyId, newEmail: "bea.new@example.com" });
    await ask();
    const token = linkTo(NEW);
    await toStrict();
    expect((await live()).map((r) => r.parentId)).toEqual([bea.id]);
    expect((await audits("settings.parents.save")).at(-1)!.after).toMatchObject({ level: "strict", staffEmailRequestsCanceled: 1 });
    expect(await confirmEmailLinkAction(token)).toEqual(refusal(EMAIL_LINK_COPY.linkNoGood));
    expect((await person()).email).toBe(OLD);
  });
});

describe("the card", () => {
  it("shows a change that waits with its one button, and cancels it", async () => {
    await anaSetUp();
    await ask();
    const c = await card();
    expect(c).toMatch(/Waiting for ana\.new@example\.com to confirm, until <time [^>]*>[^<]*<\/time>\./);
    expect(c).toContain(">Cancel this change</button>");
    expect(c).not.toContain("New email");
    expect(await cancelSigninEmailAction(ana.id)).toEqual({ ok: true, message: WORDS.canceled });
    expect(await live()).toEqual([]);
    expect(await audits("parent.email.staff_canceled")).toMatchObject([{ actorId: registrar.id, targetId: ana.id, before: { waitingFor: NEW } }]);
    expect(await cancelSigninEmailAction(ana.id)).toEqual(refusal(WORDS.reload));
    expect(await card()).toContain(">Email the confirmation link</button>");
  });

  it("doesn't show the parent's own change as staff's, nor cancel it", async () => {
    await anaSetUp();
    await seedEmailChange({ parentId: ana.id, guardianId: row.id, familyId: row.familyId, newEmail: NEW });
    expect(await card()).not.toContain("Waiting for");
    expect(await cancelSigninEmailAction(ana.id)).toEqual(refusal(WORDS.reload));
    expect(await live()).toHaveLength(1);
  });

  it("has words in the audit log for everything this writes", () => {
    for (const a of ["staff_change", "staff_request", "staff_canceled", "staff_refused", "staff_unsent", "link_refused"]) {
      expect((ACTION_NAMES as Record<string, string>)[`parent.email.${a}`], a).toBeTruthy();
    }
  });
});

describe("the parent's own confirmed change", () => {
  it("keeps the password, passkeys, authenticator app and backup codes too, and ends sessions and devices (I.36)", async () => {
    await anaSetUp();
    const before = await factors();
    const [s] = await sessions();
    const { token } = await seedEmailChange({ parentId: ana.id, guardianId: row.id, familyId: row.familyId, newEmail: NEW });
    const ctx: ParentCtx = { door: "parent", parentId: ana.id, sessionId: s!.id, guardianId: row.id, familyId: row.familyId!, name: ana.name, email: OLD, families: [], ip: null };
    expect(await confirmMyEmailChange(ctx, token)).toMatchObject({ ok: true });
    expect((await person()).email).toBe(NEW);
    expect(await factors()).toEqual(before);
    expect(await sessions()).toEqual([]);
    expect(await db.select().from(signinCode).where(and(eq(signinCode.parentId, ana.id), isNull(signinCode.usedAt)))).toEqual([]);
    expect(await deviceRows(ana.id)).toEqual([]);
  });
});
