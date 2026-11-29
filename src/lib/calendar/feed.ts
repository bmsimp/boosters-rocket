// Privacy: a family's private calendar link (the calendar spec, section 5; slice C3). The one place family data leaves
// the portal without a sign-in, so everything about it is here, in parent code (PARENT_CODE_ELSEWHERE in
// tests/integration/page-guards.test.ts): it imports nothing staff-only.
//
// A link is one guardian's for one family (`calendar_feed`, one row per guardian and family). Its token is 32 random
// bytes, base64url, that live only in its address; the row keeps its keyed hash, the one thing a fetch looks it up
// by, so the lookup is an index's equality on a value an outsider can't work out, never a comparison with the token,
// and its time says nothing about how near a guess came. The token itself is kept sealed for showing again to its own
// guardian. Neither is ever written to an audit row or a log line.
//
// A fetch answers the family's calendar from the one reader (myCalendar(), ./my-calendar.ts), for the family and
// guardian the row names and nothing the address says besides the token, only while all of these stand, each read
// again at every fetch: the row, the club's switch (calendarFeedsAllowed()), parent sign-ins on, the person not
// blocked, the family's record active and a guardian row of the person in the family that counts at the gate
// (guardianRowCounts()). Every refusal is the same answer.
import "server-only";
import { createHmac, randomBytes } from "node:crypto";
import { and, count, eq, gt, sql } from "drizzle-orm";
import { env } from "@/env";
import { db, type Tx } from "@/lib/db/client";
import { calendarFeed, guardian, parent, parentAuthSession } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { secretBox, SecretBoxError } from "@/lib/crypto/secret-box";
import type { AppFamilyId } from "@/lib/families/ids";
import { activeFamilyOf } from "@/lib/families/session-family";
import { guardianRowCounts, studentsRuleInForce } from "@/lib/parents/sessions";
import { getParentSettings, parentDoorClosed } from "@/lib/parents/settings";
import { takeRateLimit } from "@/lib/parents/rate-limit";
import { calendarFeedsAllowed } from "@/lib/settings/calendar";
import { clubToday, getClubSettings } from "@/lib/settings/club";
import { daysAfter } from "@/lib/volunteer/clock";
import { feedFile } from "./ics";
import { myCalendar } from "./my-calendar";

/** How many random bytes a token holds, and the address's last part: the token in base64url (43 characters), then `.ics`. */
export const FEED_TOKEN_BYTES = 32;
const FEED_FILE = /^([A-Za-z0-9_-]{43})\.ics$/;
/** What a link answers: from 30 days back to a year ahead of the club's today. */
export const FEED_DAYS_BACK = 30;
export const FEED_DAYS_AHEAD = 365;

/** A token's keyed hash: HMAC-SHA256 with the server secret over a string that names its purpose, as a sign-in link's is. */
export const hashFeedToken = (token: string): string =>
  createHmac("sha256", env.BETTER_AUTH_SECRET).update(`calendar-feed:${token}`).digest("hex");

/** What binds a sealed token to its row: the table, the row's id, its family and its person. */
const feedAad = (id: string, familyId: AppFamilyId, parentId: string) => `calendar_feed:${id}:${String(familyId)}:${parentId}`;

/** A row's token columns for `token` (its keyed hash and its seal, bound to the row), and nothing that holds it in plain text. */
export function feedTokenColumns(id: string, familyId: AppFamilyId, parentId: string, token: string) {
  const sealed = secretBox().seal(token, feedAad(id, familyId, parentId));
  return { tokenHash: hashFeedToken(token), tokenCiphertext: sealed.ciphertext, tokenKeyId: sealed.keyId };
}

/** A new token: 32 random bytes, base64url. */
export const newFeedToken = (): string => randomBytes(FEED_TOKEN_BYTES).toString("base64url");

/** The link's address, from the portal's own (APP_URL). */
export const feedAddress = (token: string): string => `${env.APP_URL.replace(/\/+$/, "")}/api/calendar/${token}.ics`;

/** Whose link: the session's family and person, never anything a page sends. */
export type FeedOwner = { familyId: AppFamilyId; parentId: string };

/**
 * The guardian's own link for this family, opened from its seal, or null when they have none, when its seal can't be
 * opened (the portal's key replaced without the old one kept), or when the token no longer gives the row's hash (the
 * server secret replaced): a link that would answer nothing is never shown, and Make my calendar link makes a new one
 * over it.
 */
