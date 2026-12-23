import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const breach = vi.hoisted(() => ({ outcome: { outcome: "clear" } as Record<string, unknown> }));
vi.mock("@/lib/parents/breach-check", () => ({ checkBreach: async () => breach.outcome }));
const label = vi.hoisted(() => ({ uris: [] as string[] }));
vi.mock("@/lib/parents/authenticator-qr", async (real) => {
  const m = await real<typeof import("@/lib/parents/authenticator-qr")>();
  return { ...m, authenticatorKeyUri: (club: string, who: string, secret: string) => { label.uris.push(who); return m.authenticatorKeyUri(club, who, secret); } };
});
import { cookieFromActions, cookiesSetByActions, cookiesSetBy, fromBrowser } from "../helpers/page-request";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { auditLog, staffAuthAccount, staffAuthenticator, staffAuthPasskey, staffAuthSession, staffAuthUser, staffAuthVerification, staffBackupCode, staffUser } from "@/lib/db/schema";
import * as actions from "@/app/staff/(app)/account/signin-actions";
import StaffAccountPage from "@/app/staff/(app)/account/page";
import { secretBox } from "@/lib/crypto/secret-box";
import { ACTION_NAMES } from "@/lib/audit/actions";
import { RATE_LIMITS, takeRateLimitPlace } from "@/lib/parents/rate-limit";
import { clubToday } from "@/lib/settings/club";
import { NEW_APP_LIFE_MS, startMyNewApp } from "@/lib/staff/signin/account-app";
import { mySignin, type MySignin } from "@/lib/staff/signin/account";
import { STAFF_ACCOUNT_COPY as COPY } from "@/lib/staff/signin/account-copy";
import { STAFF_SIGNIN_COPY } from "@/lib/staff/signin/copy";
import { contextOfSession, PROOF_LIFE_MS } from "@/lib/staff/signin/proof";
import { newestSignedOut, staffSigninStands } from "@/lib/staff/signin/signin-stands";
import { resetDb, seedParent, seedStaff } from "../helpers/db";
import { appCode, wrongAppCode } from "../helpers/authenticator";
import { seedPasskey } from "../helpers/passkey";
import { assertionFor, makePasskeyKey, registrationFor, type PasskeyKey } from "../helpers/passkey-keys";
import { STAFF_ORIGIN, STAFF_PASSWORD, STAFF_RP_ID, getStaffDoor, seedStaffLink, seedStaffPasskey, seedStaffPassword, staffCodeStep, staffPasskeySignin, staffPasswordStep, staffRegisterOptions,
  storePortalSignin } from "../helpers/staff-door";
import { hashStaffLink } from "@/lib/staff/signin/links";

/**
 * How you sign in, on a staff member's own Your account (staff portal sign-in, slice 3, issue #424;
 * docs/superpowers/specs/2026-12-21-staff-portal-sign-in-design.md, section 4): what counts as showing it's you, each
 * change and its refusals, and that no press ever reaches another person. The session is a real one, from the door.
 */
vi.mock("next/navigation", () => ({
  redirect: (url: string) => { throw Object.assign(new Error("NEXT_REDIRECT"), { url }); }, notFound: () => { throw new Error("NEXT_NOT_FOUND"); }, usePathname: () => "/staff/account",
}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));

