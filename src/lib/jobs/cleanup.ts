import { and, eq, inArray, isNotNull, isNull, lt, ne, not, notExists, notInArray, or, sql } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { absenceMail, accountingLink, backupRequest, buyout, calendarMail, clubEvent, eventAbsence, eventAttendance, familyMoney, formReminderClaim, formReminderRound, guardianRequest, jobRun, messageFile, messageMail, messageScheduled, messageVersion, messageVersionFile, parent, parentAuthSession, parentAuthUser, parentAuthVerification, parentDevice, parentEmailChange, parentSigninToken, qboBillCheck, qboCallCount, rateLimitEvent, registration, registrationAsk, requirementReminder, setting, signinCode, staffAuthSession, staffAuthVerification, staffSigninToken, storeItem, storeOrder, storeOrderAddress, storeOrderMail, storePhoto, writeQueue } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { QUICKBOOKS } from "@/lib/families/ids";
import { RATE_LIMITS, type RateLimitKind } from "@/lib/parents/rate-limit";
import { ATTENDANCE_DAYS, LIST_DAYS } from "@/lib/calendar/absence-rules";
import { clubToday } from "@/lib/settings/club";
import { daysAfter } from "@/lib/volunteer/clock";
import { CODE_TTL_MS, RESEND_AFTER_MS } from "@/lib/parents/signin-codes";
import { waitsWithCreate } from "@/lib/store/catalog";
import { removeBuyers } from "@/lib/store/buyers";
import { removeAddresses } from "@/lib/store/shipping";
import { cleanUpSecondSteps, secondStepPeopleToClean } from "@/lib/parents/authenticator";

export const CLEANUP_JOB = "cleanup.daily";
/** Job history is kept this long. The newest run of each job, and its newest run that worked, are kept whatever their age. */
export const JOB_HISTORY_DAYS = 90;
/** Reminder claims (who was reminded of which form on which day) are kept this long: long past the one-a-day rule they serve. */
export const REMINDER_CLAIM_DAYS = 365;
/** A staff set-up link is kept this long past its expiry, used or not: until then Settings, Staff says when it was emailed. */
export const STAFF_LINK_DAYS = 30;
/** A staff roster write that went through, or that staff gave up, is kept this long, and longer while something still decides by it (stillDecides()). */
export const FINISHED_WRITES_DAYS = 30;
/** A picture or file uploaded for a message and never posted (still held by the staff member who uploaded it) is kept this long. */
export const HELD_MESSAGE_FILE_HOURS = 24;
/** A photo uploaded for a store item's form and never saved with an item (still held by its uploader) is kept this long. */
export const HELD_STORE_PHOTO_HOURS = 24;
/** The mail rows of store orders marked sent are kept this long after they were queued. */
export const STORE_MAIL_DAYS = 90;
/** A shipped store order's address is kept this long after the order was sent, or refunded. */
export const SHIP_ADDRESS_DAYS = 90;
/** The mail rows of a message's version (who it was emailed to, and what failed) are kept this long after the version was saved. */
export const MESSAGE_MAIL_DAYS = 90;
/** The mail rows of a cancelled or changed club event (who it was emailed to, and what failed) are kept this long after they were queued. */
export const CALENDAR_MAIL_DAYS = 90;
/** The mail rows about who can't make an event are kept this long after they were queued. */
export const ABSENCE_MAIL_DAYS = 90;
/** A request to the backup service (back up, a download, a restore, an off-site copy) is kept this long after it finished. */
export const BACKUP_REQUEST_DAYS = 90;
/** The counts of calls to QuickBooks (a UTC day's, with no one and nothing named) are kept this many days. */
export const CALL_COUNT_DAYS = 90;
/** A parent's ask for another guardian is kept this long after staff answered it or the parent took it back. */
export const GUARDIAN_REQUEST_DAYS = 90;
/** An address someone asked to register with is kept this long after its emailed link stops working, used or not. */
export const REGISTRATION_ASK_DAYS = 1;
/** A new family's registration, its students with it, is kept this long after staff answered it. */
export const REGISTRATION_DAYS = 30;
const CLEANUP_ACTOR: Actor = { door: "system", id: null, label: "worker" };
/**
 * Settings whose feature is gone, so nothing reads, writes or expires them any more: their life ended with the feature,
 * and the clean-up removes any still stored. None is listed now: the two the retired reviews left (the previous
 * company's snapshot, `parents.previous_company`, and the review notice's mark, `parents.review_notice`) were deleted
 * by migration 0046, with the reviews' tables. A feature retired later lists its setting's key here, and adds back a
 * test that a listed key is deleted and counted (`retiredSettings`): while the list is empty that delete runs nowhere.
 */
export const RETIRED_SETTINGS: readonly string[] = [];

