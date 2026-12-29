import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { setting } from "@/lib/db/schema";
import { pluginsOn } from "@/plugins";
import { jobDue as due } from "./due";
import { CERTIFICATE_MAIL_JOB, sendCertificateMail } from "@/lib/auth/certificate-mail";
import { sendOwedWelcomes } from "@/lib/parents/welcome";
import { CHALLENGE_SWEEP_JOB, CLEANUP_JOB, removedInAll, runCleanup, sweepExpiredChallenges } from "./cleanup";
import { CHALLENGE_SWEEP_MARK, failedLast, markJob, readMark, REMINDERS_MARK, WAITLIST_MARK } from "./marks";
import { FORMS_JOB, checkOpenForms } from "@/lib/forms/job";
import { runSignedFormsJobs } from "@/lib/signed-forms/worker";
import { INACTIVE_PLACES_JOB, freeInactivePlaces } from "@/lib/volunteer/inactive";
import { REMINDERS_JOB, sendVolunteerReminders } from "@/lib/volunteer/reminders";
import { WAITLIST_JOB, runWaitlist } from "@/lib/volunteer/waitlist";
import { DUE_REMINDERS_JOB, sendDueReminders } from "@/lib/seasons/due-reminders";
import { MESSAGES_MAIL_JOB, sendMessageMail } from "@/lib/messages/mail";
import { SCHEDULED_JOB, postScheduled } from "@/lib/messages/scheduled";
import { CALENDAR_MAIL_JOB, sendCalendarMail } from "@/lib/calendar/mail";
import { ABSENCE_MAIL_JOB, sendAbsenceMail } from "@/lib/calendar/absence-mail";
import { sendOffsiteCopies } from "@/lib/backups/offsite";
import { PUSH_JOB, sendPushes } from "@/lib/push/queue";
import { preparePushKeys } from "@/lib/push/keys";
import { STORE_JOB, runStoreJob } from "@/lib/store/job";
import { DUES_JOB, runDuesJob } from "@/lib/dues/job";
import { DUES_MAIL_JOB, sendDuesPaidMail } from "@/lib/dues/paid-mail";
import { RECEIPT_MAIL_JOB, sendReceipts } from "@/lib/store/receipt-mail";
import { STORE_MAIL_JOB, sendOrderSentMail } from "@/lib/store/sent-mail";
import { HEALTH_JOB, HEALTH_MARK, runHealthJob } from "@/lib/student-health/job";

export const OFFSITE_JOB = "backups.offsite_copy";

export const WAKE_KEY = "worker.last_wake";

