import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Msg = { to: string; subject: string; text: string; html: string };
const outbox = vi.hoisted(() => [] as Msg[]);
vi.mock("@/lib/mail/senders", () => ({ SMTP_PASSWORD_AAD: "mail:smtp-password", buildSender: async () => async (m: Msg) => { outbox.push(m); } }));

import { and, eq, sql } from "drizzle-orm";
import { env } from "@/env";
import { db } from "@/lib/db/client";
import { auditLog, authProvider, guardian, parent, parentAuthAccount, parentAuthSession, parentAuthUser, parentConnectedAccount, setting, signinCode } from "@/lib/db/schema";
import { PARENTS_KEY } from "@/lib/parents/settings";
import { ACCOUNT_COPY, SIGNIN_SETTINGS_COPY as COPY } from "@/lib/parents/signin-settings-copy";
import { clubUsesAccounts, connectMyAccount, disconnectMyAccount, myAccounts } from "@/lib/parents/connected-accounts";
import { changeMyPassword, signOutEverywhere } from "@/lib/parents/signin-settings";
import { moveSigninEmail } from "@/lib/parents/email-address";
import { resetSignin } from "@/lib/parents/signin-reset";
import { askEmailChange } from "@/lib/parents/staff-email-change";
import { confirmEmailFromLink } from "@/lib/parents/email-link";
import { choosePasswordFromLink } from "@/lib/parents/password-set";
import { blockPerson } from "@/lib/parents/people";
import { factorCounts, setLevel } from "@/lib/parents/switches";
import { sessionStrongAt } from "@/lib/parents/asking-again";
import { resetDb, seedGuardianInFamily, seedParent, seedStaff, seedWorkingMail } from "../helpers/db";
import { SIGNINS_ON, seedParentSettings } from "../helpers/roster-cache";
import { DOOR_IP, DOOR_PASSWORD, cookieNamed, cookiesSet, getDoor, postDoor, setCookieLine, signInThroughDoor } from "../helpers/parent-door";
import { mintLink, seedPassword } from "../helpers/signin-links";
import { seedPasskey } from "../helpers/passkey";
import { GOOGLE_APP, MICROSOFT_APP, providersOn, seedConnectedAccount, standInProviders, switchProviders, type Claims } from "../helpers/connected-accounts";

/**
 * Connecting and disconnecting a parent's own Google or Microsoft account (the spec of 2026-12-21, slice 2; issue #406).
 * The start and the return are reached as a browser reaches them, with a real session from the door; only Google's and
 * Microsoft's own addresses are stood in for, with ID tokens signed by a real key.
 */

type Person = { id: string; email: string; authUserId: string };
type In = { cookie: string; sessionId: string; ctx: { parentId: string; sessionId: string; email: string; ip: string } };
let idp: ReturnType<typeof standInProviders>;

async function seedPerson(name: string, familyQboId: string): Promise<Person> {
  const p = await seedParent({ name, email: `${name.toLowerCase()}@example.com` });
  await seedGuardianInFamily({ parentId: p.id, familyQboId });
  await seedPassword(p.authUserId, DOOR_PASSWORD);
  return p;
}
async function signedIn(p: Person): Promise<In> {
  const before = new Set((await sessionsOf(p)).map((s) => s.id));
  const r = await signInThroughDoor(outbox as never, p.email);
  expect(r.body).toMatchObject({ ok: true });
  const s = (await sessionsOf(p)).find((x) => !before.has(x.id))!;
  return { cookie: r.cookie, sessionId: s.id, ctx: { parentId: p.id, sessionId: s.id, email: p.email, ip: DOOR_IP } };
}
const sessionsOf = (p: Person) => db.select({ id: parentAuthSession.id, strongAt: parentAuthSession.strongAt }).from(parentAuthSession).where(eq(parentAuthSession.userId, p.authUserId));
const proofAgo = (sessionId: string, minutes: number) => db.update(parentAuthSession).set({ strongAt: new Date(Date.now() - minutes * 60_000) }).where(eq(parentAuthSession.id, sessionId));
const rows = () => db.select().from(parentConnectedAccount);
const audits = async (action: string) => (await db.select().from(auditLog).where(eq(auditLog.action, action)));
const refusals = async () => (await audits("signin.refused")).map((r) => [r.targetId, r.after]);

