import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("@/lib/parents/breach-check", () => ({ checkBreach: async () => ({ outcome: "clear" }) }));
import { cookieFromActions, cookiesSetByActions, fromBrowser } from "../helpers/page-request";
import { eq, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { auditLog, rateLimitEvent, roleAssignment, setting, staffAuthPasskey, staffAuthSession, staffAuthUser, staffSigninToken, staffUser } from "@/lib/db/schema";
import { addFirstAdminPasskeyAction, chooseFirstAdminPasswordAction, finishFirstAdminPasswordAction, startFirstAdminAction } from "@/app/setup/first-admin-actions";
import { addBackInPasskeyAction, chooseBackInPasswordAction } from "@/app/setup/back-in/actions";
import { chooseStaffPasswordAction } from "@/app/staff/sign-in/actions";
import { goToStepAction, saveFirstAdminAction } from "@/app/setup/actions";
import SetupPage from "@/app/setup/page";
import { claimBootstrapAdmin, lockFirstAdmin } from "@/lib/auth/bootstrap";
import { RATE_LIMITS } from "@/lib/parents/rate-limit";
import { PUSH_KEYS_KEY } from "@/lib/push/keys";
import { saveClubSettings } from "@/lib/settings/club";
import { issueSetupCode, readStoredCode } from "@/lib/setup/code";
import { SETUP_COOKIE, SETUP_SESSION_MS, signSetupSession } from "@/lib/setup/session";
import { getSetupState, goToSetupStep, saveFirstAdmin, updateSetupState } from "@/lib/setup/state";
import { SETUP_SESSION_ENDED } from "@/lib/setup/guard";
import { STAFF_SIGNIN_COPY as COPY } from "@/lib/staff/signin/copy";
import { firstAdminWay } from "@/lib/staff/signin/first-admin";
import { hashStaffLink } from "@/lib/staff/signin/links";
import { contextOfSession } from "@/lib/staff/signin/proof";
import { PORTAL_SIGNIN_SETTING } from "@/lib/staff/signin/state";
import { startNewClubWithPortalSignin } from "@/lib/staff/signin/switch";
import { appCode } from "../helpers/authenticator";
import { resetDb, seedProvider, seedStaff, seedWorkingMail } from "../helpers/db";
import { makePasskeyKey, registrationFor } from "../helpers/passkey-keys";
import { STAFF_IP, STAFF_ORIGIN, STAFF_PASSWORD, STAFF_RP_ID, seedStaffLink, seedStaffPassword, staffCodeStep, staffPasskeySignin, staffPasswordStep, staffRegisterOptions, storePortalSignin } from "../helpers/staff-door";

/** A new club's setup with no Microsoft or Google app, and its first Admin's sign-in set up on the last step (slice 5, issue #452; section 6 of the staff sign-in spec). */
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => { throw Object.assign(new Error("NEXT_REDIRECT"), { url }); }, notFound: () => { throw new Error("NEXT_NOT_FOUND"); }, usePathname: () => "/setup", useSearchParams: () => new URLSearchParams(), useRouter: () => ({ push: () => undefined, replace: () => undefined, refresh: () => undefined }),
}));
const GONE = { ok: false, errors: [COPY.firstGone] };
const audits = async (...actions: string[]) => (await db.select().from(auditLog).orderBy(auditLog.id)).filter((r) => actions.includes(r.action));
const refusals = async () => (await audits("staff.signin.first_admin_refused")).map((r) => (r.after as { reason: string }).reason);
const stored = async () => (await db.select().from(setting).where(eq(setting.key, PORTAL_SIGNIN_SETTING)))[0]?.value;
const counts = async () => [(await db.select().from(staffUser)).length, (await db.select().from(roleAssignment)).length, (await db.select().from(staffAuthUser)).length];
const redirectOf = async (p: Promise<unknown>) => ((await p.catch((e: { url?: string }) => e)) as { url?: string } | undefined)?.url;
/** A new setup code, entered by a browser: its cookie. */
async function unlocked(at = Date.now()): Promise<string> {
  await issueSetupCode();
  return `${SETUP_COOKIE}=${signSetupSession((await readStoredCode())!.hash, at)}`;
}
const start = async (cookie: string, email: unknown = "ann@example.org", name: unknown = "Ann Admin") => { fromBrowser(cookie, STAFF_IP); return startFirstAdminAction(name, email); };
const contextFor = async (cookie: string, email?: string) => { const r = await start(cookie, email); if (!r.ok) throw new Error(r.errors[0]); return r.context; };
async function addPasskey(cookie: string, context: string, o: { from?: string; act?: typeof addFirstAdminPasskeyAction } = {}) {
  const options = await staffRegisterOptions(o.from ?? context, { cookie });
  const key = makePasskeyKey();
  const answer = registrationFor(key, options.body?.challenge ?? "bm8", { origin: STAFF_ORIGIN, rpId: STAFF_RP_ID });
  fromBrowser([cookie, options.cookie].filter(Boolean).join("; "), STAFF_IP);
  return { key, options, said: await (o.act ?? addFirstAdminPasskeyAction)(context, answer) };
}
async function choose(cookie: string, context: string) {
  fromBrowser(cookie, STAFF_IP);
  const said = await chooseFirstAdminPasswordAction(context, STAFF_PASSWORD, STAFF_PASSWORD);
  return { said, secret: said.ok ? said.app.key.replace(/ /g, "") : "", cookie: `${cookie}; ${cookieFromActions("br_staff")}` };
}
const finish = async (cookie: string, context: string, code: string) => { fromBrowser(cookie, STAFF_IP); return finishFirstAdminPasswordAction(context, code); };
async function page(params: Record<string, string>): Promise<string> {
  const { prerender } = await import("react-dom/static");
  return (await new Response((await prerender(await SetupPage({ searchParams: Promise.resolve(params) }))).prelude).text()).replaceAll("<!-- -->", "").replaceAll("&#x27;", "'");
}
const CLUB = { name: "Lakeside Band", shortName: "LB", color: "#225588", treasurerEmail: "", timeZone: "UTC" };
/** Setup as far as its last step, with nothing saved for Microsoft or Google. */
beforeEach(async () => {
  await resetDb();
  await saveClubSettings(CLUB, { door: "system", id: null, label: "setup" }, null);
  await seedWorkingMail();
  await updateSetupState({ status: "open", step: "admin", books: "none" });
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("portal sign-in in a new club", () => {
  it("is written on once, audited, by going on from step 2, with neither Microsoft nor Google", async () => {
    fromBrowser(await unlocked());
    const html = await page({ step: "staff" });
    expect(html).toMatch(/<button class="btn">Next: outgoing mail/);
    expect(html).toContain("Set up Microsoft");
    expect(await stored()).toBeUndefined(); // opening a page writes nothing
    expect(await redirectOf(goToStepAction("staff"))).toBe("/setup?step=staff");
    expect(await stored()).toBeUndefined();
    for (const step of ["mail", "books", "admin"] as const) expect(await redirectOf(goToStepAction(step))).toBe(`/setup?step=${step}`);
    expect(await stored()).toEqual({ on: true });
    expect(await audits("staff.portal_signin.on")).toMatchObject([{ door: "system", actorLabel: "setup", before: { on: false }, after: { on: true, newClub: true } }]);
  });

  it("is written by the first Admin's save when step 2 was skipped, by either button, and once by two at once", async () => {
    const cookie = await unlocked();
    await contextFor(cookie);
    expect(await stored()).toEqual({ on: true });
    await db.delete(setting).where(eq(setting.key, PORTAL_SIGNIN_SETTING));
    const f = new FormData(); f.set("name", "Ann Admin"); f.set("email", "ann@example.org");
    fromBrowser(cookie);
    expect(await saveFirstAdminAction(null, f)).toHaveProperty("saved");
    expect(await stored()).toEqual({ on: true });
    await db.delete(setting).where(eq(setting.key, PORTAL_SIGNIN_SETTING));
    await db.delete(auditLog);
    await Promise.all([startNewClubWithPortalSignin(null), startNewClubWithPortalSignin(null)]);
    expect(await audits("staff.portal_signin.on")).toHaveLength(1);
  });

  it("isn't written once anyone holds the Admin role, whatever their status, nor over a stored off, nor when setup is finished", async () => {
    fromBrowser(await unlocked());
    for (const status of ["active", "invited", "disabled"] as const) {
      const s = await seedStaff({ email: `${status}@example.org`, admin: true, status });
      expect(await redirectOf(goToStepAction("mail"))).toBe("/setup?step=staff&error=staff_first");
      expect(await stored()).toBeUndefined();
      expect(await page({ step: "staff" })).toContain("Set up at least one.");
      await db.delete(staffUser).where(eq(staffUser.id, s.id));
    }
    await storePortalSignin(false);
    expect(await redirectOf(goToStepAction("mail"))).toBe("/setup?step=staff&error=staff_first");
    expect(await start(await unlocked())).toEqual(GONE);
    expect(await stored()).toEqual({ on: false });
    await db.delete(setting).where(eq(setting.key, PORTAL_SIGNIN_SETTING));
    await updateSetupState({ status: "finished" });
    await startNewClubWithPortalSignin(null);
    expect(await stored()).toBeUndefined();
    expect(await audits("staff.portal_signin.on")).toEqual([]);
  });

  it("lets a reopened setup with it on go on with neither, shows Get an Admin back in, and draws no first Admin's set-up", async () => {
    await seedStaff({ email: "ada@example.org", admin: true });
    await storePortalSignin(true);
    fromBrowser(await unlocked());
    expect(await redirectOf(goToStepAction("mail"))).toBe("/setup?step=mail");
    const html = await page({ step: "admin" });
    expect(html).toContain(COPY.backInOffer);
    expect(html).toContain("Save name and email");
    expect(await page({ step: "admin", error: "other_email" })).toContain("a different account from the Admin email entered above");
    const f = new FormData(); f.set("name", " "); f.set("email", "ann@example.org");
    expect(await saveFirstAdminAction(null, f)).toEqual({ error: "Enter the Admin's name." });
    expect(html).not.toContain(COPY.firstNext);
  });

  it("opens each provider's steps on a page of its own, says which is set up, and offers it at the last step", async () => {
    await seedProvider("staff-google", { clientId: "x.apps.googleusercontent.com" });
    fromBrowser(await unlocked());
    const step2 = await page({ step: "staff" });
    expect(step2).toContain("Google is set up.");
    expect(step2).toContain("Change Google");
    const google = await page({ step: "staff", provider: "google" });
    expect(google).toContain("Client secret");
    expect(google).not.toContain("Staff sign-in with Microsoft");
    expect(await page({ step: "staff", provider: "apple" })).toContain("Next: outgoing mail");
    const last = await page({ step: "admin" });
    expect(last).toMatch(/type="submit"[^>]*>Set up my sign-in|Set up my sign-in/);
    expect(last).toContain("Sign in with Google");
    expect(last).not.toContain("Sign in with Microsoft");
    expect(last).not.toContain(COPY.backInOffer);
  });
});

describe("the first Admin's sign-in, on setup's last step", () => {
  it("makes the Admin with a passkey, finishes setup, makes the push keys, and signs nobody in", async () => {
    const cookie = await unlocked();
    const context = await contextFor(cookie, " Ann@Example.org");
    expect(context).not.toMatch(/ann/i);
    expect(await counts()).toEqual([0, 0, 0]);
    const { key, said, options } = await addPasskey(cookie, context);
    expect(options.body!.user.name).toBe("Ann Admin (staff)");
    expect(said).toEqual({ ok: true, message: COPY.done });
    const [ann] = await db.select().from(staffUser);
    expect(ann).toMatchObject({ email: "ann@example.org", name: "Ann Admin", status: "active" });
    expect((await db.select().from(staffAuthUser)).map((u) => [u.id, u.emailVerified])).toEqual([[ann!.authUserId, false]]);
    expect((await db.select().from(staffAuthPasskey)).map((k) => k.credentialID)).toEqual([key.id]);
    expect(await counts()).toEqual([1, 1, 1]);
    expect([(await getSetupState()).status, await readStoredCode()]).toEqual(["finished", null]);
    expect(await db.select().from(staffAuthSession)).toEqual([]);
    expect(await db.select().from(setting).where(eq(setting.key, PUSH_KEYS_KEY))).toHaveLength(1);
    expect((await audits("admin.bootstrap", "staff.signin.first_admin", "setup.finish", "push.keys.made")).map((r) => r.action)).toEqual(["admin.bootstrap", "staff.signin.first_admin", "setup.finish", "push.keys.made"]);
    // Setting a cookie would draw the page again, which is Not found by now, and lose the backup codes of the other way.
    expect(cookiesSetByActions()).toEqual([]);
    expect((await staffPasskeySignin(key)).body).toEqual({ ok: true });
    expect((await addPasskey(cookie, context)).said).toEqual(GONE);
  });

  it("makes the Admin with a password and an app, only at the app's code, and keeps every secret out of the rows", async () => {
    const cookie = await unlocked(), context = await contextFor(cookie);
    const first = await choose(cookie, context);
    expect(first.said).toMatchObject({ ok: true });
    expect(cookiesSetByActions().map((c) => [c.name, c.options])).toEqual([[expect.stringMatching(/br_staff\.first_admin$/), expect.objectContaining({ httpOnly: true, sameSite: "strict", path: "/setup" })]]);
    expect((await finish(first.cookie, context, "000000")).ok).toBe(false);
    expect(await counts()).toEqual([0, 0, 0]);
    expect((await getSetupState()).status).toBe("open");
    const done = await finish(first.cookie, context, appCode(first.secret));
    expect(done).toEqual({ ok: true, message: COPY.donePassword, codes: expect.any(Array) });
    expect(cookiesSetByActions()).toHaveLength(1);
    expect((await getSetupState()).status).toBe("finished");
    const { step } = await staffPasswordStep("ann@example.org");
    expect((await staffCodeStep(done.ok ? done.codes[0]! : "", { cookie: step })).body).toEqual({ ok: true });
    const rows = JSON.stringify([await db.select().from(auditLog), await db.select().from(rateLimitEvent)], (_, v: unknown) => (typeof v === "bigint" ? String(v) : v));
    for (const secret of [STAFF_PASSWORD, first.secret, context, ...(done.ok ? done.codes : [])]) expect(rows).not.toContain(secret);
    expect(JSON.stringify((await audits("staff.signin.first_admin_refused")).map((r) => [r.after, r.targetId, r.actorLabel]))).not.toMatch(/@/);
  });

  it("leaves nothing behind when the end is refused: no staff record, no role, setup still open", async () => {
    const cookie = await unlocked(), context = await contextFor(cookie);
    const options = await staffRegisterOptions(context, { cookie });
    const key = makePasskeyKey();
    await db.insert(staffAuthUser).values({ id: "other", name: "Other", email: "other@example.org", emailVerified: false });
    await db.insert(staffAuthPasskey).values({ id: "k", userId: "other", credentialID: key.id, publicKey: key.publicKey, counter: 0, deviceType: "multiDevice", backedUp: true, origin: STAFF_ORIGIN });
    fromBrowser(`${cookie}; ${options.cookie}`, STAFF_IP);
    expect(await addFirstAdminPasskeyAction(context, registrationFor(key, options.body!.challenge, { origin: STAFF_ORIGIN, rpId: STAFF_RP_ID }))).toEqual({ ok: false, errors: [COPY.addFailed] });
    expect(await counts()).toEqual([0, 0, 1]);
    expect((await getSetupState()).status).toBe("open");
    expect(await audits("admin.bootstrap", "setup.finish")).toEqual([]);
    expect(await refusals()).toEqual(["already_added"]);
  });

  it("keeps the step's rules for the name and email, and saves neither when one is wrong", async () => {
    const cookie = await unlocked();
    expect(await start(cookie, "ann@example.org", " ")).toEqual({ ok: false, errors: ["Enter your name."] });
    const f = new FormData(); f.set("name", " "); f.set("email", "ann@example.org");
    fromBrowser(cookie);
    expect(await saveFirstAdminAction(null, f)).toEqual({ error: "Enter your name." });
    expect(await page({ step: "admin", error: "other_email" })).toContain("a different account from the email entered above");
    for (const bad of ["not an email", null, 7, "x".repeat(5000)]) expect(await start(cookie, bad)).toEqual({ ok: false, errors: ["Enter a valid email address."] });
    expect((await getSetupState()).adminEmail).toBeNull();
    expect(await stored()).toBeUndefined();
  });

  it("refuses until the club has a name, mail works and the books are chosen, and once anyone holds the Admin role, at the start and at the end", async () => {
    const cookie = await unlocked(), context = await contextFor(cookie);
    const first = await choose(cookie, context);
    const refusedNow = async (reason: string) => {
      const before = await counts();
      expect((await start(cookie)).ok, reason).toBe(false);
      expect((await staffRegisterOptions(context, { cookie })).res.status, reason).toBe(404);
      expect(await finish(first.cookie, context, appCode(first.secret)), reason).toEqual(GONE);
      expect(await counts()).toEqual(before);
      expect((await refusals()).slice(-2)).toEqual([reason, reason]);
    };
    await db.delete(setting).where(eq(setting.key, "club")); await refusedNow("club_first");
    await saveClubSettings(CLUB, { door: "system", id: null, label: "setup" }, null);
    const [status] = await db.select().from(setting).where(eq(setting.key, "mail.status"));
    await db.delete(setting).where(eq(setting.key, "mail.status")); await refusedNow("mail_first");
    await db.insert(setting).values(status!);
    await db.delete(setting).where(eq(setting.key, "plugins.on"));
    await updateSetupState({ books: null }); await refusedNow("books_first");
    await updateSetupState({ books: "none" });
    const off = await seedStaff({ email: "off@example.org", admin: true, status: "disabled" }); await refusedNow("admin_exists");
    await db.delete(staffUser).where(eq(staffUser.id, off.id));
    expect((await finish(first.cookie, context, appCode(first.secret))).ok).toBe(true);
  });

  it("ends what was made before the email was corrected, and for an earlier code", async () => {
    const cookie = await unlocked(), old = await contextFor(cookie), first = await choose(cookie, old);
    const context = await contextFor(cookie, "anne@example.org");
    expect((await staffRegisterOptions(old, { cookie })).res.status).toBe(404);
    expect((await addPasskey(cookie, old)).said).toEqual(GONE);
    expect(await finish(first.cookie, old, appCode(first.secret))).toEqual(GONE);
    expect(await finish(first.cookie, context, appCode(first.secret))).toEqual({ ok: false, errors: [COPY.appGone] });
    const next = await unlocked(Date.now() - 1000);
    expect((await staffRegisterOptions(context, { cookie: next })).res.status).toBe(404);
    expect((await addPasskey(next, context)).said).toEqual(GONE);
    expect(await counts()).toEqual([0, 0, 0]);
  });

  it("is only for a browser that entered the code, and its challenge and context work nowhere else, nor another's here", async () => {
    const cookie = await unlocked(), context = await contextFor(cookie);
    const late = `${SETUP_COOKIE}=${signSetupSession((await readStoredCode())!.hash, Date.now() - SETUP_SESSION_MS - 1)}`;
    for (const bad of ["", `${SETUP_COOKIE}=1.2`, late]) {
      expect(await start(bad)).toEqual({ ok: false, errors: [SETUP_SESSION_ENDED] });
      expect((await staffRegisterOptions(context, { cookie: bad })).res.status).toBe(404);
      expect((await choose(bad, context)).said).toEqual(GONE);
    }
    const pat = await seedStaff({ email: "pat@example.org", status: "invited" });
    const link = hashStaffLink(await seedStaffLink(pat.id));
    expect((await addPasskey(cookie, context, { from: link })).said).toEqual({ ok: false, errors: [COPY.addFailed] });
    for (const not of [link, contextOfSession("s"), `back-in.${pat.id}.1.x`, "", null, 7]) { fromBrowser(cookie); expect(await chooseFirstAdminPasswordAction(not, STAFF_PASSWORD, STAFF_PASSWORD)).toEqual(GONE); }
    expect((await addPasskey(cookie, context, { act: addBackInPasskeyAction })).said).toEqual({ ok: false, errors: [COPY.backInGone] });
    fromBrowser(cookie);
    expect(await chooseBackInPasswordAction(context, STAFF_PASSWORD, STAFF_PASSWORD)).toEqual({ ok: false, errors: [COPY.backInGone] });
    fromBrowser("");
    expect(await chooseStaffPasswordAction(context, STAFF_PASSWORD, STAFF_PASSWORD)).toEqual({ ok: false, errors: [COPY.linkNoGood] });
    expect((await getSetupState()).status).toBe("open");
  });

  it("asks everything again at the end, under its locks: what changed since the press was let through ends it, and nothing is written", async () => {
    const changes: [string, () => Promise<unknown>][] = [
      ["admin_exists", () => seedStaff({ email: "eve@example.org", admin: true, status: "invited" })],
      ["club_first", () => db.delete(setting).where(eq(setting.key, "club"))],
      ["mail_first", () => db.delete(setting).where(eq(setting.key, "mail.status"))],
      ["books_first", async () => { await db.delete(setting).where(eq(setting.key, "plugins.on")); await updateSetupState({ books: null }); }],
      ["portal_signin_off", () => storePortalSignin(false)],
      ["other_context", () => saveFirstAdmin("Ann Admin", "anne@example.org", null)],
      ["setup_ended", () => issueSetupCode()],
      ["setup_ended", () => updateSetupState({ status: "finished" })],
    ];
    for (const [reason, change] of changes) {
      await resetDb();
      await saveClubSettings(CLUB, { door: "system", id: null, label: "setup" }, null);
      await seedWorkingMail();
      await updateSetupState({ status: "open", step: "admin", books: "none" });
      const at = Date.now(), context = await contextFor(await unlocked(at)), o = { ip: STAFF_IP, now: new Date() };
      const by = firstAdminWay({ codeHash: (await readStoredCode())!.hash, unlockedAt: at });
      const link = await by.take(context, o);
      if (!link.ok) throw new Error(link.errors[0]);
      await change();
      const before = await counts(), write = vi.fn();
      expect(await by.complete(link, o, write), reason).toEqual(GONE);
      expect(write, reason).not.toHaveBeenCalled();
      expect(await counts(), reason).toEqual(before);
      expect((await refusals()).at(-1)).toBe(reason);
    }
  });

  it("uses a staff record already there with that email, whatever its status, and its old sign-in and links go", async () => {
    for (const status of ["active", "invited", "disabled"] as const) {
      const ann = await seedStaff({ email: "ann@example.org", name: "Ann Old", status });
      const old = await seedStaffPassword(ann.id);
      await db.update(staffUser).set({ status }).where(eq(staffUser.id, ann.id));
      await seedStaffLink(ann.id);
      const cookie = await unlocked();
      expect((await addPasskey(cookie, await contextFor(cookie))).said).toMatchObject({ ok: true });
      const [now] = await db.select().from(staffUser);
      expect(now).toMatchObject({ id: ann.id, status: "active" });
      expect((await db.select().from(staffAuthUser)).map((u) => u.id)).toEqual([now!.authUserId]);
      expect(now!.authUserId).not.toBe(old.authUserId);
      expect(await db.select().from(staffSigninToken)).toEqual([]);
      expect(await audits("staff.signin.first_admin")).toMatchObject([{ before: { status, hadSignIn: true }, after: { linksRemoved: 1 } }]);
      await db.delete(staffUser); await db.delete(staffAuthUser); await db.delete(auditLog); await db.delete(rateLimitEvent);
      await updateSetupState({ status: "open" });
    }
  });

  it("makes one Admin of two browsers that each entered the same code", async () => {
    const x = await unlocked(), y = `${SETUP_COOKIE}=${signSetupSession((await readStoredCode())!.hash, Date.now() - 5000)}`;
    const [cx, cy] = [await contextFor(x), await contextFor(y)];
    expect(cx).not.toBe(cy);
    const [a, b] = [await choose(x, cx), await choose(y, cy)];
    expect((await finish(a.cookie, cy, appCode(a.secret))).ok).toBe(false);
    const said = [await finish(a.cookie, cx, appCode(a.secret)), await finish(b.cookie, cy, appCode(b.secret))];
    expect(said.map((r) => r.ok)).toEqual([true, false]);
    expect(await counts()).toEqual([1, 1, 1]);
  });

  it("queues with a Microsoft or Google first sign-in for one lock, and whoever is first makes the only Admin", async () => {
    const waiting = async (n: number) => vi.waitFor(async () => {
      const [r] = await db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND NOT granted AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`);
      expect(r!.n).toBe(n);
    }, { timeout: 10_000, interval: 50 });
    for (const first of ["portal", "outside"] as const) {
      const cookie = await unlocked(), context = await contextFor(cookie), z = await choose(cookie, context);
      let release = () => {}, held = () => {};
      const isHeld = new Promise<void>((r) => { held = r; }), go = new Promise<void>((r) => { release = r; });
      const holder = db.transaction(async (tx) => { await lockFirstAdmin(tx); held(); await go; });
      await isHeld;
      const portal = () => finish(z.cookie, context, appCode(z.secret)), outside = () => claimBootstrapAdmin("ann@example.org");
      let p: ReturnType<typeof portal>, c: ReturnType<typeof outside>;
      try {
        if (first === "portal") { p = portal(); await waiting(1); c = outside(); } else { c = outside(); await waiting(1); p = portal(); }
        await waiting(2);
      } finally { release(); await holder; }
      expect([(await p).ok, (await c) !== null], first).toEqual(first === "portal" ? [true, false] : [false, true]);
      expect((await counts()).slice(0, 2)).toEqual([1, 1]);
      expect(await audits("admin.bootstrap")).toHaveLength(1);
      if (first === "outside") expect((await refusals()).at(-1)).toBe("admin_exists");
      await db.delete(staffUser); await db.delete(staffAuthUser); await db.delete(rateLimitEvent); await db.delete(auditLog);
      await updateSetupState({ status: "open" });
    }
  });

  it("makes one Admin of two presses at once", async () => {
    const cookie = await unlocked(), context = await contextFor(cookie);
    const [x, y] = [await choose(cookie, context), await choose(cookie, context)];
    const said = await Promise.all([finish(x.cookie, context, appCode(x.secret)), finish(y.cookie, context, appCode(y.secret))]);
    expect(said.filter((r) => r.ok)).toHaveLength(1);
    expect(await counts()).toEqual([1, 1, 1]);
    expect(await audits("setup.finish")).toHaveLength(1);
  });

  it("is never opened again by a save or a step pressed as it finishes", async () => {
    await updateSetupState({ status: "finished" });
    expect(await saveFirstAdmin("Eve", "eve@example.org", null)).toEqual({ ok: false, error: "Setup is already finished." });
    await goToSetupStep("mail");
    expect(await getSetupState()).toMatchObject({ status: "finished", step: "admin", adminEmail: null });
  });

  it("is limited in one count with Get an Admin back in", async () => {
    const cookie = await unlocked();
    for (let i = 0; i < RATE_LIMITS.staff_back_in.max; i++) await start(cookie, "nope");
    expect(await start(cookie)).toEqual({ ok: false, errors: [COPY.tooManyTries] });
    expect(await start(cookie)).toEqual({ ok: false, errors: [COPY.tooManyTries] });
    expect((await refusals()).filter((r) => r === "rate_limited")).toHaveLength(1);
  });
});
