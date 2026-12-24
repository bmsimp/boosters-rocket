import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { asParentEnrolling, redirectOf } from "../helpers/signed-in";

type Msg = { to: string; subject: string; text: string; html: string };
const outbox = vi.hoisted(() => [] as Msg[]);
vi.mock("@/lib/mail/senders", () => ({ SMTP_PASSWORD_AAD: "mail:smtp-password", buildSender: async () => async (m: Msg) => { outbox.push(m); } }));

import { and, eq, sql } from "drizzle-orm";
import { env } from "@/env";
import { db } from "@/lib/db/client";
import { auditLog, authProvider, guardian, parent, parentAuthAccount, parentAuthSession, parentConnectedAccount, rateLimitEvent, signinCode } from "@/lib/db/schema";
import { ACCOUNT_TRIP_MS, type AccountProvider } from "@/lib/parents/account-providers";
import { checkAccountSignin } from "@/lib/parents/account-signin";
import { switchAccounts, usingOnly } from "@/lib/parents/account-switch";
import { disconnectMyAccount } from "@/lib/parents/connected-accounts";
import { signOutEverywhere } from "@/lib/parents/signin-settings";
import { resetSignin } from "@/lib/parents/signin-reset";
import { blockPerson } from "@/lib/parents/people";
import { factorCounts, setLevel } from "@/lib/parents/switches";
import { signinStands, type SigninProof } from "@/lib/parents/signin-codes";
import { passkeyOfferFor } from "@/lib/parents/passkey-offer";
import HomePage from "@/app/(parent)/page";
import { resetDb, seedGuardianInFamily, seedParent, seedParentSession, seedStaff, seedWorkingMail } from "../helpers/db";
import { SIGNINS_ON, seedParentSettings } from "../helpers/roster-cache";
import { DOOR_IP, DOOR_PASSWORD, appStep, codeStep, cookieHeader, cookieNamed, cookiesSet, getDoor, passwordStep, postDoor, setCookieLine } from "../helpers/parent-door";
import { deviceRows, seedDevice, seedPassword } from "../helpers/signin-links";
import { passkeyStep, seedPasskey } from "../helpers/passkey";
import { appCode, seedAuthenticator, seedBackupCodes, wrongAppCode } from "../helpers/authenticator";
import { MICROSOFT_APP, providersOn, seedConnectedAccount, standInProviders, switchProviders, type Claims } from "../helpers/connected-accounts";

/**
 * Signing in with a connected Google or Microsoft account (the spec of 2026-12-21, slice 3; issue #423): section 1's
 * table, the round trip, each refusal, and everything that can change between the return and the finish. The door is
 * reached as a browser reaches it; only the providers' own addresses are stood in for, with ID tokens signed by a real key.
 */
type Person = { id: string; email: string; authUserId: string };
let idp: ReturnType<typeof standInProviders>;
const STAFF = { ip: null, permission: "Settings.Parents.ReadWrite" };
let op: Parameters<typeof blockPerson>[2];

async function seedPerson(name: string, familyQboId: string): Promise<Person> {
  const p = await seedParent({ name, email: `${name.toLowerCase()}@example.com` });
  await seedGuardianInFamily({ parentId: p.id, familyQboId });
  return p;
}
const audits = async (action: string) => db.select().from(auditLog).where(eq(auditLog.action, action));
const refusals = async () => (await audits("signin.refused")).map((r) => [r.targetId, r.after]);
const sessions = (p?: Person) => { const q = db.select().from(parentAuthSession); return p ? q.where(eq(parentAuthSession.userId, p.authUserId)) : q; };
const connections = () => db.select().from(parentConnectedAccount);

const CLAIMS: Record<AccountProvider, Claims> = {
  google: { sub: "g-1", email: "Outside@gmail.example" },
  microsoft: { tid: "aaaaaaaa-0000-4000-8000-000000000001", oid: "bbbbbbbb-0000-4000-8000-000000000001", email: "outside@work.example" },
};
const IDS: Record<AccountProvider, string> = { google: "g-1", microsoft: `${CLAIMS.microsoft.tid}:${CLAIMS.microsoft.oid}` };
const connect = (p: Person, provider: AccountProvider = "google", accountId = IDS[provider]) => seedConnectedAccount(p.id, { provider, accountId });
const stateOf = (url: string) => new URL(url).searchParams.get("state")!;

