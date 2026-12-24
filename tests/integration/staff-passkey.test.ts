import { generateKeyPairSync, sign } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cookiesSetBy, fromBrowser } from "../helpers/page-request";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { auditLog, parentAuthPasskey, parentAuthSession, parentSigninToken, rateLimitEvent, staffAuthAccount, staffAuthPasskey, staffAuthSession, staffAuthUser, staffSigninToken, staffUser } from "@/lib/db/schema";
import { addStaffPasskeyAction } from "@/app/staff/sign-in/actions";
import StaffSetUpPage from "@/app/staff/sign-in/set-up/[token]/page";
import { GET as parentGET } from "@/app/api/auth/parent/[...all]/route";
import { requireStaffPage } from "@/lib/guards";
import { STAFF_SIGNIN_COPY as COPY } from "@/lib/staff/signin/copy";
import { hashStaffLink, staffLinkVerdict, STAFF_LINK_LIFE_MS } from "@/lib/staff/signin/links";
import { setUpStaffPasskey } from "@/lib/staff/signin/setup";
import { staffSigninStands } from "@/lib/staff/signin/signin-stands";
import { hashLinkToken } from "@/lib/parents/signin-links";
import { RATE_LIMITS } from "@/lib/parents/rate-limit";
import { env } from "@/env";
import { resetDb, seedGuardianInFamily, seedParent, seedProvider, seedStaff } from "../helpers/db";
import { SIGNINS_ON, seedParentSettings } from "../helpers/roster-cache";
import { mintLink, unknownToken } from "../helpers/signin-links";
import { passkeyOptions, passkeyStep, postPasskey, seedPasskey } from "../helpers/passkey";
import { assertionFor, makePasskeyKey, registrationFor, type PasskeyKey } from "../helpers/passkey-keys";
import { STAFF_IP, STAFF_ORIGIN, STAFF_RP_ID, getStaffDoor, postStaffAssertion, postStaffDoor, seedStaffLink, seedStaffPasskey, staffPasskeySignin, staffRegisterOptions, storePortalSignin } from "../helpers/staff-door";
import { prerender } from "react-dom/static";

/**
 * Staff portal sign-in with a passkey (slice 1, issue #312; docs/superpowers/specs/2026-12-21-staff-portal-sign-in-design.md):
 * a passkey added from a set-up link, a sign-in with it through the one staff finish, and everything refused. Real Better
 * Auth, the real passkey library, session read and guard; only the authenticator is software (tests/helpers/passkey-keys.ts).
 */
vi.mock("next/navigation", () => ({
  redirect: (url: string) => { throw Object.assign(new Error("NEXT_REDIRECT"), { url }); },
  notFound: () => { throw new Error("NEXT_NOT_FOUND"); },
  usePathname: () => "/staff/sign-in",
}));

const NO_GOOD = { ok: false, errors: [COPY.linkNoGood] };
const ADD_FAILED = { ok: false, errors: [COPY.addFailed] };
const REJECTED = { ok: false, error: "rejected" };
const audits = async (...actions: string[]) => (await db.select().from(auditLog).orderBy(auditLog.id)).filter((r) => actions.includes(r.action));
const person = async (id: string) => (await db.select().from(staffUser).where(eq(staffUser.id, id)))[0]!;
const sessions = () => db.select().from(staffAuthSession);

