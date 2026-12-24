import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cookiesSetBy, fromBrowser } from "../helpers/page-request";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { auditLog, staffAuthAccount, staffAuthSession, staffAuthUser, staffSigninToken, staffUser } from "@/lib/db/schema";
import { adminCount } from "@/lib/auth/bootstrap";
import { getStaffIdentity } from "@/lib/auth/identity";
import { setStaffRoles, setStaffStatus } from "@/lib/staff/roles";
import { hashStaffLink } from "@/lib/staff/signin/links";
import { staffSignins } from "@/lib/staff/signin/list";
import { turnOffPortalSignin } from "@/lib/staff/signin/switch";
import { addStaffPasskeyAction } from "@/app/staff/sign-in/actions";
import { appCode } from "../helpers/authenticator";
import { makePasskeyKey, registrationFor } from "../helpers/passkey-keys";
import { resetDb, seedProvider, seedStaff } from "../helpers/db";
import { STAFF_ORIGIN, STAFF_RP_ID, getStaffDoor, postStaffDoor, seedStaffLink, seedStaffPasskey, seedStaffPassword, staffCodeStep, staffPasskeySignin, staffPasswordStep, staffRegisterOptions, storePortalSignin } from "../helpers/staff-door";

/**
 * A staff member's sign-in turned off and on again (issue #470): off ends every session, on brings none back, and
 * somebody with no sign-in is invited again, never an Admin who counts. Real Better Auth and the real session read; only
 * Google and Microsoft are stand-ins.
 */
const CLIENT = "11111111-2222-3333-4444-555555555555.apps.googleusercontent.com";
const LAST_ADMIN = { ok: false, error: "There must always be at least one admin." };
type Staff = Awaited<ReturnType<typeof seedStaff>>;
let admin: Staff;
const by = (s: Staff) => ({ door: "staff" as const, id: s.id, label: s.email });
const turn = (s: Staff, status: "active" | "disabled", who = admin) => setStaffStatus(s.id, status, by(who), null);
const person = async (s: Staff) => (await db.select().from(staffUser).where(eq(staffUser.id, s.id)))[0]!;
const sessions = () => db.select().from(staffAuthSession);
const statusRows = async () => (await db.select().from(auditLog).where(eq(auditLog.action, "staff.status")).orderBy(auditLog.id)).map((r) => [r.before, r.after]);
/** Who the portal takes this browser for. */
async function whoIs(cookie: string): Promise<string | null> {
  expect(cookie).not.toBe("");
  fromBrowser(cookie);
  return (await getStaffIdentity())?.email ?? null;
}

const part = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
/** Google's own return for this address: the session cookie it set. */
async function googleSignin(email: string): Promise<string> {
  const token = `${part({ alg: "RS256", kid: "k" })}.${part({ sub: `google-${email}`, email, email_verified: true, name: "Pat" })}.c2ln`;
  vi.stubGlobal("fetch", async () => Response.json({ access_token: "a", token_type: "Bearer", expires_in: 3600, id_token: token }));
  const start = await postStaffDoor("/sign-in/social", { provider: "google", callbackURL: "/staff", errorCallbackURL: "/refused" });
  const state = new URL(((await start.json()) as { url: string }).url).searchParams.get("state")!;
  const back = await getStaffDoor(`/callback/google?${new URLSearchParams({ state, code: "c" })}`, { cookie: cookiesSetBy(start, "br_staff") });
  return cookiesSetBy(back, "br_staff.session_token");
}

beforeEach(async () => {
  await resetDb(); await storePortalSignin(true); await seedProvider("staff-google", { clientId: CLIENT });
  admin = await seedStaff({ email: "admin@example.org", admin: true });
});
afterEach(() => { vi.unstubAllGlobals(); });