/** One wake of the worker: records it, then runs whichever jobs are due. `now` is only for deciding what is due. */
export async function runDueJobs(now: Date = new Date()): Promise<{ ran: { job: string; ok: boolean }[] }> {
  const began = Date.now();
  const wake = { at: new Date().toISOString() };
  await db.insert(setting).values({ key: WAKE_KEY, value: wake }).onConflictDoUpdate({ target: setting.key, set: { value: wake, updatedAt: new Date() } });
  const ran: { job: string; ok: boolean }[] = [];
  // The portal's Web Push keys (src/lib/push/keys.ts): made at the first wake of a new or updated installation, so the
  // first Display page and the first push never make them; one read once they are kept. It never throws, and stays out
  // of the wake's answer: the making has its audit row (push.keys.made), and a failure the Health page's push line.
  await preparePushKeys();
  // Welcomes need the mail settings but not QuickBooks, so they go before the connection check.
  // A throw here (settings, mail config, database) must not stop the token and roster jobs; nothing of it is kept.
  try {
    const welcomes = await sendOwedWelcomes(now);
    if (welcomes.sent + welcomes.failed > 0) ran.push({ job: "parents.welcome", ok: welcomes.failed === 0 });
  } catch {
    ran.push({ job: "parents.welcome", ok: false });
  }
  // The emails to Admins 30 and 7 days before the Microsoft sign-in certificate expires (src/lib/auth/certificate-mail.ts):
  // most wakes read its row and stop. Guarded the same way; in this wake's answer only when it sent or tried something.
  try {
    const c = await sendCertificateMail(now);
    if (c.sent + c.failed > 0) ran.push({ job: CERTIFICATE_MAIL_JOB, ok: c.failed === 0 });
  } catch {
    ran.push({ job: CERTIFICATE_MAIL_JOB, ok: false });
  }
  // The daily clean-up needs neither mail nor QuickBooks. It is in the job history every day, and in this wake's answer
  // only when it removed something or failed, so a quiet day stays quiet in the worker's log. What has expired is
  // decided by the real time, never by `now`.
  try {
    if (await due(CLEANUP_JOB, now)) {
      const r = await runCleanup();
      if (!r.ok || removedInAll(r.counts!) > 0) ran.push({ job: CLEANUP_JOB, ok: r.ok });
    }
  } catch {
    ran.push({ job: CLEANUP_JOB, ok: false });
  }
  // Expired passkey challenges (and any other expired parent verification row), at every wake: what bounds them when
  // no cap per address can (cleanup.ts). Counted in its mark and this wake's answer only when it removed some, so a
  // quiet wake stays quiet; a throw is marked, with none of its text, and the Health page's clean-up line says so
  // (report.ts), so the first sweep that works after one marks too, quiet or not, and the line clears.
  try {
    const swept = await sweepExpiredChallenges();
    if (swept > 0 || failedLast(await readMark(CHALLENGE_SWEEP_MARK))) await markJob(CHALLENGE_SWEEP_MARK, { counts: { challenges: swept }, failed: 0 });
    if (swept > 0) ran.push({ job: CHALLENGE_SWEEP_JOB, ok: true });
  } catch {
    await markJob(CHALLENGE_SWEEP_MARK, "threw");
    ran.push({ job: CHALLENGE_SWEEP_JOB, ok: false });
  }
  // Forms out for signing are asked about every few minutes (a service's webhooks may not be retried). It needs the signing service
  // and neither mail nor QuickBooks; each form is asked about only when its own last read is old enough, so most wakes
  // ask nothing and say nothing.
  try {
    const forms = await checkOpenForms(now);
    if (forms.asked > 0) ran.push({ job: FORMS_JOB, ok: forms.failed === 0 });
  } catch {
    ran.push({ job: FORMS_JOB, ok: false });
  }
  // Signed forms (src/lib/signed-forms/worker.ts): the evidence of completed forms fetched and kept, the guardians'
  // copies, and the scheduled reminders. Guarded like the steps above; in this wake's answer only when it did something.
  ran.push(...(await runSignedFormsJobs(now)));
  // Volunteer reminders (the day before a shift, and nudges before a due date) need mail and neither QuickBooks nor
  // a signing service; a few go per wake, from 9:00 on the club's clock, so most wakes send nothing and say nothing.
  try {
    const reminders = await sendVolunteerReminders(now);
    await markJob(REMINDERS_MARK, { counts: { sent: reminders.sent }, failed: reminders.failed }); // for the Health page
    if (reminders.sent + reminders.failed > 0) ran.push({ job: REMINDERS_JOB, ok: reminders.failed === 0 });
  } catch {
    await markJob(REMINDERS_MARK, "threw");
    ran.push({ job: REMINDERS_JOB, ok: false });
  }
  // The volunteer places of students and families made inactive (src/lib/volunteer/inactive.ts), freed on shifts that
  // haven't started, before the waitlist's step, which gives each to the next in line. With books or none, and while
  // volunteering is coming soon. Guarded the same way; in this wake's answer only when it freed some.
  try {
    const f = await freeInactivePlaces(() => new Date(now.getTime() + Date.now() - began));
    if (f.freed > 0) ran.push({ job: INACTIVE_PLACES_JOB, ok: f.failed === 0 });
  } catch {
    ran.push({ job: INACTIVE_PLACES_JOB, ok: false });
  }
  // The waitlist for full volunteer shifts (src/lib/volunteer/waitlist.ts): places that opened given to the next in line,
  // and the emails about them, at any hour. Guarded the same way; in this wake's answer only when it did something.
  try {
    const w = await runWaitlist(() => new Date(now.getTime() + Date.now() - began));
    await markJob(WAITLIST_MARK, { counts: { given: w.given, sent: w.sent }, failed: w.failed }); // for the Health page
    if (w.given + w.sent + w.failed > 0) ran.push({ job: WAITLIST_JOB, ok: w.failed === 0 });
  } catch {
    await markJob(WAITLIST_MARK, "threw");
    ran.push({ job: WAITLIST_JOB, ok: false });
  }
  // Reminders before a payment's, a checklist item's, a question's or a lent piece's due date (src/lib/seasons/due-reminders.ts), guarded the same
  // way: mail and the stored figures, never a live read of QuickBooks; in this wake's answer only when it sent something.
  try {
    const due = await sendDueReminders(now);
    if (due.sent + due.failed > 0) ran.push({ job: DUE_REMINDERS_JOB, ok: due.failed === 0 });
  } catch {
    ran.push({ job: DUE_REMINDERS_JOB, ok: false });
  }
  // Scheduled messages whose time has come (src/lib/messages/scheduled.ts), posted before the steps that send their email
  // and their pushes, so both can go at this wake. Guarded the same way; in this wake's answer only when it did something.
  try {
    const s = await postScheduled(now);
    if (s.posted + s.stopped + s.failed > 0) ran.push({ job: SCHEDULED_JOB, ok: s.failed === 0 });
  } catch {
    ran.push({ job: SCHEDULED_JOB, ok: false });
  }
  // Club messages emailed to families (src/lib/messages/mail.ts): a batch of what a post or an edit queued, at each wake,
  // while outgoing mail works. Guarded the same way; in this wake's answer only when it sent or tried something.
  try {
    const m = await sendMessageMail();
    if (m.sent + m.failed + m.retrying > 0) ran.push({ job: MESSAGES_MAIL_JOB, ok: m.failed + m.retrying === 0 });
  } catch {
    ran.push({ job: MESSAGES_MAIL_JOB, ok: false });
  }
  // The mail about club events staff cancelled or changed (src/lib/calendar/mail.ts): a batch of what a cancel or a change
  // queued, at each wake, while outgoing mail works and the club allows email. Guarded the same way; in this wake's
  // answer only when it sent or tried something.
  try {
    const c = await sendCalendarMail();
    if (c.sent + c.failed + c.retrying > 0) ran.push({ job: CALENDAR_MAIL_JOB, ok: c.failed + c.retrying === 0 });
  } catch {
    ran.push({ job: CALENDAR_MAIL_JOB, ok: false });
  }
  // The mail about who can't make an event (src/lib/calendar/absence-mail.ts): to the staff member an event names, and to
  // a guardian whose event's day moved. It answers what a family told the club, so it doesn't wait for the club's message
  // email. Guarded the same way; in this wake's answer only when it sent or tried something.
  try {
    const a = await sendAbsenceMail();
    if (a.sent + a.failed + a.retrying > 0) ran.push({ job: ABSENCE_MAIL_JOB, ok: a.failed + a.retrying === 0 });
  } catch {
    ran.push({ job: ABSENCE_MAIL_JOB, ok: false });
  }
  // The emails that a store order was sent (src/lib/store/sent-mail.ts): a batch of what Mark as sent queued, at each wake,
  // while outgoing mail works, whether or not the club still has a store. Guarded the same way; in this wake's answer
  // only when it sent or tried something.
  try {
    const o = await sendOrderSentMail();
    if (o.sent + o.failed + o.retrying > 0) ran.push({ job: STORE_MAIL_JOB, ok: o.failed + o.retrying === 0 });
  } catch {
    ran.push({ job: STORE_MAIL_JOB, ok: false });
  }
  // The emails that a dues payment is in (src/lib/dues/paid-mail.ts): a batch of what the payments' move to paid queued,
  // at each wake, while outgoing mail works, whatever takes dues now. Guarded the same way; in this wake's answer only
  // when it sent or tried something.
  try {
    const d = await sendDuesPaidMail();
    if (d.sent + d.failed + d.retrying > 0) ran.push({ job: DUES_MAIL_JOB, ok: d.failed + d.retrying === 0 });
  } catch {
    ran.push({ job: DUES_MAIL_JOB, ok: false });
  }
  // Receipts for orders bought in the public shop (src/lib/store/receipt-mail.ts): a batch of what a payment queued, at
  // each wake, while outgoing mail works, whether or not the shop is still open. Guarded the same way.
  try {
    const r = await sendReceipts();
    if (r.sent + r.failed + r.retrying > 0) ran.push({ job: RECEIPT_MAIL_JOB, ok: r.failed + r.retrying === 0 });
  } catch {
    ran.push({ job: RECEIPT_MAIL_JOB, ok: false });
  }
  // Web Push (src/lib/push/queue.ts): a batch of the pushes the message posts and the reminders above queued, at each
  // wake, with its own backoff. It needs neither mail nor QuickBooks; in this wake's answer only when it tried something.
  try {
    const p = await sendPushes();
    if (p.sent + p.failed + p.retrying > 0) ran.push({ job: PUSH_JOB, ok: p.failed + p.retrying === 0 });
  } catch {
    ran.push({ job: PUSH_JOB, ok: false });
  }
  // Off-site copies of backups (src/lib/backups/offsite.ts): one backup the backup service staged, encrypted and put in
  // the club's storage, while off-site copies are on. Guarded the same way; in this wake's answer only when it tried one.
  try {
    const o = await sendOffsiteCopies();
    if (o.sent + o.failed > 0) ran.push({ job: OFFSITE_JOB, ok: o.failed === 0 });
  } catch {
    ran.push({ job: OFFSITE_JOB, ok: false });
  }
  // The club store (src/lib/store/job.ts): every 15 minutes while the club has a store, its plugin's catalog read again
  // and orders waiting for payment read back. Guarded the same way; in this wake's answer only when it ran.
  try {
    const store = await runStoreJob(now);
    if (store) ran.push({ job: STORE_JOB, ok: store.ok });
  } catch {
    ran.push({ job: STORE_JOB, ok: false });
  }
  // Dues paid online (src/lib/dues/job.ts): every 15 minutes while a payment is open, on its way or lately paid, each read
  // back from its service, with or without a store. Guarded the same way; in this wake's answer only when it ran.
  try {
    const dues = await runDuesJob(now);
    if (dues) ran.push({ job: DUES_JOB, ok: dues.ok });
  } catch {
    ran.push({ job: DUES_JOB, ok: false });
  }
  // Students' health details (src/lib/student-health/job.ts): deleted on the club's date, and sealed again after a change
  // of the server's key. Guarded the same way; in this wake's answer only when it did something or something failed.
  try {
    const h = await runHealthJob(now);
    // For the Health page. Every row is looked at each time, so a look that finds none unreadable clears the last one that did.
    await markJob(HEALTH_MARK, { counts: { looked: 1, deleted: h.deleted, resealed: h.resealed }, failed: h.unreadable });
    if (h.deleted + h.resealed + h.unreadable > 0) ran.push({ job: HEALTH_JOB, ok: h.unreadable === 0 });
  } catch {
    await markJob(HEALTH_MARK, "threw");
    ran.push({ job: HEALTH_JOB, ok: false });
  }
  // The jobs of the plugins that are on (stage 5's slice P3), after the core's: QuickBooks' take-in of contact details,
  // token refresh, roster read, write queue, read of every family's invoices and buy-out check, while it is on
  // (src/plugins/quickbooks/worker-jobs.ts). While it is off none of them runs, and nothing is asked of QuickBooks.
  for (const p of await pluginsOn()) ran.push(...(await p.runJobs(now)));
  return { ran };
}

/** When the worker last checked in, for the settings view. */
export async function lastWake(): Promise<string | null> {
  const [row] = await db.select().from(setting).where(eq(setting.key, WAKE_KEY));
  const at = (row?.value as { at?: unknown } | undefined)?.at;
  return typeof at === "string" ? at : null;
}