type Provider = "google" | "microsoft";
/** A press of Connect: the answer, the address, and the round trip's cookie. */
async function start(who: Pick<In, "cookie">, provider: Provider = "google") {
  const res = await postDoor(`/portal-account/${provider}/start`, {}, { cookie: who.cookie });
  const body = await res.json() as { ok: boolean; url?: string; error?: string };
  return { res, body, url: body.url ?? "", trip: body.ok ? cookieNamed(res, "account_trip") : "" };
}
/** The browser coming back: where it is sent, and the answer itself. */
async function comeBack(query: Record<string, string>, cookie: string, provider: Provider = "google") {
  const res = await getDoor(`/portal-account/${provider}?${new URLSearchParams(query)}`, { cookie });
  expect(res.status).toBe(302);
  const to = new URL(res.headers.get("location")!);
  expect(to.origin).toBe(new URL(env.APP_URL).origin);
  expect(to.pathname).toBe("/family/sign-in");
  // A connection never signs anyone in: no answer of the return's sets a session's cookie.
  expect(Object.keys(cookiesSet(res)).filter((n) => n.includes("session"))).toEqual([]);
  return { res, outcome: to.searchParams.get(provider) };
}
const both = (who: In, trip: string) => `${who.cookie}; ${trip}`;
const stateOf = (url: string) => new URL(url).searchParams.get("state")!;
/** A whole round trip, by the account the claims are of. */
async function connect(who: In, claims: Claims, provider: Provider = "google") {
  const s = await start(who, provider);
  expect(s.body.ok).toBe(true);
  return (await comeBack({ state: stateOf(s.url), code: idp.approve(s.url, claims) }, both(who, s.trip), provider)).outcome;
}
const G1 = { sub: "g-1", email: "Ana.Outside@gmail.example" };
const M1 = { tid: "AAAAAAAA-0000-4000-8000-000000000001", oid: "BBBBBBBB-0000-4000-8000-000000000001", email: "ana@work.example" };

let ana: Person, ben: Person, a: In, b: In;
beforeEach(async () => {
  await resetDb(); outbox.length = 0;
  await seedWorkingMail(); await seedParentSettings(SIGNINS_ON);
  await providersOn("google", "microsoft");
  ana = await seedPerson("Ana", "F1"); ben = await seedPerson("Ben", "F2");
  a = await signedIn(ana); b = await signedIn(ben);
  outbox.length = 0;
  await db.delete(auditLog);
  idp = standInProviders();
});
afterEach(() => { vi.unstubAllGlobals(); });

