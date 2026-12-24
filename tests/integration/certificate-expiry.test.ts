import { describe, it, expect, beforeEach, vi } from "vitest";

type Msg = { to: string; subject: string; text: string; html: string };
const mail = vi.hoisted(() => ({ outbox: [] as Msg[], failFor: new Set<string>() }));
vi.mock("@/lib/mail/senders", () => ({ SMTP_PASSWORD_AAD: "mail:smtp-password", buildSender: async () => async (m: Msg) => {
  if (mail.failFor.has(m.to)) throw new Error("refused");
  mail.outbox.push(m);
} }));

import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { auditLog, authProvider, providerCertificate, setting } from "@/lib/db/schema";
import { CERTIFICATE_MAIL_JOB, certificateMailStage, sendCertificateMail } from "@/lib/auth/certificate-mail";
import { healthReport } from "@/lib/health/report";
import { runDueJobs } from "@/lib/jobs/runner";
import { SecretExpiryWarning } from "@/app/staff/(app)/secret-expiry";
import { renderPage } from "../helpers/signed-in";
import { resetDb, seedCertificate, seedProvider, seedStaff, seedWorkingMail } from "../helpers/db";
import { seedStaffPasskey, storePortalSignin } from "../helpers/staff-door";
import type { StoredMailConfig } from "@/lib/mail/types";

/**
 * Nobody misses the end of the Microsoft sign-in certificate (the certificate spec of 2026-12-22, slice R1): the staff
 * home's warning, Health's Staff sign-in line, and the emails to active Admins 30 and 7 days before, each once.
 */
const EXPIRES = new Date("2028-11-09T12:00:00Z");
const NOON = 12 * 3_600_000;
const before = (days: number, ms = 0) => new Date(EXPIRES.getTime() - days * 24 * 3_600_000 + ms);
const SMTP: StoredMailConfig = { method: "smtp", host: "smtp.example.org", port: 587, security: "starttls", username: "u", from: "club@example.org", passwordCiphertext: "x", passwordKeyId: "y" };
const MICROSOFT = { tenantId: "t", clientId: "c" }, GOOGLE = { clientId: "g" };
const microsoft = async (notAfter = EXPIRES) => {
  await seedProvider("staff-microsoft", MICROSOFT);
  await db.update(providerCertificate).set({ notAfter });
};
const line = async (now: Date) => (await healthReport(now)).find((l) => l.key === "staff_signin");
const text = (html: string) => html.replace(/<svg[\s\S]*?<\/svg>/g, "").replace(/<[^>]+>/g, "").replaceAll("&#x27;", "'");
const FIX = { href: "/staff/settings/sign-in", label: "Open sign-in settings" };

vi.setConfig({ testTimeout: 30_000 });
beforeEach(async () => { await resetDb(); mail.outbox.length = 0; mail.failFor.clear(); });

describe("Health's Staff sign-in line", () => {
  it("is there only once Microsoft or Google is set up, and says what works", async () => {
    expect(await line(before(90))).toBeUndefined();
    await seedProvider("staff-google", GOOGLE);
    expect(await line(before(90))).toMatchObject({ state: "ok", word: "Working", says: "Staff can sign in with Google.", fix: null });
    await microsoft();
    expect((await line(before(90)))!.says).toBe("Staff can sign in with Microsoft or Google. The certificate expires November 9, 2028.");
    await db.delete(authProvider).where(eq(authProvider.key, "staff-google"));
    expect((await line(before(31)))!.says).toBe("Staff can sign in with Microsoft. The certificate expires November 9, 2028.");
  });

  it("needs attention within 30 days of the end, past it, and while the certificate can't be read", async () => {
    await microsoft();
    await seedWorkingMail();
    expect(await line(before(29))).toMatchObject({ state: "attention", word: "Needs attention", fix: FIX,
      says: "Microsoft: the certificate expires November 9, 2028, and the portal's email stops with it. Use Replace certificate under Sign-in." });
    expect(await line(before(-1))).toMatchObject({ state: "attention", 
      says: "Microsoft: the certificate expired November 9, 2028, so staff can't sign in with it, and the portal's email has stopped. Use Replace certificate under Sign-in." });
    await db.update(providerCertificate).set({ privateKeyKeyId: "deadbeef" });
    expect(await line(before(90))).toMatchObject({ state: "attention", fix: FIX,
      says: "Microsoft: the certificate's key can't be read with this server's encryption key. Use Replace certificate under Sign-in." });
  });

  it("counts Google's client secret when its end date was given, and says nothing of the parents' apps", async () => {
    await seedProvider("staff-google", GOOGLE, "seeded-secret", EXPIRES);
    await seedProvider("parent-google", GOOGLE, "seeded-secret", before(80));
    expect(await line(before(60))).toMatchObject({ state: "ok" });
    expect(await line(before(10))).toMatchObject({ state: "attention", says: "Google: the client secret expires November 9, 2028. Create a new one and save it." });
  });
});