async function start(provider: AccountProvider = "google", o: { next?: string; cookie?: string } = {}) {
  const res = await postDoor(`/portal-account/${provider}/sign-in`, o.next === undefined ? {} : { next: o.next }, { cookie: o.cookie });
  const body = await res.json() as { ok: boolean; url?: string; error?: string };
  return { res, body, url: body.url ?? "", trip: body.ok ? cookieNamed(res, "account_trip") : "" };
}
/** The browser coming back: where it is sent, as a path with its query, and whether it holds a session. */
async function comeBack(query: Record<string, string>, cookie: string, provider: AccountProvider = "google") {
  const res = await getDoor(`/portal-account/${provider}?${new URLSearchParams(query)}`, { cookie });
  expect(res.status).toBe(302);
  expect(res.headers.get("cache-control")).toBe("no-store");
  const to = new URL(res.headers.get("location")!);
  expect(to.origin).toBe(new URL(env.APP_URL).origin);
  return { res, to: `${to.pathname}${to.search}`, session: cookieNamed(res, "session_token"), pending: cookieNamed(res, "signin_step"), device: cookieNamed(res, "device") };
}
/** A whole round trip by the account the claims are of. */
async function signIn(provider: AccountProvider = "google", o: { next?: string; cookie?: string; claims?: Claims } = {}) {
  const s = await start(provider, o);
  expect(s.body.ok).toBe(true);
  return comeBack({ state: stateOf(s.url), code: idp.approve(s.url, o.claims ?? CLAIMS[provider]) }, [s.trip, o.cookie].filter(Boolean).join("; "), provider);
}
const strict = () => seedParentSettings({ ...SIGNINS_ON, level: "strict" });
const deviceCookie = (token: string) => `br_parent.device=${token}`;

let ana: Person, ben: Person;
beforeEach(async () => {
  await resetDb(); outbox.length = 0;
  await seedWorkingMail(); await seedParentSettings(SIGNINS_ON);
  await providersOn("google", "microsoft");
  ana = await seedPerson("Ana", "F1"); ben = await seedPerson("Ben", "F2");
  const admin = await seedStaff({ email: "admin@example.org", name: "Dana", admin: true });
  op = { ...STAFF, actor: { door: "staff", id: admin.id, label: "Dana" } };
  await db.delete(auditLog);
  idp = standInProviders();
});
afterEach(() => { vi.unstubAllGlobals(); });

describe.each(["google", "microsoft"] as const)("section 1's table, with %s", (provider) => {
  beforeEach(async () => { await connect(ana, provider); });

  it("Standard, neither a passkey nor an app: signs in at once, with no emailed code, no device remembered and no ten-minute window", async () => {
    const r = await signIn(provider);
    expect(r.to).toBe("/");
    expect(r.session).not.toBe(""); expect(r.pending).toBe(""); expect(r.device).toBe("");
    expect(await sessions(ana)).toMatchObject([{ strongAt: null, deviceId: null, enrolUntil: null }]);
    expect(await deviceRows(ana.id)).toEqual([]);
    expect(outbox).toEqual([]);
    expect(await db.select().from(signinCode)).toEqual([]);
    expect((await audits("signin.account")).map((x) => [x.targetId, x.after])).toEqual([[ana.id, { provider }]]);
    const [row] = await connections();
    expect(row!.lastUsedAt).toBeInstanceOf(Date);
    // Nothing but the last use is written on the connection: the address shown at connecting stays.
    expect(row).toMatchObject({ parentId: ana.id, provider, accountId: IDS[provider], shownEmail: "outside@example.net" });
  });

  it("Standard, a passkey or an app: asks for it, and finishing remembers the device without opening the window", async () => {
    const { secret } = await seedAuthenticator(ana.id);
    const r = await signIn(provider, { next: "/forms" });
    expect(r.to).toBe("/sign-in?next=%2Fforms&account=app");
    expect(r.session).toBe(""); expect(await sessions()).toEqual([]);
    const done = await appStep(appCode(secret), r.pending, { next: "/forms" });
    expect(done.body).toEqual({ ok: true, next: "/forms" });
    expect(cookieNamed(done.res, "device")).not.toBe("");
    const [d] = await deviceRows(ana.id);
    expect(await sessions(ana)).toMatchObject([{ strongAt: null, deviceId: d!.id }]);
    expect((await audits("signin.second_step_asked")).map((x) => x.after)).toEqual([{ step: "second_factor", account: provider }]);
    expect(outbox).toEqual([]);
  });

  it("a remembered device spares the factor at Standard, renewed and still opening no window; Strict asks all the same", async () => {
    const { secret } = await seedAuthenticator(ana.id);
    const d = await seedDevice(ana.id, { lastUsedAt: new Date(Date.now() - 5 * 86_400_000), expiresAt: new Date(Date.now() + 86_400_000) });
    const r = await signIn(provider, { cookie: deviceCookie(d.token) });
    expect(r.to).toBe("/"); expect(r.session).not.toBe("");
    expect(await sessions(ana)).toMatchObject([{ strongAt: null, deviceId: d.id }]);
    const [row] = await deviceRows(ana.id);
    expect(row!.expiresAt.getTime()).toBeGreaterThan(Date.now() + 2 * 86_400_000);
    await strict();
    const again = await signIn(provider, { cookie: deviceCookie(d.token) });
    expect(again.to).toBe("/sign-in?account=app"); expect(again.session).toBe("");
    expect((await appStep(appCode(secret), again.pending)).body.ok).toBe(true);
  });

  it("Strict with neither: a session that reaches only /one-more-step, with no device and no window", async () => {
    await strict();
    const r = await signIn(provider);
    expect(r.to).toMatch(/^\/one-more-step/); expect(r.session).not.toBe(""); expect(r.device).toBe("");
    const [s] = await sessions(ana);
    expect(s!.enrolUntil).toBeInstanceOf(Date); expect(s!.strongAt).toBeNull(); expect(s!.deviceId).toBeNull();
    expect((await audits("signin.second_step_asked")).map((x) => x.after)).toEqual([{ step: "enrol", account: provider }]);
  });
});