export type CleanupCounts = {
  staffSessions: number; parentSessions: number; signinCodes: number; signinLinks: number; staffLinks: number; unfinishedAuthenticators: number; spentBackupCodes: number; rememberedDevices: number; rateLimitEvents: number;
  emailChanges: number; familyMoney: number; jobRuns: number; reminderClaims: number; writeQueue: number; verifications: number; retiredSettings: number;
  heldMessageFiles: number; messageMail: number; calendarMail: number; absenceReasons: number; absences: number; attendance: number; absenceMail: number; backupRequests: number; heldStorePhotos: number; shipAddresses: number; storeMail: number; shopBuyers: number; callCounts: number; billChecks: number; guardianRequests: number; registrationAsks: number; registrations: number;
};
const WORDS: Record<keyof CleanupCounts, [string, string]> = {
  staffSessions: ["expired staff session", "expired staff sessions"], parentSessions: ["expired parent session", "expired parent sessions"],
  signinCodes: ["sign-in code", "sign-in codes"],
  signinLinks: ["used or expired password link", "used or expired password links"],
  staffLinks: ["old staff set-up link", "old staff set-up links"],
  unfinishedAuthenticators: ["unfinished authenticator app set-up", "unfinished authenticator app set-ups"],
  spentBackupCodes: ["used backup code", "used backup codes"],
  rememberedDevices: ["expired remembered device", "expired remembered devices"],
  rateLimitEvents: ["rate-limit record", "rate-limit records"],
  emailChanges: ["expired email change", "expired email changes"], familyMoney: ["set of figures for a family no longer in the roster", "sets of figures for families no longer in the roster"],
  jobRuns: ["old job record", "old job records"],
  reminderClaims: ["reminder record older than a year", "reminder records older than a year"],
  writeQueue: ["finished change to QuickBooks", "finished changes to QuickBooks"],
  verifications: ["expired sign-in check", "expired sign-in checks"],
  retiredSettings: ["setting of a retired feature", "settings of retired features"],
  heldMessageFiles: ["file uploaded for a message and never posted", "files uploaded for messages and never posted"],
  messageMail: ["record of a message emailed over 90 days ago", "records of messages emailed over 90 days ago"],
  calendarMail: ["record of a club event emailed over 90 days ago", "records of club events emailed over 90 days ago"],
  absenceReasons: ["reason a student couldn't make an event over 14 days ago", "reasons students couldn't make events over 14 days ago"],
  absences: ["record of a student who couldn't make an event over a year ago", "records of students who couldn't make events over a year ago"],
  attendance: ["mark of who came to an event over a year ago", "marks of who came to events over a year ago"],
  absenceMail: ["record of an email about who can't make an event sent over 90 days ago", "records of emails about who can't make an event sent over 90 days ago"],
  backupRequests: ["request to the backup service finished over 90 days ago", "requests to the backup service finished over 90 days ago"],
  heldStorePhotos: ["photo uploaded for a store item and never saved", "photos uploaded for store items and never saved"],
  shipAddresses: ["shipped store order's address, sent or refunded over 90 days ago", "shipped store orders' addresses, sent or refunded over 90 days ago"],
  storeMail: ["record of an email about a store order sent over 90 days ago", "records of emails about store orders sent over 90 days ago"],
  shopBuyers: ["public shop buyer's name and email", "public shop buyers' names and emails"],
  callCounts: ["count of calls to QuickBooks older than 90 days", "counts of calls to QuickBooks older than 90 days"],
  billChecks: ["check of who to bill from over a day ago", "checks of who to bill from over a day ago"],
  guardianRequests: ["request for another guardian answered over 90 days ago", "requests for another guardian answered over 90 days ago"],
  registrationAsks: ["old link to register a family", "old links to register a family"],
  registrations: ["registration answered over 30 days ago", "registrations answered over 30 days ago"],
};

/**
 * Every table of src/lib/db/schema.ts is named here once: the ones cleanUp() deletes expired rows from, and the ones it
 * leaves alone, with why. A new table must join one list (tests/integration/cleanup.test.ts fails until it does); one
 * whose rows expire gets its delete below and a boundary test.
 */
export const CLEANED_TABLES = ["qbo_bill_check", "staff_auth_session", "parent_auth_session", "signin_code", "parent_signin_token", "staff_signin_token", "parent_authenticator", "parent_backup_code", "parent_device", "rate_limit_event", "parent_email_change", "family_money", "job_run",
  "form_reminder_claim", "form_reminder_round", "requirement_reminder", "write_queue", "staff_auth_verification", "parent_auth_verification",
  "message_file", "message_mail", "calendar_mail", "event_absence", "event_attendance", "absence_mail", "backup_request", "store_photo", "store_order_address", "store_order_mail", "store_buyer", "store_receipt_mail", "qbo_call_count", "guardian_request", "registration_ask", "registration", "registration_student"] as const;
