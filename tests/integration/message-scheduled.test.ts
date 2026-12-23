import { describe, it, expect, beforeEach, vi } from "vitest";

type Msg = { to: string; subject: string; text: string; html: string };
const mail = vi.hoisted(() => ({ outbox: [] as Msg[] }));
vi.mock("@/lib/mail/senders", () => ({ SMTP_PASSWORD_AAD: "mail:smtp-password", buildSender: async () => async (m: Msg) => { mail.outbox.push(m); } }));
const pushes = vi.hoisted(() => ({ sent: [] as string[] }));
vi.mock("@/lib/push/sender", () => ({ deliverPush: async (sub: { endpoint: string }) => { pushes.sent.push(sub.endpoint); return { ok: true }; } }));

import { asParent, asRefusedStaff, asStaff, pageOutcome, renderPage, type Page } from "../helpers/signed-in";
import { randomUUID } from "node:crypto";
import { asc, eq, sql } from "drizzle-orm";
import { env } from "@/env";
import { db } from "@/lib/db/client";
import {
  auditLog, clubGroup, clubMessage, family, messageFile, messageGroup, messageMail, messageScheduled, messageScheduledGroup, messageVersion, messageVersionFile,
  pushSend, role, roleAssignment, roleRule, setting, staffUser,
} from "@/lib/db/schema";
import { AccessDenied } from "@/lib/guards";
import type { ParentIdentity } from "@/lib/auth/resolve";
import type { AppFamilyId } from "@/lib/families/ids";
import { cleanUp } from "@/lib/jobs/cleanup";
import { runDueJobs } from "@/lib/jobs/runner";
import { MESSAGE_FILES_MAX } from "@/lib/messages/file-types";
import { checkWhen, postScheduled, SCHEDULED_LATE_MS } from "@/lib/messages/scheduled";
import { turnOnMine } from "@/lib/push/mine";
import { saveClubSettings } from "@/lib/settings/club";
import { MESSAGES_SETTING } from "@/lib/settings/messages";
import { deleteScheduledAction, postMessageAction, removeHeldFileAction, saveScheduledAction, scheduleMessageAction } from "@/app/staff/(app)/messages/actions";
import { GET as staffFileRoute } from "@/app/staff/(app)/messages/files/[id]/route";
import { POST as uploadRoute } from "@/app/staff/(app)/messages/files/route";
import MessagesPage from "@/app/staff/(app)/messages/page";
import NewMessagePage from "@/app/staff/(app)/messages/new/page";
import ScheduledPage from "@/app/staff/(app)/messages/scheduled/[id]/page";
import EditScheduledPage from "@/app/staff/(app)/messages/scheduled/[id]/edit/page";
import { TodayBox } from "@/app/staff/(app)/today";
import { resetDb, seedStaff, seedWorkingMail, untilALockIsAwaited } from "../helpers/db";
import { seedClubGroup } from "../helpers/calendar";
import { PDF, PNG } from "../helpers/message-files";
import { seedScheduled } from "../helpers/messages";
import { FAMILY_A, FAMILY_B, seedSignedInParent, type SeededParent } from "../helpers/parent";

/**
 * Scheduled messages (docs/superpowers/specs/2026-12-21-messages-next-design.md, section 4, issue #278): staff write one
 * now, the worker posts it once at its time with its email and its push, and stops one it can't post, saying why. No
 * parent sees one before it posts: tests/integration/parent-isolation.test.ts holds every parent page to that.
 */
