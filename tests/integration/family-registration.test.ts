import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import { asParent, asStaff, fromIp, pageOutcome, renderPage, type PageOutcome } from "../helpers/signed-in";

// A new family registers itself, and staff add it or decline (issue #284,
// docs/superpowers/specs/2026-12-21-family-registration-design.md, section 9). Mail is sent nowhere: into this outbox.
// Every request to QuickBooks goes to the stub, never Intuit.
const mail = vi.hoisted(() => ({ outbox: [] as { to: string; subject: string; text: string }[], down: false, onSend: null as null | (() => Promise<void>) }));
vi.mock("@/lib/mail/senders", () => ({ SMTP_PASSWORD_AAD: "mail:smtp-password",
  buildSender: async () => async (m: { to: string; subject: string; text: string }) => { if (mail.down) throw new Error("down"); await mail.onSend?.(); mail.outbox.push(m); } }));
const stubBase = vi.hoisted(() => ({ url: "" }));
vi.mock("@/plugins/quickbooks/connection/endpoints", async (original) => {
  const m = await original<typeof import("@/plugins/quickbooks/connection/endpoints")>();
  return { ...m, qboEndpoints: () => ({ authorize: `${stubBase.url}/authorize`, token: `${stubBase.url}/token`, revoke: `${stubBase.url}/revoke`,
    api: { sandbox: stubBase.url, production: stubBase.url } }) };
});
// A guardian's add can be made to fail as the real one does, `after` this many that went through.
const guardians = vi.hoisted(() => ({ after: null as null | number }));
vi.mock("@/lib/parents/guardians", async (original) => {
  const m = await original<typeof import("@/lib/parents/guardians")>();
  return { ...m, addGuardian: async (...a: Parameters<typeof m.addGuardian>) => {
    if (guardians.after === 0) return { ok: false, reason: "busy" };
    if (guardians.after !== null) guardians.after--;
    return m.addGuardian(...a);
  } };
});

import { and, asc, count, eq, getTableName, ne, type Table } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { accountingLink, auditLog, family, guardian, parent, qboConnection, rateLimitEvent, registration, registrationAsk, registrationStudent, setting, student, writeQueue } from "@/lib/db/schema";
import { AccessDenied } from "@/lib/guards";
import { askToRegister } from "@/lib/registration/ask";
import { REGISTER_COPY as COPY } from "@/lib/registration/copy";
import { REGISTRATION_LINK_SETTING } from "@/lib/registration/link";
import { registrationShown, turnRegistrationOn } from "@/lib/registration/link-settings";
import { sendOwedWelcomes } from "@/lib/parents/welcome";
import { REGISTRATIONS_WAITING_MAX } from "@/lib/registration/rules";
import { clubToday } from "@/lib/settings/club";
import { daysAfter } from "@/lib/volunteer/clock";
import { giveUp, runWriteQueue } from "@/plugins/quickbooks/writes/queue";
import { askToRegisterAction, sendRegistrationAction } from "@/app/sign-in/password-actions";
import RegisterPage from "@/app/sign-in/register/[token]/page";
import RegisterFamilyPage from "@/app/sign-in/register/continue/[token]/page";
import RequestsPage from "@/app/staff/(app)/roster/requests/page";
import RegistrationPage from "@/app/staff/(app)/roster/requests/new-family/[id]/page";
import { addRegistrationAction, closeRegistrationAction, declineRegistrationAction } from "@/app/staff/(app)/roster/requests/new-family/actions";
import NewFamiliesPage from "@/app/staff/(app)/settings/new-families/page";
import RegistrationCodePage from "@/app/staff/(app)/settings/new-families/code/page";
import { replaceLinkAction, turnOffRegistrationAction, turnOnRegistrationAction } from "@/app/staff/(app)/settings/new-families/actions";
import { accountingOff, resetDb, seedParent, seedStaff, seedWorkingMail } from "../helpers/db";
import { FAMILY_A, seedTwoFamilies, type SeededParent } from "../helpers/parent";
import { startQboStub, type QboStub } from "../helpers/qbo-stub";
import { seedParentSettings } from "../helpers/roster-cache";
import { connectRoster, staffWith } from "../helpers/roster-writes";
import { unknownToken } from "../helpers/signin-links";

vi.setConfig({ testTimeout: 60_000 });

const R = "Roster.Family.ReadWrite";
const NOBODY = { own: null, other: null };
const FORM = { name: "Noor Haddad", familyName: "Haddad Family", students: ["Sami Haddad", "Lina Haddad"], otherName: "Omar Haddad", otherEmail: "omar@haddad.example" };
const EMAIL = "noor@haddad.example";
const audits = async (action: string) => db.select().from(auditLog).where(eq(auditLog.action, action)).orderBy(asc(auditLog.id));
const text = (html: string) => html.replace(/<svg[\s\S]*?<\/svg>/g, "").replace(/<[^>]+>/g, " ").replaceAll("&#x27;", "'").replaceAll("&amp;", "&").replace(/\s+/g, " ").replace(/ ([.,?])/g, "$1");
const html = (o: PageOutcome) => { if (!("html" in o)) throw new Error(`the page did not render: ${JSON.stringify(o)}`); return o.html; };
/** How many rows each table a page could write to holds. */
const counted = async () => Object.fromEntries(await Promise.all([auditLog, rateLimitEvent, registration, registrationAsk, registrationStudent, family, student, guardian, parent, setting]
  .map(async (t: Table) => [getTableName(t), Number((await db.select({ n: count() }).from(t))[0]!.n)] as const)));