describe("the press (/portal-account/:provider/start)", () => {
  it("goes to Google with the least it may ask, the account chooser, PKCE, a state and a nonce, and sets a signed ten-minute cookie", async () => {
    const s = await start(a);
    const u = new URL(s.url);
    expect(u.origin + u.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    const q = Object.fromEntries(u.searchParams);
    expect(q).toMatchObject({ client_id: GOOGLE_APP, response_type: "code", prompt: "select_account", code_challenge_method: "S256",
      redirect_uri: `${env.APP_URL}/api/auth/parent/portal-account/google` });
    expect(q.scope!.split(" ").sort()).toEqual(["email", "openid", "profile"]);
    for (const k of ["include_granted_scopes", "access_type", "login_hint"]) expect(q).not.toHaveProperty(k);
    expect(new Set([q.state, q.nonce, q.code_challenge]).size).toBe(3);
    for (const v of [q.state, q.nonce, q.code_challenge]) expect(v).toMatch(/^[\w-]{43}$/);
    const line = setCookieLine(s.res, "account_trip")!;
    expect(line).toMatch(/Max-Age=600/); expect(line).toMatch(/HttpOnly/i); expect(line).toMatch(/SameSite=Lax/i); expect(line).toMatch(/Path=\/api\/auth\/parent/);
  });

  it("goes to Microsoft for any work, school or personal account, without Graph or a refresh token", async () => {
    const u = new URL((await start(a, "microsoft")).url);
    expect(u.origin + u.pathname).toBe("https://login.microsoftonline.com/common/oauth2/v2.0/authorize");
    expect(u.searchParams.get("client_id")).toBe(MICROSOFT_APP);
    expect(u.searchParams.get("scope")!.split(" ").sort()).toEqual(["email", "openid", "profile"]);
    expect(u.searchParams.get("prompt")).toBe("select_account");
    expect(u.searchParams.get("nonce")).toMatch(/^[\w-]{43}$/);
  });

  const nothing = async (error: string, reason: string | null, cookie = a.cookie) => {
    const s = await start({ cookie });
    expect(s.body).toEqual({ ok: false, error });
    expect(setCookieLine(s.res, "account_trip")).toBeUndefined();
    expect(await refusals()).toEqual(reason === null ? [] : [[ana.id, { reason, connecting: "google" }]]);
  };
  it("is refused with no session, writing nothing", async () => { await nothing("rejected", null, ""); });
  it("is refused once the ten minutes are over", async () => { await proofAgo(a.sessionId, 11); await nothing("prove_again", "not_proved"); });
  it("is refused while the provider is off, and after the club removes its app", async () => {
    await switchProviders("microsoft"); await nothing("rejected", "provider_off");
    await switchProviders("google"); await db.delete(authProvider).where(eq(authProvider.key, "parent-google")); await db.delete(auditLog);
    await nothing("rejected", "provider_unreadable");
  });
  it("is refused with sign-ins off, for someone blocked, with no family that counts, and with no password", async () => {
    await db.update(setting).set({ value: { ...SIGNINS_ON, signin: false } }).where(eq(setting.key, PARENTS_KEY)); await nothing("rejected", "signins_off");
    await seedParentSettings(SIGNINS_ON); await db.delete(auditLog);
    await db.update(parent).set({ blocked: true }).where(eq(parent.id, ana.id)); await nothing("rejected", "blocked");
    await db.update(parent).set({ blocked: false }).where(eq(parent.id, ana.id)); await db.delete(auditLog);
    await db.delete(parentAuthAccount).where(eq(parentAuthAccount.userId, ana.authUserId)); await nothing("rejected", "no_password"); await db.delete(auditLog);
    await db.update(guardian).set({ status: "disabled", disabledReason: "removed" }).where(eq(guardian.parentId, ana.id)); await nothing("rejected", "no_enabled_guardian");
  });
  it("ignores everything the browser sends: another person's ids in the body and the address change nothing", async () => {
    const res = await postDoor(`/portal-account/google/start?parentId=${ben.id}&sessionId=${b.sessionId}`, { parentId: ben.id, sessionId: b.sessionId, email: ben.email, next: "https://elsewhere.example" }, { cookie: a.cookie });
    const { url } = await res.json() as { url: string };
    const back = await comeBack({ state: stateOf(url), code: idp.approve(url, G1), parentId: ben.id }, both(a, cookieNamed(res, "account_trip")));
    expect(back.outcome).toBe("connected");
    expect((await rows()).map((r) => r.parentId)).toEqual([ana.id]);
  });
});

describe("the return (/portal-account/:provider)", () => {
  it("records the account by Google's own id, audits it, emails the parent once, and keeps nothing else", async () => {
    const strong = await sessionStrongAt(db, a.ctx), sessions = await db.select().from(parentAuthSession);
    expect(await connect(a, G1)).toBe("connected");
    const [row] = await rows();
    expect(row).toMatchObject({ parentId: ana.id, provider: "google", accountId: "g-1", shownEmail: "Ana.Outside@gmail.example", how: "settings", lastUsedAt: null });
    const [audit] = await audits("parent.account.connected");
    expect(audit).toMatchObject({ targetId: ana.id, after: { provider: "google", how: "settings" } });
    // The window is neither opened nor extended, and no session is made or ended.
    expect(await sessionStrongAt(db, a.ctx)).toEqual(strong);
    expect(await db.select().from(parentAuthSession)).toHaveLength(sessions.length);
    await vi.waitFor(() => expect(outbox).toHaveLength(1));
    expect(outbox[0]).toMatchObject({ to: ana.email });
    expect(outbox[0]!.text).toContain("A Google account can now sign in to");
    // Neither the account's id nor its address is in any audit row or email, and only the token and the keys were asked for.
    const written = JSON.stringify([await db.select().from(auditLog), outbox]);
    for (const secret of ["g-1", "Ana.Outside", "an-access-token"]) expect(written).not.toContain(secret);
    expect(new Set(idp.asked)).toEqual(new Set(["https://oauth2.googleapis.com/token", "https://www.googleapis.com/oauth2/v3/certs"]));
    // The same account again changes nothing and mails nothing.
    expect(await connect(a, G1)).toBe("connected");
    expect(await rows()).toEqual([row]);
    expect(await audits("parent.account.connected")).toHaveLength(1);
  });

  it("records Microsoft's directory and person ids together, so the same person id in another directory is another account", async () => {
    expect(await connect(a, M1, "microsoft")).toBe("connected");
    expect(await connect(b, { ...M1, tid: "CCCCCCCC-0000-4000-8000-000000000001" }, "microsoft")).toBe("connected");
    expect((await rows()).map((r) => r.accountId).sort()).toEqual([`${M1.tid}:${M1.oid}`.toLowerCase(), `cccccccc-0000-4000-8000-000000000001:${M1.oid}`.toLowerCase()]);
    expect(idp.asked.some((u) => u.includes("graph.microsoft.com"))).toBe(false);
    // With no directory's id or person's id there is no account to record.
    await db.delete(parentConnectedAccount);
    expect(await connect(a, { tid: M1.tid }, "microsoft")).toBe("refused");
    expect(await rows()).toEqual([]);
  });

  /** A return that must change nothing, with the one refusal and its reason. */
  const refusedReturn = async (query: Record<string, string>, cookie: string, reason: string, o: { provider?: Provider; who?: Person | null; outcome?: string } = {}) => {
    await db.delete(auditLog);
    const back = await comeBack(query, cookie, o.provider);
    expect(back.outcome).toBe(o.outcome ?? "refused");
    const who = o.who === undefined ? ana : o.who;
    expect(await refusals()).toEqual([[who?.id ?? null, { reason, connecting: o.provider ?? "google" }]]);
    expect(await rows()).toEqual([]);
    return back;
  };

  it("refuses a missing, forged, altered or expired cookie", async () => {
    const s = await start(a), q = () => ({ state: stateOf(s.url), code: idp.approve(s.url, G1) });
    await refusedReturn(q(), a.cookie, "no_round_trip");
    const [name, value] = [s.trip.slice(0, s.trip.indexOf("=")), decodeURIComponent(s.trip.slice(s.trip.indexOf("=") + 1))];
    const [payload, mac] = [value.slice(0, value.lastIndexOf(".")), value.slice(value.lastIndexOf(".") + 1)];
    const other = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(payload, "base64url").toString()), i: b.sessionId })).toString("base64url");
    for (const bad of [`${payload}.${"A".repeat(43)}=`, `${other}.${mac}`, payload, "x"]) await refusedReturn(q(), both(a, `${name}=${encodeURIComponent(bad)}`), "no_round_trip");
    vi.useFakeTimers({ now: Date.now() + 10 * 60_000 + 1000, toFake: ["Date"] });
    try { await refusedReturn(q(), both(a, s.trip), "no_round_trip"); } finally { vi.useRealTimers(); }
  });

  it("refuses another state, none, and a cookie made for the other provider", async () => {
    const s = await start(a), other = await start(a);
    const code = idp.approve(s.url, G1);
    await refusedReturn({ state: stateOf(other.url), code }, both(a, s.trip), "state_mismatch");
    await refusedReturn({ code }, both(a, s.trip), "state_mismatch");
    await refusedReturn({ state: stateOf(s.url), code }, both(a, s.trip), "state_mismatch", { provider: "microsoft" });
  });

  it("refuses another person's session, the same person's other session, and none", async () => {
    const s = await start(a), q = () => ({ state: stateOf(s.url), code: idp.approve(s.url, G1) });
    await refusedReturn(q(), both(b, s.trip), "session_changed", { who: ben });
    await db.delete(signinCode); // a second code so soon after the first would wait
    const second = await signedIn(ana);
    await refusedReturn(q(), both(second, s.trip), "session_changed");
    await refusedReturn(q(), s.trip, "session_changed", { who: null });
  });

  it("clears its cookie whatever it says, and works once, even for two returns at once", async () => {
    const s = await start(a);
    const two = [idp.approve(s.url, G1), idp.approve(s.url, G1)];
    const answers = await Promise.all(two.map((code) => comeBack({ state: stateOf(s.url), code }, both(a, s.trip))));
    expect(answers.map((x) => x.outcome).sort()).toEqual(["connected", "refused"]);
    for (const x of answers) expect(setCookieLine(x.res, "account_trip")).toMatch(/Max-Age=0/);
    expect(await refusals()).toEqual([[ana.id, { reason: "round_trip_used", connecting: "google" }]]);
    expect(await rows()).toHaveLength(1);
    // Cancelled counts as its one return too.
    await db.delete(parentConnectedAccount);
    const t = await start(a);
    expect((await comeBack({ state: stateOf(t.url), error: "access_denied" }, both(a, t.trip))).outcome).toBe("cancelled");
    await refusedReturn({ state: stateOf(t.url), code: idp.approve(t.url, G1) }, both(a, t.trip), "round_trip_used");
  });

  it("refuses an ID token with another nonce, a forged signature, another app's, an old one and another issuer's", async () => {
    const old = Math.floor(Date.now() / 1000) - 7200;
    const bad: [Claims, { forged?: boolean }?][] = [[{ ...G1, nonce: "another" }], [{ ...G1, nonce: undefined }], [G1, { forged: true }], [{ ...G1, aud: "someone-else" }],
      [{ ...G1, iat: old, exp: old + 3600 }], [{ ...G1, iss: "https://accounts.example" }]];
    for (const [claims, o] of bad) {
      const s = await start(a);
      await refusedReturn({ state: stateOf(s.url), code: idp.approve(s.url, claims, o) }, both(a, s.trip), "not_verified");
    }
    // Microsoft's issuer must be the token's own directory's.
    const s = await start(a, "microsoft");
    await refusedReturn({ state: stateOf(s.url), code: idp.approve(s.url, { ...M1, iss: "https://login.microsoftonline.com/other/v2.0" }) }, both(a, s.trip), "not_verified", { provider: "microsoft" });
  });

  it("refuses a code made for another press (PKCE), no code, and an error that isn't Cancel", async () => {
    const other = await start(a), stolen = idp.approve(other.url, G1);
    for (const [query, reason] of [[{ code: stolen }, "not_verified"], [{}, "no_code"], [{ error: "server_error" }, "provider_error"]] as const) {
      const s = await start(a);
      await refusedReturn({ state: stateOf(s.url), ...query } as Record<string, string>, both(a, s.trip), reason);
    }
  });

  it("checks the proof, the block and the switch again before it writes, and asks the provider nothing", async () => {
    const press = async () => { const s = await start(a); return [{ state: stateOf(s.url), code: idp.approve(s.url, G1) }, both(a, s.trip)] as const; };
    let [q, c] = await press();
    await proofAgo(a.sessionId, 11);
    await refusedReturn(q, c, "not_proved", { outcome: "again" });
    await proofAgo(a.sessionId, 0); [q, c] = await press();
    await switchProviders("microsoft");
    await refusedReturn(q, c, "provider_off");
    await switchProviders("google"); [q, c] = await press();
    await db.update(parent).set({ blocked: true }).where(eq(parent.id, ana.id));
    await refusedReturn(q, c, "blocked");
    expect(idp.asked).toEqual([]);
    // And under the person's lock, for what changes while the provider answers.
    expect(await connectMyAccount(a.ctx, "google", { accountId: "g-1", shownEmail: null, vouched: null })).toEqual({ ok: false, reason: "blocked" });
    await db.update(parent).set({ blocked: false }).where(eq(parent.id, ana.id)); await proofAgo(a.sessionId, 11);
    expect(await connectMyAccount(a.ctx, "google", { accountId: "g-1", shownEmail: null, vouched: null })).toEqual({ ok: false, reason: "not_proved" });
    expect(await rows()).toEqual([]);
  });

  it("refuses an account someone else has in the same words as any refusal, the other guardian of the family included, and two at once give it to one", async () => {
    expect(await connect(b, G1)).toBe("connected");
    const cleo = await seedPerson("Cleo", "F1"), c = await signedIn(cleo);
    await db.delete(auditLog);
    expect(await connect(a, G1)).toBe("refused");
    expect(await connect(c, G1)).toBe("refused");
    expect(await refusals()).toEqual([[ana.id, { reason: "held_by_another", connecting: "google" }], [cleo.id, { reason: "held_by_another", connecting: "google" }]]);
    expect((await rows()).map((r) => r.parentId)).toEqual([ben.id]);
    const raced = await Promise.all([connectMyAccount(a.ctx, "google", { accountId: "g-9", shownEmail: null, vouched: null }), connectMyAccount(c.ctx, "google", { accountId: "g-9", shownEmail: null, vouched: null })]);
    expect(raced.filter((r) => r.ok)).toHaveLength(1);
    expect((await rows()).filter((r) => r.accountId === "g-9")).toHaveLength(1);
  });

  it("refuses a second Google account until the first is disconnected, and takes one of each", async () => {
    expect(await connect(a, G1)).toBe("connected");
    expect(await connect(a, { sub: "g-2" })).toBe("refused");
    expect(await connect(a, M1, "microsoft")).toBe("connected");
    expect((await rows()).map((r) => r.accountId).sort()).toEqual([`${M1.tid}:${M1.oid}`.toLowerCase(), "g-1"].sort());
  });
});

