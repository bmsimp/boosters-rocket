// Staff turn registration on and off, and show its link (docs/superpowers/specs/2026-12-21-family-registration-design.md,
// section 2). Staff only (STAFF_ONLY_IMPORTS in tests/integration/page-guards.test.ts): it opens the sealed link. The
// link is never written to an audit row or a log line.
import "server-only";
import { randomBytes } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { env } from "@/env";
import { db, type Tx } from "@/lib/db/client";
import { setting } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { secretBox, SecretBoxError } from "@/lib/crypto/secret-box";
import { clubToday } from "@/lib/settings/club";
import { daysAfter } from "@/lib/volunteer/clock";
import { hashClubToken, linkInDate, REGISTRATION_LINK_SETTING, registrationFull, registrationMissing, storedLink, type Missing, type StoredLink } from "./link";
import { LINK_DAYS_MAX } from "./rules";

const PERMISSION = "Settings.Parents.ReadWrite" as const;
const LINK_AAD = "setting:registration.link";
type Op = { actor: Actor; ip: string | null };

/** The link's address, opened from its seal, or null when the seal can't be opened or gives another link. */
function addressOf(link: StoredLink): string | null {
  try {
    const token = secretBox().open({ ciphertext: link.ciphertext, keyId: link.keyId }, LINK_AAD);
    return hashClubToken(token) === link.hash ? `${env.APP_URL.replace(/\/+$/, "")}/sign-in/register/${token}` : null;
  } catch (e) {
    if (e instanceof SecretBoxError) return null;
    throw e;
  }
}

/**
 * Registration as staff see it. `on`: a link is stored and its last day isn't past. `works`: a family opening it now gets
 * the page (nothing missing). `address` is null when the portal can no longer show the link, which works all the same for whoever has it: a new one is made instead.
 * `ended`: the last day of a link that has run out by itself.
 */
export type RegistrationShown = { on: false; ended: string | null; missing: Missing[] } | { on: true; until: string; address: string | null; works: boolean; full: boolean; missing: Missing[] };

export async function registrationShown(): Promise<RegistrationShown> {
  const [link, today, missing] = await Promise.all([storedLink(), clubToday(), registrationMissing()]);
  if (!link || !linkInDate(link, today)) return { on: false, ended: link?.until ?? null, missing };
  const address = addressOf(link);
  return { on: true, until: link.until, address, works: missing.length === 0, full: await registrationFull(link.hash), missing };
}

/** Whether registration is on, works, and is full, for the staff home. */
export async function registrationIsFull(): Promise<boolean> {
  const r = await registrationShown();
  return r.on && r.works && r.full;
}

const hold = (tx: Tx) => tx.execute(sql`select pg_advisory_xact_lock(hashtext(${REGISTRATION_LINK_SETTING}))`);
async function store(tx: Tx, until: string): Promise<void> {
  const token = randomBytes(32).toString("base64url");
  const sealed = secretBox().seal(token, LINK_AAD);
  const value: StoredLink = { hash: hashClubToken(token), ciphertext: sealed.ciphertext, keyId: sealed.keyId, until };
  await tx.insert(setting).values({ key: REGISTRATION_LINK_SETTING, value }).onConflictDoUpdate({ target: setting.key, set: { value, updatedAt: new Date() } });
}

const isDay = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;

export type LinkPress = { ok: true } | { ok: false; reason: "not_ready" | "day" | "on_already" | "off_already" };

/** Turns registration on with a new link that works through `until`; refused while something is missing. */
export async function turnRegistrationOn(until: string, o: Op): Promise<LinkPress> {
  const today = await clubToday();
  if (!isDay(until) || until < today || until > daysAfter(today, LINK_DAYS_MAX)) return { ok: false, reason: "day" };
  return db.transaction(async (tx): Promise<LinkPress> => {
    await hold(tx);
    const now = await storedLink(tx);
    if (now && linkInDate(now, today)) return { ok: false, reason: "on_already" };
    if ((await registrationMissing(tx)).length) return { ok: false, reason: "not_ready" };
    await store(tx, until);
    await writeAudit({ actor: o.actor, action: "registration.link.on", permission: PERMISSION, targetType: "setting", targetId: REGISTRATION_LINK_SETTING, after: { until }, ip: o.ip }, tx);
    return { ok: true };
  });
}

/** A new link in the old one's place, with the same last day: the old one stops at once. */
export async function replaceRegistrationLink(o: Op): Promise<LinkPress> {
  const today = await clubToday();
  return db.transaction(async (tx): Promise<LinkPress> => {
    await hold(tx);
    const now = await storedLink(tx);
    if (!now || !linkInDate(now, today)) return { ok: false, reason: "off_already" };
    await store(tx, now.until);
    await writeAudit({ actor: o.actor, action: "registration.link.replaced", permission: PERMISSION, targetType: "setting", targetId: REGISTRATION_LINK_SETTING, after: { until: now.until }, ip: o.ip }, tx);
    return { ok: true };
  });
}

/** Registration off: the link is forgotten. Families who already registered stay. */
export async function turnRegistrationOff(o: Op): Promise<LinkPress> {
  return db.transaction(async (tx): Promise<LinkPress> => {
    await hold(tx);
    const gone = await tx.delete(setting).where(eq(setting.key, REGISTRATION_LINK_SETTING)).returning({ key: setting.key });
    if (!gone.length) return { ok: false, reason: "off_already" };
    await writeAudit({ actor: o.actor, action: "registration.link.off", permission: PERMISSION, targetType: "setting", targetId: REGISTRATION_LINK_SETTING, ip: o.ip }, tx);
    return { ok: true };
  });
}