let admin: Awaited<ReturnType<typeof seedStaff>>;
/** Registration on, as an Admin's press leaves it: the club's token. */
async function registrationOn(): Promise<string> {
  await seedParentSettings({ signin: true, welcome: true });
  await seedWorkingMail();
  expect(await turnRegistrationOn(daysAfter(await clubToday(), 30), { actor: { door: "staff", id: admin.id, label: admin.email }, ip: null })).toEqual({ ok: true });
  return clubToken();
}
async function clubToken(): Promise<string> {
  const r = await registrationShown();
  if (!r.on || !r.address) throw new Error("registration is off");
  return r.address.split("/").at(-1)!;
}
/** The token in the link mailed to an address, once its mail has gone. */
async function mailedToken(club: string, email = EMAIL): Promise<string> {
  const r = await askToRegister(club, email, null);
  expect(r.answer).toBe("asked");
  await r.delivery;
  return mail.outbox.at(-1)!.text.match(/\/sign-in\/register\/continue\/([\w-]+)/)![1]!;
}
/** A registration sent by the family itself: its id. */
async function registered(club: string, form: Partial<typeof FORM> = {}, email = EMAIL): Promise<string> {
  await db.delete(rateLimitEvent);
  expect(await sendRegistrationAction(await mailedToken(club, email), { ...FORM, ...form })).toEqual({ ok: true });
  return (await db.select({ id: registration.id }).from(registration).where(and(eq(registration.email, email), eq(registration.state, "waiting"))))[0]!.id;
}
const row = async (id: string) => (await db.select().from(registration).where(eq(registration.id, id)))[0]!;
const familiesNamed = (name: string) => db.select().from(family).where(eq(family.name, name));
const studentsOf = async (name: string) => (await db.select({ name: student.name }).from(student).innerJoin(family, eq(family.id, student.familyId)).where(eq(family.name, name))).map((s) => s.name).sort();
const guardiansOf = async (name: string) => (await db.select({ email: parent.email }).from(guardian).innerJoin(parent, eq(parent.id, guardian.parentId)).innerJoin(family, eq(family.id, guardian.familyId))
  .where(and(eq(family.name, name), ne(guardian.status, "disabled")))).map((g) => g.email).sort();
const add = (id: string, o: { familyName?: string; same?: { own: string | null; other: string | null }; names?: Record<number, string> } = {}) =>
  addRegistrationAction(id, { familyName: o.familyName ?? FORM.familyName, same: o.same ?? NOBODY, names: o.names ?? {} });
const page = async (id: string) => text(await renderPage(RegistrationPage, { params: { id } }));

let a: SeededParent, b: SeededParent;
beforeEach(async () => { await resetDb(); mail.outbox.length = 0; mail.down = false; mail.onSend = null; guardians.after = null; });