export async function myFeedAddress(who: FeedOwner): Promise<string | null> {
  const [row] = await db.select().from(calendarFeed).where(and(eq(calendarFeed.familyId, who.familyId), eq(calendarFeed.parentId, who.parentId)));
  if (!row) return null;
  try {
    const token = secretBox().open({ ciphertext: row.tokenCiphertext, keyId: row.tokenKeyId }, feedAad(row.id, row.familyId, row.parentId));
    return hashFeedToken(token) === row.tokenHash ? feedAddress(token) : null;
  } catch (e) {
    if (e instanceof SecretBoxError) return null;
    throw e;
  }
}

export type FeedPress = { ok: true; made: "created" | "replaced" | "removed" | "none" } | { ok: false; reason: "rate_limited" | "feeds_off" | "gone" };
/** A press: whose link, from the session, and the session itself, found again under the person's row. */
type Op = FeedOwner & { sessionId: string; actor: Actor; ip: string | null };

/** A guardian's presses are counted per person; a full window is audited once. */
async function pressAllowed(o: Op): Promise<boolean> {
  const take = await takeRateLimit("calendar_link_parent", o.parentId);
  if (take === "taken") return true;
  if (take === "first_refusal") {
    await writeAudit({ actor: o.actor, action: "calendar.feed.refused", targetType: "family", targetId: String(o.familyId), after: { code: "rate_limited" }, ip: o.ip });
  }
  return false;
}

/**
 * A press's transaction holds the person's row first (as an Admin's reset and a guardian's removal do, so a press waits
 * for either and never lands after it), then this guardian's link for this family, so two presses are taken in turn;
 * and finds again that the person isn't blocked, the session that pressed still stands and its guardian row in the
 * family still counts.
 */