export const KEPT_TABLES: Record<string, string> = {
  staff_auth_user: "Better Auth's staff accounts", staff_auth_account: "Better Auth's staff accounts",
  staff_auth_passkey: "a staff member's passkeys, gone with their sign-in account when portal sign-in is turned off; the passkey library's challenges live in staff_auth_verification, deleted when expired",
  staff_authenticator: "a staff member's authenticator app, made only once it is set up, and gone with their sign-in account when portal sign-in is turned off",
  staff_backup_code: "a staff member's ten backup codes as keyed hashes, spent ones among them, gone with their sign-in account as their app is",
  parent_auth_user: "Better Auth's parent accounts", parent_auth_account: "Better Auth's parent accounts",
  parent_auth_passkey: "a guardian's own passkeys, kept until they remove one (SI-7b), a staff reset removes them (SI-9a) or an Admin removes those made at an earlier address of the portal (SI-9b), and gone with the person; the passkey library's challenges live in parent_auth_verification, deleted when expired",
  parent_connected_account: "a guardian's own connected Google and Microsoft accounts, kept until they disconnect one, their sign-in email changes or a staff reset removes them, and gone with the person",
  setting: "the portal's settings, replaced in place; only a retired feature's (RETIRED_SETTINGS) is deleted",
  club_logo: "the club's logo, one row, replaced in place or removed by staff",
  auth_provider: "the staff sign-in set-up, and the club's apps for parents' own accounts", provider_certificate: "the same apps' certificates, rotated by an Admin",
  staff_user: "staff accounts, removed by an Admin", role: "roles", role_rule: "roles", role_assignment: "roles",
  parent: "the people who sign in to the portal: the app's own records", guardian: "each person's membership of a family, open or closed: the app's own records",
  qbo_connection: "the one QuickBooks connection", qbo_relay: "the portal's one registration with Boosters Rocket Connect, its key and id, replaced only when an Admin makes a new key; not keyed by a QuickBooks id, so a change of company keeps it", qbo_customer_type: "the roster cache, replaced by each refresh", qbo_customer: "the roster cache, replaced by each refresh",
  qbo_item: "QuickBooks' products and services, replaced each time staff read the list; emptied on a change of company",
  season: "seasons are history", season_step: "seasons are history", requirement: "seasons are history", requirement_cover: "seasons are history", requirement_cover_group: "seasons are history",
  requirement_progress: "ticks and waivers: a season's record",
  requirement_answer: "families' answers to a season's questions: a season's record",
  volunteer_event: "volunteer history: what happened stays readable", volunteer_shift: "volunteer history", volunteer_shift_requirement: "volunteer history",
  volunteer_signup: "who volunteered: kept, a change of company included",
  volunteer_waitlist: "who waited for a place on a shift, and what became of it: kept as sign-ups are, a change of company included",
  volunteer_credit: "volunteering done, the record a requirement is met by: kept, a change of company included",
  volunteer_reminder: "one row per reminder email, so none goes twice: kept, a change of company included",
  qbo_store_item: "the QuickBooks product each store item sells to, staff's choice: kept while the item is; cleared at a change of company",
  qbo_store_invoice: "a store order's QuickBooks invoice, the record of what the family was billed and whether it was paid: kept with its order; a change of company ends an unpaid one",
  qbo_bill: "an invoice the portal made for a payment: the record of who was billed, how much and by whom, never expires; a change of company ends a live one and keeps it",
  buyout: "a family's choice to pay instead of volunteering, and its invoice: the record a requirement is met by, never expires; a change of company ends an unpaid one and keeps it",
  signature_request: "a form's record of signing: evidence, never expires", signature_consent: "a guardian's consent to sign electronically: evidence, never expires",
  form_version: "the words of forms signed in the portal: every saved state, never changed; an unsigned form's go with its requirement",
  form_signature: "a guardian's signature made in the portal: evidence, never deleted, stamped when the form is started again",
  signed_form_evidence: "a signed form's evidence: the club's record, never deleted, kept even after a change of company",
  signed_form_file: "the files of a signed form's evidence: never deleted", signed_form_copy: "the copies of a signed form sent to guardians: part of its record",
  form_withdrawal: "documents waiting to be withdrawn in their signing service: the worker removes each once it is done",
  qbo_check_run: "the runs of the check of the portal's QuickBooks requests: a few a year, the record of what QuickBooks was seen to answer",
  qbo_check_record: "the records the check made in a sandbox company, kept so the next run makes inactive any a cut-off run left; emptied on a change of company",
  family: "the portal's own families; kept, a change of company included",
  student: "the portal's own students; kept, a change of company included",
  accounting_link: "each family, student and sign-in's link to its QuickBooks customer; a change of company moves every one to accounting_link_ended",
  accounting_link_ended: "the links an unlink or a change of company ended, kept for good for the audit page's record filter",
  audit_log: "append-only",
  message: "club messages: what staff posted, kept, a deleted one's row too (its content erased) so the staff list says who deleted it",
  message_group: "club messages: the groups a message is for, kept with it",
  message_scheduled: "club messages: one written to post later, gone when it posts or staff delete it; one that didn't post waits for staff",
  message_scheduled_group: "club messages: the groups a scheduled message is for, gone with it",
  message_version: "club messages: every saved state of a message, never changed; an Admin's delete erases them",
  club_file: "the club files families can open, for everyone or for chosen groups: kept until staff replace or remove one",
  club_file_group: "club files: the groups a file is for, gone with the file",
  message_version_file: "club messages: which files each version has",
  message_read: "club messages: which messages each parent has read, gone with the person",
  backup_file: "the backups on the server as the backup service last listed its folder: a mirror it rewrites at each look, never past its life",
  email_template_version: "email templates: every saved state of the club's words for an email, never changed, the newest the one sent",
  club_event: "the club's calendar events: a cancelled one stays, marked so, and nothing is deleted",
  fundraiser: "what the club ran and what it raised: the source of every credit given",
  fundraising_credit: "each family's credits, with what was taken back: a balance is worked out from these and the uses, and carries over",
  fundraising_use: "fundraising credit used on a payment, put back or not: history of what a family owed",
  lent_item: "what the club lends: one that was ever lent is retired, never deleted", lent_piece: "each numbered piece of it: one that was ever lent is retired, never deleted",
  lent_loan: "which student had each piece, and when: kept, a change of company included",
  club_group: "the groups of students staff keep, made inactive and never deleted",
  club_group_member: "which students are in each group",
  student_health: "what guardians wrote about a student for trips, sealed: deleted on the club's date, when the student is made inactive or moves, and when a guardian asks (src/lib/student-health)",
  health_reader: "the staff an Admin named to read students' health details; taking one off deletes the row",
  health_sheet: "that a trip sheet was printed, for which trip and students, and when it was destroyed: the record, with none of the details",
  club_event_group: "which groups each calendar event is for",
  push_subscription: "a device's Web Push subscription, gone with its parent session (ON DELETE CASCADE), so the expired sessions this clean-up removes take theirs",
  push_send: "pushes waiting to go: the worker removes each once it is sent, has failed for good or is a day old, and they go with their subscription",
  store_item: "the club store's items, the portal's own or copied from its store plugin: one the source stops selling is kept, marked gone, so orders still name it",
  store_option: "each store item's sizes, prices and stock: kept, marked gone, as items are",
  dues_payment: "a family's dues payments made online, its record of what it paid: kept",
  dues_payment_line: "what each dues payment was for: kept with the payment, and counted toward its requirement",
  dues_payment_mail: "whether the guardian who made a dues payment was emailed that it is in, one row a payment: kept with it, so no second email is ever sent",
  store_order: "the store's orders, a family's or a public shop buyer's, the record of what was bought and paid: kept",
  store_order_line: "each store order's lines, as they were when it was placed: kept with the order",
  stripe_connection: "the Stripe store's connection to the club's account: kept, cleared by Disconnect",
  store_code: "the store's discount codes: one that ended is kept, so the orders that used it still name it",
  store_code_item: "the items a discount code is for: kept with the code",
  store_bag_code: "the discount code in a family's store bag: gone with the bag, when it is checked out or emptied",
  store_bag_line: "a family's store bag: kept until the family checks it out or takes a line out",
  outside_calendar: "the public calendars from outside that an Admin added, kept until one is removed",
  outside_calendar_event: "the copy of an outside calendar's events, a cache: replaced whole at each read, and gone with its calendar",
  outside_calendar_left_out: "the titles staff leave out of an outside calendar, kept until they are put back, and gone with their calendar",
  square_connection: "the Square store plugin's one connection row, replaced in place; its tokens are cleared at Disconnect",
  square_payment_link: "each Square payment link the portal made, for a store order or for a dues payment: kept with it, so the read-back only ever asks about orders the portal made",
  calendar_feed: "a guardian's private calendar link for a family: kept while it stands (a new link takes its place in the row), gone when turned off or ended with their guardian row or a sign-in reset",
};