describe("before sign-in, with no books", () => {
  let club: string;
  beforeEach(async () => {
    ({ a, b } = await seedTwoFamilies());
    await accountingOff();
    admin = await seedStaff({ email: "admin@club.org", admin: true });
    club = await registrationOn();
  });
  const markers = () => [...a.markers, ...b.markers, ...a.season!.staffOnly, ...b.season!.staffOnly].map((m) => m.toLowerCase());

  it("opening either page writes nothing, and shows nothing of any family", async () => {
    const live = await mailedToken(club);
    const before = await counted();
    const pages = [html(await pageOutcome(RegisterPage, { params: { token: club } })), html(await pageOutcome(RegisterPage, { params: { token: unknownToken() } })),
      html(await pageOutcome(RegisterFamilyPage, { params: { token: live } })), html(await pageOutcome(RegisterFamilyPage, { params: { token: unknownToken() } }))];
    expect(await counted()).toEqual(before);
    for (const p of pages) expect(markers().filter((m) => p.toLowerCase().includes(m))).toEqual([]);
    expect(text(pages[0]!)).toContain("The club checks each family before it's added.");
    expect(text(pages[2]!)).toContain(EMAIL); // the one address this very link was mailed to
    expect(pages[3]!).not.toContain("<form");
  });

  it("every refused club link gives the same page, and so does every refused emailed one", async () => {
    const open = async (token: string) => html(await pageOutcome(RegisterPage, { params: { token } })).replaceAll(token, "");
    const shape = unknownToken();
    const refused = await open(shape);
    expect(text(refused)).toContain("This link isn't working now Ask the club for a new one.");
    expect(await open("nonsense")).toBe(refused);
    asStaff(admin);
    expect(await replaceLinkAction()).toMatchObject({ ok: true });
    expect(await open(club)).toBe(refused); // replaced
    club = await clubToken();
    const stored = (await db.select().from(setting).where(eq(setting.key, REGISTRATION_LINK_SETTING)))[0]!.value as { until: string };
    const until = (day: string) => db.update(setting).set({ value: { ...stored, until: day } }).where(eq(setting.key, REGISTRATION_LINK_SETTING));
    await until(daysAfter(await clubToday(), -1));
    expect(await open(club)).toBe(refused); // past its day
    await until(await clubToday());
    expect(await open(club)).toContain("<form"); // its last day still counts
    await seedParentSettings({ welcome: false });
    expect(await open(club)).toBe(refused); // something an approved family needs is off
    await seedParentSettings({ welcome: true });
    expect(await turnOffRegistrationAction()).toMatchObject({ ok: true });
    expect(await open(club)).toBe(refused); // off
    expect(await askToRegisterAction(club, EMAIL)).toEqual({ ok: true, state: "off" });

    const family = async (token: string) => html(await pageOutcome(RegisterFamilyPage, { params: { token } })).replaceAll(token, "");
    const never = await family(unknownToken());
    expect(text(never)).toContain(COPY.spent);
    asStaff(admin);
    expect(await turnOnRegistrationAction(daysAfter(await clubToday(), 3))).toMatchObject({ ok: true });
    club = await clubToken();
    const old = await mailedToken(club, "old@haddad.example");
    await db.update(registrationAsk).set({ expiresAt: new Date(Date.now() - 1000) });
    expect(await family(old)).toBe(never);
    const used = await mailedToken(club);
    expect(await sendRegistrationAction(used, FORM)).toEqual({ ok: true });
    expect(await family(used)).toBe(never);
    for (const token of [old, used, unknownToken(), "nonsense", 7, null]) expect(await sendRegistrationAction(token, FORM), String(token)).toEqual({ ok: false, state: "spent" });
    expect(await db.select().from(registration)).toHaveLength(1);
  });

  it("answers the same for an unknown address, a parent's and a blocked person's; only the email differs", async () => {
    await seedParent({ name: "Blocked Person", email: "blocked@example.com", blocked: true });
    const noEntry = await seedParent({ name: "Nobody's Guardian", email: "former@example.com" });
    for (const email of [EMAIL, a.spec.parent.email.toUpperCase(), "blocked@example.com", "former@example.com", "not an address", "", 7, null, "x".repeat(400)]) {
      expect(await askToRegisterAction(club, email), String(email)).toEqual({ ok: true, state: "asked" });
    }
    await vi.waitFor(() => expect(mail.outbox).toHaveLength(3));
    expect(mail.outbox.map((m) => [m.to, m.subject]).sort()).toEqual([["former@example.com", "Continue your registration"], [EMAIL, "Continue your registration"],
      [a.spec.parent.email, "You already have a sign-in"]].sort());
    expect(noEntry.id).toBeTruthy();
    // Nothing kept names an address the club didn't get a link for, and no audit row holds any address.
    expect((await db.select({ email: registrationAsk.email }).from(registrationAsk)).map((r) => r.email).sort()).toEqual(["former@example.com", EMAIL]);
    const rows = await audits("registration.asked");
    expect(rows.map((r) => r.after)).toEqual([{ mailed: "continue" }, { mailed: "has_sign_in" }, { mailed: "none" }, { mailed: "continue" }]);
    for (const r of rows) { expect(r.actorId).toBeNull(); expect(JSON.stringify(r)).not.toContain("@"); }
    expect(JSON.stringify(await db.select().from(rateLimitEvent))).not.toContain("@");
    // A failed send says nothing either.
    mail.down = true;
    expect(await askToRegisterAction(club, "another@example.com")).toEqual({ ok: true, state: "asked" });
  });

  it("keeps what the family typed for staff, and makes nobody", async () => {
    const before = await counted();
    // A second link to the same address is used up with the first.
    const first = await mailedToken(club), second = await mailedToken(club);
    expect(await sendRegistrationAction(second, { ...FORM, name: "  Noor   Haddad ", students: ["Sami Haddad", "  ", "Lina Haddad"], otherEmail: " Omar@Haddad.example " })).toEqual({ ok: true });
    expect(await sendRegistrationAction(first, FORM)).toEqual({ ok: false, state: "spent" });
    const [r] = await db.select().from(registration);
    expect(r).toMatchObject({ email: EMAIL, familyName: "Haddad Family", otherName: "Omar Haddad", otherEmail: "omar@haddad.example", state: "waiting", familyId: null, answeredBy: null });
    expect((await db.select().from(registrationStudent).orderBy(asc(registrationStudent.position))).map((s) => [s.position, s.name, s.studentId])).toEqual([[1, "Sami Haddad", null], [2, "Lina Haddad", null]]);
    const after = await counted();
    for (const t of ["family", "student", "guardian", "parent"]) expect(after[t], t).toBe(before[t]);
    const [sent] = await audits("registration.sent");
    expect(sent).toMatchObject({ actorId: null, targetType: "registration", targetId: r!.id, after: { students: 2, otherGuardian: true } });
    expect(JSON.stringify(sent)).not.toContain("Haddad");
    expect(mail.outbox.filter((m) => m.to !== EMAIL)).toEqual([]); // the second guardian's address isn't confirmed: nothing is sent to it
  });

  it("says every mistake in the form in words, keeps the link, and refuses what its page couldn't send", async () => {
    const token = await mailedToken(club);
    expect(await sendRegistrationAction(token, { name: " ", familyName: "", students: ["", " "], otherName: "", otherEmail: "omar" }))
      .toEqual({ ok: false, errors: [COPY.needName, COPY.needFamilyName, COPY.needStudent, COPY.needOtherName, COPY.needOtherEmail] });
    expect(await sendRegistrationAction(token, { ...FORM, otherEmail: EMAIL.toUpperCase() })).toEqual({ ok: false, errors: [COPY.sameEmail] });
    expect(await sendRegistrationAction(token, { ...FORM, students: ["n".repeat(101)] })).toEqual({ ok: false, errors: [COPY.studentName] });
    for (const bad of [null, "x", [], {}, { ...FORM, students: "Sami" }, { ...FORM, students: Array(9).fill("Sami") }, { ...FORM, name: 7 }, { ...FORM, familyName: "n".repeat(401) }]) {
      expect(await sendRegistrationAction(token, bad)).toEqual({ ok: false, errors: [COPY.notFromPage] });
    }
    expect(await db.select().from(registration)).toEqual([]);
    expect(await sendRegistrationAction(token, { ...FORM, otherName: "", otherEmail: "" })).toEqual({ ok: true });
  });

  it("mails three links to an address in 15 minutes, 60 to an IP address and 300 a day for the club, a burst included", async () => {
    const burst = await Promise.all(Array.from({ length: 8 }, () => askToRegisterAction(club, EMAIL)));
    expect(burst).toEqual(Array(8).fill({ ok: true, state: "asked" }));
    expect(await db.select().from(registrationAsk)).toHaveLength(3);
    expect((await audits("registration.asked")).filter((r) => (r.after as { limit?: string }).limit === "email")).toHaveLength(1);

    await db.delete(rateLimitEvent);
    await db.insert(rateLimitEvent).values(Array.from({ length: 60 }, () => ({ kind: "register_ask_ip" as const, subject: "198.51.100.7" })));
    fromIp("198.51.100.7");
    expect(await askToRegisterAction(club, "flood@example.com")).toEqual({ ok: true, state: "asked" });
    expect(await db.select().from(registrationAsk)).toHaveLength(3);

    fromIp("203.0.113.50");
    await db.delete(rateLimitEvent);
    // 298 asks today, as asks themselves are counted (the first one's own row, repeated), then two more by hand.
    expect(await askToRegisterAction(club, "first@example.com")).toEqual({ ok: true, state: "asked" });
    const [one] = await db.select().from(rateLimitEvent).where(eq(rateLimitEvent.kind, "register_ask_day"));
    await db.insert(rateLimitEvent).values(Array.from({ length: 297 }, () => ({ kind: one!.kind, subject: one!.subject })));
    // Three at once for the last two places.
    const last = await Promise.all([1, 2, 3].map((i) => askToRegisterAction(club, `family${i}@example.com`)));
    expect(last.map((r) => r.state).sort()).toEqual(["asked", "asked", "full"]);
    // The day is full, the same for everyone: before an address is typed, for a new one and for a parent's.
    expect(text(await renderPage(RegisterPage, { params: { token: club } }))).toContain(COPY.fullTitle);
    for (const email of ["one-more@example.com", a.spec.parent.email]) expect(await askToRegisterAction(club, email)).toEqual({ ok: true, state: "full" });
  });

  it("takes 300 waiting registrations at most, however many are sent at once, and the staff home says it is full", async () => {
    const tokens = [];
    for (let i = 0; i < 4; i++) tokens.push(await mailedToken(club, `last${i}@example.com`));
    await db.insert(registration).values(Array.from({ length: REGISTRATIONS_WAITING_MAX - 1 }, (_, i) => ({ email: `w${i}@example.com`, name: "W", familyName: "W" })));
    const all = await Promise.all(tokens.map((t) => sendRegistrationAction(t, FORM)));
    expect(all.filter((r) => r.ok)).toHaveLength(1);
    expect(all.filter((r) => !r.ok)).toEqual(Array(3).fill({ ok: false, state: "full" }));
    // A link refused for that still works later.
    const again = tokens[all.findIndex((r) => !r.ok)]!;
    expect(await askToRegisterAction(club, "new@example.com")).toEqual({ ok: true, state: "full" });
    const { TodayBox } = await import("@/app/staff/(app)/today");
    expect(text(await renderPage(() => TodayBox({ plugin: [], requests: true, forms: false, shifts: false, events: false, messages: null })))).toContain("Registration is full");
    await db.delete(registration).where(eq(registration.name, "W"));
    expect(await sendRegistrationAction(again, FORM)).toEqual({ ok: true });
  });

  it("limits the presses of one emailed link and of one IP address, saying so whether the link is real or not", async () => {
    const real = await mailedToken(club), made = unknownToken();
    for (const token of [real, made]) {
      await db.delete(rateLimitEvent);
      for (let i = 0; i < 30; i++) await sendRegistrationAction(token, { ...FORM, name: "" });
      expect(await sendRegistrationAction(token, FORM)).toEqual({ ok: false, errors: [COPY.tooMany] });
    }
    expect(await db.select().from(registration)).toEqual([]);
  });
});

