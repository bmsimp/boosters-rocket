import { describe, it, expect, beforeEach } from "vitest";
import { asParent, renderPage, withoutIds } from "../helpers/signed-in";
import { createHash, createHmac } from "node:crypto";
import { and, asc, eq, inArray, like } from "drizzle-orm";
import { env } from "@/env";
import { db } from "@/lib/db/client";
import { auditLog, calendarFeed, clubEvent, family, guardian, parent, parentAuthSession, rateLimitEvent, clubGroupMember, requirement, student, volunteerEvent, volunteerShift } from "@/lib/db/schema";
import { GET } from "@/app/api/calendar/[file]/route";
import CalendarPage from "@/app/(parent)/calendar/page";
import { makeCalendarLinkAction, removeCalendarLinkAction } from "@/app/(parent)/calendar/actions";
import { endPersonFeeds, hashFeedToken, myFeedAddress } from "@/lib/calendar/feed";
import { setCalendarFeedsAllowed } from "@/lib/settings/calendar";
import { RATE_LIMITS } from "@/lib/parents/rate-limit";
import { feedFile } from "@/lib/calendar/ics";
import type { ClubItem } from "@/lib/calendar/my-calendar";
import { closeMembership } from "@/lib/parents/membership";
import { clubToday } from "@/lib/settings/club";
import { daysAfter } from "@/lib/volunteer/clock";
import { BAND_CAMP, TRIP_DEPOSIT } from "../helpers/season";
import { resetDb } from "../helpers/db";
import { seedParentSettings, SIGNINS_ON } from "../helpers/roster-cache";
import { FAMILY_A, FAMILY_B, seedTwoFamilies, type SeededParent } from "../helpers/parent";

/**
 * A family's private calendar link (the calendar spec, section 5; slice C3), the one place family data leaves the
 * portal without a sign-in. A link answers its own family's items alone, never a staff note; every refusal is the same
 * 404 byte for byte; the token is looked up by its keyed hash only; and the limits hold.
 */
const IP = "198.51.100.23";
const ADMIN = { actor: { door: "staff" as const, id: null, label: "admin@club.example" }, ip: null };

async function fetchFeed(file: string, ip: string | null = IP): Promise<Response> {
  const headers = new Headers();
  if (ip) headers.set(env.CLIENT_IP_HEADER, ip);
  return GET(new Request(`http://localhost/api/calendar/${encodeURIComponent(file)}`, { headers }), { params: Promise.resolve({ file }) });
}
const fileOf = (p: SeededParent) => `${p.calendar!.feed!.token}.ics`;

/** A whole answer, as a calendar service gets it: status, every header, the bytes. */
async function whole(r: Response) {
  return { status: r.status, headers: [...r.headers.entries()].sort(), body: await r.text() };
}

/**
 * A calendar file's words, for a check that an amount is absent: long lines unfolded, and its times (DTSTAMP is the
 * moment it was written), uuids and hashed UIDs blanked, any of which can hold "4000" by chance.
 */
const feedWords = (body: string): string => withoutIds(body.replace(/\r\n /g, ""))
  .replace(/\b\d{8}T\d{6}Z?\b/g, "<time>").replace(/\bdue-[0-9a-f]{32}@/g, "due-<hash>@");
const AMOUNT = /\$\s?\d|\b40\.00\b|4000/;

let a: SeededParent, b: SeededParent;
let refusal: Awaited<ReturnType<typeof whole>>;
beforeEach(async () => {
  await resetDb();
  ({ a, b } = await seedTwoFamilies());
  // The season's two payments due within the link's window (one tracked by hand, $40 each), and the shared shift on a
  // day the link reaches, so its file holds due dates and sign-ups for each family too.
  const today = await clubToday();
  await db.update(requirement).set({ dueOn: daysAfter(today, 6) }).where(inArray(requirement.title, [TRIP_DEPOSIT, BAND_CAMP]));
  const [shift] = await db.select({ eventId: volunteerShift.eventId }).from(volunteerShift).where(eq(volunteerShift.id, a.volunteer!.shiftId));
  await db.update(volunteerEvent).set({ onDate: daysAfter(today, 3) }).where(eq(volunteerEvent.id, shift!.eventId));
  refusal = await whole(await fetchFeed(`${"x".repeat(43)}.ics`, "192.0.2.200"));
});