describe("Health's Staff sign-in line with portal sign-in", () => {
  const WAYS = "a passkey, or a password and an authenticator app";
  const OLD = "https://old.example";

  it("names it among the ways while it is on, with neither, either and both of the others; off, the line is as before", async () => {
    await storePortalSignin(true);
    const says = async () => (await line(before(90)))?.says;
    expect(await line(before(90))).toMatchObject({ state: "ok", word: "Working", says: `Staff can sign in with ${WAYS}.`, notes: [], fix: null });
    await seedProvider("staff-google", GOOGLE);
    expect(await says()).toBe(`Staff can sign in with Google, ${WAYS}.`);
    await microsoft();
    expect(await says()).toBe(`Staff can sign in with Microsoft, Google, ${WAYS}. The certificate expires November 9, 2028.`);
    await storePortalSignin(false);
    expect(await says()).toBe("Staff can sign in with Microsoft or Google. The certificate expires November 9, 2028.");
    await db.delete(authProvider);
    expect(await says()).toBeUndefined();
  });

  it("shows a certificate's warning in its own words beside a count of old passkeys, and neither hides the other", async () => {
    await storePortalSignin(true);
    await microsoft();
    await seedStaffPasskey((await seedStaff({ email: "pat@club.org" })).id, { origin: OLD });
    const count = "1 person has 1 staff passkey made at another address, so it doesn't work now. They have no other way in. Reset their sign-in in Settings, Staff.";
    expect(await line(before(90))).toMatchObject({ state: "attention", notes: [count], fix: { href: "/staff/settings/staff", label: "Open staff settings" } });
    expect(await line(before(29))).toMatchObject({ state: "attention", word: "Needs attention", fix: FIX, notes: [`Staff can also sign in with ${WAYS}.`, count],
      says: "Microsoft: the certificate expires November 9, 2028. Use Replace certificate under Sign-in." });
  });
});