type Browser = { key?: PasskeyKey; flags?: number; origin?: string; rpId?: string; cookie?: string; challengeOf?: string; challengeCookie?: string; ip?: string };
/** What the link's page does: the options for `token`'s hash (or another link's), a passkey made for them, and the action. */
async function setUp(token: string, o: Browser = {}) {
  const key = o.key ?? makePasskeyKey();
  const options = await staffRegisterOptions(hashStaffLink(o.challengeOf ?? token), { cookie: o.cookie });
  const answer = registrationFor(key, options.body?.challenge ?? "bm8tb3B0aW9ucw", { origin: o.origin ?? STAFF_ORIGIN, rpId: o.rpId ?? STAFF_RP_ID, flags: o.flags });
  fromBrowser([o.cookie, o.challengeCookie ?? options.cookie].filter(Boolean).join("; "), o.ip ?? STAFF_IP);
  const said = await addStaffPasskeyAction(token, answer);
  return { key, options, answer, said };
}
/** What the staff home does with this browser: opens for a person, or sends it somewhere. */
async function staffHome(cookie: string): Promise<string> {
  fromBrowser(cookie);
  try { return (await requireStaffPage()).email; } catch (e) { return (e as { url?: string }).url ?? "threw"; }
}
async function pageHtml(token: string): Promise<string> {
  const { prelude } = await prerender(await StaffSetUpPage({ params: Promise.resolve({ token }) }));
  return (await new Response(prelude).text()).replaceAll("<!-- -->", "").replaceAll("&#x27;", "'");
}