describe("a link answers its own family's calendar and nothing else", () => {
  it("gives family A its items, with the headers a calendar file needs, and nothing of family B or any staff note", async () => {
    const r = await fetchFeed(fileOf(a));
    expect(r.status).toBe(200);
    expect(Object.fromEntries(r.headers.entries())).toEqual({
      "cache-control": "no-store", "referrer-policy": "no-referrer", "x-robots-tag": "noindex", "x-content-type-options": "nosniff",
      "content-type": "text/calendar; charset=utf-8", "content-disposition": 'inline; filename="calendar.ics"',
    });
    const body = await r.text();
    expect(body).toMatch(/^BEGIN:VCALENDAR\r\n/);
    for (const words of a.calendar!.page) expect(body).toContain(words);
    expect(body).toContain(`UID:club-event-${a.calendar!.groupEventId}@booster-rocket`);
    for (const m of b.markers) expect(body, `B's ${m}`).not.toContain(m);
    for (const note of [...a.season!.staffOnly, ...b.season!.staffOnly]) expect(body, note).not.toContain(note);
    // Not even its own token: the file names nothing a stranger could fetch it again with.
    expect(body).not.toContain(a.calendar!.feed!.token);
    // Its due dates and sign-ups, a payment's in its words alone: never an amount.
    expect(body).toContain(`SUMMARY:Payment due: ${TRIP_DEPOSIT}`);
    expect(body).toContain(`SUMMARY:Payment due: ${BAND_CAMP}`);
    expect(body).toMatch(/SUMMARY:[^\r\n]*signed up: /); // its own place on the shared shift, by whoever of the family holds it
    expect(feedWords(body)).not.toMatch(AMOUNT);
  });

  it("the check for an amount passes over times and ids, and finds one in an event's words", () => {
    const file = (over: Partial<ClubItem>, stamp = "2026-12-23T12:00:00Z") => feedFile([{
      type: "club", id: "0b6f1c8e-2b8a-4f0e-9a51-1f2d3c4b5a69", title: "Rehearsal", kind: "practice", kindWords: "Practice", place: "Band hall", details: "",
      forWords: "Everyone", cancelled: false, cancelWords: null, revision: 0, startsOn: "2027-01-05", endsOn: "2027-01-05", allDay: true, startsAt: null, endsAt: null, ...over,
    }], { clubName: "Test Boosters", timeZone: "America/Chicago", appUrl: "https://portal.example.org", stamp: new Date(stamp) });
    expect(file({})).not.toMatch(AMOUNT);
    for (const chance of [file({}, "2026-12-23T14:00:05Z"), file({ id: "0b6f1c8e-2b8a-4000-9a51-1f2d3c4b5a69" })]) {
      expect(chance).toMatch(AMOUNT);
      expect(feedWords(chance)).not.toMatch(AMOUNT);
    }
    expect(feedWords(`UID:due-${"4000".repeat(8)}@booster-rocket\r\n`)).not.toMatch(AMOUNT);
    // An amount in the words is found, even on a line long enough to be folded in the middle of it.
    for (const details of ["Bring $40", "Bring 40.00 in cash", "Owes 4000", ...Array.from({ length: 12 }, (_, n) => `${"x".repeat(40 + n)} 4000`)]) {
      expect(feedWords(file({ details })), details).toMatch(AMOUNT);
    }
  });

  it("gives family B its own, and nothing of A", async () => {
    const body = await (await fetchFeed(fileOf(b))).text();
    for (const words of b.calendar!.page) expect(body).toContain(words);
    expect(body).toContain(`SUMMARY:Payment due: ${TRIP_DEPOSIT}`);
    expect(body).toMatch(/SUMMARY:You're signed up/);
    for (const m of a.markers) expect(body, `A's ${m}`).not.toContain(m);
    for (const note of [...a.season!.staffOnly, ...b.season!.staffOnly]) expect(body, note).not.toContain(note);
  });

  it("keeps no header that names a family, a student or staff text", async () => {
    const r = await fetchFeed(fileOf(a));
    const headers = [...r.headers.values()].join("\n");
    for (const m of [...a.markers, ...b.markers]) expect(headers).not.toContain(m);
  });
});

describe("every refusal is the same answer", () => {
  const same = async (file: string, ip: string | null = IP) => expect(await whole(await fetchFeed(file, ip))).toEqual(refusal);

  it("answers an unknown token, a malformed address and a near miss alike", async () => {
    expect(refusal.status).toBe(404);
    expect(refusal.body).toBe("Not found");
    const token = a.calendar!.feed!.token;
    const nearMiss = `${token.slice(0, -1)}${token.endsWith("A") ? "B" : "A"}.ics`;
    for (const file of ["", "calendar.ics", token, `${token}.ics.ics`, `${token}x.ics`, `${token.slice(1)}.ics`, nearMiss, `../${token}.ics`]) await same(file);
  });

  it("answers a replaced link the same, while the new one works", async () => {
    asParent(a.identity);
    expect(await makeCalendarLinkAction()).toMatchObject({ ok: true, message: "Your new link is ready. Add it to your calendar again." });
    await same(fileOf(a));
    const now = (await myFeedAddress(a.identity))!;
    expect(now).not.toContain(a.calendar!.feed!.token);
    expect((await fetchFeed(now.split("/").at(-1)!)).status).toBe(200);
  });

  it("answers a link turned off the same", async () => {
    asParent(a.identity);
    expect(await removeCalendarLinkAction()).toEqual({ ok: true, message: "Your link is off. Calendars using it stop updating." });
    await same(fileOf(a));
    expect(await myFeedAddress(a.identity)).toBeNull();
    expect((await fetchFeed(fileOf(b))).status).toBe(200);
  });

  it("answers the same while the person is blocked, and again once unblocked", async () => {
    await db.update(parent).set({ blocked: true }).where(eq(parent.id, a.identity.parentId));
    await same(fileOf(a));
    await db.update(parent).set({ blocked: false }).where(eq(parent.id, a.identity.parentId));
    expect((await fetchFeed(fileOf(a))).status).toBe(200);
  });

  it("answers the same while the club has calendar links off, and the same links work again once on", async () => {
    await setCalendarFeedsAllowed(false, ADMIN);
    await same(fileOf(a));
    await same(fileOf(b));
    await setCalendarFeedsAllowed(true, ADMIN);
    expect((await fetchFeed(fileOf(a))).status).toBe(200);
  });

  it("answers the same for a closed guardian row, an inactive family and parent sign-ins off", async () => {
    await db.update(guardian).set({ status: "disabled" }).where(eq(guardian.parentId, a.identity.parentId));
    await same(fileOf(a));
    expect((await fetchFeed(fileOf(b))).status).toBe(200);
    await db.update(family).set({ active: false }).where(eq(family.id, b.identity.familyId));
    await same(fileOf(b));
    await db.update(family).set({ active: true }).where(eq(family.id, b.identity.familyId));
    await seedParentSettings({ ...SIGNINS_ON, signin: false });
    await same(fileOf(b));
  });

  it("ends the link for good when the person's guardian row in the family is closed: a reinstate doesn't bring it back", async () => {
    await db.transaction(async (tx) => {
      const [row] = await tx.select().from(guardian).where(and(eq(guardian.parentId, a.identity.parentId), eq(guardian.familyId, a.identity.familyId))).for("update");
      await closeMembership(tx, row!, { reason: "removed", actor: { door: "staff", id: null, label: "admin@club.example" } });
    });
    await same(fileOf(a));
    await db.update(guardian).set({ status: "active", disabledReason: null }).where(eq(guardian.parentId, a.identity.parentId));
    await same(fileOf(a));
    expect(await db.select().from(calendarFeed).where(eq(calendarFeed.parentId, a.identity.parentId))).toEqual([]);
    expect((await db.select().from(auditLog).where(eq(auditLog.action, "parent.access.ended")))[0]!.after).toMatchObject({ calendarLinksEnded: 1 });
  });

  it("answers the same once an Admin's reset of the person has ended their links", async () => {
    expect(await db.transaction((tx) => endPersonFeeds(a.identity.parentId, tx))).toBe(1);
    await same(fileOf(a));
    expect((await fetchFeed(fileOf(b))).status).toBe(200);
  });
});

/** A file's events by UID: each one's SUMMARY, SEQUENCE and LAST-MODIFIED, the long lines unfolded. */
function eventsOf(body: string): Map<string, { summary: string; sequence: number; modified: string | null }> {
  const out = new Map<string, { summary: string; sequence: number; modified: string | null }>();
  for (const block of body.replace(/\r\n /g, "").split("BEGIN:VEVENT").slice(1)) {
    const field = (name: string) => new RegExp(`\\r\\n${name}(?:;[^:\\r\\n]*)?:([^\\r\\n]*)`).exec(`\r\n${block}`)?.[1] ?? null;
    out.set(field("UID")!, { summary: field("SUMMARY")!, sequence: Number(field("SEQUENCE")), modified: field("LAST-MODIFIED") });
  }
  return out;
}
const feedEvents = async (p: SeededParent) => eventsOf(await (await fetchFeed(fileOf(p))).text());
const uidOf = (events: Map<string, { summary: string }>, summary: string) => [...events].find(([, e]) => e.summary === summary)?.[0];

describe("a renamed or moved item replaces the copy a calendar app holds", () => {
  it("gives every item a SEQUENCE, and every one of the portal's own a LAST-MODIFIED", async () => {
    const all = [...(await feedEvents(a))];
    // A plugin's date (QuickBooks' invoices, slice C6) has no time of change from its plugin: a SEQUENCE alone.
    expect(all.filter(([uid]) => uid.startsWith("plugin-")).every(([, e]) => e.sequence === 0 && e.modified === null)).toBe(true);
    const events = all.filter(([uid]) => !uid.startsWith("plugin-")).map(([, e]) => e);
    expect(events.length).toBeGreaterThan(3);
    for (const e of events) {
      expect(Number.isInteger(e.sequence) && e.sequence >= 0, e.summary).toBe(true);
      expect(e.modified, e.summary).toMatch(/^\d{8}T\d{6}Z$/);
    }
  });

  it("keeps a season due date's UID when staff rename it and move its day, its SEQUENCE gone up, the old title gone", async () => {
    const before = await feedEvents(a);
    const uid = uidOf(before, `Payment due: ${TRIP_DEPOSIT}`)!;
    expect(uid).toMatch(/^due-[0-9a-f]{32}@booster-rocket$/);
    const today = await clubToday();
    // As the season's setup saves it: a new title and day, and its updated_at.
    await db.update(requirement).set({ title: "Spring trip deposit", dueOn: daysAfter(today, 8), updatedAt: new Date(Date.now() + 90_000) }).where(eq(requirement.title, TRIP_DEPOSIT));
    const after = await feedEvents(a);
    expect(after.get(uid)).toMatchObject({ summary: "Payment due: Spring trip deposit" });
    expect(after.get(uid)!.sequence).toBeGreaterThan(before.get(uid)!.sequence);
    expect(after.get(uid)!.modified).not.toBe(before.get(uid)!.modified);
    expect(uidOf(after, `Payment due: ${TRIP_DEPOSIT}`)).toBeUndefined();
    expect(after.size).toBe(before.size);
  });

  it("raises a club event's and a sign-up's SEQUENCE with their revisions, a cancel one more, under the same UIDs", async () => {
    const before = await feedEvents(a);
    const clubUid = `club-event-${a.calendar!.everyoneId}@booster-rocket`;
    const signupUid = [...before.keys()].find((k) => k.startsWith("volunteer-signup-"))!;
    expect(before.get(clubUid)!.sequence).toBe(0);
    const [{ revision }] = await db.select({ revision: volunteerShift.revision }).from(volunteerShift).where(eq(volunteerShift.id, a.volunteer!.shiftId)) as [{ revision: number }];
    expect(before.get(signupUid)!.sequence).toBe(revision);
    const later = new Date(Date.now() + 90_000);
    await db.update(clubEvent).set({ title: "Season opener", revision: 1, updatedAt: later }).where(eq(clubEvent.id, a.calendar!.everyoneId));
    await db.update(volunteerShift).set({ role: "Snack bar", revision: revision + 1, updatedAt: later }).where(eq(volunteerShift.id, a.volunteer!.shiftId));
    let after = await feedEvents(a);
    expect(after.get(clubUid)).toEqual({ summary: "Season opener", sequence: 1, modified: later.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "") });
    expect(after.get(signupUid)!.summary).toMatch(/signed up: Snack bar$/);
    expect(after.get(signupUid)!.sequence).toBe(revision + 1);
    // Cancelled: one more than its revision, as the cancel's email gives it, so the feed is never behind the mail.
    const [{ by }] = await db.select({ by: clubEvent.createdBy }).from(clubEvent).where(eq(clubEvent.id, a.calendar!.everyoneId)) as [{ by: string }];
    await db.update(clubEvent).set({ cancelledAt: new Date(), cancelledBy: by }).where(eq(clubEvent.id, a.calendar!.everyoneId));
    after = await feedEvents(a);
    expect(after.get(clubUid)).toMatchObject({ summary: "Cancelled: Season opener", sequence: 2 });
  });

  // Issue #471: the file names only the groups the family's own students are in, so its words can change with no change
  // to the event. The UID stays, once, its SEQUENCE no lower and its DTSTAMP the time
  // of writing, which is what replaces a copy.
  it("keeps an event for two groups under its one UID as its words change with the family's groups", async () => {
    const uid = `UID:club-event-${a.calendar!.sharedEventId}@booster-rocket`;
    const block = async () => {
      const body = (await (await fetchFeed(fileOf(a))).text()).replace(/\r\n /g, ""), mine = body.split("BEGIN:VEVENT").filter((e) => e.includes(uid));
      expect(mine).toHaveLength(1);
      return { words: /DESCRIPTION:([^\r\n]*)/.exec(mine[0]!)![1]!, sequence: Number(/SEQUENCE:(\d+)/.exec(mine[0]!)![1]), stamp: /DTSTAMP:(\w+)/.exec(mine[0]!)![1]! };
    };
    const before = await block();
    expect(before.words).toBe("Practice\\, for Quillfeather ensemble");
    const [mine] = await db.select({ studentId: clubGroupMember.studentId }).from(clubGroupMember).where(eq(clubGroupMember.groupId, a.calendar!.groupId));
    await db.insert(clubGroupMember).values({ groupId: b.calendar!.groupId, studentId: mine!.studentId });
    const after = await block();
    expect(after.words).toBe("Practice\\, for Quillfeather ensemble\\, Wrenhallow ensemble");
    expect(after.sequence).toBeGreaterThanOrEqual(before.sequence);
    expect(after.stamp >= before.stamp).toBe(true);
  });

  it("names a due date by no id, and shares a UID with family B only for what both see in the same words", async () => {
    const [bodyA, bodyB] = await Promise.all([fetchFeed(fileOf(a)).then((r) => r.text()), fetchFeed(fileOf(b)).then((r) => r.text())]);
    const ids = [...(await db.select({ id: requirement.id }).from(requirement)).map((r) => r.id), ...(await db.select({ id: student.id }).from(student)).map((s) => String(s.id))];
    for (const id of ids) {
      expect(bodyA).not.toContain(id);
      expect(bodyB).not.toContain(id);
    }
    const ea = eventsOf(bodyA), eb = eventsOf(bodyB);
    // A plugin's item is named by its own record (an invoice's id in the books), never the portal's.
    const shared = [...ea.keys()].filter((uid) => eb.has(uid) && !uid.startsWith("plugin-"));
    expect(shared.length).toBeGreaterThan(0);
    for (const uid of shared) {
      expect(ea.get(uid)!.summary).toBe(eb.get(uid)!.summary);
      for (const s of [...FAMILY_A.students, ...FAMILY_B.students]) expect(ea.get(uid)!.summary).not.toContain(s.name);
    }
  });
});