describe("the second step after an account", () => {
  it("names the step to draw: the passkey, with the app or a backup code beside it", async () => {
    await connect(ana);
    const key = await seedPasskey(ana.id);
    expect((await signIn()).to).toBe("/sign-in?account=passkey");
    const codes = await seedBackupCodes(ana.id);
    const r = await signIn();
    expect(r.to).toBe("/sign-in?account=passkey-backup");
    expect((await appStep(codes[0]!, r.pending)).body.ok).toBe(true);
    await seedAuthenticator(ana.id);
    const both = await signIn("google", { next: "/payments" });
    expect(both.to).toBe("/sign-in?next=%2Fpayments&account=passkey-app");
    expect((await passkeyStep(key, { cookie: both.pending, next: "/payments" })).body).toEqual({ ok: true, next: "/payments" });
    expect((await sessions(ana)).every((s) => s.strongAt === null)).toBe(true);
  });

  it("is never sent an emailed code and takes none, and the step stays for its own factor", async () => {
    await seedPassword(ana.authUserId, DOOR_PASSWORD);
    await connect(ana); const { secret } = await seedAuthenticator(ana.id);
    const r = await signIn();
    const resent = await postDoor("/portal-code/resend", {}, { cookie: r.pending });
    expect(await resent.json()).toEqual({ ok: true });
    expect(outbox).toEqual([]); expect(await db.select().from(signinCode)).toEqual([]);
    const tried = await codeStep("123456", r.pending);
    expect(tried.body).toEqual({ ok: false, error: "rejected" });
    expect(setCookieLine(tried.res, "signin_step")).toBeUndefined();
    expect((await appStep(wrongAppCode(secret), r.pending)).body).toEqual({ ok: false, error: "rejected" });
    expect((await appStep(appCode(secret), r.pending)).body.ok).toBe(true);
  });

  it("belongs to its own person: another family's factor, and the other guardian's, finish nothing", async () => {
    await connect(ana); await seedAuthenticator(ana.id);
    const cleo = await seedPerson("Cleo", "F1");
    for (const other of [ben, cleo]) {
      const { secret } = await seedAuthenticator(other.id), key = await seedPasskey(other.id), codes = await seedBackupCodes(other.id, 1);
      const r = await signIn();
      expect((await appStep(appCode(secret), r.pending)).body.ok).toBe(false);
      expect((await appStep(codes[0]!, r.pending)).body.ok).toBe(false);
      expect((await passkeyStep(key, { cookie: r.pending })).body.ok).toBe(false);
    }
    expect(await sessions()).toEqual([]);
  });

  it("an account replaces another person's kept step, and never finishes it", async () => {
    await seedPassword(ben.authUserId, DOOR_PASSWORD); const { secret } = await seedAuthenticator(ben.id);
    const bens = await passwordStep(ben.email);
    expect(bens.body.step).toBe("app");
    await connect(ana); await seedAuthenticator(ana.id);
    const r = await signIn("google", { cookie: bens.pending });
    expect(r.session).toBe(""); expect(r.pending).not.toBe(bens.pending);
    expect((await appStep(appCode(secret), r.pending)).body.ok).toBe(false);
    expect(await sessions()).toEqual([]);
  });
});