const REFUSED = "staff.signin.change_refused", UNPROVED = "staff.signin.prove_refused";
beforeEach(async () => {
  await resetDb(); await storePortalSignin(true);
  breach.outcome = { outcome: "clear" };
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

const audits = async (...names: string[]) => (await db.select().from(auditLog).orderBy(auditLog.id)).filter((r) => names.includes(r.action));
const reasons = async (name = REFUSED) => (await audits(name)).map((r) => (r.after as { reason: string }).reason);
const sessionsOf = (authUserId: string) => db.select().from(staffAuthSession).where(eq(staffAuthSession.userId, authUserId));
const passkeysOf = (authUserId: string) => db.select().from(staffAuthPasskey).where(eq(staffAuthPasskey.userId, authUserId));
/** Everything about one person's way in, to compare before and after somebody else's presses. */
const wayIn = async (authUserId: string) => JSON.stringify([await passkeysOf(authUserId), await sessionsOf(authUserId), await db.select().from(staffAuthAccount).where(eq(staffAuthAccount.userId, authUserId)),
  await db.select().from(staffAuthenticator).where(eq(staffAuthenticator.userId, authUserId)), await db.select().from(staffBackupCode).where(eq(staffBackupCode.userId, authUserId)).orderBy(staffBackupCode.id)]);

type Person = { id: string; authUserId: string; cookie: string; sessionId: string };
let people = 0;
/** Somebody signed in with their passkey, through the door. */
async function withPasskey(): Promise<Person & { key: PasskeyKey & { rowId: string } }> {
  const p = await seedStaff({ email: `key${++people}@example.org`, name: `Key ${people}` });
  const key = await seedStaffPasskey(p.id);
  const { session } = await staffPasskeySignin(key);
  const [s] = await sessionsOf(key.authUserId);
  return { id: p.id, authUserId: key.authUserId, cookie: session, sessionId: s!.id, key };
}
/** Somebody signed in with their password and a backup code, through the door. */
async function withPassword(): Promise<Person & { email: string; secret: string; codes: string[]; appId: string }> {
  const p = await seedStaff({ email: `word${++people}@example.org`, name: `Word ${people}` });
  const made = await seedStaffPassword(p.id);
  const { step } = await staffPasswordStep(p.email);
  const { session } = await staffCodeStep(made.codes[0]!, { cookie: step });
  const [s] = await sessionsOf(made.authUserId);
  return { id: p.id, authUserId: made.authUserId, cookie: session, sessionId: s!.id, email: p.email, secret: made.secret, codes: made.codes, appId: made.appId };
}
/** The session's sign-in was longer ago than a proof lives. */
const stale = (p: Person) => db.update(staffAuthSession).set({ createdAt: new Date(Date.now() - PROOF_LIFE_MS - 1000), provedAt: null } as never).where(eq(staffAuthSession.id, p.sessionId));
const as = (p: Person, more = "") => fromBrowser([p.cookie, more].filter(Boolean).join("; "));
const view = async (p: Person) => (await mySignin({ staffUserId: p.id, sessionId: p.sessionId, email: "", ip: null })) as Extract<MySignin, { kind: "portal" }>;

/** A sign-in's challenge answered by `key`, given to the page's own action. */
async function provePasskey(p: Person, key: PasskeyKey, o: { flags?: number } = {}) {
  const asked = await getStaffDoor("/passkey/generate-authenticate-options");
  const { challenge } = (await asked.json()) as { challenge: string };
  as(p, cookiesSetBy(asked, "br_staff.better-auth-passkey"));
  return actions.proveWithPasskeyAction(assertionFor(key, challenge, { origin: STAFF_ORIGIN, rpId: STAFF_RP_ID, counter: 50, ...o }));
}
/** Add a passkey as the card does: the options for this session, answered by a new key, given to the action. */
async function add(p: Person, o: { name?: unknown; optionsOf?: Person; link?: string; key?: PasskeyKey } = {}) {
  const options = await staffRegisterOptions(o.link ?? "account", { cookie: (o.optionsOf ?? p).cookie });
  const key = o.key ?? makePasskeyKey();
  const body = options.body as { challenge: string; user: { name: string }; excludeCredentials?: { id: string }[] } | null;
  as(p, options.cookie);
  return { key, options, body, said: body ? await actions.addMyPasskeyAction(o.name, registrationFor(key, body.challenge, { origin: STAFF_ORIGIN, rpId: STAFF_RP_ID })) : null };
}

describe("what the card is given", () => {
  it("a passkey's row id, name and two times, and nothing else of it", async () => {
    const p = await withPasskey();
    expect(await view(p)).toEqual({ kind: "portal", proved: true, passkeys: [{ id: p.key.rowId, name: null, createdAt: expect.any(String), lastUsedAt: expect.any(String) }], password: false, app: null, codesLeft: 0, stay: [p.key.rowId] });
    const w = await withPassword();
    expect(await view(w)).toEqual({ kind: "portal", proved: true, passkeys: [], password: true, app: { createdAt: expect.any(String) }, codesLeft: 9, stay: [] });
  });

  it("the page draws the card for a portal sign-in, and one line for an outside account, refused every change", async () => {
    const p = await withPasskey();
    as(p);
    const shown = (el: unknown) => JSON.stringify(el, (k, v: unknown) => (k === "_owner" || k === "_store" ? undefined : v)); // the props sent to the browser
    expect(shown(await StaffAccountPage())).toContain(p.key.rowId);
    expect(shown(await StaffAccountPage())).not.toContain(p.key.id);
    // The same session, its account now Google's.
    await db.delete(staffAuthPasskey);
    await db.insert(staffAuthAccount).values({ id: "g", accountId: "g", providerId: "google", userId: p.authUserId });
    expect(shown(await StaffAccountPage())).toContain(COPY.outside("Google"));
    const before = await wayIn(p.authUserId);
    for (const press of [() => actions.changeMyPasswordAction(STAFF_PASSWORD, STAFF_PASSWORD), () => actions.newMyBackupCodesAction(), () => actions.startMyNewAppAction(),
      () => actions.removeMyPasskeyAction("x"), () => actions.renameMyPasskeyAction("x", "y"), () => actions.signOutEverywhereAction()]) expect(await press()).toEqual({ ok: false, errors: [COPY.notHere] });
    expect(new Set(await reasons())).toEqual(new Set(["outside_account"]));
    // The rest, each stopped by something before the account's kind is even asked.
    for (const press of [() => actions.addMyPasskeyAction("y", {}), () => actions.finishMyNewAppAction("123456"), () => actions.proveWithPasswordAction(STAFF_PASSWORD, "123456"),
      () => provePasskey(p, p.key)]) expect(await press()).toMatchObject({ ok: false });
    // No challenge for a passkey either, so none can be added.
    expect((await staffRegisterOptions("account", { cookie: p.cookie })).res.status).toBe(404);
    expect(await wayIn(p.authUserId)).toBe(before);
  });
});

describe("showing it's you", () => {
  it("a sign-in counts for ten minutes; then every change but a name and signing out everywhere asks again", async () => {
    const p = await withPassword();
    await stale(p);
    expect((await view(p)).proved).toBe(false);
    as(p);
    const ask = { ok: false, errors: [COPY.proveAgain], prove: true };
    expect(await actions.newMyBackupCodesAction()).toEqual(ask);
    expect(await actions.changeMyPasswordAction("another plain password", "another plain password")).toEqual(ask);
    expect(await actions.startMyNewAppAction()).toEqual(ask);
    expect(await actions.removeMyPasskeyAction("x")).toEqual(ask);
    expect((await staffRegisterOptions("account", { cookie: p.cookie })).res.status).toBe(404);
    expect(await reasons()).toEqual(Array(4).fill("not_proved"));
    expect(cookiesSetByActions()).toEqual([]);
    expect(await actions.signOutEverywhereAction()).toEqual({ ok: true, message: COPY.signedOut });
  });

  it("their own passkey proves it, for this session alone, with no session made and no cookie set", async () => {
    const p = await withPasskey();
    const { session: other } = await staffPasskeySignin(p.key, { counter: 2 });
    expect(other).not.toBe("");
    await db.update(staffAuthSession).set({ createdAt: new Date(Date.now() - 3_600_000) } as never);
    expect(await provePasskey(p, p.key)).toEqual({ ok: true, message: COPY.proved });
    const rows = await sessionsOf(p.authUserId);
    expect(rows).toHaveLength(2);
    expect(rows.filter((s) => s.provedAt !== null).map((s) => s.id)).toEqual([p.sessionId]);
    expect(cookiesSetByActions()).toEqual([]);
    expect((await view(p)).proved).toBe(true);
    expect((await audits("staff.signin.proved_again")).map((r) => [r.actorId, r.after])).toEqual([[p.id, { factor: "passkey", passkeyId: p.key.rowId }]]);
  });

  it("another staff member's passkey, a parent's, one of nobody's, and one with nobody verified prove nothing", async () => {
    const p = await withPasskey(), other = await withPasskey();
    await stale(p);
    const theirs = await wayIn(other.authUserId);
    const no = { ok: false, errors: [COPY.passkeyRejected] };
    expect(await provePasskey(p, other.key)).toEqual(no);
    expect(await provePasskey(p, makePasskeyKey())).toEqual(no);
    const parent = await seedParent({ name: "Pat Example", email: `key${people - 1}@example.org` }); // the staff member's own address
    expect(await provePasskey(p, await seedPasskey(parent.id))).toEqual(no);
    expect(await provePasskey(p, p.key, { flags: 0x01 })).toEqual(no);
    expect(await actions.proveWithPasskeyAction({ junk: true })).toEqual(no);
    expect(await reasons(UNPROVED)).toEqual(["not_theirs", "passkey_failed", "passkey_failed", "not_verified", "not_an_assertion"]);
    expect((await view(p)).proved).toBe(false);
    expect(await wayIn(other.authUserId)).toBe(theirs);
  });

  it("the password counts only with a code of the app's or a backup code, each spent once, in one answer whichever was wrong", async () => {
    const p = await withPassword();
    await stale(p);
    as(p);
    const no = { ok: false, errors: [COPY.passwordRejected] };
    expect(await actions.proveWithPasswordAction(STAFF_PASSWORD, "")).toEqual(no);
    expect(await actions.proveWithPasswordAction(STAFF_PASSWORD, wrongAppCode(p.secret))).toEqual(no);
    expect(await actions.proveWithPasswordAction("not my password at all", p.codes[1]!)).toEqual(no);
    expect(await actions.proveWithPasswordAction(STAFF_PASSWORD, { code: 1 })).toEqual(no);
    expect(await reasons(UNPROVED)).toEqual(["wrong_code", "wrong_code", "wrong_password", "not_a_password"]);
    expect((await view(p)).proved).toBe(false);
    expect((await view(p)).codesLeft).toBe(9);
    expect(await actions.proveWithPasswordAction(STAFF_PASSWORD, p.codes[1]!)).toEqual({ ok: true, message: COPY.proved });
    expect((await view(p)).proved).toBe(true);
    await stale(p);
    expect(await actions.proveWithPasswordAction(STAFF_PASSWORD, p.codes[1]!)).toEqual(no);
    expect(await actions.proveWithPasswordAction(STAFF_PASSWORD, appCode(p.secret))).toEqual({ ok: false, errors: [COPY.tooManyTries] });
  });

  it("wrong tries are counted for the person, in every session of theirs, and never against anyone else", async () => {
    const p = await withPassword(), other = await withPassword();
    as(p);
    for (let i = 0; i < RATE_LIMITS.staff_prove_again.max; i++) await actions.proveWithPasswordAction("wrong wrong wrong wrong", "123456");
    expect(await actions.proveWithPasswordAction(STAFF_PASSWORD, p.codes[1]!)).toEqual({ ok: false, errors: [COPY.tooManyTries] });
    expect((await reasons(UNPROVED)).at(-1)).toBe("rate_limited");
    // A wrong password never uses up the codes' own count, so the sign-in page still takes them.
    const { step } = await staffPasswordStep(p.email);
    expect((await staffCodeStep(p.codes[2]!, { cookie: step })).body).toEqual({ ok: true });
    as(other);
    expect(await actions.proveWithPasswordAction(STAFF_PASSWORD, other.codes[1]!)).toEqual({ ok: true, message: COPY.proved });
  });

  it("a full count of code tries answers a right password as it does a wrong one", async () => {
    const p = await withPassword();
    for (let i = 0; i < RATE_LIMITS.staff_second_step.max; i++) await takeRateLimitPlace("staff_second_step", p.id);
    as(p);
    const full = { ok: false, errors: [COPY.tooManyTries] };
    expect(await actions.proveWithPasswordAction("wrong wrong wrong wrong", p.codes[1]!)).toEqual(full);
    expect(await actions.proveWithPasswordAction(STAFF_PASSWORD, p.codes[1]!)).toEqual(full);
    expect(await reasons(UNPROVED)).toEqual(["rate_limited"]);
    expect((await view(p)).codesLeft).toBe(9);
  });

  it("a proof older than the newest passkey, or the newest app, no longer counts", async () => {
    const p = await withPasskey();
    expect((await add(p)).said).toEqual({ ok: true, message: COPY.passkeyAdded });
    expect((await view(p)).proved).toBe(false);
    expect(await actions.removeMyPasskeyAction(p.key.rowId)).toMatchObject({ ok: false, prove: true });
    const w = await withPassword();
    await db.update(staffAuthenticator).set({ createdAt: new Date(Date.now() + 1000) }).where(eq(staffAuthenticator.id, w.appId));
    expect((await view(w)).proved).toBe(false);
  });
});

describe("passkeys", () => {
  it("one is added under the sign-in account, named or not, and signs in; the browser is told which they have", async () => {
    const p = await withPasskey();
    const { key, body, said } = await add(p, { name: "  My phone " });
    expect(said).toEqual({ ok: true, message: COPY.passkeyAdded });
    expect(body!.user.name).toBe(`Key ${people} (staff)`);
    expect(body!.excludeCredentials!.map((c) => c.id)).toEqual([p.key.id]);
    const row = (await passkeysOf(p.authUserId)).find((k) => k.credentialID === key.id)!;
    expect(row).toMatchObject({ name: "My phone", origin: STAFF_ORIGIN, userId: p.authUserId, transports: "internal,hybrid" });
    expect((await staffPasskeySignin(key)).body).toEqual({ ok: true });
    expect((await audits("staff.signin.passkey_add")).map((r) => r.after)).toEqual([{ passkeyId: row.id, name: "My phone" }]);
    // Never in the audit log: the credential, or its key.
    const log = JSON.stringify(await db.select().from(auditLog), (_, v: unknown) => (typeof v === "bigint" ? String(v) : v));
    for (const secret of [key.id, key.publicKey, p.key.id]) expect(log).not.toContain(secret);
  });

  it("a challenge made for a link, for another session of theirs or for another person adds nothing", async () => {
    const p = await withPasskey(), other = await withPasskey();
    const { session } = await staffPasskeySignin(p.key, { counter: 5 });
    const invited = await seedStaff({ email: "new@example.org", status: "invited" });
    const token = await seedStaffLink(invited.id);
    const no = { ok: false, errors: [COPY.addFailed] };
    expect((await add(p, { link: hashStaffLink(token) })).said).toEqual(no);
    expect((await add(p, { optionsOf: { ...p, cookie: session } })).said).toEqual(no);
    expect((await add(p, { optionsOf: other })).said).toEqual(no);
    expect((await add(p, { key: other.key })).said).toEqual(no);
    expect(await reasons()).toEqual(["other_link", "other_link", "other_link", "already_added"]);
    expect(await db.select().from(staffAuthPasskey)).toHaveLength(2);
  });

  it("the options answer only for `account` with a session, never for a context the browser made up or was told", async () => {
    const p = await withPasskey();
    const ask = async (query: string, cookie = p.cookie) => (await getStaffDoor(`/passkey/generate-register-options${query}`, { cookie })).status;
    expect(await ask("?context=account")).toBe(200);
    expect(await ask("?context=account", "")).toBe(404);
    expect(await ask(`?context=${encodeURIComponent(contextOfSession(p.sessionId))}`)).toBe(404);
    expect(await ask("?context=account&name=Somebody")).toBe(404);
    const [kept] = await db.select().from(staffAuthVerification);
    expect(kept!.value).toContain(p.sessionId);
    await storePortalSignin(false);
    expect(await ask("?context=account")).toBe(404);
  });

  it("a name is one line of up to 50 characters, and renaming doesn't ask who they are again", async () => {
    const p = await withPasskey();
    await stale(p); as(p);
    for (const bad of ["x".repeat(51), "two\nlines", 7]) expect(await actions.renameMyPasskeyAction(p.key.rowId, bad)).toEqual({ ok: false, errors: [COPY.badName] });
    expect(await actions.renameMyPasskeyAction(p.key.rowId, "Laptop")).toEqual({ ok: true, message: COPY.renamed });
    expect((await view(p)).passkeys[0]!.name).toBe("Laptop");
    expect(await actions.renameMyPasskeyAction(p.key.rowId, " ")).toEqual({ ok: true, message: COPY.renamed });
    expect((await view(p)).passkeys[0]!.name).toBeNull();
  });

  it("the last way in stays, counting only what works now, and two removes at once leave one", async () => {
    const p = await withPasskey();
    as(p);
    expect(await actions.removeMyPasskeyAction(p.key.rowId)).toEqual({ ok: false, errors: [COPY.lastWay] });
    // One made at an old address of the portal's doesn't work now, so it doesn't count.
    const old = makePasskeyKey(), second = makePasskeyKey();
    const row = (key: PasskeyKey, origin: string) => ({ id: randomUUID(), userId: p.authUserId, credentialID: key.id, publicKey: key.publicKey, counter: 0, deviceType: "x", backedUp: true, origin, createdAt: new Date(0) });
    const oldRow = row(old, "https://old.example.org"), secondRow = row(second, STAFF_ORIGIN);
    await db.insert(staffAuthPasskey).values(oldRow);
    expect((await view(p)).stay).toEqual([p.key.rowId]);
    expect(await actions.removeMyPasskeyAction(p.key.rowId)).toEqual({ ok: false, errors: [COPY.lastWay] });
    expect(await actions.removeMyPasskeyAction(oldRow.id)).toEqual({ ok: true, message: COPY.removed });
    await db.insert(staffAuthPasskey).values(secondRow);
    expect((await view(p)).stay).toEqual([]);
    const both = await Promise.all([actions.removeMyPasskeyAction(p.key.rowId), actions.removeMyPasskeyAction(secondRow.id)]);
    expect(both.map((r) => r.ok).sort()).toEqual([false, true]);
    expect(await passkeysOf(p.authUserId)).toHaveLength(1);
    // Their other sessions go on.
    expect(await sessionsOf(p.authUserId)).toHaveLength(1);
  });

  it("a password and an app the portal can open are a way in; an app it can't open isn't", async () => {
    const p = await withPassword();
    const key = makePasskeyKey(), id = randomUUID();
    const put = () => db.insert(staffAuthPasskey).values({ id, userId: p.authUserId, credentialID: key.id, publicKey: key.publicKey, counter: 0, deviceType: "x", backedUp: true, origin: STAFF_ORIGIN, createdAt: new Date(0) });
    await put(); as(p);
    await db.update(staffAuthenticator).set({ secretKeyId: "a-key-since-lost" });
    expect(await actions.removeMyPasskeyAction(id)).toEqual({ ok: false, errors: [COPY.lastWay] });
    await db.update(staffAuthenticator).set({ secretKeyId: secretBox().currentKeyId });
    expect(await actions.removeMyPasskeyAction(id)).toEqual({ ok: true, message: COPY.removed });
  });
});

describe("the password, the app and the codes", () => {
  const NEW = "five other plain words here";
  it("a new password meets the same rule and breach check, keeps the rest, and ends every session", async () => {
    const p = await withPassword();
    const { step } = await staffPasswordStep(p.email); // a right password, waiting for its code
    as(p);
    const no = (words: string) => ({ ok: false, errors: [words] });
    expect(await actions.changeMyPasswordAction(NEW, `${NEW}!`)).toEqual(no(STAFF_SIGNIN_COPY.mismatch));
    expect(await actions.changeMyPasswordAction("short", "short")).toEqual(no(STAFF_SIGNIN_COPY.tooShort));
    breach.outcome = { outcome: "found" };
    expect(await actions.changeMyPasswordAction(NEW, NEW)).toEqual(no(STAFF_SIGNIN_COPY.breached));
    breach.outcome = { outcome: "not_checked", why: "timeout" };
    expect(await actions.changeMyPasswordAction(NEW, NEW)).toEqual({ ok: true, message: COPY.passwordChanged });
    expect(await sessionsOf(p.authUserId)).toEqual([]);
    expect((await audits("staff.signin.password_change")).map((r) => r.after)).toEqual([{ breachChecked: false, breachNotChecked: "timeout", sessionsEnded: 1 }]);
    expect((await staffCodeStep(p.codes[1]!, { cookie: step })).body).toEqual({ ok: false, error: "rejected" });
    expect((await staffPasswordStep(p.email)).step).toBe("");
    const again = await staffPasswordStep(p.email, NEW);
    expect((await staffCodeStep(p.codes[1]!, { cookie: again.step })).body).toEqual({ ok: true });
    const log = JSON.stringify(await db.select().from(auditLog), (_, v: unknown) => (typeof v === "bigint" ? String(v) : v));
    const [account] = await db.select().from(staffAuthAccount).where(eq(staffAuthAccount.userId, p.authUserId));
    for (const secret of [NEW, account!.password!, p.secret, ...p.codes]) expect(log).not.toContain(secret);
  });

  it("someone with a passkey alone is given no password, no app and no codes", async () => {
    const p = await withPasskey();
    as(p);
    for (const press of [() => actions.changeMyPasswordAction(NEW, NEW), () => actions.newMyBackupCodesAction(), () => actions.startMyNewAppAction()]) expect(await press()).toEqual({ ok: false, errors: [COPY.notHere] });
    expect(await reasons()).toEqual(["no_password", "no_app", "no_app"]);
    expect(await db.select().from(staffAuthAccount)).toEqual([]);
  });

  it("ten new backup codes take the place of the old at once, and a sign-in that spent an old one is refused", async () => {
    const p = await withPassword();
    const [spent] = (await db.select().from(staffBackupCode)).filter((c) => c.usedAt !== null);
    const [account] = await db.select().from(staffAuthAccount);
    as(p);
    const r = await actions.newMyBackupCodesAction();
    expect(r).toMatchObject({ ok: true, message: COPY.codesMade });
    const codes = (r as { codes: string[] }).codes;
    expect(new Set([...codes, ...p.codes]).size).toBe(20);
    expect((await view(p)).codesLeft).toBe(10);
    const proof = { staffUserId: p.id, authUserId: p.authUserId, credentialId: account!.id, credentialUpdatedAt: account!.updatedAt as Date, signedOutSeen: 0, spent: { backupCodeId: spent!.id } };
    expect(await staffSigninStands(proof, p.sessionId, null)).toBe(false);
    expect(await reasons("signin.refused")).toEqual(["backup_code_gone"]);
    const { step } = await staffPasswordStep(p.email);
    expect((await staffCodeStep(p.codes[3]!, { cookie: step })).body).toEqual({ ok: false, error: "rejected" });
    expect((await staffCodeStep(codes[0]!, { cookie: step })).body).toEqual({ ok: true });
  });

  /** The first press: the new app's secret as shown, and the cookie it waits in. */
  async function newApp(p: Person) {
    as(p);
    const r = await actions.startMyNewAppAction();
    return { r, secret: (r as { app: { key: string } }).app.key.replaceAll(" ", ""), waiting: cookieFromActions("br_staff.new_app") };
  }

  it("a new app replaces the old, with ten new codes, only once its first code is right", async () => {
    const p = await withPassword();
    const { secret, waiting } = await newApp(p);
    const [c] = cookiesSetByActions();
    expect(c!.options).toMatchObject({ httpOnly: true, sameSite: "strict", path: "/staff/account", maxAge: NEW_APP_LIFE_MS / 1000 });
    expect(decodeURIComponent(waiting)).not.toContain(secret);
    expect(JSON.stringify(await db.select().from(staffAuthenticator))).not.toContain(secret);
    as(p, waiting);
    expect(await actions.finishMyNewAppAction(wrongAppCode(secret))).toEqual({ ok: false, errors: [STAFF_SIGNIN_COPY.appCodeRejected] });
    expect((await db.select().from(staffAuthenticator)).map((a) => a.id)).toEqual([p.appId]);
    const used = appCode(secret);
    const r = await actions.finishMyNewAppAction(used);
    expect(r).toMatchObject({ ok: true, message: COPY.newAppDone });
    expect((r as { codes: string[] }).codes).toHaveLength(10);
    expect(cookieFromActions("br_staff.new_app")).toBe("");
    const apps = await db.select().from(staffAuthenticator);
    expect(apps).toHaveLength(1);
    expect(apps[0]!.id).not.toBe(p.appId);
    // The code that finished it is used, the old app and codes are over, and the cookie, kept by hand, does nothing more.
    const { step } = await staffPasswordStep(p.email);
    for (const old of [used, appCode(p.secret), p.codes[4]!]) expect((await staffCodeStep(old, { cookie: step })).body).toEqual({ ok: false, error: "rejected" });
    await db.update(staffAuthSession).set({ provedAt: new Date(Date.now() + 1000) }).where(eq(staffAuthSession.id, p.sessionId));
    as(p, waiting);
    expect(await actions.finishMyNewAppAction(appCode(secret))).toEqual({ ok: false, errors: [COPY.newAppGone] });
    expect(await reasons()).toEqual(["wrong_code", "app_changed"]);
  });

  it("what waits opens only for its person and its session, and not after five minutes", async () => {
    const p = await withPassword(), other = await withPassword();
    const { secret, waiting } = await newApp(p);
    const gone = { ok: false, errors: [COPY.newAppGone] };
    const theirs = await wayIn(other.authUserId);
    as(other, waiting);
    expect(await actions.finishMyNewAppAction(appCode(secret))).toEqual(gone);
    expect(await wayIn(other.authUserId)).toBe(theirs);
    const { step } = await staffPasswordStep(p.email);
    const { session } = await staffCodeStep(p.codes[1]!, { cookie: step });
    as({ ...p, cookie: session }, waiting);
    expect(await actions.finishMyNewAppAction(appCode(secret))).toEqual(gone);
    as(p);
    expect(await actions.finishMyNewAppAction(appCode(secret))).toEqual(gone);
    as(p, waiting);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + NEW_APP_LIFE_MS + 1000 });
    expect(await actions.finishMyNewAppAction(appCode(secret))).toEqual(gone);
    vi.useRealTimers();
    expect((await db.select().from(staffAuthenticator).where(eq(staffAuthenticator.userId, p.authUserId))).map((a) => a.id)).toEqual([p.appId]);
  });
});