describe("the club's link, in Settings", () => {
  beforeEach(async () => { await accountingOff(); admin = await seedStaff({ email: "admin@club.org", admin: true }); asStaff(admin); });

  it("names what is missing and can't be turned on until sign-ins, welcomes and mail work", async () => {
    const day = daysAfter(await clubToday(), 30);
    const p = text(await renderPage(NewFamiliesPage));
    for (const said of ["Parent sign-ins are off", "Welcome emails are off", "Outgoing mail isn't working"]) expect(p).toContain(said);
    expect(p).not.toContain("Turn on registration");
    expect(await turnOnRegistrationAction(day)).toMatchObject({ ok: false });
    await seedParentSettings({ signin: true, welcome: true });
    expect(await turnOnRegistrationAction(day)).toMatchObject({ ok: false });
    await seedWorkingMail();
    for (const bad of [daysAfter(await clubToday(), -1), daysAfter(await clubToday(), 367), "2026-02-31", "", 7 as never]) expect(await turnOnRegistrationAction(bad), String(bad)).toMatchObject({ ok: false });
    expect(await turnOnRegistrationAction(day)).toEqual({ ok: true, message: "Registration is on." });
    expect(await turnOnRegistrationAction(day)).toMatchObject({ ok: false });
  });

  it("shows the link and its QR code while it is on, and keeps the token out of the database, the audit log and a page that is off", async () => {
    const token = await registrationOn();
    expect(await renderPage(NewFamiliesPage)).toContain(`/sign-in/register/${token}`);
    expect(await renderPage(RegistrationCodePage)).toContain(token);
    expect(await renderPage(RequestsPage)).toContain(token);
    expect(JSON.stringify(await db.select().from(setting))).not.toContain(token);
    expect(await replaceLinkAction()).toMatchObject({ ok: true });
    expect(await clubToken()).not.toBe(token);
    expect(await turnOffRegistrationAction()).toEqual({ ok: true, message: "Registration is off." });
    expect(await turnOffRegistrationAction()).toMatchObject({ ok: false });
    expect(await pageOutcome(RegistrationCodePage)).toEqual({ notFound: true });
    expect(await renderPage(RequestsPage)).not.toContain("/sign-in/register/");
    const rows = (await db.select().from(auditLog)).filter((r) => r.action.startsWith("registration.link."));
    expect(rows.map((r) => r.action)).toEqual(["registration.link.on", "registration.link.replaced", "registration.link.off"]);
    expect(JSON.stringify(rows)).not.toContain(token);
  });

  it("is an Admin's alone", async () => {
    asStaff(await staffWith("reg@club.org", ["Roster.*", "Settings.Club.*"]));
    expect(await pageOutcome(NewFamiliesPage)).toEqual({ redirect: "/refused" });
    expect(await pageOutcome(RegistrationCodePage)).toEqual({ redirect: "/refused" });
    await expect(turnOnRegistrationAction("2027-01-01")).rejects.toThrow(AccessDenied);
    await expect(replaceLinkAction()).rejects.toThrow(AccessDenied);
    await expect(turnOffRegistrationAction()).rejects.toThrow(AccessDenied);
  });
});