/**
 * A finished write to QuickBooks that something still decides by, so it is kept whatever its age (issue #477). Each is the
 * only record that QuickBooks may have made, or voided, something the portal never heard back about:
 *
 * - A store invoice's create, while its order waits: the order is never closed as unpaid while the create may have gone.
 * - A buy-out's invoice write given up, while the buy-out is live and not paid, or was ended by a change of company: it
 *   says whether staff may close it, and what the treasurer still has to look for in the earlier company's books.
 * - A family's, member's or student's create given up after a try QuickBooks may have taken, while its record has no link
 *   in that company: no second customer, and no second family, is made for it.
 */
const stillDecides = () => {
  const op = sql`${writeQueue.request}->>'op'`;
  return or(
    sql`${op} = 'store_invoice_create' and exists (select 1 from ${storeOrder} where ${storeOrder.id}::text = ${writeQueue.request}->>'orderId' and ${storeOrder.state} = 'waiting')`,
    sql`${writeQueue.state} = 'given_up' and ${op} in ('invoice_create', 'invoice_void') and exists (select 1 from ${buyout} where ${buyout.id}::text = ${writeQueue.request}->>'buyoutId'
      and (${buyout.state} in ('being_invoiced', 'invoiced', 'being_voided', 'stuck') or (${buyout.state} = 'voided' and ${buyout.endReason} = 'earlier_company')))`,
    sql`${writeQueue.state} = 'given_up' and ${writeQueue.sent} and ${op} = 'create' and (
      (${writeQueue.request}->>'role' in ('family', 'member') and ${writeQueue.familyId} is not null and not exists (select 1 from ${accountingLink}
        where ${accountingLink.familyId} = ${writeQueue.familyId} and ${accountingLink.system} = ${QUICKBOOKS} and ${accountingLink.realmId} = ${writeQueue.realmId}))
      or (${writeQueue.request}->>'role' = 'student' and ${writeQueue.studentId} is not null and not exists (select 1 from ${accountingLink}
        where ${accountingLink.studentId} = ${writeQueue.studentId} and ${accountingLink.system} = ${QUICKBOOKS} and ${accountingLink.realmId} = ${writeQueue.realmId})))`,
  )!;
};

export const removedInAll = (c: CleanupCounts): number => Object.values(c).reduce((a, b) => a + b, 0);