describe("a new app's time and name", () => {
  it("one starts only with a proof that lasts as long as it may take, and its entry is named with the day", async () => {
    const p = await withPassword();
    as(p);
    const who = { staffUserId: p.id, sessionId: p.sessionId, email: p.email, ip: null };
    const signedInFor = (ms: number) => db.update(staffAuthSession).set({ createdAt: new Date(Date.now() - ms), provedAt: null } as never).where(eq(staffAuthSession.id, p.sessionId));
    await db.update(staffAuthenticator).set({ createdAt: new Date(0) });
    await signedInFor(PROOF_LIFE_MS - NEW_APP_LIFE_MS + 1000);
    expect((await view(p)).proved).toBe(true);
    expect(await startMyNewApp(who)).toEqual({ ok: false, errors: [COPY.proveAgain], prove: true });
    await signedInFor(PROOF_LIFE_MS - NEW_APP_LIFE_MS - 30_000);
    label.uris.length = 0;
    expect(await startMyNewApp(who)).toMatchObject({ ok: true });
    expect(label.uris).toEqual([`Staff sign-in ${await clubToday()}`]);
  });
});

describe("signing out everywhere", () => {
  it("ends every session, and neither a password waiting for its code nor a sign-in finishing just then survives", async () => {
    const p = await withPassword(), k = await withPasskey();
    const { step } = await staffPasswordStep(p.email);
    as(p);
    expect(await actions.signOutEverywhereAction()).toEqual({ ok: true, message: COPY.signedOut });
    expect(await sessionsOf(p.authUserId)).toEqual([]);
    expect((await staffCodeStep(p.codes[1]!, { cookie: step })).body).toEqual({ ok: false, error: "rejected" });
    expect(await reasons("signin.refused")).toEqual(["signed_out_everywhere"]);
    // A passkey checked before the press, whose session is made after it.
    const proof = { staffUserId: k.id, authUserId: k.authUserId, passkeyId: k.key.rowId, counter: 9, signedOutSeen: await newestSignedOut(db, k.id) };
    as(k);
    await actions.signOutEverywhereAction();
    await db.insert(staffAuthSession).values({ id: "late", token: "late", userId: k.authUserId, expiresAt: new Date(Date.now() + 60_000) });
    expect(await staffSigninStands(proof, "late", null)).toBe(false);
    expect((await reasons("signin.refused")).at(-1)).toBe("signed_out_everywhere");
    // A fresh sign-in works.
    expect((await staffPasskeySignin(k.key, { counter: 10 })).body).toEqual({ ok: true });
    expect((await audits("staff.signin.sign_out_everywhere")).map((r) => [r.actorId, r.after])).toEqual([[p.id, { sessionsEnded: 1 }], [k.id, { sessionsEnded: 1 }]]);
  });
});