describe("the press (/portal-account/:provider/sign-in)", () => {
  it("needs no session, names nobody and writes only the limit's count; the cookie says it is a sign-in", async () => {
    const s = await start("microsoft", { next: "/forms" });
    const q = Object.fromEntries(new URL(s.url).searchParams);
    expect(q).toMatchObject({ client_id: MICROSOFT_APP, prompt: "select_account", code_challenge_method: "S256", redirect_uri: `${env.APP_URL}/api/auth/parent/portal-account/microsoft` });
    expect(q).not.toHaveProperty("login_hint");
    const line = setCookieLine(s.res, "account_trip")!;
    expect(line).toMatch(/Max-Age=600/); expect(line).toMatch(/HttpOnly/i); expect(line).toMatch(/SameSite=Lax/i);
    expect(await db.select().from(auditLog)).toEqual([]);
    expect(await db.select().from(rateLimitEvent)).toHaveLength(1);
    expect(await sessions()).toEqual([]);
  });

  it("answers one refusal, with no cookie, for a provider that is off or unreadable, and while sign-ins are off", async () => {
    const no = async (reason: string) => {
      await db.delete(auditLog);
      const s = await start();
      expect(s.body).toEqual({ ok: false, error: "rejected" });
      expect(setCookieLine(s.res, "account_trip")).toBeUndefined();
      expect(await refusals()).toEqual([[null, { reason, account: "google" }]]);
    };
    await switchProviders("microsoft"); await no("provider_off");
    await switchProviders("google"); await seedParentSettings({ signin: false }); await no("signins_off");
    await seedParentSettings(SIGNINS_ON); await db.delete(authProvider).where(eq(authProvider.key, "parent-google")); await no("provider_unreadable");
  });

  it("is limited by address before anything is read, at the press and at the return, and says so", async () => {
    await connect(ana);
    const s = await start(), code = idp.approve(s.url, CLAIMS.google);
    for (let i = 0; i < 179; i++) await postDoor("/portal-code/check", { code: "1" });
    await db.delete(auditLog);
    const over = await start();
    expect(over.body).toEqual({ ok: false, error: "rate_limited" });
    expect(setCookieLine(over.res, "account_trip")).toBeUndefined();
    const back = await comeBack({ state: stateOf(s.url), code }, s.trip);
    expect(back.to).toBe("/sign-in?account=busy"); expect(back.session).toBe("");
    expect(idp.asked).toEqual([]);
    expect((await refusals()).every(([who, after]) => who === null && (after as { reason: string }).reason === "rate_limited")).toBe(true);
    expect(await refusals()).toHaveLength(1);
  }, 60_000);
});

describe("where it lands", () => {
  it.each([["/forms", "/forms"], ["https://evil.example/", "/"], ["//evil.example", "/"], ["/staff", "/"], ["/sign-in", "/"]])("next %s", async (next, lands) => {
    await connect(ana);
    expect((await signIn("google", { next })).to).toBe(lands);
    const s = await start("google", { next });
    const refused = await comeBack({ state: "another", code: "x" }, s.trip);
    expect(refused.to).toBe(lands === "/" ? "/sign-in?account=refused" : `/sign-in?next=${encodeURIComponent(lands)}&account=refused`);
  });
});