describe("staff answer, with no books", () => {
  let club: string, staff: Awaited<ReturnType<typeof staffWith>>;
  beforeEach(async () => {
    ({ a, b } = await seedTwoFamilies());
    await accountingOff();
    admin = await seedStaff({ email: "admin@club.org", admin: true });
    club = await registrationOn();
    staff = await staffWith("reg@club.org", ["Roster.Read", R]);
    asStaff(staff);
  });

  it("is refused to anyone without the permission, and to a parent", async () => {
    const id = await registered(club);
    asStaff(await staffWith("reader@club.org", ["Roster.Read"]));
    expect(await pageOutcome(RegistrationPage, { params: { id } })).toEqual({ redirect: "/refused" });
    await expect(add(id)).rejects.toThrow(AccessDenied);
    await expect(declineRegistrationAction(id, "")).rejects.toThrow(AccessDenied);
    await expect(closeRegistrationAction(id)).rejects.toThrow(AccessDenied);
    expect((await row(id)).state).toBe("waiting");
  });

  it("lists it with the guardian requests, and audits its page before showing it", async () => {
    const id = await registered(club);
    expect(text(await renderPage(RequestsPage))).toContain("New family Haddad Family");
    const p = await page(id);
    for (const said of ["Add Haddad Family?", "Noor Haddad", EMAIL, "Email confirmed", "Omar Haddad", "omar@haddad.example", "Email not confirmed", "Sami Haddad", "Lina Haddad",
      "Both guardians will get an email to set up their sign-in."]) expect(p).toContain(said);
    expect(p).not.toContain("May already be here");
    expect(p).toContain("Close this request"); // staff who know them by another name close it, and email nobody
    expect(await audits("registration.read")).toMatchObject([{ actorId: staff.id, permission: R, targetType: "registration", targetId: id }]);
    for (const bad of ["not-an-id", "00000000-0000-4000-8000-000000000000", String(a.identity.familyId)]) expect(await pageOutcome(RegistrationPage, { params: { id: bad } }), bad).toEqual({ notFound: true });
    expect(await audits("registration.read")).toHaveLength(1);
  });

  it("adds the family, its students and its guardians, once however often it is pressed", async () => {
    const id = await registered(club);
    mail.outbox.length = 0;
    const both = await Promise.all([add(id, { familyName: "The Haddads" }), add(id, { familyName: "The Haddads" })]);
    expect(both.filter((r) => r.ok)).toEqual([{ ok: true, message: "Added The Haddads." }]);
    expect(await familiesNamed("The Haddads")).toHaveLength(1);
    expect(await studentsOf("The Haddads")).toEqual(["Lina Haddad", "Sami Haddad"]);
    expect(await guardiansOf("The Haddads")).toEqual([EMAIL, "omar@haddad.example"]);
    const f = (await familiesNamed("The Haddads"))[0]!;
    expect(await row(id)).toMatchObject({ state: "added", familyId: f.id, answeredBy: staff.id });
    expect(await audits("registration.added")).toMatchObject([{ actorId: staff.id, permission: R, targetType: "family", targetId: String(f.id), after: { registrationId: id, students: 2, guardians: 2 } }]);
    expect(await page(id)).toContain("Added by reg on");
    expect(await add(id)).toMatchObject({ ok: false, settled: true });
    expect(await declineRegistrationAction(id, "")).toMatchObject({ ok: false, settled: true });
    expect(mail.outbox.filter((m) => m.subject === "About your registration")).toEqual([]);
  });

  it("a registration naming family A's guardian changes nothing until staff tick and press", async () => {
    const before = await guardiansOf(FAMILY_A.family.name);
    const id = await registered(club, { otherName: "Someone", otherEmail: a.spec.parent.email });
    expect(await guardiansOf(FAMILY_A.family.name)).toEqual(before);
    const p = await page(id);
    expect(p).toContain("May already be here");
    expect(p).toContain(`Let ${FAMILY_A.parent.name} see this family too`);
    const unticked = await add(id);
    expect(unticked).toEqual({ ok: false, errors: [`${FAMILY_A.parent.name} is in the portal already. Tick the box to let them see this family too.`] });
    // Ticked for someone who doesn't hold the address.
    expect(await add(id, { same: { own: null, other: b.identity.parentId } })).toMatchObject({ ok: false });
    expect(await add(id, { same: { own: a.identity.parentId, other: a.identity.parentId } })).toMatchObject({ ok: false });
    expect(await familiesNamed("Haddad Family")).toEqual([]); // refused before anything is made
    expect(await add(id, { same: { own: null, other: a.identity.parentId } })).toMatchObject({ ok: true });
    expect(await guardiansOf("Haddad Family")).toEqual([a.spec.parent.email, EMAIL].sort());
    expect(await guardiansOf(FAMILY_A.family.name)).toEqual(before);
  });

  it("says who may already be here: the family's name, a student's and an address", async () => {
    const [kid] = await db.select({ name: student.name }).from(student).where(eq(student.familyId, a.identity.familyId));
    const id = await registered(club, { familyName: FAMILY_A.family.name.toUpperCase(), students: [kid!.name!.toLowerCase()], otherName: "B", otherEmail: b.spec.parent.email });
    const p = await page(id);
    expect(p).toContain(`${FAMILY_A.family.name} is in the portal`);
    expect(p).toContain(`${kid!.name} is a student of ${FAMILY_A.family.name}`);
    expect(p).toContain(`${b.spec.parent.name} is a guardian of`);
    // A name another family has is refused with a free one, and nothing is made.
    const taken = await add(id, { familyName: FAMILY_A.family.name, same: { own: null, other: b.identity.parentId } });
    expect(taken).toMatchObject({ ok: false, offer: `${FAMILY_A.family.name} (2)` });
    expect((await row(id)).familyId).toBeNull();
    expect(await closeRegistrationAction(id)).toEqual({ ok: true, message: "Closed. Nobody was emailed." });
    expect(await row(id)).toMatchObject({ state: "closed", answeredBy: staff.id });
  });

  it("carries on from a stop at each guardian without making anyone twice, and can't be declined by then", async () => {
    for (const [i, after] of [0, 1].entries()) {
      const name = `Stopped ${i} Family`, id = await registered(club, { familyName: name, otherEmail: `other${i}@haddad.example`, students: [`One ${i}`, `Two ${i}`] }, `stop${i}@haddad.example`);
      guardians.after = after;
      expect(await add(id, { familyName: name })).toMatchObject({ ok: false, errors: [expect.stringContaining("wasn't added.")] });
      guardians.after = null;
      expect(await guardiansOf(name)).toHaveLength(after);
      const p = await page(id);
      expect(p).toContain(`Finish adding ${name}`);
      expect(p).toContain("Add the students and guardians");
      expect(await declineRegistrationAction(id, "")).toMatchObject({ ok: false });
      expect(await add(id, { familyName: "Ignored by now" })).toEqual({ ok: true, message: `Added ${name}.` });
      expect(await familiesNamed(name)).toHaveLength(1);
      expect(await studentsOf(name)).toEqual([`One ${i}`, `Two ${i}`]);
      expect(await guardiansOf(name)).toHaveLength(2);
    }
  });

  it("remembers a guardian it added: one whose address changed or whom staff removed since isn't added again", async () => {
    for (const [i, change] of ["address", "removed"].entries()) {
      const name = `Kept ${i} Family`, own = `kept${i}@haddad.example`;
      const id = await registered(club, { familyName: name, otherEmail: `second${i}@haddad.example`, students: [`Kid ${i}`] }, own);
      guardians.after = 1;
      expect(await add(id, { familyName: name })).toMatchObject({ ok: false });
      guardians.after = null;
      expect((await row(id)).ownGuardianId).not.toBeNull();
      if (change === "address") await db.update(parent).set({ email: "moved@haddad.example" }).where(eq(parent.email, own));
      else await db.update(guardian).set({ status: "disabled", disabledReason: "removed", statusBeforeDisable: "invited" }).where(eq(guardian.id, (await row(id)).ownGuardianId!));
      expect(await page(id)).not.toContain("see this family too");
      expect(await add(id)).toMatchObject({ ok: true });
      expect(await guardiansOf(name)).toEqual(change === "address" ? ["moved@haddad.example", `second${i}@haddad.example`] : [`second${i}@haddad.example`]);
      expect(await db.select().from(parent).where(eq(parent.email, own))).toHaveLength(change === "address" ? 0 : 1);
    }
  });

  it("carries on from a student refused, under the name staff give instead", async () => {
    const id = await registered(club);
    expect(await add(id, { names: { 2: "   " } })).toMatchObject({ ok: false, student: { position: 2 } });
    expect(await studentsOf("Haddad Family")).toEqual(["Sami Haddad"]);
    expect(await add(id, { names: { 2: "Lina M. Haddad" } })).toMatchObject({ ok: true });
    expect(await studentsOf("Haddad Family")).toEqual(["Lina M. Haddad", "Sami Haddad"]);
  });

  const LONG_AGO = new Date("2025-09-01T12:00:00Z");
  const ADDED = "Your family was added";
  /** Someone an earlier season welcomed, whom no family lets in now. */
  const returning = (email = EMAIL, name = "Noor Haddad") => seedParent({ name, email, welcomedAt: LONG_AGO });
  const sent = () => mail.outbox.map((m) => [m.to, m.subject]).sort();
  const WELCOME = expect.stringMatching(/^You can now sign in to /);

  it("emails a returning guardian that the family was added, once, and a new one the welcome alone (issue #473)", async () => {
    const noor = await returning(), id = await registered(club);
    mail.outbox.length = 0;
    const p = await page(id);
    expect(p).toContain("Omar Haddad will get an email to set up their sign-in. Noor Haddad will get an email saying the club added their family.");
    const same = { own: noor.id, other: null };
    const both = await Promise.all([add(id, { same }), add(id, { same })]);
    expect(both.filter((r) => r.ok)).toEqual([{ ok: true, message: "Added Haddad Family. Noor Haddad was emailed." }]);
    expect(await add(id, { same })).toMatchObject({ ok: false, settled: true });
    expect(sent()).toEqual([[EMAIL, ADDED]]);
    const said = mail.outbox[0]!.text;
    for (const s of ["The club added your family to the portal.", "/sign-in\n", "/sign-in/password", "Powered by Boosters Rocket"]) expect(said).toContain(s);
    for (const s of ["Sami", "Lina", "Omar", "Haddad"]) expect(said).not.toContain(s);
    await sendOwedWelcomes();
    expect(sent()).toEqual([[EMAIL, ADDED], ["omar@haddad.example", WELCOME]].sort());
  });

  it("sends that email only once the add is stored", async () => {
    const noor = await returning(), id = await registered(club), states: string[] = [];
    mail.onSend = async () => { states.push((await row(id)).state); };
    expect(await add(id, { same: { own: noor.id, other: null } })).toMatchObject({ ok: true });
    expect(states).toEqual(["added"]);
  });

  it("emails a guardian whose row in the family this add opens again, though they were welcomed after it was made", async () => {
    const id = await registered(club, { otherName: "", otherEmail: "" });
    guardians.after = 0;
    expect(await add(id)).toMatchObject({ ok: false });
    guardians.after = null;
    // Staff add them by hand meanwhile, they are welcomed, and staff remove them.
    const noor = await seedParent({ name: "Noor Haddad", email: EMAIL });
    await db.insert(guardian).values({ familyId: (await row(id)).familyId!, parentId: noor.id, status: "disabled", disabledReason: "removed", statusBeforeDisable: "invited", createdAt: new Date(Date.now() - 60_000) });
    await db.update(parent).set({ welcomedAt: new Date() }).where(eq(parent.id, noor.id));
    mail.outbox.length = 0;
    expect(await page(id)).toContain("Noor Haddad will get an email saying the club added their family.");
    expect(await add(id, { same: { own: noor.id, other: null } })).toMatchObject({ ok: true });
    expect(sent()).toEqual([[EMAIL, ADDED]]);
  });

  it("emails two new guardians the welcome and nothing more", async () => {
    const id = await registered(club);
    mail.outbox.length = 0;
    expect(await add(id)).toEqual({ ok: true, message: "Added Haddad Family." });
    expect(sent()).toEqual([]);
    await sendOwedWelcomes();
    expect(sent()).toEqual([[EMAIL, WELCOME], ["omar@haddad.example", WELCOME]]);
  });

  it("emails a second guardian welcomed before by the same rule, with nothing of the family they are in already", async () => {
    const id = await registered(club, { otherName: "Someone", otherEmail: a.spec.parent.email });
    mail.outbox.length = 0;
    expect(await page(id)).toContain(`Noor Haddad will get an email to set up their sign-in. ${FAMILY_A.parent.name} will get an email saying the club added their family.`);
    expect(await add(id, { same: { own: null, other: a.identity.parentId } })).toMatchObject({ ok: true });
    expect(sent()).toEqual([[a.spec.parent.email, ADDED]]);
    const said = mail.outbox[0]!.text.toLowerCase();
    expect([...a.markers, ...b.markers, ...a.season!.staffOnly, ...b.season!.staffOnly, "haddad"].filter((m) => said.includes(m.toLowerCase()))).toEqual([]);
  });

  it("emails nobody at a stopped add, then each once when it is finished, and not after a welcome sent in between", async () => {
    const noor = await returning(), one = await registered(club);
    const two = await registered(club, { familyName: "New Family", students: ["New Kid"], otherEmail: "other@new.example" }, "new@new.example");
    mail.outbox.length = 0;
    guardians.after = 1;
    expect(await add(one, { same: { own: noor.id, other: null } })).toMatchObject({ ok: false });
    guardians.after = 1;
    expect(await add(two, { familyName: "New Family" })).toMatchObject({ ok: false });
    guardians.after = null;
    expect(sent()).toEqual([]);
    expect(await page(one)).toContain("Noor Haddad will get an email saying the club added their family.");
    await sendOwedWelcomes();
    expect(sent()).toEqual([["new@new.example", WELCOME]]);
    expect(await page(two)).not.toContain("saying the club added their family");
    expect(await add(one)).toEqual({ ok: true, message: "Added Haddad Family. Noor Haddad was emailed." });
    expect(await add(two)).toEqual({ ok: true, message: "Added New Family." });
    expect(sent()).toEqual([["new@new.example", WELCOME], [EMAIL, ADDED]].sort());
  });

  it("emails nobody blocked since they were added, and says so", async () => {
    const noor = await returning(), id = await registered(club);
    guardians.after = 1;
    expect(await add(id, { same: { own: noor.id, other: null } })).toMatchObject({ ok: false });
    guardians.after = null;
    await db.update(parent).set({ blocked: true }).where(eq(parent.id, noor.id));
    mail.outbox.length = 0;
    expect(await page(id)).toContain("Noor Haddad is blocked, so they won't be emailed.");
    expect(await add(id)).toEqual({ ok: true, message: "Added Haddad Family." });
    expect(sent()).toEqual([]);
  });

  it("emails a new guardian too when welcomes have gone off since", async () => {
    const id = await registered(club, { otherName: "", otherEmail: "" });
    await seedParentSettings({ signin: true, welcome: false });
    mail.outbox.length = 0;
    expect(await page(id)).toContain("Noor Haddad will get an email saying the club added their family.");
    const help = "Welcome emails are off, so they'll need the club's help to set up their sign-in.";
    expect(await page(id)).not.toContain(help);
    await seedParentSettings({ level: "strict" }); // no set-up link can be asked for
    expect(await page(id)).toContain(help);
    expect(await add(id)).toMatchObject({ ok: true });
    expect(sent()).toEqual([[EMAIL, ADDED]]);
    expect(mail.outbox[0]!.text).toContain("please ask the club for help.");
  });

  it("keeps the add when its email can't be sent, and says so", async () => {
    const noor = await returning(), id = await registered(club);
    mail.down = true;
    expect(await add(id, { same: { own: noor.id, other: null } })).toEqual({ ok: true, status: "attention",
      message: "Added Haddad Family. The email to Noor Haddad couldn't be sent. Check outgoing mail under Settings, Outgoing mail." });
    expect((await row(id)).state).toBe("added");
  });

  it("says once that neither email could be sent", async () => {
    const noor = await returning(), omar = await returning("omar@haddad.example", "Omar Haddad"), id = await registered(club);
    expect(await page(id)).toContain("Both guardians will get an email saying the club added their family.");
    mail.down = true;
    expect(await add(id, { same: { own: noor.id, other: omar.id } })).toEqual({ ok: true, status: "attention",
      message: "Added Haddad Family. The emails to Noor Haddad and Omar Haddad couldn't be sent. Check outgoing mail under Settings, Outgoing mail." });
  });

  it("declines with staff's own note, which is never sent, and mails the confirmed address alone", async () => {
    const id = await registered(club);
    mail.outbox.length = 0;
    expect(await declineRegistrationAction(id, "x".repeat(501))).toEqual({ ok: false, errors: ["Keep the note to 500 characters."] });
    expect(await declineRegistrationAction(id, " Not a student here ")).toEqual({ ok: true, message: "Declined. Noor Haddad was emailed." });
    expect(mail.outbox.map((m) => [m.to, m.subject])).toEqual([[EMAIL, "About your registration"]]);
    expect(mail.outbox[0]!.text).toContain("The club didn't add your family to the portal.");
    expect(mail.outbox[0]!.text).not.toContain("Not a student here");
    expect(await page(id)).toContain("Not a student here");
    const second = await registered(club);
    mail.down = true;
    expect(await declineRegistrationAction(second, "")).toMatchObject({ ok: true, status: "attention" });
  });

  it("refuses arguments its page couldn't send, and a blocked guardian", async () => {
    const id = await registered(club);
    for (const bad of [null, {}, { familyName: 7, same: NOBODY, names: {} }, { familyName: "X", same: { own: "me", other: null }, names: {} }, { familyName: "X", same: NOBODY, names: { 9: "Nine" } }]) {
      expect(await addRegistrationAction(id, bad as never)).toMatchObject({ ok: false });
    }
    await seedParent({ name: "Blocked Person", email: "omar@haddad.example", blocked: true });
    expect(await add(id)).toMatchObject({ ok: false });
    expect(await familiesNamed("Haddad Family")).toEqual([]);
    const shown = await page(id);
    expect(shown).not.toContain("Add this family");
    expect(shown).not.toContain("Open Blocked Person"); // they can't open a parent's page
    asStaff(admin);
    expect(await page(id)).toContain("Open Blocked Person");
  });

  it("gives a parent page nothing of it", async () => {
    const id = await registered(club, { otherName: "Someone", otherEmail: a.spec.parent.email });
    asParent(a.identity);
    const { default: Family } = await import("@/app/(parent)/family/page");
    const p = await renderPage(Family);
    for (const m of [id, "Haddad", EMAIL]) expect(p).not.toContain(m);
  });
});