beforeEach(async () => { await resetDb(); await storePortalSignin(true); vi.spyOn(console, "error").mockImplementation(() => undefined); });
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("setting up from the link", () => {
  it("adds the passkey, binds and activates the person, spends the link and signs nobody in; then the passkey signs them in", async () => {
    const pat = await seedStaff({ email: "pat@example.org", name: "Pat", status: "invited" });
    const token = await seedStaffLink(pat.id);
    const { key, options, said } = await setUp(token);
    expect(said).toEqual({ ok: true, message: COPY.done });
    expect(options.body!.user).toMatchObject({ name: "Pat (staff)", displayName: "Pat (staff)" });
    const now = await person(pat.id);
    expect(now).toMatchObject({ status: "active", authUserId: expect.any(String) });
    expect(await db.select().from(staffAuthPasskey)).toEqual([expect.objectContaining({ userId: now.authUserId, credentialID: key.id, publicKey: key.publicKey, counter: 0, origin: STAFF_ORIGIN, lastUsedAt: null })]);
    expect((await db.select().from(staffAuthUser)).map((u) => [u.id, u.emailVerified])).toEqual([[now.authUserId, false]]);
    expect((await db.select().from(staffSigninToken)).map((l) => l.usedAt !== null)).toEqual([true]);
    expect(await sessions()).toEqual([]);
    expect((await audits("staff.signin.set_up")).map((r) => [r.actorId, r.targetId, r.after, r.ip])).toEqual([[pat.id, pat.id, { with: "passkey", passkeyId: expect.any(String) }, STAFF_IP]]);

    const signin = await staffPasskeySignin(key, { counter: 5 });
    expect(signin.body).toEqual({ ok: true });
    expect(await staffHome(signin.session)).toBe("pat@example.org");
    expect((await db.select().from(staffAuthPasskey))[0]).toMatchObject({ counter: 5, lastUsedAt: expect.any(Date) });
    expect((await audits("signin")).map((r) => [r.actorId, r.targetId, r.after, r.ip])).toEqual([[pat.id, pat.id, { factor: "passkey" }, STAFF_IP]]);
    expect(await sessions()).toHaveLength(1);
    // Twelve hours, and no device is remembered (the spec, rule 2).
    expect(Math.round(((await sessions())[0]!.expiresAt.getTime() - Date.now()) / 60_000)).toBe(12 * 60);
  });

  it("keeps no link, no token and no stranger's address in an audit row", async () => {
    const pat = await seedStaff({ email: "pat@example.org", status: "invited" });
    const token = await seedStaffLink(pat.id);
    const stranger = unknownToken();
    await setUp(stranger);
    await setUp(token, { flags: 0x41 });
    await setUp(token);
    await staffPasskeySignin(makePasskeyKey());
    const rows = JSON.stringify(await db.select().from(auditLog), (_, v: unknown) => (typeof v === "bigint" ? String(v) : v));
    for (const secret of [token, stranger, hashStaffLink(token), hashStaffLink(stranger)]) expect(rows).not.toContain(secret);
    expect((await audits("staff.signin.set_up_refused")).map((r) => [r.actorId, r.after])).toEqual([[null, { reason: "unknown" }], [pat.id, { reason: "passkey_failed" }]]);
  });

  it("works once: the same link again, by the same or another passkey, is refused and changes nothing", async () => {
    const pat = await seedStaff({ email: "pat@example.org", status: "invited" });
    const token = await seedStaffLink(pat.id);
    const first = await setUp(token);
    expect((await setUp(token)).said).toEqual(NO_GOOD);
    fromBrowser(first.options.cookie);
    expect(await addStaffPasskeyAction(token, first.answer)).toEqual(NO_GOOD);
    expect(await db.select().from(staffAuthPasskey)).toHaveLength(1);
    expect((await audits("staff.signin.set_up_refused")).map((r) => r.after)).toEqual([{ reason: "used" }, { reason: "used" }]);
  });

  it("two presses at once make one sign-in", async () => {
    const pat = await seedStaff({ email: "pat@example.org", status: "invited" });
    const token = await seedStaffLink(pat.id);
    // Both have passed the first look at the link, and wait here, before either writes.
    let waiting = 0, go = () => undefined as void;
    const both = new Promise<void>((r) => { go = r; });
    const press = () => {
      const key = makePasskeyKey();
      return setUpStaffPasskey(token, registrationFor(key, "Yw", { origin: STAFF_ORIGIN, rpId: STAFF_RP_ID }), async () => {
        if (++waiting === 2) go();
        await both;
        return { ok: true, passkey: { credentialId: key.id, publicKey: key.publicKey, counter: 0, deviceType: "multiDevice", backedUp: true, aaguid: null } };
      }, { ip: null });
    };
    const said = await Promise.all([press(), press()]);
    expect(said.filter((r) => r.ok)).toHaveLength(1);
    expect(said.find((r) => !r.ok)).toEqual(NO_GOOD);
    expect(await db.select().from(staffAuthPasskey)).toHaveLength(1);
    expect(await db.select().from(staffAuthUser)).toHaveLength(1);
    expect((await audits("staff.signin.set_up_refused")).map((r) => r.after)).toEqual([{ reason: "used" }]);
  });

  it("refuses an expired link, one for somebody turned off, one for somebody with a sign-in, any while off, with one answer", async () => {
    const seed = async (n: string, link: { expiresAt?: Date } = {}) => { const s = await seedStaff({ email: `${n}@example.org`, status: "invited" }); return { s, token: await seedStaffLink(s.id, link) }; };
    const late = await seed("late", { expiresAt: new Date(Date.now() - 1000) });
    const off = await seed("off");
    await db.update(staffUser).set({ status: "disabled" }).where(eq(staffUser.id, off.s.id));
    const has = await seed("has");
    await seedStaffPasskey(has.s.id);
    const fine = await seed("fine");
    for (const { token } of [late, off, has]) expect((await setUp(token)).said).toEqual(NO_GOOD);
    await storePortalSignin(false);
    expect((await setUp(fine.token)).said).toEqual(NO_GOOD);
    expect((await audits("staff.signin.set_up_refused")).map((r) => (r.after as { reason: string }).reason)).toEqual(["expired", "turned_off", "has_sign_in", "portal_signin_off"]);
    expect(await db.select().from(staffAuthPasskey)).toHaveLength(1); // the one seeded
    for (const { token } of [late, off, has, fine]) {
      const html = await pageHtml(token);
      expect(html).toContain(COPY.linkNoGood);
      expect(html).toContain('href="/staff/sign-in"');
    }
  });

  it("lasts 3 days, to the second", async () => {
    expect(STAFF_LINK_LIFE_MS).toBe(3 * 86_400_000);
    const pat = await seedStaff({ email: "pat@example.org", status: "invited" });
    const t = new Date("2026-12-25T00:00:00Z");
    const token = await seedStaffLink(pat.id, { expiresAt: t });
    expect((await staffLinkVerdict(hashStaffLink(token), { now: new Date(t.getTime() - 1000) })).ok).toBe(true);
    expect((await staffLinkVerdict(hashStaffLink(token), { now: t })).ok).toBe(false);
  });

  it("takes only a passkey made for this link's own challenge, at the portal's address, with the person verified", async () => {
    const pat = await seedStaff({ email: "pat@example.org", status: "invited" }), quinn = await seedStaff({ email: "quinn@example.org", status: "invited" });
    const token = await seedStaffLink(pat.id), other = await seedStaffLink(quinn.id);
    expect((await setUp(token, { challengeOf: other })).said).toEqual(ADD_FAILED);
    expect((await setUp(token, { origin: "https://elsewhere.example" })).said).toEqual(ADD_FAILED);
    expect((await setUp(token, { rpId: "elsewhere.example" })).said).toEqual(ADD_FAILED);
    expect((await setUp(token, { flags: 0x41 })).said).toEqual(ADD_FAILED);
    expect((await setUp(token, { challengeCookie: "br_staff.better-auth-passkey=made-up" })).said).toEqual(ADD_FAILED);
    expect(await db.select().from(staffAuthPasskey)).toEqual([]);
    expect((await person(pat.id)).authUserId).toBeNull();
    // The link still works after them.
    expect((await setUp(token)).said).toMatchObject({ ok: true });
  });

  it("refuses a passkey that is somebody's already", async () => {
    const pat = await seedStaff({ email: "pat@example.org", status: "invited" }), quinn = await seedStaff({ email: "quinn@example.org", status: "invited" });
    const { key } = await setUp(await seedStaffLink(pat.id));
    expect((await setUp(await seedStaffLink(quinn.id), { key })).said).toEqual(ADD_FAILED);
    expect((await person(quinn.id)).authUserId).toBeNull();
  });

  it("acts for the link's person, never for whoever is signed in in that browser", async () => {
    const admin = await seedStaff({ email: "admin@example.org", admin: true }), pat = await seedStaff({ email: "pat@example.org", status: "invited" });
    const theirs = await staffPasskeySignin(await seedStaffPasskey(admin.id));
    const { options, said } = await setUp(await seedStaffLink(pat.id), { cookie: theirs.session });
    expect(options.body!.user.name).toBe("pat@example.org (staff)");
    expect(said).toMatchObject({ ok: true });
    const keys = await db.select().from(staffAuthPasskey);
    expect(keys.filter((k) => k.userId === (keys.find((x) => x.lastUsedAt)!.userId))).toHaveLength(1);
    expect((await person(pat.id)).authUserId).not.toBeNull();
  });

  it("a stranger calling the action with anything at all is refused and nothing is written but the refusal", async () => {
    await seedStaff({ email: "pat@example.org", status: "invited" });
    for (const [token, response] of [[undefined, undefined], [null, {}], [{}, []], ["short", "x"], [unknownToken(), { id: "x" }], [["a"], 5], ["x".repeat(100_000), null]] as [unknown, unknown][]) {
      expect(await addStaffPasskeyAction(token, response)).toEqual(NO_GOOD);
    }
    const pat = await seedStaff({ email: "quinn@example.org", status: "invited" });
    const token = await seedStaffLink(pat.id);
    for (const response of [undefined, "x", { id: "a", rawId: "a", type: "public-key", response: {} }, { response: "x".repeat(100_000) }]) expect(await addStaffPasskeyAction(token, response)).toEqual(ADD_FAILED);
    expect(await db.select().from(staffAuthUser)).toEqual([]);
  });

  it("stops the tries for one link at 10, and for one address at 60, saying so once in the log", async () => {
    const pat = await seedStaff({ email: "pat@example.org", status: "invited" });
    const token = await seedStaffLink(pat.id);
    for (let i = 0; i < RATE_LIMITS.staff_link_token.max; i++) expect(await addStaffPasskeyAction(token, null)).toEqual(ADD_FAILED);
    for (let i = 0; i < 2; i++) expect(await addStaffPasskeyAction(token, null)).toEqual({ ok: false, errors: [COPY.tooManyTries] });
    for (let i = 0; i < RATE_LIMITS.staff_link_ip.max - RATE_LIMITS.staff_link_token.max - 2; i++) await addStaffPasskeyAction(unknownToken(), null);
    expect(await addStaffPasskeyAction(unknownToken(), null)).toEqual({ ok: false, errors: [COPY.tooManyTries] });
    expect((await audits("staff.signin.set_up_refused")).filter((r) => (r.after as { reason: string }).reason === "rate_limited").map((r) => r.actorId)).toEqual([null, null]);
    expect(JSON.stringify(await db.select().from(rateLimitEvent))).not.toContain(token);
  }, 60_000);
});