describe("refusals", () => {
  /** A return that signs nobody in, with the one word and its reason in the one row. */
  const refused = async (r: Awaited<ReturnType<typeof comeBack>>, reason: string, who: Person | null, provider: AccountProvider = "google") => {
    expect(r.to).toBe("/sign-in?account=refused");
    expect(Object.keys(cookiesSet(r.res)).filter((n) => /session|signin_step|device/.test(n) && cookiesSet(r.res)[n] !== "")).toEqual([]);
    expect(await refusals()).toEqual([[who?.id ?? null, { reason, account: provider }]]);
    expect(await sessions()).toEqual([]);
    await db.delete(auditLog);
  };

  it("one for an account nobody connected, a blocked person's, one with no family, and with sign-ins off, naming a person only when it is theirs", async () => {
    await refused(await signIn(), "not_connected", null);
    // The same person id in another directory, and the other provider's, are other accounts.
    await connect(ana, "microsoft");
    await refused(await signIn("microsoft", { claims: { ...CLAIMS.microsoft, tid: "cccccccc-0000-4000-8000-000000000001" } }), "not_connected", null, "microsoft");
    await connect(ana);
    await db.update(parent).set({ blocked: true }).where(eq(parent.id, ana.id));
    await refused(await signIn(), "blocked", ana);
    await db.update(parent).set({ blocked: false }).where(eq(parent.id, ana.id));
    await db.update(guardian).set({ status: "disabled", disabledReason: "removed" }).where(eq(guardian.parentId, ana.id));
    await refused(await signIn(), "no_enabled_guardian", ana);
    expect((await connections()).every((c) => c.lastUsedAt === null)).toBe(true);
  });

  it("makes the same reads whether or not anyone has it connected", async () => {
    const count = async (id: string) => {
      const seen: string[] = [];
      const select = db.select.bind(db) as (...a: unknown[]) => unknown;
      const spy = vi.spyOn(db, "select").mockImplementation(((...a: unknown[]) => { seen.push(Object.keys((a[0] as object) ?? {}).join()); return select(...a); }) as never);
      try { expect((await checkAccountSignin("google", { accountId: id, shownEmail: null, vouched: null }, null, null, 0)).ok).toBe(false); } finally { spy.mockRestore(); }
      return seen.sort();
    };
    await connect(ana); await db.update(parent).set({ blocked: true }).where(eq(parent.id, ana.id));
    expect(await count("nobody's")).toEqual(await count(IDS.google));
  });

  it("finds the account by its fixed id alone: a changed address still signs in, and a matching address never does", async () => {
    await connect(ana);
    expect((await signIn("google", { claims: { sub: "g-1", email: "moved@gmail.example" } })).to).toBe("/");
    expect((await connections())[0]!.shownEmail).toBe("outside@example.net");
    await db.delete(parentAuthSession); await db.delete(auditLog);
    await refused(await signIn("google", { claims: { sub: "g-2", email: ana.email, email_verified: true } }), "not_connected", null);
    expect(await connections()).toHaveLength(1);
  });

  it("a cookie that is missing, altered or expired, another state, the other provider, a wrong nonce, a forged token, no code and an error", async () => {
    await connect(ana);
    const s = await start(), q = () => ({ state: stateOf(s.url), code: idp.approve(s.url, CLAIMS.google) });
    await refused(await comeBack(q(), ""), "no_round_trip", null);
    const [name, value] = [s.trip.slice(0, s.trip.indexOf("=")), decodeURIComponent(s.trip.slice(s.trip.indexOf("=") + 1))];
    const mac = value.slice(value.lastIndexOf(".") + 1), other = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(value.slice(0, value.lastIndexOf(".")), "base64url").toString()), g: "/forms" })).toString("base64url");
    await refused(await comeBack(q(), `${name}=${encodeURIComponent(`${other}.${mac}`)}`), "no_round_trip", null);
    vi.useFakeTimers({ now: Date.now() + ACCOUNT_TRIP_MS + 1000, toFake: ["Date"] });
    try { await refused(await comeBack(q(), s.trip), "no_round_trip", null); } finally { vi.useRealTimers(); }
    await refused(await comeBack({ ...q(), state: "another" }, s.trip), "state_mismatch", null);
    await refused(await comeBack(q(), s.trip, "microsoft"), "state_mismatch", null, "microsoft");
    const again = async (query: (url: string) => Record<string, string>, reason: string) => {
      const t = await start();
      await refused(await comeBack({ state: stateOf(t.url), ...query(t.url) }, t.trip), reason, null);
    };
    await again((url) => ({ code: idp.approve(url, { ...CLAIMS.google, nonce: "another" }) }), "not_verified");
    await again((url) => ({ code: idp.approve(url, CLAIMS.google, { forged: true }) }), "not_verified");
    await again(() => ({ code: q().code }), "not_verified"); // PKCE: a code of another press
    await again(() => ({}), "no_code");
    await again(() => ({ error: "server_error" }), "provider_error");
    vi.stubGlobal("fetch", async () => { throw new Error("unreachable"); });
    await again(() => ({ code: "x" }), "not_verified");
  });

  it("works once, even for two returns at once, and a Cancel says its own words and is that one return", async () => {
    await connect(ana);
    const s = await start(), codes = [idp.approve(s.url, CLAIMS.google), idp.approve(s.url, CLAIMS.google)];
    const two = await Promise.all(codes.map((code) => comeBack({ state: stateOf(s.url), code }, s.trip)));
    expect(two.map((x) => x.to).sort()).toEqual(["/", "/sign-in?account=refused"]);
    for (const x of two) expect(setCookieLine(x.res, "account_trip")).toMatch(/Max-Age=0/);
    expect(await sessions(ana)).toHaveLength(1);
    await db.delete(parentAuthSession); await db.delete(auditLog);
    const t = await start("google", { next: "/forms" });
    expect((await comeBack({ state: stateOf(t.url), error: "access_denied" }, t.trip)).to).toBe("/sign-in?next=%2Fforms&account=cancelled");
    expect(await refusals()).toEqual([]);
    const late = await comeBack({ state: stateOf(t.url), code: idp.approve(t.url, CLAIMS.google) }, t.trip);
    expect(late.to).toBe("/sign-in?next=%2Fforms&account=refused");
    expect(await refusals()).toEqual([[null, { reason: "round_trip_used", account: "google" }]]);
  });

  it("puts no token, id or address of the account in a cookie, a log or a row", async () => {
    const said: string[] = [];
    for (const k of ["error", "warn", "log", "info"] as const) vi.spyOn(console, k).mockImplementation((...x) => { said.push(x.map((v) => (v instanceof Error ? `${v.message} ${v.stack}` : String(v))).join(" ")); });
    try {
      await seedConnectedAccount(ana.id, { accountId: "SECRET-SUB" });
      const claims = { sub: "SECRET-SUB", email: "secret.addr@gmail.example" };
      const r = await signIn("google", { claims });
      expect(r.to).toBe("/");
      await db.execute(sql`ALTER TABLE parent_connected_account ADD CONSTRAINT no_more CHECK (last_used_at IS NULL) NOT VALID`);
      try { expect((await signIn("google", { claims })).to).toBe("/sign-in?account=refused"); }
      finally { await db.execute(sql`ALTER TABLE parent_connected_account DROP CONSTRAINT no_more`); }
      expect((await refusals()).at(-1)).toEqual([null, { reason: "not_read", account: "google" }]);
      const written = said.join("\n") + JSON.stringify([await db.select().from(auditLog), await sessions(), await db.select().from(parentAuthAccount)]) + decodeURIComponent(r.res.headers.getSetCookie().join("\n"));
      expect(written).not.toMatch(/SECRET-SUB|secret\.addr|an-access-token/);
    } finally { vi.restoreAllMocks(); }
  });
});