describe("turning a person's sign-in off ends their sessions, and turning it on brings none back", () => {
  const ways: [string, (s: Staff) => Promise<() => Promise<string>>][] = [
    ["a passkey", async (s) => { const key = await seedStaffPasskey(s.id); let counter = 0; return async () => (await staffPasskeySignin(key, { counter: ++counter })).session; }],
    ["a password and an app", async (s) => {
      const { secret, codes } = await seedStaffPassword(s.id); let first = true;
      return async () => { const { step } = await staffPasswordStep(s.email); const code = first ? appCode(secret) : codes[0]!; first = false; return (await staffCodeStep(code, { cookie: step })).session; };
    }],
    ["Google", async (s) => () => googleSignin(s.email)],
  ];
  it.each(ways)("after %s", async (_, set) => {
    const pat = await seedStaff({ email: "pat@example.org" });
    const signIn = await set(pat);
    const old = [await signIn()];
    expect(await whoIs(old[0]!)).toBe("pat@example.org");

    expect(await turn(pat, "disabled")).toEqual({ ok: true });
    expect(await sessions()).toEqual([]);
    expect(await whoIs(old[0]!)).toBeNull();
    expect(await turn(pat, "active")).toEqual({ ok: true });
    expect((await person(pat)).status).toBe("active");
    expect(await whoIs(old[0]!)).toBeNull();
    expect(await sessions()).toEqual([]);
    expect(await statusRows()).toEqual([[{ status: "active" }, { status: "disabled", sessionsEnded: 1 }], [{ status: "disabled" }, { status: "active", sessionsEnded: 0 }]]);
    // What they sign in with is still theirs.
    expect(await whoIs(await signIn())).toBe("pat@example.org");
  });

  it("a Microsoft account's are ended too, every one of them, and nobody else's", async () => {
    const mia = await seedStaff({ email: "mia@example.org" }), pat = await seedStaff({ email: "pat@example.org" });
    await db.insert(staffAuthUser).values({ id: "u-mia", name: "Mia", email: mia.email, emailVerified: false });
    await db.insert(staffAuthAccount).values({ id: "a-mia", accountId: "mia", providerId: "microsoft", userId: "u-mia" });
    await db.update(staffUser).set({ authUserId: "u-mia" }).where(eq(staffUser.id, mia.id));
    await db.insert(staffAuthSession).values(["one", "two"].map((id) => ({ id, token: `t-${id}`, userId: "u-mia", expiresAt: new Date(Date.now() + 60_000) })));
    const others = await staffPasskeySignin(await seedStaffPasskey(pat.id));
    const [kept] = (await sessions()).filter((s) => s.userId !== "u-mia");
    await turn(mia, "disabled");
    expect(await sessions()).toEqual([kept]);
    await turn(mia, "active");
    expect(await sessions()).toEqual([kept]);
    expect(await whoIs(others.session)).toBe("pat@example.org");
    const rows = await statusRows();
    expect(rows[0]).toEqual([{ status: "active" }, { status: "disabled", sessionsEnded: 2 }]);
    expect(JSON.stringify(rows)).not.toContain("t-one");
  });

  it.each([true, false])("a Google sign-in tried while they are off is not let in later (bound before: %s)", async (bound) => {
    const pat = await seedStaff({ email: "pat@example.org", status: "invited" });
    if (bound) expect(await whoIs(await googleSignin(pat.email))).toBe(pat.email);
    await turn(pat, "disabled");
    const tried = await googleSignin(pat.email);
    expect(await whoIs(tried)).toBeNull();
    expect(await sessions()).toHaveLength(1); // the library made one, though nobody is let in by it
    await turn(pat, "active");
    expect(await sessions()).toEqual([]);
    expect(await whoIs(tried)).toBeNull();
    expect((await person(pat)).status).toBe(bound ? "active" : "invited");
    expect(await whoIs(await googleSignin(pat.email))).toBe(pat.email);
  });

  it("ends a session of an account of their address that is nobody's, beside their own", async () => {
    const pat = await seedStaff({ email: "pat@example.org" });
    const { session } = await staffPasskeySignin(await seedStaffPasskey(pat.id));
    await db.insert(staffAuthUser).values([{ id: "nobodys", name: "Pat", email: "Pat@Example.org", emailVerified: true }, { id: "stranger", name: "S", email: "s@example.org", emailVerified: true }]);
    await db.insert(staffAuthSession).values(["nobodys", "stranger"].map((id) => ({ id, token: `t-${id}`, userId: id, expiresAt: new Date(Date.now() + 60_000) })));
    await turn(pat, "disabled");
    expect((await sessions()).map((s) => s.id)).toEqual(["stranger"]);
    expect(await whoIs(session)).toBeNull();
    expect((await statusRows())[0]![1]).toEqual({ status: "disabled", sessionsEnded: 2 });
  });

  it("somebody just turned off can't turn themselves back on, or anyone else off, with a request under way", async () => {
    const pat = await seedStaff({ email: "pat@example.org", admin: true });
    await turn(pat, "disabled");
    const refused = { ok: false, error: "Only an admin can turn sign-in on or off." };
    expect(await turn(pat, "active", pat)).toEqual(refused);
    expect(await turn(admin, "disabled", pat)).toEqual(refused);
    expect([(await person(pat)).status, (await person(admin)).status]).toEqual(["disabled", "active"]);
  });

  it("asked to turn on somebody who isn't off, it changes nothing", async () => {
    const pat = await seedStaff({ email: "pat@example.org" }), quinn = await seedStaff({ email: "quinn@example.org", status: "invited" });
    const { session } = await staffPasskeySignin(await seedStaffPasskey(pat.id));
    for (const s of [pat, quinn]) expect(await turn(s, "active")).toEqual({ ok: true });
    expect(await whoIs(session)).toBe("pat@example.org");
    expect((await person(quinn)).status).toBe("invited");
    expect(await statusRows()).toEqual([]);
  });
});