describe("the link's page", () => {
  it("shows the two ways to set up for a live link and names nobody; opening it changes nothing", async () => {
    const pat = await seedStaff({ email: "pat@example.org", name: "Pat Quill", status: "invited" });
    const token = await seedStaffLink(pat.id);
    const before = [await db.select().from(staffSigninToken), await db.select().from(staffUser)];
    const html = await pageHtml(token);
    expect(html).toContain(COPY.addPasskey);
    expect(html).toContain(COPY.usePassword);
    for (const theirs of ["Pat Quill", "pat@example.org", pat.id]) expect(html).not.toContain(theirs);
    expect(await pageHtml(unknownToken())).toContain(COPY.linkNoGood);
    expect([await db.select().from(staffSigninToken), await db.select().from(staffUser)]).toEqual(before);
    expect(await db.select().from(auditLog)).toEqual([]);
    expect(await db.select().from(rateLimitEvent)).toEqual([]);
  });
});

describe("signing in with a passkey", () => {
  it("answers every refusal the same way, with its reason in the log alone", async () => {
    const pat = await seedStaff({ email: "pat@example.org" }), off = await seedStaff({ email: "off@example.org" });
    const key = await seedStaffPasskey(pat.id, { counter: 10 }), offKey = await seedStaffPasskey(off.id);
    await db.update(staffUser).set({ status: "disabled" }).where(eq(staffUser.id, off.id));
    const tries = [
      await staffPasskeySignin(makePasskeyKey()),
      await staffPasskeySignin(key, { signWith: makePasskeyKey(), counter: 11 }),
      await staffPasskeySignin(key, { origin: "https://elsewhere.example", counter: 11 }),
      await staffPasskeySignin(key, { flags: 0x01, counter: 11 }),
      await staffPasskeySignin(key, { counter: 3 }),
      await staffPasskeySignin(offKey),
      await postStaffAssertion({ id: 5 }),
    ];
    for (const t of tries) { expect([t.status, t.body]).toEqual([200, REJECTED]); expect(t.session).toBe(""); }
    expect(await sessions()).toEqual([]);
    expect((await audits("signin.refused")).map((r) => [r.actorId, r.after])).toEqual([
      [null, { reason: "passkey_unknown", factor: "passkey" }], [pat.id, { reason: "passkey_failed", factor: "passkey" }], [pat.id, { reason: "passkey_failed", factor: "passkey" }],
      [pat.id, { reason: "not_verified", factor: "passkey" }], [pat.id, { reason: "passkey_failed", factor: "passkey" }], [off.id, { reason: "not_active", factor: "passkey" }],
      [null, { reason: "not_an_assertion", factor: "passkey" }]]);
    expect((await db.select().from(staffAuthPasskey).where(eq(staffAuthPasskey.id, key.rowId)))[0]).toMatchObject({ counter: 10, lastUsedAt: null });
  });

  it("takes an answer once: the same one again is refused", async () => {
    const key = await seedStaffPasskey((await seedStaff({ email: "pat@example.org" })).id);
    const first = await staffPasskeySignin(key);
    expect(first.body).toEqual({ ok: true });
    expect((await postStaffAssertion(first.assertion, { cookie: first.cookie })).body).toEqual(REJECTED);
    expect((await audits("signin.refused")).map((r) => r.after)).toEqual([{ reason: "challenge_used", factor: "passkey" }]);
    expect(await sessions()).toHaveLength(1);
  });

  it("the last check refuses when the switch, the person, the passkey or the session changed since", async () => {
    const pat = await seedStaff({ email: "pat@example.org" });
    const key = await seedStaffPasskey(pat.id);
    const proof = { staffUserId: pat.id, authUserId: key.authUserId, passkeyId: key.rowId, counter: 1, signedOutSeen: 0 };
    await db.insert(staffAuthSession).values({ id: "s", token: "t", userId: key.authUserId, expiresAt: new Date(Date.now() + 60_000) });
    expect(await staffSigninStands(proof, "s", null)).toBe(true);
    expect(await staffSigninStands(proof, "gone", null)).toBe(false);
    expect(await staffSigninStands({ ...proof, passkeyId: "gone" }, "s", null)).toBe(false);
    expect(await staffSigninStands({ ...proof, authUserId: "another" }, "s", null)).toBe(false);
    await storePortalSignin(false);
    expect(await staffSigninStands(proof, "s", null)).toBe(false);
    expect((await audits("signin.refused")).map((r) => (r.after as { reason: string }).reason)).toEqual(["session_ended", "passkey_gone", "not_active", "portal_signin_off"]);
  });

  it("an account that goes while its sign-in is being finished is refused, with a row and no session", async () => {
    const pat = await seedStaff({ email: "pat@example.org" });
    const key = await seedStaffPasskey(pat.id);
    const { finishStaffSignin } = await import("@/lib/auth/staff-signin-finish");
    const { getStaffAuth } = await import("@/lib/auth/staff-auth");
    const context = await (await getStaffAuth()).$context;
    const proof = { staffUserId: pat.id, authUserId: key.authUserId, passkeyId: key.rowId, counter: 1, signedOutSeen: 0 };
    // Gone after the finish has read it, then gone before.
    const real = context.internalAdapter.findUserById.bind(context.internalAdapter);
    vi.spyOn(context.internalAdapter, "findUserById").mockImplementationOnce(async (id) => {
      const user = await real(id);
      await db.update(staffUser).set({ authUserId: null }).where(eq(staffUser.id, pat.id));
      await db.delete(staffAuthUser).where(eq(staffAuthUser.id, id));
      return user;
    });
    for (let i = 0; i < 2; i++) expect(await finishStaffSignin({ context } as never, proof, null)).toBe(false);
    expect((await audits("signin.refused")).map((r) => [r.actorId, r.after])).toEqual(Array(2).fill([pat.id, { reason: "account_gone", factor: "passkey" }]));
    expect(await sessions()).toEqual([]);
  });

  it("is not there while portal sign-in is off: its five paths answer 404 and nothing is written", async () => {
    const pat = await seedStaff({ email: "pat@example.org", status: "invited" });
    const link = hashStaffLink(await seedStaffLink(pat.id));
    await storePortalSignin(false);
    expect((await getStaffDoor("/passkey/generate-authenticate-options")).status).toBe(404);
    expect((await getStaffDoor(`/passkey/generate-register-options?context=${link}`)).status).toBe(404);
    expect((await postStaffDoor("/portal-passkey/check", { response: {} })).status).toBe(404);
    expect((await postStaffDoor("/portal-password/check", { email: "pat@example.org", password: "x" })).status).toBe(404);
    expect((await postStaffDoor("/portal-code/check", { code: "123456" })).status).toBe(404);
    expect(await db.select().from(auditLog)).toEqual([]);
  });

  it("gives registration options only for a live link's hash, and nothing else in the query", async () => {
    const pat = await seedStaff({ email: "pat@example.org", status: "invited" });
    const token = await seedStaffLink(pat.id);
    const link = hashStaffLink(token);
    const at = "/passkey/generate-register-options";
    for (const q of ["", `?context=${token}`, `?context=${hashStaffLink(unknownToken())}`, `?context=${link}&name=Mine`, `?context=${link}&context=${link}`]) expect((await getStaffDoor(at + q)).status, q).toBe(404);
    expect((await getStaffDoor(`${at}?context=${link}`)).status).toBe(200);
  });

  it("counts the tries from one address, and stops them at 180", async () => {
    await db.insert(rateLimitEvent).values(Array.from({ length: RATE_LIMITS.staff_passkey_ip.max }, () => ({ kind: "staff_passkey_ip", subject: STAFF_IP, at: new Date() })));
    const key = await seedStaffPasskey((await seedStaff({ email: "pat@example.org" })).id);
    expect((await staffPasskeySignin(key)).body).toEqual({ ok: false, error: "rate_limited" });
    expect((await staffPasskeySignin(key, { ip: "203.0.113.99" })).body).toEqual({ ok: true });
  });

  it.each(["/passkey/verify-authentication", "/passkey/verify-registration", "/passkey/delete-passkey", "/passkey/update-passkey", "/link-social", "/unlink-account", "/sign-up/email", "/sign-in/email", "/update-user"])(
    "the library's own %s is not there", async (path) => { expect((await postStaffDoor(path, {})).status).toBe(404); });
});