// A guess can't be helped by timing: the address's token is never compared with anything, only its keyed hash looked up
// by an index's equality, so how long a lookup takes depends on a value the guesser can't work out. These hold that.
describe("the token is looked up by its keyed hash alone", () => {
  it("stores neither the token nor an unkeyed hash of it, only the keyed one and a seal", async () => {
    const token = a.calendar!.feed!.token;
    const [row] = await db.select().from(calendarFeed).where(eq(calendarFeed.id, a.calendar!.feed!.id));
    expect(row!.tokenHash).toBe(createHmac("sha256", env.BETTER_AUTH_SECRET).update(`calendar-feed:${token}`).digest("hex"));
    expect(row!.tokenHash).not.toBe(createHash("sha256").update(token).digest("hex"));
    expect(JSON.stringify(row)).not.toContain(token);
    expect(row!.tokenCiphertext).not.toContain(token);
  });

  it("finds a link by nothing but its hash: a row whose hash names another token answers that token, not its own", async () => {
    const other = "b".repeat(43);
    await db.update(calendarFeed).set({ tokenHash: hashFeedToken(other) }).where(eq(calendarFeed.id, a.calendar!.feed!.id));
    expect((await fetchFeed(fileOf(a))).status).toBe(404);
    expect((await fetchFeed(`${other}.ics`)).status).toBe(200);
  });

  it("shows a guardian no link that would answer nothing: one whose token no longer gives its hash (the server secret replaced)", async () => {
    expect(await myFeedAddress(a.identity)).toContain(a.calendar!.feed!.token);
    await db.update(calendarFeed).set({ tokenHash: hashFeedToken("c".repeat(43)) }).where(eq(calendarFeed.id, a.calendar!.feed!.id));
    expect(await myFeedAddress(a.identity)).toBeNull();
  });

  it("never writes a token or its hash to the audit log", async () => {
    asParent(a.identity);
    await makeCalendarLinkAction();
    await removeCalendarLinkAction();
    await makeCalendarLinkAction();
    const now = (await myFeedAddress(a.identity))!.split("/").at(-1)!.replace(/\.ics$/, "");
    const rows = JSON.stringify(await db.select().from(auditLog));
    for (const t of [a.calendar!.feed!.token, now]) {
      expect(rows).not.toContain(t);
      expect(rows).not.toContain(hashFeedToken(t));
    }
  });
});