describe("a sign-in trip and a connecting trip", () => {
  it("never work as each other, and signing in connects nothing whoever is signed in there", async () => {
    await seedPassword(ben.authUserId, DOOR_PASSWORD);
    await connect(ben, "google", "g-ben");
    const ben1 = await signIn("google", { claims: { sub: "g-ben" } });
    const bens = ben1.session;
    await db.update(parentAuthSession).set({ strongAt: new Date() }).where(eq(parentAuthSession.userId, ben.authUserId));
    await db.delete(auditLog);
    // An account nobody has, on a sign-in trip in Ben's browser: refused, and not recorded for Ben.
    const r = await signIn("microsoft", { cookie: bens });
    expect(r.to).toBe("/sign-in?account=refused");
    expect(await connections()).toHaveLength(1);
    // Ana's account on a connecting trip of Ben's: it is hers, so it is refused, and nobody is signed in as her.
    await connect(ana, "microsoft"); await db.delete(auditLog);
    const s = await postDoor("/portal-account/microsoft/start", {}, { cookie: bens });
    const { url } = await s.json() as { url: string };
    const back = await comeBack({ state: stateOf(url), code: idp.approve(url, CLAIMS.microsoft) }, `${bens}; ${cookieNamed(s, "account_trip")}`, "microsoft");
    expect(back.to).toBe("/family/sign-in?microsoft=refused"); expect(back.session).toBe("");
    expect(await sessions(ana)).toEqual([]);
    // With no cookie at all, the refusal is said where the browser is.
    expect((await comeBack({ state: "x", code: "x" }, bens)).to).toBe("/family/sign-in?google=refused");
    expect((await comeBack({ state: "x", code: "x" }, "")).to).toBe("/sign-in?account=refused");
  });
});