describe("a write that fails", () => {
  it("is refused like the rest, and neither the log nor the audit row holds the account's id or address", async () => {
    const said: string[] = [];
    for (const k of ["error", "warn", "log", "info"] as const) vi.spyOn(console, k).mockImplementation((...x) => { said.push(x.map((v) => (v instanceof Error ? `${v.message} ${v.stack}` : String(v))).join(" ")); });
    await db.execute(sql`ALTER TABLE parent_connected_account ADD CONSTRAINT no_more CHECK (false) NOT VALID`);
    try {
      expect(await connect(a, { sub: "SECRET-SUB", email: "secret.addr@gmail.example" })).toBe("refused");
    } finally {
      await db.execute(sql`ALTER TABLE parent_connected_account DROP CONSTRAINT no_more`);
      vi.restoreAllMocks();
    }
    expect((await refusals()).at(-1)).toEqual([ana.id, { reason: "not_recorded", connecting: "google" }]);
    expect(said.join("\n") + JSON.stringify(await db.select().from(auditLog))).not.toMatch(/SECRET-SUB|secret\.addr/);
    expect(await rows()).toHaveLength(0);
  });
});

describe("disconnecting", () => {
  it("takes the session's own person's alone, and is refused without the proof, or for anything but a provider's name", async () => {
    await seedConnectedAccount(ana.id); await seedConnectedAccount(ben.id);
    const [bens] = await db.select().from(parentConnectedAccount).where(eq(parentConnectedAccount.parentId, ben.id));
    for (const v of [bens!.id, bens!.accountId, ben.id, { provider: "google", parentId: ben.id }, ["google"], null, undefined, "Google", "x".repeat(9000)]) {
      expect(await disconnectMyAccount(a.ctx, v)).toEqual({ ok: false, errors: [COPY.failed] });
    }
    // Another person's session id beside her own person is no proof.
    expect(await disconnectMyAccount({ ...a.ctx, sessionId: b.sessionId }, "google")).toEqual({ ok: false, errors: [COPY.proveAgain] });
    await proofAgo(a.sessionId, 11);
    expect(await disconnectMyAccount(a.ctx, "google")).toEqual({ ok: false, errors: [COPY.proveAgain] });
    expect(await rows()).toHaveLength(2);
    await proofAgo(a.sessionId, 0);
    expect(await disconnectMyAccount(a.ctx, "google")).toEqual({ ok: true, message: ACCOUNT_COPY.disconnected("Google") });
    expect(await rows()).toEqual([bens]);
    expect((await audits("parent.account.disconnected")).map((r) => [r.targetId, r.after])).toEqual([[ana.id, { provider: "google", reason: "asked" }]]);
    // Pressed again: nothing more to do, and no second row.
    expect((await disconnectMyAccount(a.ctx, "google")).ok).toBe(true);
    expect(await audits("parent.account.disconnected")).toHaveLength(1);
    expect(await sessionsOf(ana)).toHaveLength(1);
  });

  it("is refused for a person's only way in", async () => {
    await seedConnectedAccount(ana.id);
    await db.delete(parentAuthAccount).where(eq(parentAuthAccount.userId, ana.authUserId));
    expect(await disconnectMyAccount(a.ctx, "google")).toEqual({ ok: false, errors: ["Choose a password first, so you can still sign in."] });
    expect(await rows()).toHaveLength(1);
    // A passkey signs in alone, so it is another way in.
    await seedPasskey(ana.id, { createdAt: new Date(Date.now() - 3_600_000) });
    expect((await disconnectMyAccount(a.ctx, "google")).ok).toBe(true);
  });
});