describe("the limits", () => {
  const audits = () => db.select().from(auditLog).where(eq(auditLog.action, "calendar.feed.refused")).orderBy(asc(auditLog.id));
  const fill = (kind: string, subject: string, n: number) =>
    db.insert(rateLimitEvent).values(Array.from({ length: n }, () => ({ kind, subject, at: new Date() })));

  it("answers a link 60 times an hour, then the same refusal, audited once with no person and no token", async () => {
    const hash = hashFeedToken(a.calendar!.feed!.token);
    await fill("calendar_feed_token", hash, RATE_LIMITS.calendar_feed_token.max - 1);
    expect((await fetchFeed(fileOf(a))).status).toBe(200);
    expect(await whole(await fetchFeed(fileOf(a)))).toEqual(refusal);
    expect(await whole(await fetchFeed(fileOf(a)))).toEqual(refusal);
    const rows = await audits();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ door: "system", actorId: null, targetType: null, targetId: null, after: { code: "link_limit" } });
    expect(JSON.stringify(rows)).not.toContain(hash);
    // Another family's link, fetched from the same address, is untouched.
    expect((await fetchFeed(fileOf(b))).status).toBe(200);
  });

  it("counts only misses against an IP address, and once full refuses misses alone: a live link from that address is still answered", async () => {
    for (let i = 0; i < 3; i++) expect((await fetchFeed(fileOf(a), "203.0.113.9")).status).toBe(200);
    expect(await db.select().from(rateLimitEvent).where(and(eq(rateLimitEvent.kind, "calendar_feed_miss_ip"), eq(rateLimitEvent.subject, "203.0.113.9")))).toHaveLength(0);
    await fetchFeed(`${"q".repeat(43)}.ics`, "203.0.113.9");
    expect(await db.select().from(rateLimitEvent).where(and(eq(rateLimitEvent.kind, "calendar_feed_miss_ip"), eq(rateLimitEvent.subject, "203.0.113.9")))).toHaveLength(1);

    await fill("calendar_feed_miss_ip", IP, RATE_LIMITS.calendar_feed_miss_ip.max - 1);
    const misses = () => db.select().from(rateLimitEvent).where(and(eq(rateLimitEvent.kind, "calendar_feed_miss_ip"), eq(rateLimitEvent.subject, IP)));
    expect(await whole(await fetchFeed(`${"z".repeat(43)}.ics`))).toEqual(refusal); // the last miss the window holds
    expect(await misses()).toHaveLength(RATE_LIMITS.calendar_feed_miss_ip.max);
    expect(await whole(await fetchFeed(`${"y".repeat(43)}.ics`))).toEqual(refusal); // refused, counted no more, audited
    expect(await whole(await fetchFeed(`${"w".repeat(43)}.ics`))).toEqual(refusal); // and again, not audited again
    expect(await misses()).toHaveLength(RATE_LIMITS.calendar_feed_miss_ip.max);
    expect((await audits()).map((r) => r.after)).toEqual([{ code: "ip_limit" }]);
    expect((await audits())[0]).toMatchObject({ actorId: null, targetId: null, ip: IP });
    // A calendar service's shared fetcher is never shut out of the live links it holds.
    expect((await fetchFeed(fileOf(a))).status).toBe(200);
    expect((await fetchFeed(fileOf(b))).status).toBe(200);
    expect((await fetchFeed(fileOf(a), null)).status).toBe(200);
  });
});