/** What can happen between the account's return and the finish, for Ana, and the reason the finish then writes. */
const LANDS: [string, string, () => Promise<unknown>][] = [
  ["a block", "blocked", () => blockPerson(ana.id, "Custody order on file.", op)],
  ["a disconnect", "account_gone", async () => {
    await seedPassword(ana.authUserId, DOOR_PASSWORD, new Date(Date.now() - 60_000));
    const s = await seedParentSession(ana.authUserId, { familyQboId: "F1", strongAt: new Date() });
    expect(await disconnectMyAccount({ parentId: ana.id, sessionId: s.id, email: ana.email, ip: null }, "google")).toMatchObject({ ok: true });
  }],
  ["a reset", "account_gone", () => resetSignin(ana.id, { reason: "Lost phone", calledBack: true }, op)],
  ["the provider turned off", "provider_off", async () => expect(await switchAccounts("google", false, await usingOnly("google"), op)).toEqual({ ok: true })],
  ["Sign out everywhere", "signed_out_everywhere", async () => {
    const s = await seedParentSession(ana.authUserId, { familyQboId: "F1" });
    await signOutEverywhere({ parentId: ana.id, sessionId: s.id, email: ana.email, ip: null });
  }],
];

describe("a whole return with something landing in the middle of it", () => {
  beforeEach(async () => { await connect(ana); });
  const signOut = async (p: Person, familyQboId: string) => {
    const s = await seedParentSession(p.authUserId, { familyQboId });
    await signOutEverywhere({ parentId: p.id, sessionId: s.id, email: p.email, ip: null });
  };
  /** Does `land` while the provider is answering the code's exchange. */
  const whileAsked = (land: () => Promise<unknown>) => {
    const answer = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      if (new Request(input, init).url === "https://oauth2.googleapis.com/token") await land();
      return answer(input, init);
    });
  };

  it("Sign out everywhere while the provider is asked refuses its own person, and nobody else", async () => {
    whileAsked(() => signOut(ana, "F1"));
    const r = await signIn();
    expect(r.to).toBe("/sign-in?account=refused"); expect(r.session).toBe(""); expect(r.pending).toBe("");
    expect(await refusals()).toEqual([[ana.id, { reason: "signed_out_everywhere", account: "google" }]]);
    expect((await connections())[0]!.lastUsedAt).toBeNull();
    // The next try is after it, and another person's never stops hers.
    vi.unstubAllGlobals(); idp = standInProviders();
    whileAsked(() => signOut(ben, "F2"));
    expect((await signIn()).to).toBe("/");
  });

  it.each(LANDS.filter(([what]) => what === "a block" || what === "the provider turned off"))("%s after the check is refused by the finish: no cookie and no session", async (_what, reason, land) => {
    const run = db.transaction.bind(db) as (...a: unknown[]) => Promise<unknown>;
    const spy = vi.spyOn(db, "transaction").mockImplementation((async (...a: unknown[]) => {
      const r = await run(...a);
      if (typeof r === "object" && r !== null && "signedOutSeen" in r) { spy.mockRestore(); await land(); }
      return r;
    }) as never);
    try {
      const r = await signIn("google", { next: "/forms" });
      expect(r.to).toBe("/sign-in?next=%2Fforms&account=refused"); expect(r.session).toBe(""); expect(r.device).toBe("");
    } finally { spy.mockRestore(); }
    expect(await audits("signin.account")).toHaveLength(1);
    expect(await reasons()).toEqual([reason]);
    expect(await sessions(ana)).toEqual([]);
  });

  it("a finish that fails with an error is the same refusal, never a bare error page", async () => {
    await db.execute(sql`ALTER TABLE parent_auth_session ADD CONSTRAINT no_more CHECK (user_id IS NULL) NOT VALID`);
    try {
      const r = await signIn();
      expect(r.to).toBe("/sign-in?account=refused"); expect(r.session).toBe("");
    } finally { await db.execute(sql`ALTER TABLE parent_auth_session DROP CONSTRAINT no_more`); }
    expect(await refusals()).toEqual([[ana.id, { reason: "not_finished", account: "google" }]]);
    expect(await sessions()).toEqual([]);
  });
});
const toStrict = async () => expect(await setLevel("strict", (await factorCounts()).neither, op)).toMatchObject({ ok: true });
const reasons = async () => (await refusals()).map(([, after]) => (after as { reason: string }).reason);