vi.setConfig({ testTimeout: 60_000 });
type Staff = { id: string; name: string; email: string };
const POST = "Messages.Post.ReadWrite", ONE_FAMILY = "Messages.Family.ReadWrite";
const HOUR = 3_600_000;
const NOT_FROM_PAGE = { ok: false, errors: ["That didn't go through. Reload the page and try again."] };
const GONE = { ok: false, errors: ["This message has already posted or was deleted, so nothing was saved."] };
const NONE = { posted: 0, stopped: 0, failed: 0 };
const doc = (...content: unknown[]) => ({ type: "doc", content });
const para = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });
const picture = (id: string) => ({ type: "image", attrs: { attachment: id, alt: "The team" } });
/** The club's zone is UTC until a test sets one, so an instant's day and time are its ISO parts. */
const at = (d: Date) => ({ day: d.toISOString().slice(0, 10), time: d.toISOString().slice(11, 16) });
const inHours = (h: number) => new Date(Math.floor(Date.now() / 60_000) * 60_000 + h * HOUR);
const draft = (o: Record<string, unknown> = {}) => ({ audience: "everyone", groupIds: [], title: "Buses leave at 7", body: doc(para("Be in the band room by 6:30.")), files: [], email: false, ...at(inHours(2)), ...o });
const audits = (action: string) => db.select().from(auditLog).where(eq(auditLog.action, action)).orderBy(asc(auditLog.id));
const scheduledRow = async (id: string) => (await db.select().from(messageScheduled).where(eq(messageScheduled.id, id)))[0];
const words = (html: string) => html.replace(/<!-- -->/g, "").replace(/<[^>]*>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");
const page = async (p: unknown, id?: string) => words(await renderPage(p as Page, id ? { params: { id } } : undefined));
const askFile = (id: string) => staffFileRoute(new Request(`http://localhost/staff/messages/files/${id}`), { params: Promise.resolve({ id }) });
const waited = <T,>(p: Promise<T>) => { const s = { done: false, p }; void p.finally(() => { s.done = true; }).catch(() => undefined); return s; };

async function staffWith(email: string, name: string, ...patterns: string[]): Promise<Staff> {
  const s = await seedStaff({ email, name });
  const [r] = await db.insert(role).values({ key: `r-${email}`, name: `Role ${email}` }).returning();
  await db.insert(roleRule).values(patterns.map((pattern) => ({ roleId: r!.id, kind: "include" as const, pattern })));
  await db.insert(roleAssignment).values({ roleId: r!.id, staffUserId: s.id });
  return s;
}
async function upload(name: string, bytes: Uint8Array, scheduled?: string): Promise<{ ok: true; file: { id: string } } | { ok: false; errors: string[] }> {
  const res = await uploadRoute(new Request(`http://localhost/staff/messages/files?${new URLSearchParams({ name, ...(scheduled ? { scheduled } : {}) })}`, {
    method: "POST", body: bytes as Uint8Array<ArrayBuffer>, duplex: "half",
    headers: { "content-type": "application/octet-stream", origin: new URL(env.APP_URL).origin, "content-length": String(bytes.byteLength) } } as RequestInit));
  return res.json();
}
async function uploaded(name: string, bytes: Uint8Array, scheduled?: string): Promise<string> {
  const r = await upload(name, bytes, scheduled);
  if (!r.ok) throw new Error(r.errors.join(" "));
  return r.file.id;
}
async function schedule(who: Staff, o: Record<string, unknown> = {}): Promise<string> {
  asStaff(who);
  const r = await scheduleMessageAction(draft(o));
  if (!r.ok) throw new Error(r.errors.join(" "));
  return r.id;
}
const endpoint = (tag: string) => `https://fcm.googleapis.com/fcm/send/${tag}`;
const device = async (identity: ParentIdentity, tag: string) => {
  const keys = { p256dh: Buffer.alloc(65, 4).toString("base64url"), auth: Buffer.alloc(16, 9).toString("base64url") };
  expect(await turnOnMine({ ...identity, ip: null }, { endpoint: endpoint(tag), keys }, undefined)).toMatchObject({ ok: true });
};
/** Runs `body` while this row's staff record is locked by another transaction, which lets go when it returns. */
async function whileStaffIsLocked(id: string, body: () => Promise<void>) {
  await db.transaction(async (tx) => { await tx.select({ id: staffUser.id }).from(staffUser).where(eq(staffUser.id, id)).for("update"); await body(); });
}

/** `casey` may post, `dana` may message one family too. The club allows email, and each family's parent has a device. */
let admin: Staff, casey: Staff, dana: Staff, a: SeededParent, b: SeededParent, famA: AppFamilyId, drumline: string, tubas: string;
beforeEach(async () => {
  await resetDb();
  mail.outbox.length = 0; pushes.sent.length = 0;
  admin = await seedStaff({ email: "admin@club.org", name: "Ada Admin", admin: true });
  casey = await staffWith("casey@club.org", "Casey Coach", POST);
  dana = await staffWith("dana@club.org", "Dana Reyes", POST, ONE_FAMILY, "Roster.Read");
  a = await seedSignedInParent(FAMILY_A);
  b = await seedSignedInParent(FAMILY_B);
  famA = a.identity.familyId;
  await db.update(family).set({ name: "Rivera" }).where(eq(family.id, famA));
  drumline = await seedClubGroup("Drumline", [FAMILY_A.students[0]!.qboId]);
  tubas = await seedClubGroup("Tubas", [FAMILY_B.students[0]!.qboId]);
  await db.insert(setting).values({ key: MESSAGES_SETTING, value: { emailAllowed: true } });
  await seedWorkingMail();
  await device(a.identity, "a"); await device(b.identity, "b");
});

describe("writing a message to post later", () => {
  it("keeps it with its groups, its files in order and the box as ticked, tells nobody, and is audited without its words", async () => {
    asStaff(casey);
    const pdf = await uploaded("Bus list.pdf", PDF), pic = await uploaded("team.png", PNG), when = inHours(30);
    const r = await scheduleMessageAction(draft({ audience: "groups", groupIds: [drumline, tubas], body: doc(para("See the list."), picture(pic)), files: [pdf, pic], email: true, ...at(when) }));
    expect(r).toMatchObject({ ok: true, message: expect.stringMatching(/^Scheduled\. It posts \w+, .+ [ap]m\.$/) });
    const id = r.ok ? r.id : "";
    expect(await scheduledRow(id)).toMatchObject({ writtenBy: casey.id, title: "Buses leave at 7", audience: "groups", familyId: null, email: true, fileIds: [pdf, pic], postAt: when, state: "waiting", reason: null });
    expect((await db.select().from(messageScheduledGroup)).map((g) => g.groupId).sort()).toEqual([drumline, tubas].sort());
    expect(await db.select({ heldBy: messageFile.heldBy, scheduledId: messageFile.scheduledId, messageId: messageFile.messageId }).from(messageFile)).toEqual(Array(2).fill({ heldBy: casey.id, scheduledId: id, messageId: null }));
    for (const t of [clubMessage, messageMail, pushSend]) expect(await db.select().from(t)).toEqual([]);
    const [row] = await audits("message.schedule");
    expect(row).toMatchObject({ actorId: casey.id, permission: POST, targetType: "message_scheduled", targetId: id, after: { postAt: when.toISOString(), audience: "groups", files: 2, email: true } });
    const log = JSON.stringify(await db.select().from(auditLog));
    for (const text of ["Buses leave", "See the list", "Bus list", "team.png"]) expect(log).not.toContain(text);
  });

  it("is held to every check a post is, and to its day and time", async () => {
    asStaff(casey);
    await db.update(clubGroup).set({ active: false, inactiveSince: "2026-01-01" }).where(eq(clubGroup.id, tubas));
    for (const [o, error] of [
      [{ title: " " }, "Give the message a title."], [{ audience: "groups", groupIds: [tubas] }, "Tubas is inactive now. Untick it, then try again."],
      [{ day: "", time: "" }, "Choose a day and a time."], [{ time: "7pm" }, "Choose a day and a time."], [{ day: "2027-02-30" }, "Choose a day and a time."], [{ day: 7, time: null }, "Choose a day and a time."],
      [at(inHours(-1)), "That time has passed. Choose a later one."], [at(inHours(24 * 367)), "That's over a year away. Choose an earlier time."],
    ] as const) expect(await scheduleMessageAction(draft(o)), JSON.stringify(o)).toEqual({ ok: false, errors: [error] });
    for (const o of [{ audience: "all" }, { audience: "groups", groupIds: [] }, { files: ["x"] }, { files: [randomUUID()] }, { body: doc() }]) expect(await scheduleMessageAction(draft(o)), JSON.stringify(o)).toMatchObject({ ok: false });
    expect(await scheduleMessageAction(null)).toEqual(NOT_FROM_PAGE);
    expect(await db.select().from(messageScheduled)).toEqual([]);
    asRefusedStaff();
    await expect(scheduleMessageAction(draft())).rejects.toBeInstanceOf(AccessDenied);
    asParent(a.identity);
    for (const act of [() => scheduleMessageAction(draft()), () => saveScheduledAction(randomUUID(), draft()), () => deleteScheduledAction(randomUUID())]) await expect(act()).rejects.toBeInstanceOf(AccessDenied);
  });

  it("reads the day and time on the club's clock, up to the same day and time next year", async () => {
    const now = new Date("2027-03-13T18:00:00Z"); // noon in Chicago, the day before its clocks go forward
    expect(checkWhen({ day: "2027-03-13", time: "12:00" }, "America/Chicago", now)).toMatchObject({ ok: false });
    expect(checkWhen({ day: "2027-03-13", time: "12:01" }, "America/Chicago", now)).toEqual({ ok: true, at: new Date("2027-03-13T18:01:00Z") });
    expect(checkWhen({ day: "2027-03-14", time: "12:00" }, "America/Chicago", now)).toEqual({ ok: true, at: new Date("2027-03-14T17:00:00Z") });
    expect(checkWhen({ day: "2028-03-13", time: "12:00" }, "America/Chicago", now)).toMatchObject({ ok: true });
    expect(checkWhen({ day: "2028-03-13", time: "12:01" }, "America/Chicago", now)).toMatchObject({ ok: false, errors: [expect.stringContaining("over a year away")] });
    // From 29 February, a year away is 1 March: the next year has no 29th.
    const leap = new Date("2028-02-29T12:00:00Z");
    expect(checkWhen({ day: "2029-03-01", time: "12:00" }, "UTC", leap)).toMatchObject({ ok: true });
    expect(checkWhen({ day: "2029-03-01", time: "12:01" }, "UTC", leap)).toMatchObject({ ok: false });
    expect(await saveClubSettings({ name: "Test Club", shortName: "TC", color: "#1e1b4b", treasurerEmail: null, timeZone: "Asia/Kolkata" }, { door: "staff", id: admin.id, label: admin.email }, null)).toEqual({ ok: true });
    const day = new Date(Date.now() + 72 * HOUR).toISOString().slice(0, 10), id = await schedule(casey, { day, time: "09:30" });
    expect((await scheduledRow(id))!.postAt).toEqual(new Date(`${day}T04:00:00Z`));
    expect(await page(ScheduledPage, id)).toContain("9:30 am");
  });
});

describe("the worker's post", () => {
  it("posts one at its time as its writer, for its active groups, with its files, one email and one push each, and ends its row", async () => {
    asStaff(casey);
    const pdf = await uploaded("Bus list.pdf", PDF);
    const id = await schedule(casey, { audience: "groups", groupIds: [drumline, tubas], files: [pdf], email: true });
    await db.update(clubGroup).set({ active: false, inactiveSince: "2026-01-01" }).where(eq(clubGroup.id, tubas));
    const { postAt } = (await scheduledRow(id))!;
    expect(await postScheduled(new Date(postAt.getTime() - 1))).toEqual(NONE);
    expect(await postScheduled(postAt)).toEqual({ ...NONE, posted: 1 });
    const [m] = await db.select().from(clubMessage);
    expect(m).toMatchObject({ postedBy: casey.id, audience: "groups" });
    expect(Math.abs(Date.now() - m!.postedAt.getTime())).toBeLessThan(60_000);
    expect((await db.select().from(messageGroup)).map((g) => g.groupId)).toEqual([drumline]);
    expect((await db.select().from(messageVersion))[0]).toMatchObject({ n: 1, title: "Buses leave at 7", emailed: true });
    expect((await db.select().from(messageVersionFile)).map((f) => f.fileId)).toEqual([pdf]);
    expect(await db.select({ heldBy: messageFile.heldBy, messageId: messageFile.messageId, scheduledId: messageFile.scheduledId }).from(messageFile)).toEqual([{ heldBy: null, messageId: m!.id, scheduledId: null }]);
    expect((await db.select().from(messageMail)).map((x) => x.address)).toEqual([FAMILY_A.parent.email]);
    expect(await db.select().from(pushSend)).toHaveLength(1);
    for (const t of [messageScheduled, messageScheduledGroup]) expect(await db.select().from(t)).toEqual([]);
    expect((await audits("message.post"))[0]).toMatchObject({ door: "system", actorId: null, targetId: m!.id, after: { scheduledId: id, writtenBy: casey.id, groupIds: [drumline], files: 1 } });
    expect(await postScheduled(postAt)).toEqual(NONE);
  });

  it("is a step of the wake before the mail and the push, so both go at once, named in its answer only when it did something", async () => {
    await seedScheduled({ writtenBy: casey.id, title: "Now", postAt: new Date(Date.now() - 1000), email: true });
    const jobs = (await runDueJobs()).ran.filter((r) => /^(messages|push)\./.test(r.job));
    expect(jobs.slice(0, 2)).toEqual([{ job: "messages.scheduled", ok: true }, { job: "messages.mail", ok: true }]);
    expect(mail.outbox.map((m) => m.to).sort()).toEqual([FAMILY_A.parent.email, FAMILY_B.parent.email].sort());
    expect(pushes.sent.sort()).toEqual([endpoint("a"), endpoint("b")]);
    expect((await runDueJobs()).ran.map((r) => r.job)).not.toContain("messages.scheduled");
  });

  it("posts without email when the club no longer allows it", async () => {
    await seedScheduled({ writtenBy: casey.id, title: "Quiet", postAt: new Date(Date.now() - 1000), email: true });
    await db.update(setting).set({ value: { emailAllowed: false } }).where(eq(setting.key, MESSAGES_SETTING));
    expect(await postScheduled()).toEqual({ ...NONE, posted: 1 });
    expect((await db.select().from(messageVersion))[0]!.emailed).toBe(false);
    expect(await db.select().from(messageMail)).toEqual([]);
    expect(await db.select().from(pushSend)).toHaveLength(2);
  });

  it("posts once when two wakes come at the same moment, with one set of emails and pushes", async () => {
    const { id } = await seedScheduled({ writtenBy: casey.id, title: "Once", postAt: new Date(Date.now() - 1000), email: true });
    let first!: ReturnType<typeof waited<typeof NONE>>;
    await whileStaffIsLocked(casey.id, async () => {
      first = waited(postScheduled());
      await untilALockIsAwaited(); // it has the message's row, and waits for its writer's
      expect(await postScheduled()).toEqual(NONE);
      expect(first.done).toBe(false);
    });
    expect(await first.p).toEqual({ ...NONE, posted: 1 });
    expect(await scheduledRow(id)).toBeUndefined();
    expect(await db.select().from(clubMessage)).toHaveLength(1);
    expect(await db.select().from(messageMail)).toHaveLength(2);
    expect(await db.select().from(pushSend)).toHaveLength(2);
  });
});

describe("a message that doesn't post", () => {
  const past = () => new Date(Date.now() - 1000);
  const disable = (s: Staff) => db.update(staffUser).set({ status: "disabled" }).where(eq(staffUser.id, s.id));
  const takeRole = (s: Staff) => db.delete(roleAssignment).where(eq(roleAssignment.staffUserId, s.id));

  it("stops with the reason that holds, in the spec's order, told on its page, the list and the staff home, and stays stopped", async () => {
    const lena = await staffWith("lena@club.org", "Lena Left", POST), pat = await staffWith("pat@club.org", "Pat Past", POST);
    const late = new Date(Date.now() - SCHEDULED_LATE_MS - 60_000);
    // Each has every later reason as well as its own.
    const signin = await seedScheduled({ writtenBy: lena.id, title: "S1", groups: [tubas], postAt: late });
    const permission = await seedScheduled({ writtenBy: pat.id, title: "S2", groups: [tubas], postAt: late });
    const groups = await seedScheduled({ writtenBy: casey.id, title: "S3", groups: [tubas], postAt: late });
    const toFamily = await seedScheduled({ writtenBy: dana.id, title: "S4", family: famA, postAt: late });
    const lateOne = await seedScheduled({ writtenBy: casey.id, title: "S5", postAt: late });
    await disable(lena); await takeRole(lena); await takeRole(pat);
    await db.update(clubGroup).set({ active: false, inactiveSince: "2026-01-01" }).where(eq(clubGroup.id, tubas));
    await db.update(family).set({ active: false }).where(eq(family.id, famA));
    expect(await postScheduled()).toEqual({ ...NONE, stopped: 5 });
    asStaff(admin);
    for (const [s, reason, said] of [
      [signin, "signin", "Didn't post: Lena Left can no longer sign in."], [permission, "permission", "Didn't post: Pat Past can no longer post messages."],
      [groups, "groups", "Didn't post: its groups are no longer active."], [toFamily, "family", "Didn't post: the Rivera family is no longer active."],
      [lateOne, "late", "Didn't post: the portal was off at that time."],
    ] as const) {
      expect(await scheduledRow(s.id), reason).toMatchObject({ state: "stopped", reason });
      const shown = await page(ScheduledPage, s.id);
      expect(shown).toContain(said);
      expect(shown).toContain("Was to post ");
      expect(await page(MessagesPage)).toContain(said);
    }
    const home = await page(() => TodayBox({ plugin: [], requests: false, forms: false, shifts: false, events: false, messages: { oneFamily: true } }));
    expect(home).toContain("5 scheduled messages didn't post");
    for (const t of ["S1", "S2", "S3", "S4", "S5"]) expect(home).toContain(t);
    const without = await page(() => TodayBox({ plugin: [], requests: false, forms: false, shifts: false, events: false, messages: { oneFamily: false } }));
    expect(without).toContain("4 scheduled messages didn't post");
    expect(without).not.toContain("S4");
    expect(await page(() => TodayBox({ plugin: [], requests: false, forms: false, shifts: false, events: false, messages: null }))).not.toContain("didn't post");
    const log = await audits("message.schedule.stopped");
    expect(log.map((r) => (r.after as { reason: string }).reason).sort()).toEqual(["family", "groups", "late", "permission", "signin"]);
    expect(log[0]).toMatchObject({ door: "system", targetType: "message_scheduled" });
    // What stopped them comes back: they wait for their writer all the same.
    await db.update(clubGroup).set({ active: true, inactiveSince: null }).where(eq(clubGroup.id, tubas));
    await db.update(family).set({ active: true }).where(eq(family.id, famA));
    expect(await postScheduled()).toEqual(NONE);
    expect(await db.select().from(clubMessage)).toEqual([]);
  });

  it("stops one to a family whose writer lost only that permission", async () => {
    const { id } = await seedScheduled({ writtenBy: dana.id, title: "T", family: famA, postAt: past() });
    await db.delete(roleRule).where(eq(roleRule.pattern, ONE_FAMILY));
    expect(await postScheduled()).toEqual({ ...NONE, stopped: 1 });
    expect(await scheduledRow(id)).toMatchObject({ reason: "permission" });
  });

  it("posts at exactly 24 hours late, and a millisecond after doesn't", async () => {
    const postAt = inHours(-1), due = new Date(postAt.getTime() + SCHEDULED_LATE_MS);
    const edge = await seedScheduled({ writtenBy: casey.id, title: "Edge", postAt }), over = await seedScheduled({ writtenBy: casey.id, title: "Over", postAt: new Date(postAt.getTime() - 1) });
    expect(await postScheduled(due)).toEqual({ ...NONE, posted: 1, stopped: 1 });
    expect(await scheduledRow(edge.id)).toBeUndefined();
    expect(await scheduledRow(over.id)).toMatchObject({ state: "stopped", reason: "late" });
  });

  it("tries one that failed again at each wake, never holding up the next, and after a day says something went wrong", async () => {
    const postAt = inHours(-1);
    const bad = await seedScheduled({ writtenBy: casey.id, title: "Bad", postAt }), good = await seedScheduled({ writtenBy: casey.id, title: "Good", postAt: new Date(postAt.getTime() + 1000) });
    await db.update(messageScheduled).set({ fileIds: [randomUUID()] }).where(eq(messageScheduled.id, bad.id)); // a file that isn't there: its post can't be written
    expect(await postScheduled()).toEqual({ ...NONE, posted: 1, failed: 1 });
    expect(await scheduledRow(good.id)).toBeUndefined();
    expect(await db.select().from(clubMessage)).toHaveLength(1); // nothing half posted
    expect(await scheduledRow(bad.id)).toMatchObject({ state: "waiting", failedAt: expect.any(Date) });
    expect((await runDueJobs()).ran).toContainEqual({ job: "messages.scheduled", ok: false });
    expect(await postScheduled(new Date(postAt.getTime() + SCHEDULED_LATE_MS + 1))).toEqual({ ...NONE, stopped: 1 });
    expect(await scheduledRow(bad.id)).toMatchObject({ state: "stopped", reason: "failed" });
    asStaff(casey);
    expect(await page(ScheduledPage, bad.id)).toContain("Didn't post: something went wrong when it was time.");
    // One that starts working again posts at the next wake.
    const again = await seedScheduled({ writtenBy: casey.id, title: "Again", postAt });
    await db.update(messageScheduled).set({ failedAt: new Date() }).where(eq(messageScheduled.id, again.id));
    expect(await postScheduled()).toEqual({ ...NONE, posted: 1 });
  });

  it("waits again once its writer picks a new time", async () => {
    const { id } = await seedScheduled({ writtenBy: casey.id, title: "Late", postAt: inHours(-30) });
    await postScheduled();
    asStaff(casey);
    expect(await saveScheduledAction(id, draft(at(inHours(-30))))).toMatchObject({ ok: false, errors: ["That time has passed. Choose a later one."] });
    expect(await saveScheduledAction(id, draft())).toMatchObject({ ok: true, posted: false, message: expect.stringContaining("Saved. It posts ") });
    expect(await scheduledRow(id)).toMatchObject({ state: "waiting", reason: null });
    expect(await postScheduled(inHours(3))).toEqual({ ...NONE, posted: 1 });
  });
});

describe("changing one before it posts", () => {
  it("lets its writer change everything, and Now posts it at once as a press does", async () => {
    asStaff(casey);
    const kept = await uploaded("kept.pdf", PDF), out = await uploaded("out.pdf", PDF);
    const id = await schedule(casey, { files: [kept, out] });
    const added = await uploaded("added.pdf", PDF, id), when = inHours(5);
    expect(await saveScheduledAction(id, draft({ title: "Buses leave at 8", audience: "groups", groupIds: [drumline], files: [added, kept], ...at(when) }))).toMatchObject({ ok: true, id, posted: false });
    expect(await scheduledRow(id)).toMatchObject({ title: "Buses leave at 8", audience: "groups", fileIds: [added, kept], postAt: when });
    expect((await db.select({ id: messageFile.id }).from(messageFile)).map((f) => f.id).sort()).toEqual([added, kept].sort());
    expect((await audits("message.schedule.edit"))[0]).toMatchObject({ actorId: casey.id, targetId: id, after: { audience: "groups", groupIds: [drumline], files: 2 } });
    const r = await saveScheduledAction(id, draft({ title: "Leaving now", audience: "groups", groupIds: [drumline], files: [added], day: undefined, time: undefined, postNow: true }));
    expect(r).toMatchObject({ ok: true, posted: true, message: "Posted. Families in the groups you chose can read it in the portal." });
    expect((await db.select().from(clubMessage)).map((m) => m.id)).toEqual([r.ok ? r.id : ""]);
    expect((await db.select({ id: messageFile.id }).from(messageFile)).map((f) => f.id)).toEqual([added]);
    expect((await audits("message.post"))[0]).toMatchObject({ door: "staff", actorId: casey.id, after: { scheduledId: id } });
    expect(await scheduledRow(id)).toBeUndefined();
    expect(await saveScheduledAction(id, draft())).toEqual(GONE);
    expect(await pageOutcome(ScheduledPage as Page, { params: { id } })).toEqual({ notFound: true });
  });

  it("keeps the email choice when the box isn't shown, and takes it when it is", async () => {
    const id = await schedule(casey, { email: true });
    expect(await saveScheduledAction(id, draft({ email: undefined }))).toMatchObject({ ok: true });
    expect((await scheduledRow(id))!.email).toBe(true);
    expect(await saveScheduledAction(id, draft({ email: false }))).toMatchObject({ ok: true });
    expect((await scheduledRow(id))!.email).toBe(false);
  });

  it("is its writer's alone to edit, an Admin included, and its writer's or an Admin's to delete", async () => {
    const id = await schedule(casey), theirs = await schedule(casey, { title: "Another" });
    for (const [who, mayDelete] of [[dana, false], [admin, true]] as const) {
      asStaff(who);
      const shown = await page(ScheduledPage, id);
      expect(shown).toContain("Only Casey Coach, who wrote it, can edit it.");
      expect(shown.includes("Delete this scheduled message")).toBe(mayDelete);
      expect(await pageOutcome(EditScheduledPage as Page, { params: { id } })).toEqual({ redirect: "/refused" });
      expect(await saveScheduledAction(id, draft())).toEqual({ ok: false, errors: ["Only the person who wrote a scheduled message can edit it."] });
      expect(await upload("a.pdf", PDF, id)).toMatchObject({ ok: false });
    }
    asStaff(dana);
    expect(await deleteScheduledAction(id)).toEqual({ ok: false, errors: ["Only the person who wrote it, or an Admin, can delete it."] });
    expect(await db.select().from(messageScheduled)).toHaveLength(2);
    asStaff(admin);
    expect(await deleteScheduledAction(id)).toEqual({ ok: true, message: "Deleted. It won't post." });
    asStaff(casey);
    expect(await page(ScheduledPage, theirs)).toContain("Delete this scheduled message");
    expect(await deleteScheduledAction(theirs)).toMatchObject({ ok: true });
    expect(await deleteScheduledAction(theirs)).toEqual({ ok: false, errors: ["This message has already posted or was deleted."] });
    expect((await audits("message.schedule.delete")).map((r) => [r.actorId, r.permission])).toEqual([[admin.id, "Messages.Delete.ReadWrite"], [casey.id, POST]]);
    expect(await postScheduled(inHours(3))).toEqual(NONE);
  });

  it("refuses an edit and a delete the worker's post was ahead of, and a wake leaves one being changed", async () => {
    const { id } = await seedScheduled({ writtenBy: casey.id, title: "Race", postAt: new Date(Date.now() - 1000) });
    asStaff(casey);
    await db.transaction(async (tx) => {
      await tx.select().from(messageScheduled).where(eq(messageScheduled.id, id)).for("update");
      expect(await postScheduled()).toEqual(NONE);
    });
    let post!: Promise<typeof NONE>, edit!: Promise<unknown>, remove!: Promise<unknown>;
    await whileStaffIsLocked(casey.id, async () => {
      post = postScheduled();
      await untilALockIsAwaited();
      edit = saveScheduledAction(id, draft()); remove = deleteScheduledAction(id);
      await untilALockIsAwaited(15_000, 3);
    });
    expect(await post).toEqual({ ...NONE, posted: 1 });
    expect(await edit).toEqual(GONE);
    expect(await remove).toEqual({ ok: false, errors: ["This message has already posted or was deleted."] });
    expect((await db.select().from(messageVersion)).map((v) => v.title)).toEqual(["Race"]);
  });
});

describe("an edit that comes too late, or whose groups or family are gone", () => {
  it("says it has posted, though the time it still holds has passed too", async () => {
    const postAt = inHours(-1), { id } = await seedScheduled({ writtenBy: casey.id, title: "Out", postAt });
    expect(await postScheduled()).toEqual({ ...NONE, posted: 1 });
    asStaff(casey);
    expect(await saveScheduledAction(id, draft(at(postAt)))).toEqual(GONE);
  });

  it("refuses an inactive group or family in words, saving nothing", async () => {
    const toGroup = await schedule(casey, { audience: "groups", groupIds: [tubas], title: "To tubas" });
    const toFamily = await schedule(dana, { audience: "family", familyId: String(famA), title: "To them" });
    await db.update(clubGroup).set({ active: false, inactiveSince: "2026-01-01" }).where(eq(clubGroup.id, tubas));
    await db.update(family).set({ active: false }).where(eq(family.id, famA));
    const inactive = { ok: false, errors: ["The Rivera family is inactive now, so this message can't be posted."] };
    asStaff(casey);
    expect(await saveScheduledAction(toGroup, draft({ audience: "groups", groupIds: [tubas] }))).toEqual({ ok: false, errors: ["Tubas is inactive now. Untick it, then try again."] });
    asStaff(dana);
    for (const postNow of [false, true]) expect(await saveScheduledAction(toFamily, draft({ audience: "family", familyId: String(famA), postNow }))).toEqual(inactive);
    expect(await scheduleMessageAction(draft({ audience: "family", familyId: String(famA) }))).toEqual(inactive);
    expect((await db.select().from(messageScheduled)).map((s) => s.title).sort()).toEqual(["To them", "To tubas"]);
    expect(await db.select().from(clubMessage)).toEqual([]);
  });
});

describe("a scheduled message's files", () => {
  it("are no other form's to take or remove, go only when an edit is saved without them, and open for staff who may see it", async () => {
    asStaff(casey);
    const file = await uploaded("list.pdf", PDF), id = await schedule(casey, { files: [file] });
    for (const act of [postMessageAction, scheduleMessageAction]) expect(await act(draft({ files: [file] }))).toMatchObject({ ok: false, errors: [expect.stringContaining("no longer here")] });
    await removeHeldFileAction(file);
    expect(await db.select().from(messageFile)).toHaveLength(1);
    const unsaved = await uploaded("draft.pdf", PDF, id);
    asStaff(dana);
    expect((await askFile(file)).status).toBe(200);
    expect((await askFile(unsaved)).status).toBe(404);
    asStaff(casey);
    expect((await askFile(unsaved)).status).toBe(200);
    expect(await removeHeldFileAction(unsaved)).toMatchObject({ ok: true });
    expect((await audits("message.file.remove"))[0]).toMatchObject({ targetId: unsaved, before: { scheduledId: id } });
    expect(await saveScheduledAction(id, draft({ files: [] }))).toMatchObject({ ok: true });
    expect(await db.select().from(messageFile)).toEqual([]);
  });

  it("leave a new message its ten, and count in the 100 MB", async () => {
    asStaff(casey);
    const files: string[] = [];
    for (let i = 0; i < MESSAGE_FILES_MAX; i++) files.push(await uploaded(`f${i}.pdf`, PDF));
    expect(await upload("more.pdf", PDF)).toMatchObject({ ok: false, errors: [expect.stringContaining("at most")] });
    const id = await schedule(casey, { files });
    expect(await upload("more.pdf", PDF)).toMatchObject({ ok: true });
    expect(await saveScheduledAction(id, draft({ files: [...files, await uploaded("eleven.pdf", PDF, id)] }))).toMatchObject({ ok: false });
    await db.update(messageFile).set({ size: 10_485_760 }).where(eq(messageFile.scheduledId, id));
    expect(await upload("over.pdf", PDF)).toEqual({ ok: false, errors: ["Your files waiting to post, scheduled messages' included, come to more than 100 MB. Remove some, or delete a scheduled message, then add this one."] });
  });

  it("outlive the daily clean-up, even one that was waiting as the message was scheduled, but not an upload its edit never saved", async () => {
    asStaff(casey);
    const old = sql`now() - interval '30 hours'`, file = await uploaded("list.pdf", PDF);
    await db.update(messageFile).set({ uploadedAt: old });
    let scheduling!: Promise<{ ok: boolean; id?: string }>, cleaning!: Promise<unknown>;
    await whileStaffIsLocked(casey.id, async () => {
      scheduling = scheduleMessageAction(draft({ files: [file] })); // has the file's row, and waits for its writer's
      await untilALockIsAwaited();
      cleaning = db.transaction((tx) => cleanUp(tx));
      await untilALockIsAwaited(15_000, 2);
    });
    const r = await scheduling;
    await cleaning;
    expect(r.ok).toBe(true);
    const unsaved = await uploaded("draft.pdf", PDF, r.id);
    await db.update(messageFile).set({ uploadedAt: old });
    expect(await db.transaction((tx) => cleanUp(tx))).toMatchObject({ heldMessageFiles: 1 });
    expect((await db.select({ id: messageFile.id }).from(messageFile)).map((f) => f.id)).toEqual([file]);
    expect(unsaved).not.toBe(file);
  });
});

describe("one to a single family", () => {
  it("is there only for staff who may message one family, its writer included, and stays to that family", async () => {
    asStaff(dana);
    const file = await uploaded("receipt.pdf", PDF);
    const id = await schedule(dana, { audience: "family", familyId: String(famA), title: "Trip deposit", files: [file] });
    expect(await page(ScheduledPage, id)).toContain("For the Rivera family · Written by Dana Reyes · Posts ");
    expect((await audits("message.family.read"))[0]).toMatchObject({ actorId: dana.id, targetType: "family", targetId: String(famA), after: { scheduledId: id } });
    for (const o of [{ audience: "everyone", groupIds: [] }, { audience: "family", familyId: String(b.identity.familyId) }]) expect(await saveScheduledAction(id, draft(o))).toEqual(NOT_FROM_PAGE);
    expect(await saveScheduledAction(id, draft({ audience: "family", familyId: String(famA), title: "Trip deposit", files: [file] }))).toMatchObject({ ok: true });

    await db.delete(roleRule).where(eq(roleRule.pattern, ONE_FAMILY));
    for (const who of [dana, casey]) {
      asStaff(who);
      expect(await page(MessagesPage)).not.toContain("Trip deposit");
      for (const p of [ScheduledPage, EditScheduledPage]) expect(await pageOutcome(p as Page, { params: { id } })).toEqual({ notFound: true });
      expect((await askFile(file)).status).toBe(404);
      expect(await deleteScheduledAction(id)).toEqual({ ok: false, errors: ["This message has already posted or was deleted."] });
      expect(await upload("a.pdf", PDF, id)).toEqual(GONE);
    }
    asStaff(casey);
    expect(await scheduleMessageAction(draft({ audience: "family", familyId: String(famA) }))).toEqual(NOT_FROM_PAGE);
    expect((await audits("access.refused")).at(-1)).toMatchObject({ actorId: casey.id, permission: ONE_FAMILY });
    asStaff(admin);
    expect(await page(MessagesPage)).toContain("Trip deposit");
  });

  it("is posted by the worker to that family's guardians alone", async () => {
    await seedScheduled({ writtenBy: dana.id, title: "Trip deposit", family: famA, email: true, postAt: new Date(Date.now() - 1000) });
    expect(await postScheduled()).toEqual({ ...NONE, posted: 1 });
    expect((await db.select().from(clubMessage))[0]).toMatchObject({ audience: "family", familyId: famA, postedBy: dana.id });
    expect((await db.select().from(messageMail)).map((m) => m.address)).toEqual([FAMILY_A.parent.email]);
    expect(await db.select().from(pushSend)).toHaveLength(1);
  });
});

describe("the staff pages", () => {
  it("lists what is scheduled above what has posted, those that didn't first and then the soonest, and nothing when there are none", async () => {
    asStaff(casey);
    expect(await renderPage(MessagesPage as Page)).not.toContain("scheduled-h");
    await seedScheduled({ writtenBy: casey.id, title: "Second week", postAt: inHours(48) });
    await seedScheduled({ writtenBy: dana.id, title: "First week", postAt: inHours(24), groups: [drumline] });
    await seedScheduled({ writtenBy: casey.id, title: "Missed", postAt: inHours(-30) });
    await postScheduled();
    const list = await page(MessagesPage);
    for (const said of ["Scheduled", "Written by Dana Reyes", "For Drumline", "New message", "No messages yet"]) expect(list).toContain(said);
    asStaff(casey);
    expect(await postMessageAction(draft({ title: "Already out" }))).toMatchObject({ ok: true });
    const both = await page(MessagesPage), places = ["Missed", "First week", "Second week", "Already out"].map((t) => both.indexOf(t));
    expect(Math.min(...places)).toBeGreaterThan(-1);
    expect(places).toEqual([...places].sort((x, y) => x - y));
  });

  it("offers when to post on a new message and fills in the edit, but never on a posted message's edit", async () => {
    asStaff(casey);
    const made = await page(NewMessagePage);
    for (const said of ["When to post", "Now", "At a day and time"]) expect(made).toContain(said);
    const when = inHours(26), id = await schedule(casey, at(when)), edit = await renderPage(EditScheduledPage as Page, { params: { id } });
    for (const said of [`value="${at(when).day}"`, `value="${at(when).time}"`, 'value="Buses leave at 7"', "Save changes"]) expect(edit).toContain(said);
    const posted = await postMessageAction(draft());
    const { default: EditMessagePage } = await import("@/app/staff/(app)/messages/[id]/edit/page");
    expect(await page(EditMessagePage, posted.ok ? posted.id : "")).not.toContain("When to post");
  });
});
