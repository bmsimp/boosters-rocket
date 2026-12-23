// Staff and worker only: the emails to every active Admin 30 and 7 days before the certificate for staff sign-in with
// Microsoft expires (docs/superpowers/specs/2026-12-22-certificate-renewal-design.md, section 4). It reads the Admins'
// sign-in addresses, so parent code never imports it (STAFF_ONLY_IMPORTS in tests/integration/page-guards.test.ts).
import "server-only";
import { and, asc, eq, sql } from "drizzle-orm";
import { env } from "@/env";
import { db, type Tx } from "@/lib/db/client";
import { role, roleAssignment, setting, staffUser } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { certificateExpiringMessage } from "@/lib/mail/messages";
import { currentBrand, sendMail } from "@/lib/mail/send";
import { getStoredMailConfig, mailWorking } from "@/lib/mail/settings";
import { getClubSettings } from "@/lib/settings/club";
import { reminderDay } from "@/lib/volunteer/clock";
import { certificateRows, openCertificateKey } from "./certificates";
import { expiryDay, expiryDayShort } from "./secret-expiry";

export const CERTIFICATE_MAIL_JOB = "signin.certificate_mail";
/** Who was emailed about the certificate in use: one setting, begun again when another certificate takes its place. */
export const CERTIFICATE_MAIL_KEY = "signin.certificate_mail";
/** A failed email may be tried again after this long: there are days left, and an address that refuses mail stays quiet. */
export const CERTIFICATE_MAIL_RETRY_MS = 24 * 3_600_000;
const DAY_MS = 24 * 3_600_000;
const ACTOR: Actor = { door: "system", id: null, label: "certificate reminders" };

export type CertificateMailStage = 30 | 7;
/** Which email is due: the first from 30 days before, the second from 7, none before that or once it has expired. Pure. */
export function certificateMailStage(notAfter: Date, now: Date): CertificateMailStage | null {
  const left = notAfter.getTime() - now.getTime();
  return left <= 0 || left > 30 * DAY_MS ? null : left > 7 * DAY_MS ? 30 : 7;
}

/** One email's claim, by stage and staff id. No outcome: a send under way, or one cut off, never sent twice. */
type Sends = Record<string, { triedAt: string; outcome: "sent" | "failed" | null }>;
type Stored = { certificateId: string; sends: Sends };

async function change(certificateId: string, edit: (sends: Sends) => boolean): Promise<boolean> {
  return db.transaction(async (tx: Tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('booster.certificate_mail'))`);
    const [row] = await tx.select().from(setting).where(eq(setting.key, CERTIFICATE_MAIL_KEY));
    const stored = row?.value as Stored | undefined;
    const sends = stored?.certificateId === certificateId ? stored.sends : {};
    if (!edit(sends)) return false;
    const value: Stored = { certificateId, sends };
    await tx.insert(setting).values({ key: CERTIFICATE_MAIL_KEY, value }).onConflictDoUpdate({ target: setting.key, set: { value, updatedAt: new Date() } });
    return true;
  });
}

/** Takes one email for sending: true for one wake only, and again only once a failure is old enough. */
const claim = (certificateId: string, key: string, now: Date) => change(certificateId, (sends) => {
  const before = sends[key];
  if (before && (before.outcome !== "failed" || now.getTime() - Date.parse(before.triedAt) < CERTIFICATE_MAIL_RETRY_MS)) return false;
  sends[key] = { triedAt: now.toISOString(), outcome: null };
  return true;
});
const settle = (certificateId: string, key: string, now: Date, ok: boolean) => change(certificateId, (sends) => {
  sends[key] = { triedAt: now.toISOString(), outcome: ok ? "sent" : "failed" };
  return true;
});

const activeAdmins = () => db.select({ id: staffUser.id, email: staffUser.email }).from(staffUser)
  .innerJoin(roleAssignment, eq(roleAssignment.staffUserId, staffUser.id)).innerJoin(role, eq(role.id, roleAssignment.roleId))
  .where(and(eq(role.key, "admin"), eq(staffUser.status, "active"))).orderBy(asc(staffUser.createdAt), asc(staffUser.id));

/**
 * One wake's emails, from 9:00 on the club's clock as the other scheduled mail, while outgoing mail works. Each is
 * claimed before it is sent, so two wakes never send it twice. A certificate this server can't read sends nothing:
 * nobody signs in with it already, and the staff home and Health say so.
 */
export async function sendCertificateMail(now: Date = new Date()): Promise<{ sent: number; failed: number }> {
  const none = { sent: 0, failed: 0 };
  const { active } = await certificateRows("staff-microsoft");
  const days = active && certificateMailStage(active.notAfter, now);
  if (!active || !days || openCertificateKey(active) === null) return none;
  if (!reminderDay((await getClubSettings()).timeZone, now) || !(await mailWorking())) return none;
  const words = { day: expiryDay(active.notAfter), dayShort: expiryDayShort(active.notAfter),
    mailStops: (await getStoredMailConfig())?.method === "graph", link: `${env.APP_URL.replace(/\/+$/, "")}/staff/settings/sign-in` };
  // Read before any claim: a read that throws after one would lose that Admin's email.
  const [admins, brand] = await Promise.all([activeAdmins(), currentBrand()]);
  let sent = 0, failed = 0;
  for (const a of admins) {
    const key = `${days}:${a.id}`;
    if (!(await claim(active.id, key, now))) continue;
    const out = await sendMail(certificateExpiringMessage(brand, a.email, words), { purpose: "certificate_expiring", actor: ACTOR });
    await settle(active.id, key, now, out.ok);
    if (out.ok) sent++; else failed++;
  }
  if (sent + failed > 0) await writeAudit({ actor: ACTOR, action: "signin.certificate_mail.sent", targetType: "provider_certificate", targetId: active.id, after: { daysBefore: days, sent, failed } });
  return { sent, failed };
}