async function holdForPress(tx: Tx, o: Op): Promise<boolean> {
  const [p] = await tx.select({ id: parent.id, blocked: parent.blocked }).from(parent).where(eq(parent.id, o.parentId)).for("update");
  if (!p || p.blocked) return false;
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`booster.calendar-feed:${String(o.familyId)}:${o.parentId}`}))`);
  const [session] = await tx.select({ id: parentAuthSession.id }).from(parentAuthSession)
    .where(and(eq(parentAuthSession.id, o.sessionId), gt(parentAuthSession.expiresAt, new Date())));
  if (!session) return false;
  const [g] = await tx.select({ id: guardian.id }).from(guardian)
    .where(and(eq(guardian.parentId, o.parentId), eq(guardian.familyId, o.familyId), guardianRowCounts(await studentsRuleInForce(tx)))).limit(1);
  return g !== undefined;
}

/**
 * Makes the guardian's link for this family: a new token, its hash and its seal, in one transaction with its audit
 * row (`calendar.feed.create`, or `.replace` when there was one, whose old token then answers nothing). Refused while
 * the club has calendar links off. Returns nothing of the token: the page reads the link again (myFeedAddress()).
 */
export async function makeFeed(o: Op): Promise<FeedPress> {
  if (!(await calendarFeedsAllowed())) return { ok: false, reason: "feeds_off" };
  if (!(await pressAllowed(o))) return { ok: false, reason: "rate_limited" };
  const token = newFeedToken();
  return db.transaction(async (tx) => {
    // Two presses at once are taken in turn, so the seal always names the row's own id.
    if (!(await holdForPress(tx, o))) return { ok: false as const, reason: "gone" as const };
    const [old] = await tx.select({ id: calendarFeed.id }).from(calendarFeed)
      .where(and(eq(calendarFeed.familyId, o.familyId), eq(calendarFeed.parentId, o.parentId)));
    const id = old?.id ?? crypto.randomUUID();
    const values = feedTokenColumns(id, o.familyId, o.parentId, token);
    if (old) await tx.update(calendarFeed).set({ ...values, updatedAt: new Date() }).where(eq(calendarFeed.id, id));
    else await tx.insert(calendarFeed).values({ id, familyId: o.familyId, parentId: o.parentId, ...values });
    const made = old ? "replaced" as const : "created" as const;
    await writeAudit({ actor: o.actor, action: made === "created" ? "calendar.feed.create" : "calendar.feed.replace",
      targetType: "family", targetId: String(o.familyId), after: { parentId: o.parentId }, ip: o.ip }, tx);
    return { ok: true as const, made };
  });
}

/** Turns the guardian's link for this family off: its row goes, with its audit row (`calendar.feed.remove`). Nothing to remove changes nothing. */
export async function removeFeed(o: Op): Promise<FeedPress> {
  if (!(await pressAllowed(o))) return { ok: false, reason: "rate_limited" };
  return db.transaction(async (tx) => {
    if (!(await holdForPress(tx, o))) return { ok: false as const, reason: "gone" as const };
    const gone = await tx.delete(calendarFeed).where(and(eq(calendarFeed.familyId, o.familyId), eq(calendarFeed.parentId, o.parentId)))
      .returning({ id: calendarFeed.id });
    if (gone.length === 0) return { ok: true as const, made: "none" as const };
    await writeAudit({ actor: o.actor, action: "calendar.feed.remove", targetType: "family", targetId: String(o.familyId), after: { parentId: o.parentId }, ip: o.ip }, tx);
    return { ok: true as const, made: "removed" as const };
  });
}

/**
 * Ends a person's calendar links, in the caller's transaction, and says how many: every one (an Admin's reset of their
 * sign-in), or the one for a family (their guardian row in it closed: closeMembership(), src/lib/parents/membership.ts).
 */
export async function endPersonFeeds(parentId: string, tx: Tx, familyId?: AppFamilyId): Promise<number> {
  return (await tx.delete(calendarFeed).where(and(eq(calendarFeed.parentId, parentId), familyId === undefined ? undefined : eq(calendarFeed.familyId, familyId)))
    .returning({ id: calendarFeed.id })).length;
}

/** How many links families hold now: a count only, for Settings. */
export async function feedCount(): Promise<number> {
  const [{ n }] = (await db.select({ n: count() }).from(calendarFeed)) as [{ n: number }];
  return Number(n);
}

/** A fetch's answer: the file, or the one refusal, whatever its reason. */
export type FeedAnswer = { ok: true; body: string } | { ok: false };
const REFUSED: FeedAnswer = { ok: false };
const SYSTEM: Actor = { door: "system", id: null, label: "calendar link" };

/**
 * A miss (a token no row holds, or no token at all): counted against the address it came from until that count is
 * full; then nothing more is counted, and the first miss refused is audited once for the window, with no person and no
 * token. A full count stops nothing but misses: a live link fetched from the same address (a calendar service's shared
 * fetcher) is still answered, since a token of 32 random bytes can't be guessed whatever the count; the count bounds
 * the work one address's misses can cause.
 */
async function miss(ip: string | null, now: Date): Promise<FeedAnswer> {
  if (ip && (await takeRateLimit("calendar_feed_miss_ip", ip, now)) === "first_refusal") {
    await writeAudit({ actor: SYSTEM, action: "calendar.feed.refused", after: { code: "ip_limit" }, ip });
  }
  return REFUSED;
}

/** Whether the row's family and person may still be answered: each read now. */
async function standing(row: { familyId: AppFamilyId; parentId: string }): Promise<boolean> {
  const [allowed, settings, studentsRule, active] = await Promise.all([
    calendarFeedsAllowed(), getParentSettings(), studentsRuleInForce(), activeFamilyOf(row.familyId),
  ]);
  if (!allowed || parentDoorClosed(settings) || active === null) return false;
  const [p] = await db.select({ blocked: parent.blocked }).from(parent).where(eq(parent.id, row.parentId));
  if (!p || p.blocked) return false;
  const [g] = await db.select({ id: guardian.id }).from(guardian)
    .where(and(eq(guardian.parentId, row.parentId), eq(guardian.familyId, row.familyId), guardianRowCounts(studentsRule))).limit(1);
  return g !== undefined;
}

/**
 * Answers a fetch of `/api/calendar/<file>` from `ip`. The address's last part must be a token and `.ics`; the token is
 * looked up by its keyed hash alone, an index's equality on a value only the server can work out, so how long the
 * lookup takes says nothing of how near a guess came. A link over its own limit gets the refusal, that window's first
 * audited with no person. Not audited otherwise: a fetch is a calendar service, every few hours.
 */
export async function answerFeed(file: unknown, ip: string | null, now = new Date()): Promise<FeedAnswer> {
  const token = typeof file === "string" ? FEED_FILE.exec(file)?.[1] : undefined;
  if (!token) return miss(ip, now);
  const hash = hashFeedToken(token);
  const [row] = await db.select({ familyId: calendarFeed.familyId, parentId: calendarFeed.parentId }).from(calendarFeed).where(eq(calendarFeed.tokenHash, hash));
  if (!row) return miss(ip, now);
  const take = await takeRateLimit("calendar_feed_token", hash, now);
  if (take !== "taken") {
    if (take === "first_refusal") await writeAudit({ actor: SYSTEM, action: "calendar.feed.refused", after: { code: "link_limit" }, ip });
    return REFUSED;
  }
  if (!(await standing(row))) return REFUSED;
  const [today, club] = await Promise.all([clubToday(now), getClubSettings()]);
  const items = await myCalendar({ familyId: row.familyId, parentId: row.parentId }, daysAfter(today, -FEED_DAYS_BACK), daysAfter(today, FEED_DAYS_AHEAD));
  return { ok: true, body: feedFile(items, { clubName: club.name, timeZone: club.timeZone, appUrl: env.APP_URL.replace(/\/+$/, ""), stamp: now }) };
}