describe("the card's lines", () => {
  it("are the providers that are on and readable, and whatever is connected, with nothing on in a release", async () => {
    expect(await myAccounts(ana.id)).toEqual([{ provider: "google", on: true, works: true, connected: null }, { provider: "microsoft", on: true, works: true, connected: null }]);
    await db.delete(setting).where(eq(setting.key, "parents.outside_accounts"));
    expect(await myAccounts(ana.id)).toEqual([]);
    expect(await clubUsesAccounts()).toBe(false);
    await seedConnectedAccount(ana.id, { provider: "microsoft", shownEmail: "ana@work.example" });
    expect(await myAccounts(ana.id)).toEqual([{ provider: "microsoft", on: false, works: false, connected: { since: expect.any(String), shownEmail: "ana@work.example" } }]);
    expect(await myAccounts(ben.id)).toEqual([]);
    expect(await clubUsesAccounts()).toBe(true);
  });
});

describe("what ends a connection (section 5)", () => {
  beforeEach(async () => { await seedConnectedAccount(ana.id); await seedConnectedAccount(ana.id, { provider: "microsoft" }); await seedConnectedAccount(ben.id); });
  const disconnected = async () => (await audits("parent.account.disconnected")).map((r) => [r.targetId, r.after]);

  it("a changed sign-in email does, whoever changes it", async () => {
    const actor = { door: "parent" as const, id: ana.id, label: ana.email };
    const moved = await db.transaction((tx) => moveSigninEmail(tx, { parentId: ana.id, from: ana.email, to: "ana.new@example.com" }, { actor, ip: null }));
    expect(moved.accountsDisconnected).toEqual(["google", "microsoft"]);
    expect((await rows()).map((r) => r.parentId)).toEqual([ben.id]);
    expect(await disconnected()).toEqual([[ana.id, { provider: "google", reason: "email_changed" }], [ana.id, { provider: "microsoft", reason: "email_changed" }]]);
  });

  it("an Admin's reset does, and its email says so", async () => {
    const admin = await seedStaff({ email: "admin@example.org", name: "Dana", admin: true });
    expect(await resetSignin(ana.id, { reason: "Lost phone", calledBack: true }, { actor: { door: "staff", id: admin.id, label: "Dana" }, ip: null })).toMatchObject({ ok: true });
    expect((await rows()).map((r) => r.parentId)).toEqual([ben.id]);
    expect(await disconnected()).toEqual([[ana.id, { provider: "google", reason: "reset" }], [ana.id, { provider: "microsoft", reason: "reset" }]]);
    expect((await audits("parent.signin.reset"))[0]!.after).toMatchObject({ accountsDisconnected: ["google", "microsoft"] });
    expect(outbox.find((m) => m.to === ana.email)!.text).toContain("Your Google and Microsoft accounts were disconnected too.");
  });

  it("the new address is told when a staff change's link is confirmed, and nobody who had none is", async () => {
    const staff = await seedStaff({ email: "admin@example.org", name: "Dana", admin: true });
    const op = { actor: { door: "staff" as const, id: staff.id, label: "Dana" }, permission: "Roster.Family.ReadWrite", ip: null, mayReset: true };
    const change = async (p: Person, to: string) => {
      expect(await askEmailChange(p.id, { email: to, reason: "New address", calledBack: true }, op)).toMatchObject({ ok: true });
      const token = /\/sign-in\/email\/([\w-]+)/.exec(outbox.find((m) => m.to === to)!.text)![1];
      expect(await confirmEmailFromLink(token, { ip: null })).toMatchObject({ ok: true });
    };
    await db.delete(parentConnectedAccount).where(eq(parentConnectedAccount.parentId, ben.id));
    await change(ben, "ben.new@example.com");
    await change(ana, "ana.new@example.com");
    const told = () => outbox.filter((m) => m.subject.includes("disconnected"));
    await vi.waitFor(() => expect(told()).toHaveLength(1));
    expect(told()[0]).toMatchObject({ to: "ana.new@example.com", subject: expect.stringMatching(/^Your Google and Microsoft accounts were disconnected from /) });
    expect(told()[0]!.text).not.toContain("outside@example.net");
  });

  it("signing out everywhere, a changed or reset password, a block and the switch to Strict don't", async () => {
    const staff = await seedStaff({ email: "admin@example.org", name: "Dana", admin: true });
    const op = { actor: { door: "staff" as const, id: staff.id, label: "Dana" }, ip: null, permission: "Settings.Parents.ReadWrite" };
    await signOutEverywhere(a.ctx);
    const again = await signedIn(ana);
    expect((await changeMyPassword(again.ctx, { password: "a brand new password, long enough", again: "a brand new password, long enough" })).ok).toBe(true);
    const password = "another brand new one, long enough";
    expect(await choosePasswordFromLink({ purpose: "reset", token: await mintLink(ana.id, "reset"), password, again: password }, { ip: null })).toMatchObject({ ok: true });
    expect(await setLevel("strict", (await factorCounts()).neither, op)).toMatchObject({ ok: true });
    expect(await blockPerson(ana.id, "Custody order on file.", op)).toMatchObject({ ok: true });
    expect(await rows()).toHaveLength(3);
    expect(await disconnected()).toEqual([]);
  });

  it("goes with the person", async () => {
    await db.delete(guardian).where(eq(guardian.parentId, ana.id));
    await db.delete(parentAuthUser).where(and(eq(parentAuthUser.parentId, ana.id)));
    await db.delete(parent).where(eq(parent.id, ana.id));
    expect((await rows()).map((r) => r.parentId)).toEqual([ben.id]);
  });
});