/** The counts as a sentence for the job history, e.g. "Removed 3 expired parent sessions and 12 rate-limit records." */
export function describeCleanup(c: CleanupCounts): string {
  const parts = (Object.keys(WORDS) as (keyof CleanupCounts)[]).filter((k) => c[k] > 0).map((k) => `${c[k]} ${WORDS[k][c[k] === 1 ? 0 : 1]}`);
  if (parts.length === 0) return "Nothing to remove.";
  return `Removed ${parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`}.`;
}

/**
 * Deletes what is past any use, and nothing else. Every rule is "strictly older than its life": a row whose time is
 * exactly now, or a second ahead, stays.
 *
 * - Sessions of both doors whose `expires_at` has passed. Better Auth already refuses them; a parent's session is
 *   renewed by use (sessions.ts), so one that has run out was not used for 90 days.
 * - Sign-in codes spent more than a code's life ago (CODE_TTL_MS), or never spent and expired, once they are older than
 *   the wait between two sends: until then the newest code, used or not, is what holds back the next one, and until a
 *   code's life has passed since it was spent, the sign-in that spent it reads it again at its last check
 *   (signinStands(), signin-codes.ts), which a reset refuses by deleting it.
 * - A person's set-up and reset links (`parent_signin_token`) spent more than a code's life ago (CODE_TTL_MS), or never
 *   spent and past their expiry: a link works once, and only before it expires, and until a code's life has passed since it was spent,
 *   the set-up link's sign-in that spent it reads it again at its last check (signinStands(), signin-codes.ts).
 * - An authenticator app's set-up (`parent_authenticator`) never confirmed and older than AUTHENTICATOR_SETUP_LIFE_MS
 *   (authenticator.ts): an app in force is never deleted by age. A backup code (`parent_backup_code`) spent more than
 *   a code's life ago (CODE_TTL_MS), as a spent code is kept: the sign-in that spent it reads it again at its last
 *   check (signinStands(), signin-codes.ts). An unspent backup code never expires.
 * - Remembered devices (`parent_device`) past their expiry: a device is remembered only until then, renewed by use.
 * - Rate-limit records older than their kind's window (rate-limit.ts counts only those inside it): the sign-in limits
 *   and the limits on a parent's own contact edits, each kind by its own window.
 * - Email changes whose link has expired, confirmed or not.
 * - Money figures for a family the roster cache no longer holds: nobody can be shown them (family-money.ts). Skipped
 *   while the cache holds no customers at all, which says the roster is missing, not that every family left.
 * - Job history older than JOB_HISTORY_DAYS, except each job's newest run and its newest run that worked: the health
 *   page and the "is it due" check read those.
 * - Reminder claims and scheduled rounds older than REMINDER_CLAIM_DAYS, the forms' and the due-date reminders': they
 *   only stop a second reminder the same day.
 *   A signed form's evidence is never deleted.
 * - Staff roster writes that went through or were given up more than FINISHED_WRITES_DAYS ago, but for one that is still
 *   the only record of what QuickBooks may hold (stillDecides()). Waiting and stuck ones stay until they finish.
 * - A file uploaded for a message and never posted, still held by whoever uploaded it, older than
 *   HELD_MESSAGE_FILE_HOURS: a post or an edit takes up only the files its form holds now. A posted file stays, and so
 *   does one saved with a scheduled message, until that posts or is deleted.
 * - A photo uploaded for a store item's form and never saved with an item, still held by whoever uploaded it, older than
 *   HELD_STORE_PHOTO_HOURS. A photo an item shows stays, and so does one an item on its way to QuickBooks waits with,
 *   however long that takes.
 * - A shipped store order's address SHIP_ADDRESS_DAYS after the order was sent, or refunded: whichever came first. Each
 *   leaves its own audit row, without the address. One not sent yet stays; one that closed unpaid went with the closing.
 * - The mail rows of store orders marked sent, queued more than STORE_MAIL_DAYS ago, sent or not: the order says when it
 *   was sent, and its audit rows who marked it.
 * - The name, email and pickup name of a buyer in the public shop, BUYER_MONTHS after their order was paid or
 *   BUYER_UNPAID_DAYS after it closed unpaid, each with an audit row that names the order alone. The row stays, empty,
 *   beside the order and its figures.
 * - A staff set-up link STAFF_LINK_DAYS past its expiry.
 * - The mail rows of a message's version saved more than MESSAGE_MAIL_DAYS ago: staff read who a version was emailed
 *   to, and what failed, while it is news. The message and its versions stay.
 * - The mail rows of a cancelled or changed club event queued more than CALENDAR_MAIL_DAYS ago, sent or not: the event
 *   stays, and its audit rows say whether it was emailed and to how many addresses.
 * - The reasons families gave for a student who can't make an event, once its last day is more than LIST_DAYS ago, when
 *   its list closes to changes; and what families said and who came, once it is more than ATTENDANCE_DAYS ago, all on the
 *   club's date. The mail rows about them queued more than ABSENCE_MAIL_DAYS ago, sent or not.
 * - Requests to the backup service finished more than BACKUP_REQUEST_DAYS ago: the page shows only the latest of each
 *   kind, and the audit log keeps who asked. One not finished stays.
 * - The counts of calls to QuickBooks of UTC days more than CALL_COUNT_DAYS ago, whether QuickBooks is on or not.
 * - Checks of who to bill (`qbo_bill_check`) read more than a day ago: one is good for 15 minutes.
 * - Parents' requests for another guardian answered or taken back more than GUARDIAN_REQUEST_DAYS ago: the audit log
 *   keeps what happened. A waiting one stays until someone answers.
 * - Better Auth's verification rows of both doors (a staff sign-in's state while it is at Microsoft or Google) whose
 *   `expires_at` has passed: Better Auth refuses them already, and leaves them behind.
 *
 * The audit log is never touched: it is append-only.
 */
export async function cleanUp(tx: Tx, now: Date = new Date()): Promise<CleanupCounts> {
  const n = (rows: unknown[]) => rows.length;
  const staffSessions = n(await tx.delete(staffAuthSession).where(lt(staffAuthSession.expiresAt, now)).returning({ id: staffAuthSession.id }));
  // What hangs on a person goes in the order src/lib/parents/sessions.ts gives (lockedPerson()): the rows of everyone
  // it touches first, FOR UPDATE in id order, then their requests, then their codes, then their set-up and reset links,
  // their authenticator apps and backup codes (since SI-6a) and remembered devices (the sign-in release's, which hang on
  // the person as a code does), then their sessions. So the
  // clean-up never waits on a person's change of address while that change waits on it.
  const requestGone = lt(parentEmailChange.expiresAt, now);
  // A spent code stays for a code's life after it was spent: the code door's last check (signinStands()) reads it again,
  // and refuses the sign-in when it is gone, as a reset (which deletes those spent within a code's life) means it to.
  const codeGone = and(
    or(lt(signinCode.usedAt, new Date(now.getTime() - CODE_TTL_MS)), and(isNull(signinCode.usedAt), lt(signinCode.expiresAt, now))),
    lt(signinCode.createdAt, new Date(now.getTime() - RESEND_AFTER_MS)));
  // A spent link stays for a code's life after it was spent, as a spent code does: a set-up link's sign-in reads it again
  // at its last check (signinStands()), right after the set that spent it, and refuses the sign-in when it is gone. So
  // only an unused link goes for its expiry: one spent a moment before it expired stays its code's life too. (A link
  // the request page holds while its mail goes, used_at set to created_at, is a spent one here: gone after a code's
  // life if the portal never came back to it.)
  const linkGone = or(lt(parentSigninToken.usedAt, new Date(now.getTime() - CODE_TTL_MS)),
    and(isNull(parentSigninToken.usedAt), lt(parentSigninToken.expiresAt, now)));
  const deviceGone = lt(parentDevice.expiresAt, now);
  const sessionGone = lt(parentAuthSession.expiresAt, now);
  await tx.select({ id: parent.id }).from(parent).where(or(
    inArray(parent.id, tx.select({ id: parentEmailChange.parentId }).from(parentEmailChange).where(requestGone)),
    inArray(parent.id, tx.select({ id: signinCode.parentId }).from(signinCode).where(codeGone)),
    inArray(parent.id, tx.select({ id: parentSigninToken.parentId }).from(parentSigninToken).where(linkGone)),
    ...secondStepPeopleToClean(tx, now, CODE_TTL_MS).map((people) => inArray(parent.id, people)),
    inArray(parent.id, tx.select({ id: parentDevice.parentId }).from(parentDevice).where(deviceGone)),
    inArray(parent.id, tx.select({ id: parentAuthUser.parentId }).from(parentAuthUser).innerJoin(parentAuthSession, eq(parentAuthSession.userId, parentAuthUser.id)).where(sessionGone)),
  )).orderBy(parent.id).for("update");
  const emailChanges = n(await tx.delete(parentEmailChange).where(requestGone).returning({ id: parentEmailChange.id }));
  const signinCodes = n(await tx.delete(signinCode).where(codeGone).returning({ id: signinCode.id }));
  const signinLinks = n(await tx.delete(parentSigninToken).where(linkGone).returning({ id: parentSigninToken.id }));
  const staffLinks = n(await tx.delete(staffSigninToken).where(lt(staffSigninToken.expiresAt, new Date(now.getTime() - STAFF_LINK_DAYS * 86_400_000))).returning({ id: staffSigninToken.id }));
  const { unfinishedSetups: unfinishedAuthenticators, spentBackupCodes } = await cleanUpSecondSteps(tx, now, CODE_TTL_MS);
  const rememberedDevices = n(await tx.delete(parentDevice).where(deviceGone).returning({ id: parentDevice.id }));
  const parentSessions = n(await tx.delete(parentAuthSession).where(sessionGone).returning({ id: parentAuthSession.id }));

  const kinds = Object.keys(RATE_LIMITS) as RateLimitKind[];
  let rateLimitEvents = 0;
  for (const kind of kinds) {
    rateLimitEvents += n(await tx.delete(rateLimitEvent)
      .where(and(eq(rateLimitEvent.kind, kind), lt(rateLimitEvent.at, new Date(now.getTime() - RATE_LIMITS[kind].windowMs)))).returning({ id: rateLimitEvent.id }));
  }
  // A kind this version doesn't know (left by another version) is kept for the longest window any kind has.
  const longest = Math.max(...kinds.map((k) => RATE_LIMITS[k].windowMs));
  rateLimitEvents += n(await tx.delete(rateLimitEvent)
    .where(and(notInArray(rateLimitEvent.kind, kinds), lt(rateLimitEvent.at, new Date(now.getTime() - longest)))).returning({ id: rateLimitEvent.id }));

  // A family's figures go only when its family customer (the customer its family record's own link names, in the
  // roster's company) is gone from the roster cache altogether: never because the family is inactive, since an inactive
  // customer is still in the cache. Skipped while the cache is empty.
  const money = n(await tx.delete(familyMoney)
    .where(sql`exists (select 1 from qbo_customer) and not exists (select 1 from accounting_link l join qbo_customer c on c.qbo_id = l.customer_id
      where l.family_id = ${familyMoney.familyId} and l.system = 'quickbooks'
        and l.realm_id = (select s.value->>'realmId' from setting s where s.key = 'roster.source'))`)
    .returning({ id: familyMoney.familyId }));

  const cutoff = new Date(now.getTime() - JOB_HISTORY_DAYS * 86_400_000);
  const jobRuns = n(await tx.delete(jobRun).where(and(lt(jobRun.startedAt, cutoff),
    sql`${jobRun.id} <> (select max(j.id) from job_run j where j.job = ${jobRun.job})`,
    sql`${jobRun.id} is distinct from (select max(j.id) from job_run j where j.job = ${jobRun.job} and j.outcome = 'ok')`)).returning({ id: jobRun.id }));

  const yearAgo = new Date(now.getTime() - REMINDER_CLAIM_DAYS * 86_400_000);
  const reminderClaims = n(await tx.delete(formReminderClaim).where(lt(formReminderClaim.createdAt, yearAgo)).returning({ id: formReminderClaim.id }))
    + n(await tx.delete(formReminderRound).where(lt(formReminderRound.createdAt, yearAgo)).returning({ id: formReminderRound.id }))
    + n(await tx.delete(requirementReminder).where(lt(requirementReminder.createdAt, yearAgo)).returning({ id: requirementReminder.id }));
  const writes = n(await tx.delete(writeQueue).where(and(inArray(writeQueue.state, ["done", "given_up"]),
    lt(writeQueue.finishedAt, new Date(now.getTime() - FINISHED_WRITES_DAYS * 86_400_000)), not(stillDecides()))).returning({ id: writeQueue.id }));

  const verifications = n(await tx.delete(staffAuthVerification).where(lt(staffAuthVerification.expiresAt, now)).returning({ id: staffAuthVerification.id }))
    + n(await tx.delete(parentAuthVerification).where(lt(parentAuthVerification.expiresAt, now)).returning({ id: parentAuthVerification.id }));

  const retiredSettings = RETIRED_SETTINGS.length === 0 ? 0
    : n(await tx.delete(setting).where(inArray(setting.key, [...RETIRED_SETTINGS])).returning({ key: setting.key }));

  const heldMessageFiles = n(await tx.delete(messageFile).where(and(isNotNull(messageFile.heldBy),
    lt(messageFile.uploadedAt, new Date(now.getTime() - HELD_MESSAGE_FILE_HOURS * 3_600_000)),
    notExists(tx.select({ one: sql`1` }).from(messageVersionFile).where(eq(messageVersionFile.fileId, messageFile.id))),
    notExists(tx.select({ one: sql`1` }).from(messageScheduled).where(sql`${messageFile.id} = any(${messageScheduled.fileIds})`)))).returning({ id: messageFile.id }));
  const heldStorePhotos = n(await tx.delete(storePhoto).where(and(isNotNull(storePhoto.heldBy),
    lt(storePhoto.uploadedAt, new Date(now.getTime() - HELD_STORE_PHOTO_HOURS * 3_600_000)),
    notExists(tx.select({ one: sql`1` }).from(storeItem).where(eq(storeItem.photoId, storePhoto.id))), not(waitsWithCreate()))).returning({ id: storePhoto.id }));
  const addressGone = new Date(now.getTime() - SHIP_ADDRESS_DAYS * 86_400_000);
  // The orders are locked first, which reads each again once an Undo sent under way is done: one put back to send keeps its address.
  const past = await tx.select({ id: storeOrder.id }).from(storeOrder).innerJoin(storeOrderAddress, eq(storeOrderAddress.orderId, storeOrder.id))
    .where(or(lt(storeOrder.sentAt, addressGone), and(eq(storeOrder.state, "refunded"), lt(storeOrder.closedAt, addressGone)))).orderBy(storeOrder.id).for("update", { of: storeOrder });
  const shipAddresses = past.length === 0 ? 0 : await removeAddresses(tx, inArray(storeOrderAddress.orderId, past.map((o) => o.id)), "past_its_time", CLEANUP_ACTOR);
  const storeMail = n(await tx.delete(storeOrderMail).where(lt(storeOrderMail.createdAt, new Date(now.getTime() - STORE_MAIL_DAYS * 86_400_000))).returning({ id: storeOrderMail.id }));
  const shopBuyers = await removeBuyers(tx, now, CLEANUP_ACTOR);
  const mailGone = n(await tx.delete(messageMail).where(inArray(messageMail.versionId,
    tx.select({ id: messageVersion.id }).from(messageVersion).where(lt(messageVersion.savedAt, new Date(now.getTime() - MESSAGE_MAIL_DAYS * 86_400_000)))))
    .returning({ id: messageMail.id }));
  const calendarMailGone = n(await tx.delete(calendarMail).where(lt(calendarMail.createdAt, new Date(now.getTime() - CALENDAR_MAIL_DAYS * 86_400_000)))
    .returning({ id: calendarMail.id }));
  const today = await clubToday(now);
  const eventsBefore = (days: number) => tx.select({ id: clubEvent.id }).from(clubEvent).where(lt(clubEvent.endsOn, daysAfter(today, -days)));
  const absences = n(await tx.delete(eventAbsence).where(inArray(eventAbsence.eventId, eventsBefore(ATTENDANCE_DAYS))).returning({ id: eventAbsence.id }));
  const attendance = n(await tx.delete(eventAttendance).where(inArray(eventAttendance.eventId, eventsBefore(ATTENDANCE_DAYS))).returning({ id: eventAttendance.id }));
  const absenceReasons = n(await tx.update(eventAbsence).set({ reason: null })
    .where(and(isNotNull(eventAbsence.reason), inArray(eventAbsence.eventId, eventsBefore(LIST_DAYS)))).returning({ id: eventAbsence.id }));
  const absenceMailGone = n(await tx.delete(absenceMail).where(lt(absenceMail.createdAt, new Date(now.getTime() - ABSENCE_MAIL_DAYS * 86_400_000)))
    .returning({ id: absenceMail.id }));
  const backupRequests = n(await tx.delete(backupRequest).where(lt(backupRequest.finishedAt, new Date(now.getTime() - BACKUP_REQUEST_DAYS * 86_400_000)))
    .returning({ id: backupRequest.id }));

  const callCounts = n(await tx.delete(qboCallCount).where(lt(qboCallCount.day, new Date(now.getTime() - CALL_COUNT_DAYS * 86_400_000).toISOString().slice(0, 10))).returning({ day: qboCallCount.day }));
  const billChecks = n(await tx.delete(qboBillCheck).where(lt(qboBillCheck.readAt, new Date(now.getTime() - 86_400_000))).returning({ id: qboBillCheck.id }));
  const guardianRequests = n(await tx.delete(guardianRequest).where(and(ne(guardianRequest.state, "waiting"),
    lt(guardianRequest.answeredAt, new Date(now.getTime() - GUARDIAN_REQUEST_DAYS * 86_400_000)))).returning({ id: guardianRequest.id }));
  const registrationAsks = n(await tx.delete(registrationAsk).where(lt(registrationAsk.expiresAt, new Date(now.getTime() - REGISTRATION_ASK_DAYS * 86_400_000))).returning({ id: registrationAsk.id }));
  const registrations = n(await tx.delete(registration).where(and(ne(registration.state, "waiting"),
    lt(registration.answeredAt, new Date(now.getTime() - REGISTRATION_DAYS * 86_400_000)))).returning({ id: registration.id }));
  return { staffSessions, parentSessions, signinCodes, signinLinks, staffLinks, unfinishedAuthenticators, spentBackupCodes, rememberedDevices, rateLimitEvents, emailChanges, familyMoney: money, jobRuns, reminderClaims, writeQueue: writes, verifications, retiredSettings, heldMessageFiles, messageMail: mailGone, calendarMail: calendarMailGone, absenceReasons, absences, attendance, absenceMail: absenceMailGone, backupRequests, heldStorePhotos, shipAddresses, storeMail, shopBuyers, callCounts, billChecks, guardianRequests, registrationAsks, registrations };
}

/**
 * One run of the daily clean-up, recorded in the job history. The deletes and the audit row are one transaction: a
 * run that removed something leaves exactly one `cleanup.run` audit row with the counts, and a run that removed
 * nothing leaves none. `now` decides what has expired, so it is always the real time outside a test.
 */
export async function runCleanup(now: Date = new Date()): Promise<{ ok: boolean; counts: CleanupCounts | null }> {
  const [run] = await db.insert(jobRun).values({ job: CLEANUP_JOB, startedBy: "worker" }).returning();
  try {
    const counts = await db.transaction(async (tx) => {
      const c = await cleanUp(tx, now);
      if (removedInAll(c) > 0) {
        await writeAudit({ actor: CLEANUP_ACTOR, action: "cleanup.run", targetType: "job_run", targetId: String(run!.id), after: c }, tx);
      }
      return c;
    });
    await db.update(jobRun).set({ finishedAt: new Date(), outcome: "ok", detail: describeCleanup(counts) }).where(eq(jobRun.id, run!.id));
    return { ok: true, counts };
  } catch {
    // Nothing of the error is kept: it could quote a row.
    await db.update(jobRun).set({ finishedAt: new Date(), outcome: "failed", detail: "The clean-up couldn't finish. Nothing was removed. (unexpected)" }).where(eq(jobRun.id, run!.id));
    return { ok: false, counts: null };
  }
}

/** The job name of the sweep below, in a wake's answer, and the key of its mark (./marks.ts). */
export const CHALLENGE_SWEEP_JOB = "parents.challenges_swept";

/**
 * Better Auth's verification rows of both doors past their expiry (the staff door's since staff may have passkeys), at every wake of the worker, beside the daily clean-up's
 * delete of the same rows (the sign-in release, slice SI-7a). The passkey library's challenge, which any visitor may ask
 * for (/passkey/generate-authenticate-options), writes one for each ask, living 300 seconds; with no client address
 * (CLIENT_IP_HEADER none) no cap per address can hold it, so this sweep is what bounds the table, to about five minutes
 * of requests and one wake. Strictly past expiry, as cleanUp() deletes them: a row whose time is now or later stays.
 * One delete for each, counted by the database and returning no row. The rows are the library's, not the club's: nothing of
 * them is audited (the daily clean-up's count of them still is). `now` is the real time outside a test.
 */
export async function sweepExpiredChallenges(now: Date = new Date()): Promise<number> {
  const parents = await db.delete(parentAuthVerification).where(lt(parentAuthVerification.expiresAt, now));
  const staff = await db.delete(staffAuthVerification).where(lt(staffAuthVerification.expiresAt, now));
  return parents.count + staff.count;
}