describe("turning on somebody with no sign-in", () => {
  it("makes them invited again, as Settings, Staff shows anyone new, and Google or a set-up link still works for them", async () => {
    const pat = await seedStaff({ email: "pat@example.org", status: "invited" }), quinn = await seedStaff({ email: "quinn@example.org", status: "invited" });
    const newcomer = await seedStaff({ email: "new@example.org", status: "invited" });
    const token = await seedStaffLink(quinn.id);
    for (const s of [pat, quinn]) { await turn(s, "disabled"); await turn(s, "active"); expect(await person(s)).toMatchObject({ status: "invited", authUserId: null }); }
    const signins = await staffSignins();
    expect(signins.get(pat.id)).toEqual(signins.get(newcomer.id));
    const key = makePasskeyKey(), options = await staffRegisterOptions(hashStaffLink(token));
    fromBrowser(options.cookie);
    expect(await addStaffPasskeyAction(token, registrationFor(key, options.body!.challenge, { origin: STAFF_ORIGIN, rpId: STAFF_RP_ID }))).toMatchObject({ ok: true });
    expect(await whoIs((await staffPasskeySignin(key, { counter: 1 })).session)).toBe(quinn.email);
    expect(await whoIs(await googleSignin(pat.email))).toBe(pat.email);
    expect(await person(pat)).toMatchObject({ status: "active", authUserId: expect.any(String) });
    expect(await db.select().from(staffSigninToken)).toHaveLength(1);
  });

  it("doesn't count an Admin whose sign-in went with portal sign-in, so the last who can get in stays", async () => {
    const pat = await seedStaff({ email: "pat@example.org", admin: true });
    await seedStaffPasskey(pat.id);
    expect(await whoIs(await googleSignin(admin.email))).toBe(admin.email);
    expect(await turn(pat, "disabled")).toEqual({ ok: true });
    expect(await turnOffPortalSignin({ actor: by(admin), ip: null })).toMatchObject({ ok: true });
    expect(await person(pat)).toMatchObject({ status: "disabled", authUserId: null });
    expect(await turn(pat, "active")).toEqual({ ok: true });
    expect((await person(pat)).status).toBe("invited");
    expect(await adminCount()).toBe(1);
    expect(await turn(admin, "disabled")).toEqual(LAST_ADMIN);
    expect(await setStaffRoles(admin.id, [], { actor: by(admin), actorStaffUserId: admin.id, ip: null })).toEqual(LAST_ADMIN);
    expect((await person(admin)).status).toBe("active");
  });
});