describe("the staff home's warning", () => {
  it("says the email stops with the certificate only with Microsoft 365 mail", async () => {
    await microsoft(new Date(Date.now() + 10 * 24 * 3_600_000));
    await seedWorkingMail();
    expect(text(await renderPage(SecretExpiryWarning))).toMatch(/Staff sign-in with Microsoft: the certificate expires [\d-]+, and the portal's email stops with it\. Use Replace certificate under Sign-in\./);
    await seedCertificate("staff-microsoft", "pending");
    expect(text(await renderPage(SecretExpiryWarning))).toContain(", and the portal's email stops with it. A replacement certificate is ready: add it to the app registration");
    await db.delete(setting);
    await seedWorkingMail(SMTP);
    const smtp = text(await renderPage(SecretExpiryWarning));
    expect(smtp).toMatch(/the certificate expires [\d-]+, and a replacement certificate is ready/);
    expect(smtp).not.toContain("email stops");
  });
});

describe("the emails to Admins", () => {
  async function people() {
    await seedStaff({ email: "ada@club.org", admin: true });
    await seedStaff({ email: "ben@club.org", admin: true });
    await seedStaff({ email: "off@club.org", admin: true, status: "disabled" });
    await seedStaff({ email: "invited@club.org", admin: true, status: "invited" });
    await seedStaff({ email: "helper@club.org" });
  }
  const to = () => mail.outbox.map((m) => m.to).sort();

  it("are due from 30 days before and from 7, and not once it has expired", () => {
    expect([31, 30, 7.01, 7, 0.1, 0, -1].map((d) => certificateMailStage(EXPIRES, before(d)))).toEqual([null, 30, 30, 7, 7, null, null]);
  });

  it("go once at each time, to active Admins only, in the spec's words, with counts in the audit log", async () => {
    await people();
    await microsoft();
    await seedWorkingMail();
    expect(await sendCertificateMail(before(31))).toEqual({ sent: 0, failed: 0 });
    // Two wakes at once send each email once between them.
    const both = await Promise.all([sendCertificateMail(before(30)), sendCertificateMail(before(30))]);
    expect(both[0].sent + both[1].sent).toBe(2);
    expect(to()).toEqual(["ada@club.org", "ben@club.org"]);
    expect(mail.outbox[0]!.subject).toBe("Staff can't sign in with Microsoft after November 9");
    expect(mail.outbox[0]!.text).toContain("The certificate that lets staff sign in with Microsoft expires on November 9, 2028. The portal can't send email after that day either.\n\n"
      + "To replace it, open this link:\n\nhttp://localhost:3000/staff/settings/sign-in");
    expect(await sendCertificateMail(before(20))).toEqual({ sent: 0, failed: 0 });
    expect(await sendCertificateMail(before(7))).toEqual({ sent: 2, failed: 0 });
    expect(await sendCertificateMail(before(3))).toEqual({ sent: 0, failed: 0 });
    expect(await sendCertificateMail(before(-1))).toEqual({ sent: 0, failed: 0 });
    expect(mail.outbox).toHaveLength(4);
    const rows = (await db.select().from(auditLog)).filter((r) => r.action === "signin.certificate_mail.sent");
    expect(rows.at(-1)!.after).toEqual({ daysBefore: 7, sent: 2, failed: 0 });
    expect(JSON.stringify(rows)).not.toContain("@club.org");
  });

  it("leave the sentence about email out with SMTP mail, and begin again for a new certificate", async () => {
    await seedStaff({ email: "ada@club.org", admin: true });
    await microsoft();
    await seedWorkingMail(SMTP);
    expect((await sendCertificateMail(before(10))).sent).toBe(1);
    expect(mail.outbox[0]!.text).not.toContain("can't send email");
    await db.delete(providerCertificate);
    await seedCertificate("staff-microsoft", "active");
    await db.update(providerCertificate).set({ notAfter: EXPIRES });
    expect((await sendCertificateMail(before(10))).sent).toBe(1);
  });

  it("wait for 9:00 on the club's clock and for working mail, and send nothing about a certificate that can't be read", async () => {
    await seedStaff({ email: "ada@club.org", admin: true });
    await microsoft();
    const none = { sent: 0, failed: 0 };
    expect(await sendCertificateMail(before(10))).toEqual(none);
    // Saved but never tested.
    await seedWorkingMail();
    await db.delete(setting).where(eq(setting.key, "mail.status"));
    expect(await sendCertificateMail(before(10))).toEqual(none);
    await db.delete(setting);
    await seedWorkingMail();
    expect(await sendCertificateMail(before(10, -NOON + 8 * 3_600_000))).toEqual(none);
    await db.update(providerCertificate).set({ privateKeyKeyId: "deadbeef" });
    expect(await sendCertificateMail(before(10))).toEqual(none);
    expect(mail.outbox).toEqual([]);
  });

  it("try a failed one again a day later, and no one else's", async () => {
    await people();
    await microsoft();
    await seedWorkingMail();
    mail.failFor.add("ben@club.org");
    expect(await sendCertificateMail(before(20))).toEqual({ sent: 1, failed: 1 });
    mail.failFor.clear();
    expect(await sendCertificateMail(before(20, 3_600_000))).toEqual({ sent: 0, failed: 0 });
    expect(await sendCertificateMail(before(19))).toEqual({ sent: 1, failed: 0 });
    expect(to()).toEqual(["ada@club.org", "ben@club.org"]);
  });

  it("are sent by the worker's wake", async () => {
    await seedStaff({ email: "ada@club.org", admin: true });
    await microsoft();
    await seedWorkingMail();
    expect((await runDueJobs(before(10))).ran).toContainEqual({ job: CERTIFICATE_MAIL_JOB, ok: true });
    expect(to()).toEqual(["ada@club.org"]);
  });
});