describe("nobody else's", () => {
  it("every press, given another staff member's ids and secrets, changes nothing of theirs", async () => {
    const a = await withPassword(), b = await withPasskey();
    await add(b, { name: "Theirs" }); // so theirs isn't refused only as a last way in
    const theirs = await wayIn(b.authUserId);
    as(a);
    for (const id of [b.key.rowId, b.key.id, b.id, b.authUserId, b.sessionId]) {
      expect(await actions.removeMyPasskeyAction(id)).toEqual({ ok: false, errors: [COPY.notYours] });
      expect(await actions.renameMyPasskeyAction(id, "Mine now")).toEqual({ ok: false, errors: [COPY.notYours] });
    }
    expect(await actions.removeMyPasskeyAction({ id: b.key.rowId })).toEqual({ ok: false, errors: [COPY.notYours] });
    await actions.finishMyNewAppAction(b.id);
    await actions.proveWithPasswordAction(b.id, b.authUserId);
    await actions.newMyBackupCodesAction();
    await provePasskey(a, b.key);
    as(a);
    await actions.changeMyPasswordAction(b.id.padEnd(40, "x"), b.id.padEnd(40, "x"));
    expect(await wayIn(b.authUserId)).toBe(theirs);
    for (const r of (await audits(...Object.keys(ACTION_NAMES).filter((n) => n.startsWith("staff.signin.")))).filter((r) => r.actorId === a.id)) expect([r.targetType, r.targetId]).toEqual(["staff_user", a.id]);
  });

  it("someone turned off since, or a session ended since, changes nothing; and changes are limited in an hour", async () => {
    const p = await withPassword();
    const who = { staffUserId: p.id, sessionId: p.sessionId, email: p.email, ip: null };
    const { newMyBackupCodes } = await import("@/lib/staff/signin/account");
    await db.update(staffUser).set({ status: "disabled" }).where(eq(staffUser.id, p.id));
    expect(await newMyBackupCodes(who)).toEqual({ ok: false, errors: [COPY.failed] });
    await db.update(staffUser).set({ status: "active" }).where(eq(staffUser.id, p.id));
    expect(await newMyBackupCodes({ ...who, sessionId: "gone" })).toEqual({ ok: false, errors: [COPY.failed] });
    expect(await newMyBackupCodes({ ...who, sessionId: undefined })).toEqual({ ok: false, errors: [COPY.failed] });
    expect(await reasons()).toEqual(["not_active", "session_ended", "session_ended"]);
    for (let i = 3; i < RATE_LIMITS.staff_signin_settings.max; i++) await newMyBackupCodes({ ...who, sessionId: "gone" });
    expect(await newMyBackupCodes(who)).toEqual({ ok: false, errors: [COPY.tooManyChanges] });
    expect((await reasons()).at(-1)).toBe("rate_limited");
    expect(await db.select().from(staffAuthUser)).toHaveLength(1);
  });
});