describe("one kind of sign-in, and only its own way in", () => {
  const CLIENT = "11111111-2222-3333-4444-555555555555.apps.googleusercontent.com";
  const part = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const idTokenFor = (email: string) => `${part({ alg: "RS256", kid: "k" })}.${part({ sub: `google-${email}`, email, email_verified: true, name: "Pat" })}.c2ln`;
  /** Google's own return for this address, as staff-signin-state.test.ts drives it: the cookies it set. */
  async function googleSignin(email: string) {
    vi.stubGlobal("fetch", async () => Response.json({ access_token: "a", token_type: "Bearer", expires_in: 3600, id_token: idTokenFor(email) }));
    const start = await postStaffDoor("/sign-in/social", { provider: "google", callbackURL: "/staff", errorCallbackURL: "/refused" });
    const state = new URL(((await start.json()) as { url: string }).url).searchParams.get("state")!;
    const back = await getStaffDoor(`/callback/google?${new URLSearchParams({ state, code: "c" })}`, { cookie: cookiesSetBy(start, "br_staff") });
    return cookiesSetBy(back, "br_staff.session_token");
  }

  it("somebody who set up a passkey isn't let in by Google with the same address", async () => {
    await seedProvider("staff-google", { clientId: CLIENT });
    const pat = await seedStaff({ email: "pat@example.org" });
    const key = await seedStaffPasskey(pat.id);
    expect(await staffHome(await googleSignin("pat@example.org"))).toMatch(/^\/(refused|staff\/sign-in)$/);
    expect((await person(pat.id)).authUserId).toBe(key.authUserId);
    expect((await staffPasskeySignin(key)).body).toEqual({ ok: true });
  });

  it("somebody who signs in with Google first loses their unused link, and it doesn't work", async () => {
    await seedProvider("staff-google", { clientId: CLIENT });
    const pat = await seedStaff({ email: "pat@example.org", status: "invited" });
    const token = await seedStaffLink(pat.id);
    expect(await staffHome(await googleSignin("pat@example.org"))).toBe("pat@example.org");
    expect(await db.select().from(staffSigninToken)).toEqual([]);
    expect((await setUp(token)).said).toEqual(NO_GOOD);
    expect((await db.select().from(staffAuthAccount)).map((a) => a.providerId)).toEqual(["google"]);
  });

  it("a good ID token of Google's, posted to /sign-in/social, makes no session", async () => {
    await seedProvider("staff-google", { clientId: CLIENT });
    await seedStaff({ email: "pat@example.org" });
    // Signed by a key the stub serves as Google's, so what refuses it is the portal's own guard, not a bad token.
    const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const at = Math.floor(Date.now() / 1000);
    const signed = `${part({ alg: "RS256", kid: "k" })}.${part({ iss: "https://accounts.google.com", aud: CLIENT, iat: at, exp: at + 600, sub: "g", email: "pat@example.org", email_verified: true, name: "Pat" })}`;
    const token = `${signed}.${sign("sha256", Buffer.from(signed), privateKey).toString("base64url")}`;
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      asked.push(input instanceof Request ? input.url : String(input));
      return Response.json({ keys: [{ ...publicKey.export({ format: "jwk" }), kid: "k", alg: "RS256", use: "sig" }] });
    });
    const res = await postStaffDoor("/sign-in/social", { provider: "google", idToken: { token } });
    expect(asked).toEqual(["https://www.googleapis.com/oauth2/v3/certs"]);
    expect(await db.select().from(staffAuthAccount), "the token was taken as good").toHaveLength(1);
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(cookiesSetBy(res, "br_staff.session_token")).toBe("");
    expect(await sessions()).toEqual([]);
  });
});