describe("staff answer, with QuickBooks on", () => {
  let stub: QboStub, club: string;
  beforeAll(async () => { stub = await startQboStub(); stubBase.url = stub.base; });
  afterAll(() => stub.close());
  beforeEach(async () => {
    stub.dropApi = false; stub.failNext = 0;
    await connectRoster(stub);
    admin = await seedStaff({ email: "admin@club.org", admin: true });
    club = await registrationOn();
    asStaff(admin);
  });
  const customers = (name: string) => stub.customers.filter((c) => c.DisplayName === name);

  it("makes each customer once and links the family and its students", async () => {
    const id = await registered(club);
    expect(await add(id)).toEqual({ ok: true, message: expect.stringMatching(/^Added Haddad Family\. QuickBooks has a Parent customer for Noor Haddad/) });
    expect((await row(id)).state).toBe("added");
    for (const name of ["Haddad Family", "Sami Haddad", "Lina Haddad"]) expect(customers(name), name).toHaveLength(1);
    const [f] = await familiesNamed("Haddad Family");
    expect(await db.select().from(accountingLink).where(eq(accountingLink.familyId, f!.id))).toHaveLength(1);
    expect(await guardiansOf("Haddad Family")).toEqual([EMAIL, "omar@haddad.example"]);
  });

  it("stops while the books haven't taken the family, says what waits, and finishes once they have, making nobody twice", async () => {
    const id = await registered(club);
    stub.dropApi = true;
    expect(await add(id)).toMatchObject({ ok: true, status: "waiting", message: expect.stringContaining("QuickBooks doesn't have it yet. Come back later to add the students and guardians.") });
    expect(await add(id)).toMatchObject({ ok: true, status: "waiting" }); // too soon: the same, and nothing twice
    expect(await familiesNamed("Haddad Family")).toHaveLength(1);
    expect(await studentsOf("Haddad Family")).toEqual([]);
    expect(await guardiansOf("Haddad Family")).toEqual([]);
    expect((await row(id)).state).toBe("waiting");
    expect(await page(id)).toContain("QuickBooks doesn't have it yet");
    stub.dropApi = false;
    await db.update(writeQueue).set({ nextTryAt: new Date(Date.now() - 60_000) });
    await runWriteQueue();
    expect(await add(id)).toMatchObject({ ok: true });
    expect((await row(id)).state).toBe("added");
    for (const name of ["Haddad Family", "Sami Haddad", "Lina Haddad"]) expect(customers(name), name).toHaveLength(1);
    expect(await familiesNamed("Haddad Family")).toHaveLength(1);
    expect(await studentsOf("Haddad Family")).toEqual(["Lina Haddad", "Sami Haddad"]);
    expect(await guardiansOf("Haddad Family")).toEqual([EMAIL, "omar@haddad.example"]);
  });

  it("stops at a family QuickBooks doesn't have and isn't being asked for, on every press, until it is there", async () => {
    const id = await registered(club);
    await db.update(qboConnection).set({ refreshTokenCiphertext: null }); // disconnected
    expect(await add(id)).toMatchObject({ ok: true, status: "attention", message: expect.stringContaining("QuickBooks isn't connected") });
    // The next press asks the books nothing, and still doesn't call it done.
    expect(await add(id)).toEqual({ ok: true, status: "attention", message: "Haddad Family is saved in the portal, but it isn't in QuickBooks. Put it there from the family's page, then come back to add the students and guardians." });
    expect(await page(id)).toContain("it isn't in QuickBooks");
    expect(await studentsOf("Haddad Family")).toEqual([]);
    expect((await row(id)).state).toBe("waiting");
    // Staff who finish it by hand close it.
    expect(await closeRegistrationAction(id)).toMatchObject({ ok: true });
  });

  it("a family stuck on its way, then given up, is never said to be on its way or added", async () => {
    const id = await registered(club);
    stub.dropApi = true;
    await add(id);
    stub.dropApi = false;
    await db.update(writeQueue).set({ state: "stuck", nextTryAt: null });
    const p = await page(id);
    expect(p).toContain("Come back later to add the students and guardians.");
    expect(p).not.toContain("keeps trying");
    const [item] = await db.select().from(writeQueue);
    expect(await giveUp(item!.id, "not needed", { actor: { door: "staff", id: admin.id, label: admin.email }, ip: null, permission: R })).toMatchObject({ ok: true });
    expect(await add(id)).toMatchObject({ ok: true, status: "attention" });
    expect(await studentsOf("Haddad Family")).toEqual([]);
  });

  it("carries on with QuickBooks on from a stop at each guardian, making no customer twice", async () => {
    const id = await registered(club);
    guardians.after = 1;
    expect(await add(id)).toMatchObject({ ok: false });
    guardians.after = null;
    expect(await add(id)).toMatchObject({ ok: true });
    for (const name of ["Haddad Family", "Sami Haddad", "Lina Haddad", "Noor Haddad", "Omar Haddad"]) expect(customers(name), name).toHaveLength(1);
  });

  it("a name the books refuse for a student opens it with a free one", async () => {
    const taken = String(stub.customers.find((c) => (c.CustomerTypeRef as { value: string } | undefined)?.value === "3")!.DisplayName);
    const id = await registered(club, { students: ["Sami Haddad", taken] });
    const r = await add(id);
    expect(r).toMatchObject({ ok: false, student: { position: 2, offer: expect.any(String) } });
    const offer = (r as { student: { offer: string } }).student.offer;
    expect(await add(id, { names: { 2: offer } })).toMatchObject({ ok: true });
    expect(customers("Sami Haddad")).toHaveLength(1);
    expect(await studentsOf("Haddad Family")).toEqual([offer, "Sami Haddad"].sort());
  });

  it("staff who may not link families add one the portal alone holds", async () => {
    const id = await registered(club);
    asStaff(await staffWith("reg@club.org", ["Roster.Read", R]));
    expect(await add(id)).toMatchObject({ ok: true });
    expect((await row(id)).state).toBe("added");
    expect(customers("Haddad Family")).toEqual([]);
    expect(await audits("roster.write.queued")).toEqual([]);
    expect(await studentsOf("Haddad Family")).toEqual(["Lina Haddad", "Sami Haddad"]);
  });

  it("isn't offered in books with no families", async () => {
    const { saveShape } = await import("@/plugins/quickbooks/books/shape");
    await saveShape({ kind: "flat", memberTypeIds: ["1"] }, { actor: { door: "system", id: null, label: "test" }, ip: null });
    expect(text(await renderPage(RegisterPage, { params: { token: club } }))).toContain(COPY.offTitle);
    expect(text(await renderPage(NewFamiliesPage))).toContain("QuickBooks has no families");
  });
});
