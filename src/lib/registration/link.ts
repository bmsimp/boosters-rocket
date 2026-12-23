// Parent-facing (PARENT_CODE_ELSEWHERE in tests/integration/page-guards.test.ts): the club's registration link, as the
// pages before sign-in read it (docs/superpowers/specs/2026-12-21-family-registration-design.md, section 2). One setting,
// `registration.link`, holds the link's keyed hash, a sealed copy for staff to show again (./link-settings.ts, staff only)
// and the last day it works. Nothing here reads a family, a student or a person.
import "server-only";
import { createHmac } from "node:crypto";
import { and, count, eq, gt } from "drizzle-orm";
import { z } from "zod";
import { env } from "@/env";
import { db, type Tx } from "@/lib/db/client";
import { rateLimitEvent, registration, setting } from "@/lib/db/schema";
import { mailWorking } from "@/lib/mail/settings";
import { RATE_LIMITS } from "@/lib/parents/rate-limit";
import { getParentSettings } from "@/lib/parents/settings";
import { isLinkToken } from "@/lib/parents/signin-links";
import { clubToday } from "@/lib/settings/club";
import { familiesByHand, recordLinks } from "@/plugins";
import { REGISTRATIONS_WAITING_MAX } from "./rules";

export const REGISTRATION_LINK_SETTING = "registration.link";

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const stored = z.object({ hash: z.string().min(1), ciphertext: z.string().min(1), keyId: z.string().min(1), until: z.string().regex(DAY) });
/** The setting as stored: `until`, the last day the link works, by the club's calendar. */
export type StoredLink = z.infer<typeof stored>;

/** What is stored for the club's token, and the key its day's count is kept under: keyed, and under a name of its own. */
export const hashClubToken = (token: string): string => createHmac("sha256", env.BETTER_AUTH_SECRET).update(`registration-link:${token}`).digest("hex");

/** The stored link, or null when registration is off or what is stored can't be read. */
export async function storedLink(tx?: Tx): Promise<StoredLink | null> {
  const [row] = await (tx ?? db).select({ value: setting.value }).from(setting).where(eq(setting.key, REGISTRATION_LINK_SETTING));
  const parsed = stored.safeParse(row?.value);
  return parsed.success ? parsed.data : null;
}

/** What registration still needs before a family could get in (section 2). `books_flat`, `books_unset`: books in which no family can be made, or not yet. */
export type Missing = "signin" | "welcome" | "mail" | "books_flat" | "books_unset";

export async function registrationMissing(tx?: Tx): Promise<Missing[]> {
  const [settings, mail, byHand] = await Promise.all([getParentSettings(tx), mailWorking(tx), familiesByHand(tx)]);
  const shape = byHand ? null : await recordLinks().shape(tx);
  return [...(settings.signin ? [] : ["signin" as const]), ...(settings.welcome ? [] : ["welcome" as const]), ...(mail ? [] : ["mail" as const]),
    ...(byHand || shape?.kind === "layered" ? [] : [shape === null ? "books_unset" as const : "books_flat" as const])];
}

/** Whether a stored link works on the club's today. */
export const linkInDate = (link: StoredLink, today: string): boolean => today <= link.until;

/**
 * Whether the token in a page's address is the club's link and works now: registration on, the link's last day not past,
 * and nothing missing that an approved family would need. One answer for every refusal. Writes nothing.
 */
export async function clubLinkWorks(token: unknown): Promise<{ hash: string } | null> {
  if (!isLinkToken(token)) return null;
  const [link, today, missing] = await Promise.all([storedLink(), clubToday(), registrationMissing()]);
  const hash = hashClubToken(token);
  return link !== null && link.hash === hash && linkInDate(link, today) && missing.length === 0 ? { hash } : null;
}

/** Whether as many registrations wait for staff as may. */
export async function tooManyWaiting(tx?: Tx): Promise<boolean> {
  const [{ n }] = (await (tx ?? db).select({ n: count() }).from(registration).where(eq(registration.state, "waiting"))) as [{ n: number }];
  return Number(n) >= REGISTRATIONS_WAITING_MAX;
}

/** Whether registration is full: too many waiting, or this link's emails for the day used up. The same for everyone, and counts nothing. */
export async function registrationFull(linkHash: string, now = new Date()): Promise<boolean> {
  const { max, windowMs } = RATE_LIMITS.register_ask_day;
  const [waiting, [{ n }]] = await Promise.all([tooManyWaiting(), db.select({ n: count() }).from(rateLimitEvent)
    .where(and(eq(rateLimitEvent.kind, "register_ask_day"), eq(rateLimitEvent.subject, linkHash), gt(rateLimitEvent.at, new Date(now.getTime() - windowMs)))) as unknown as Promise<[{ n: number }]>]);
  return waiting || Number(n) >= max;
}