describe("the two doors stay apart", () => {
  async function parentWithPasskey() {
    await seedParentSettings(SIGNINS_ON);
    const ana = await seedParent({ name: "Ana", email: "pat@example.org" });
    await seedGuardianInFamily({ parentId: ana.id, familyQboId: "F1" });
    return { ana, key: await seedPasskey(ana.id) };
  }

  it("a parent's passkey, set-up link and session don't open the staff side", async () => {
    await seedStaff({ email: "pat@example.org", admin: true });
    const { ana, key } = await parentWithPasskey();
    expect((await staffPasskeySignin(key)).body).toEqual(REJECTED);
    const link = await mintLink(ana.id, "setup");
    expect((await setUp(link)).said).toEqual(NO_GOOD);
    expect(await pageHtml(link)).toContain(COPY.linkNoGood);
    const theirs = await passkeyStep(key);
    expect(theirs.body).toMatchObject({ ok: true });
    const session = cookiesSetBy(theirs.res, "br_parent.session_token");
    expect(await staffHome(session)).toBe("/staff/sign-in");
    // Nor under the staff cookie's name: the token is looked up in the staff door's own table.
    expect(await staffHome(session.replaceAll("br_parent.", "br_staff."))).toBe("/staff/sign-in");
    expect(await sessions()).toEqual([]);
  });

  it("a challenge made at one door isn't good at the other, even signed by the other's own passkey", async () => {
    const { key: anas } = await parentWithPasskey();
    const pats = await seedStaffPasskey((await seedStaff({ email: "pat@example.org" })).id);
    const at = { origin: STAFF_ORIGIN, rpId: STAFF_RP_ID };
    const staffAsked = await getStaffDoor("/passkey/generate-authenticate-options");
    const forStaff = ((await staffAsked.json()) as { challenge: string }).challenge;
    const crossed = await postPasskey(assertionFor(anas, forStaff, at), { cookie: cookiesSetBy(staffAsked, "br_staff").replaceAll("br_staff.", "br_parent.") });
    expect(crossed.body).toEqual(REJECTED);
    const parents = await passkeyOptions();
    expect(parents.challengeCookie).toContain("br_parent.");
    const back = await postStaffAssertion(assertionFor(pats, parents.body.challenge, at), { cookie: parents.challengeCookie.replaceAll("br_parent.", "br_staff.") });
    expect(back.body).toEqual(REJECTED);
    expect((await audits("signin.refused")).filter((r) => r.door === "staff").map((r) => r.after)).toEqual([{ reason: "challenge_used", factor: "passkey" }]);
    expect([...(await sessions()), ...(await db.select().from(parentAuthSession))]).toEqual([]);
    // The same two passkeys, each at its own door, sign in.
    expect((await passkeyStep(anas)).body).toMatchObject({ ok: true });
    expect((await staffPasskeySignin(pats)).body).toEqual({ ok: true });
  });

  it("a staff passkey, set-up link and session don't open the parents' side", async () => {
    await parentWithPasskey();
    const pat = await seedStaff({ email: "pat@example.org" }), quinn = await seedStaff({ email: "quinn@example.org", status: "invited" });
    const key = await seedStaffPasskey(pat.id);
    expect((await passkeyStep(key)).body).toEqual({ ok: false, error: "rejected" });
    const token = await seedStaffLink(quinn.id);
    expect(await db.select().from(parentSigninToken).where(eq(parentSigninToken.tokenHash, hashLinkToken("setup", token)))).toEqual([]);
    const theirs = await staffPasskeySignin(key);
    const asParent = await parentGET(new Request(`${env.APP_URL}/api/auth/parent/get-session`, { headers: { cookie: theirs.session.replaceAll("br_staff.", "br_parent.") } }));
    expect(await asParent.json()).toBeNull();
    expect(await db.select().from(parentAuthSession)).toEqual([]);
    expect(await db.select().from(parentAuthPasskey)).toHaveLength(1);
  });
});