describe("Add to my calendar, the guardian's presses", () => {
  const feedAudits = () => db.select().from(auditLog).where(like(auditLog.action, "calendar.feed.%")).orderBy(asc(auditLog.id));

  it("makes, replaces and turns off the session's own link, each audited naming the family and the person", async () => {
    await db.delete(calendarFeed).where(eq(calendarFeed.parentId, a.identity.parentId));
    asParent(a.identity);
    expect(await makeCalendarLinkAction()).toEqual({ ok: true, message: "Your link is ready." });
    expect(await makeCalendarLinkAction()).toMatchObject({ ok: true });
    expect(await removeCalendarLinkAction()).toMatchObject({ ok: true });
    expect(await removeCalendarLinkAction()).toMatchObject({ ok: true });
    const rows = await feedAudits();
    expect(rows.map((r) => r.action)).toEqual(["calendar.feed.create", "calendar.feed.replace", "calendar.feed.remove"]);
    for (const r of rows) expect(r).toMatchObject({ door: "parent", actorId: a.identity.parentId, targetType: "family", targetId: String(a.identity.familyId), after: { parentId: a.identity.parentId } });
  });

  it("reads nothing the browser sends: B's ids in every argument change nothing of B", async () => {
    const before = await db.select().from(calendarFeed).where(eq(calendarFeed.parentId, b.identity.parentId));
    asParent(a.identity);
    const sneak = [b.identity.familyId, b.identity.parentId, b.calendar!.feed!.id, b.calendar!.feed!.token];
    await (makeCalendarLinkAction as unknown as (...x: unknown[]) => Promise<unknown>)(...sneak);
    await (removeCalendarLinkAction as unknown as (...x: unknown[]) => Promise<unknown>)(...sneak);
    expect(await db.select().from(calendarFeed).where(eq(calendarFeed.parentId, b.identity.parentId))).toEqual(before);
    expect((await fetchFeed(fileOf(b))).status).toBe(200);
    expect(JSON.stringify(await feedAudits())).not.toContain(String(b.identity.familyId));
  });

  it("refuses a press from a session that has ended, or a person blocked, and changes nothing", async () => {
    const before = await db.select().from(calendarFeed);
    asParent(a.identity);
    await db.update(parent).set({ blocked: true }).where(eq(parent.id, a.identity.parentId));
    for (const press of [makeCalendarLinkAction, removeCalendarLinkAction]) expect(await press()).toMatchObject({ ok: false });
    await db.update(parent).set({ blocked: false }).where(eq(parent.id, a.identity.parentId));
    await db.delete(parentAuthSession).where(eq(parentAuthSession.id, a.identity.sessionId));
    for (const press of [makeCalendarLinkAction, removeCalendarLinkAction]) expect(await press()).toMatchObject({ ok: false });
    expect(await db.select().from(calendarFeed)).toEqual(before);
    expect(await feedAudits()).toEqual([]);
  });

  it("refuses a new link while the club has links off, and turning one off still works", async () => {
    await setCalendarFeedsAllowed(false, ADMIN);
    asParent(a.identity);
    expect(await makeCalendarLinkAction()).toEqual({ ok: false, errors: ["Your club has turned calendar links off for now."] });
    expect(await removeCalendarLinkAction()).toMatchObject({ ok: true });
  });

  it("holds a guardian to 10 presses an hour, the first refusal audited", async () => {
    asParent(a.identity);
    for (let i = 0; i < RATE_LIMITS.calendar_link_parent.max; i++) expect(await makeCalendarLinkAction()).toMatchObject({ ok: true });
    expect(await makeCalendarLinkAction()).toEqual({ ok: false, errors: ["That's a lot of changes to your link in a short time. Try again in an hour."] });
    expect((await feedAudits()).filter((r) => r.action === "calendar.feed.refused")).toHaveLength(1);
  });

  it("shows A's page its own link alone, and no link while the club has them off", async () => {
    asParent(a.identity);
    const html = await renderPage(CalendarPage, { searchParams: { add: "calendar" } });
    expect(html).toContain("Add the family&#x27;s calendar to your phone");
    expect(html).toContain(a.calendar!.feed!.token);
    expect(html).toContain("Copy the link");
    expect(html).not.toContain(b.calendar!.feed!.token);
    await setCalendarFeedsAllowed(false, ADMIN);
    const off = await renderPage(CalendarPage, { searchParams: { add: "calendar" } });
    expect(off).not.toContain(a.calendar!.feed!.token);
    expect(off).toContain("Your club has turned calendar links off for now.");
  });
});