describe("what lands between the return and the finish", () => {
  beforeEach(async () => { await connect(ana); });
  const returned = async (deviceToken: string | null = null) => {
    const r = await checkAccountSignin("google", { accountId: IDS.google, shownEmail: null, vouched: null }, deviceToken, DOOR_IP, 0);
    if (!r.ok) throw new Error("refused");
    return r;
  };
  const stands = (proof: SigninProof) => signinStands(ana.id, ana.email, null, proof);

  it.each(LANDS)("%s refuses an account alone, on a remembered device, and enrolling", async (_what, reason, land) => {
    const d = await seedDevice(ana.id);
    const r = await returned(d.token);
    expect(r.device).toEqual({ deviceId: d.id });
    expect(await stands({ account: r.account, alone: true })).toBe(true);
    expect(await stands({ account: r.account, deviceId: d.id })).toBe(true);
    await land(); await db.delete(auditLog).where(eq(auditLog.action, "signin.refused"));
    for (const proof of [{ account: r.account, alone: true }, { account: r.account, deviceId: d.id }, { account: r.account, enrol: true }] as const) expect(await stands(proof)).toBe(false);
    expect(new Set(await reasons())).toEqual(new Set([reason]));
  });

  it.each(LANDS)("%s ends the second step, for the app, a backup code and a passkey alike", async (_what, reason, land) => {
    const { secret } = await seedAuthenticator(ana.id), key = await seedPasskey(ana.id);
    const r = await signIn();
    expect(r.pending).not.toBe("");
    await land();
    const before = (await sessions(ana)).length;
    await db.delete(auditLog).where(eq(auditLog.action, "signin.refused"));
    const tried = await appStep(appCode(secret), r.pending);
    expect(tried.body).toMatchObject({ ok: false, error: "rejected", ended: true });
    expect(setCookieLine(tried.res, "signin_step")).toMatch(/Max-Age=0/);
    // A reset removes the passkey too, so it is unknown by then.
    if (_what !== "a reset") expect((await passkeyStep(key, { cookie: r.pending })).body).toMatchObject({ ok: false, ended: true });
    expect(new Set(await reasons())).toEqual(new Set([reason]));
    expect(await sessions(ana)).toHaveLength(before);
  });

  it("the switch to Strict refuses an account alone or on a remembered device, and enrolment needs Strict still on", async () => {
    const d = await seedDevice(ana.id), r = await returned(d.token);
    expect(await stands({ account: r.account, enrol: true })).toBe(false);
    await toStrict();
    expect(await stands({ account: r.account, alone: true })).toBe(false);
    expect(await stands({ account: r.account, deviceId: d.id })).toBe(false);
    expect(await reasons()).toEqual(["enrol_not_strict", "strict_needs_factor", "strict_needs_factor"]);
    expect(await stands({ account: r.account, enrol: true })).toBe(true);
    // And a factor added since is asked for, in both.
    await seedPasskey(ana.id);
    expect(await stands({ account: r.account, enrol: true })).toBe(false);
    await seedParentSettings({ level: "standard" });
    expect(await stands({ account: r.account, alone: true })).toBe(false);
    expect((await reasons()).slice(-2)).toEqual(["second_factor_in_force", "second_factor_in_force"]);
  });

  it("a second step already asked for goes on through the switch to Strict, which wants the same factor", async () => {
    const { secret } = await seedAuthenticator(ana.id), r = await signIn();
    await toStrict();
    expect((await appStep(appCode(secret), r.pending)).body.ok).toBe(true);
  });

  it("another person's connection is no proof, nor one disconnected and connected again since", async () => {
    await connect(ben, "microsoft");
    const [bens] = await db.select().from(parentConnectedAccount).where(eq(parentConnectedAccount.parentId, ben.id));
    expect(await stands({ account: { connectionId: bens!.id, signedOutSeen: 0 }, alone: true })).toBe(false);
    const r = await returned();
    await db.delete(parentConnectedAccount).where(and(eq(parentConnectedAccount.parentId, ana.id)));
    await connect(ana);
    expect(await stands({ account: r.account, alone: true })).toBe(false);
    expect(await reasons()).toEqual(["account_gone", "account_gone"]);
  });
});

describe("after signing in with an account alone", () => {
  it("Home offers no passkey: nothing it could be added with was proved", async () => {
    await connect(ana);
    await signIn();
    const [s] = await sessions(ana);
    expect(await passkeyOfferFor({ parentId: ana.id, sessionId: s!.id })).toEqual({ offered: false });
  });

  it("Strict's enrolling session is sent to /one-more-step from Home", async () => {
    await strict(); await connect(ana);
    const r = await signIn();
    expect(r.to).toMatch(/^\/one-more-step/);
    expect(cookieHeader(r.res)).toContain("session_token");
    asParentEnrolling({ parentId: ana.id, email: ana.email, sessionId: (await sessions(ana))[0]!.id });
    expect(await redirectOf(HomePage())).toBe("/one-more-step");
  });
});
