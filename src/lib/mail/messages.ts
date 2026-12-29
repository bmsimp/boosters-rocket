import { frame, lineHtml, mailText, type Brand } from "@/lib/email-templates/frame";
import * as T from "@/lib/email-templates/catalog";
import {
  renderEmail,
  type ClubEventWords, type ClubMessageBody, type DuesPaidWords, type EarlierLinkWords, type RequirementDueWords, type SetupLinkWords, type SignerWords, type VolunteerDueWords, type VolunteerShiftWords, type VolunteerWho,
} from "@/lib/email-templates/catalog";
import type { MailMessage } from "./types";

/*
 * The mails the portal sends, one function each, as the senders call them. Since the email templates
 * (docs/superpowers/specs/2026-11-28-email-templates-design.md) each is drawn from its template in @/lib/email-templates/catalog.ts: the
 * club's own words where it saved some (`Brand.templates`, read by currentBrand()), else the default words, which are
 * the words each sent before, byte for byte (tests/unit/mail-templates.test.ts). The links, codes and safety lines are
 * the templates' fixed parts, written by the portal whatever the words around them.
 */

export { esc, POWERED_BY, type Brand } from "@/lib/email-templates/frame";
export type { ClubEventWords, ClubMessageBody, EarlierLinkWords, RequirementDueWords, SetupLinkWords, VolunteerDueWords, VolunteerShiftWords, VolunteerWho };


/** The second step of a sign-in on a new device: the code, sent only after the right password. The subject carries the code (tests/e2e/journey-helpers.ts reads it). */
export const signinCodeMessage = (b: Brand, to: string, code: string, o: { passwordPage: string; minutes: number }): MailMessage =>
  renderEmail(T.signinCode, b, to, { code, ...o });
/** The code that confirms a change to how a parent signs in, asked for in a session that is already signed in. */
export const changeCodeMessage = (b: Brand, to: string, code: string, o: { settingsPage: string; minutes: number }): MailMessage =>
  renderEmail(T.changeCode, b, to, { code, ...o });
/** The welcome: a new set-up link, the earlier one that still works, or (null) where to sign in with a password. It names no family. */
export const welcomeMessage = (b: Brand, to: string, o: { appUrl: string; contact: string | null; link: SetupLinkWords | EarlierLinkWords | null }): MailMessage =>
  renderEmail(T.welcome, b, to, o);
/** The set-up link an Admin's press mails to a person the club welcomed before, who has no password. */
export const choosePasswordMessage = (b: Brand, to: string, o: { appUrl: string; contact: string | null; link: SetupLinkWords }): MailMessage =>
  renderEmail(T.choosePassword, b, to, o);
/** A parent's change of sign-in address, to the new address: the link that confirms it. */
export const emailChangeConfirmMessage = (b: Brand, to: string, o: { link: string }): MailMessage => renderEmail(T.emailChangeConfirm, b, to, o);
/** The same change, to the old address: that it was asked for. No link, and not the new address. */
export const emailChangeNoticeMessage = (b: Brand, to: string): MailMessage => renderEmail(T.emailChangeNotice, b, to, {});
/** A change of sign-in address staff asked for, to the new address: the link that confirms it, with no signing in. */
export const staffEmailConfirmMessage = (b: Brand, to: string, o: { link: string }): MailMessage => renderEmail(T.staffEmailConfirm, b, to, o);
/** The same change, to the old address: that the club was asked for it. No link, not the new address, not who asked or why. */
export const staffEmailNoticeMessage = (b: Brand, to: string): MailMessage => renderEmail(T.staffEmailNotice, b, to, {});
/** A set-up link from "Set up or reset my password": the person has no password yet. */
export const passwordSetupMessage = (b: Brand, to: string, o: { link: string; life: string }): MailMessage => renderEmail(T.passwordSetup, b, to, o);
/** A reset link from "Set up or reset my password": the person has a password, and chooses a new one with it. */
export const passwordResetMessage = (b: Brand, to: string, o: { link: string; life: string }): MailMessage => renderEmail(T.passwordReset, b, to, o);
/** The link an Admin emails someone added to the staff, to set up their portal sign-in. It names nobody. */
export const staffSetupMessage = (b: Brand, to: string, o: { link: string; life: string }): MailMessage => renderEmail(T.staffSetup, b, to, o);
/** The link to choose a new staff password, to the person who asked on Staff sign in. */
export const staffPasswordResetMessage = (b: Brand, to: string, o: { link: string; life: string }): MailMessage => renderEmail(T.staffPasswordReset, b, to, o);
/** The mail of an Admin's reset of a staff member's sign-in, with their new set-up link. It names nobody, and gives no reason. */
export const staffSigninResetMessage = (b: Brand, to: string, o: { link: string; life: string }): MailMessage => renderEmail(T.staffSigninReset, b, to, o);
/** To each Admin before the Microsoft certificate expires: the day, whether the portal's email stops too, and where to replace it. */
export const certificateExpiringMessage = (b: Brand, to: string, o: { day: string; dayShort: string; mailStops: boolean; link: string }): MailMessage =>
  renderEmail(T.certificateExpiring, b, to, o);
/** The mail of an Admin's reset of a parent's sign-in. It names no family, student, other person or Admin. */
export const signinResetMessage = (b: Brand, to: string, o: { link: string; life: string; contact: string | null; strict: boolean; accounts?: readonly string[] }): MailMessage =>
  renderEmail(T.signinReset, b, to, o);
/** The club's answer to a parent who asked for another guardian: the name they typed, never why, nor who has the address. */
export const guardianRequestAnsweredMessage = (b: Brand, to: string, o: { name: string; added: boolean; link: string }): MailMessage =>
  renderEmail(T.guardianRequestAnswered, b, to, o);
/** The link a new family registers with, to the address someone typed on the club's registration page. */
export const continueRegistrationMessage = (b: Brand, to: string, o: { link: string }): MailMessage => renderEmail(T.registrationContinue, b, to, o);
/** To an address someone tried to register that has a sign-in already: the way to sign in, and nothing of who asked. */
export const alreadyRegisteredMessage = (b: Brand, to: string, o: { link: string }): MailMessage => renderEmail(T.registrationHasSignIn, b, to, o);
/** To a guardian of a registration staff added who isn't sent the welcome: how to sign in, by the door and the club's level. It names no family, student or person. */
export const registrationAddedMessage = (b: Brand, to: string, o: { appUrl: string; signins: boolean; strict: boolean }): MailMessage => renderEmail(T.registrationAdded, b, to, o);
/** To the address a declined registration confirmed: that the family wasn't added, never why. */
export const registrationDeclinedMessage = (b: Brand, to: string): MailMessage => renderEmail(T.registrationDeclined, b, to, {});
/** The notice after a parent changed their password in sign-in settings. No link that acts. */
export const passwordChangedMessage = (b: Brand, to: string, o: { passwordPage: string; contact: string | null }): MailMessage =>
  renderEmail(T.passwordChanged, b, to, o);
/** To the person each time a Google or Microsoft account is connected to their sign-in: never which account. */
export const accountConnectedMessage = (b: Brand, to: string, o: { provider: string; contact: string | null }): MailMessage => renderEmail(T.accountConnected, b, to, o);
/** To the new address after a change of sign-in email disconnected their Google or Microsoft account: which kind, never the account. */
export const accountsDisconnectedMessage = (b: Brand, to: string, o: { providers: readonly string[]; passwordFirst: { page: string } | { askClub: true } | null; contact: string | null }): MailMessage => renderEmail(T.accountsDisconnected, b, to, o);

/** On signing up for a shift: the shift, until when it can be cancelled, and a calendar file. */
export const volunteerSignupMessage = (b: Brand, to: string, o: { who: VolunteerWho; shift: VolunteerShiftWords; contact: string; cancelUntil: string | null; link: string; calendar: string }): MailMessage =>
  renderEmail(T.volunteerSignup, b, to, o);
/** When staff change a shift's time or place: what it was, what it is now, and the calendar file again. */
export const volunteerChangeMessage = (b: Brand, to: string, o: { who: VolunteerWho; before: VolunteerShiftWords; after: VolunteerShiftWords; contact: string; link: string; calendar: string }): MailMessage =>
  renderEmail(T.volunteerChange, b, to, o);
/** When staff cancel a shift or the whole event. */
export const volunteerCancelMessage = (b: Brand, to: string, o: { who: VolunteerWho; shift: VolunteerShiftWords; whole: "event" | "shift"; contact: string; calendar: string }): MailMessage =>
  renderEmail(T.volunteerCancel, b, to, o);
/** A signed form's copy, to a guardian who signed it, with the sealed PDF when it is small enough, else the download link. */
export const signedFormCopyMessage = (b: Brand, to: string, o: { familyName?: string | null; formTitle: string; forName: string; pdf: Buffer | null; link: string; parts?: number }): MailMessage =>
  renderEmail(T.formCopy, b, to, o);
/** The copy of a form signed in the portal, to a guardian who signed it: its words in full, who signed and when, and the record's code. */
export const signedFormWordsMessage = (b: Brand, to: string, o: { familyName?: string | null; formTitle: string; forName: string; words: ClubMessageBody; signers: SignerWords[]; code: string; link: string | null }): MailMessage =>
  renderEmail(T.formCopyWords, b, to, o);
/** A reminder that a form still needs this guardian's signature. */
export const formReminderMessage = (b: Brand, to: string, o: { familyName?: string | null; formTitle: string; forNames: string[]; due: string | null; pastDue?: boolean; link: string }): MailMessage =>
  renderEmail(T.formReminder, b, to, o);
/** When the club gives up one place: staff removed the sign-up, its student is no longer listed with the family, or either is inactive. No `link` for someone who can't sign in to the family. */
export const volunteerRemovedMessage = (b: Brand, to: string, o: { who: VolunteerWho; shift: VolunteerShiftWords; why: "staff" | "moved" | "inactive"; contact: string; link: string | null; calendar: string }): MailMessage =>
  renderEmail(T.volunteerRemoved, b, to, o);
/** When the next person waiting gets a place that opened: a sign-up's own details, and its calendar file. */
export const waitlistPlaceMessage = (b: Brand, to: string, o: Parameters<typeof volunteerSignupMessage>[2]): MailMessage => renderEmail(T.waitlistPlace, b, to, o);
/** When a place opens after the turnover, to each person waiting: the first to sign up gets it. */
export const waitlistOpenedMessage = (b: Brand, to: string, o: { who: VolunteerWho; shift: VolunteerShiftWords; contact: string; link: string }): MailMessage => renderEmail(T.waitlistOpened, b, to, o);
/** When staff change a shift's day or time, or cancel it: its waitlist has ended. */
export const waitlistEndedMessage = (b: Brand, to: string, o: { who: VolunteerWho; shift: VolunteerShiftWords; why: "changed" | "cancelled"; contact: string; link: string }): MailMessage => renderEmail(T.waitlistEnded, b, to, o);
/** The day before a shift: where and when, and who to contact. */
export const volunteerReminderMessage = (b: Brand, to: string, o: { who: VolunteerWho; shift: VolunteerShiftWords; contact: string; link: string }): MailMessage =>
  renderEmail(T.volunteerReminder, b, to, o);
/** A nudge before a due date: what the family still has to do. Nothing about any other family. */
export const volunteerDueMessage = (b: Brand, to: string, o: { familyName?: string | null; dueWords: string; daysLeft: number; items: VolunteerDueWords[]; link: string }): MailMessage =>
  renderEmail(T.volunteerDue, b, to, o);
/** A reminder before a due date of payments, checklist items, questions and lent items to bring back, and before lent pieces go back (`family`: the page that shows them). Nothing about any other family, and no note staff wrote. */
export const requirementDueMessage = (b: Brand, to: string, o: { familyName?: string | null; dueWords: string; daysLeft: number; items: RequirementDueWords[]; season: string | null; payments: string | null; pay?: string | null; family?: string | null }): MailMessage =>
  renderEmail(T.requirementDue, b, to, o);
/** A club message, or an edit of one, to one parent's sign-in address; `oneFamily` for one their family alone can read. Nothing is attached and nothing is loaded. `stop`: that parent's own link to stop these emails; `replyTo`: where an answer to the poster goes, when they can still sign in. */
export const clubMessageMail = (b: Brand, to: string, o: { poster: string; title: string; update: boolean; oneFamily?: boolean; body: ClubMessageBody; files: string[]; link: string; stop: string; replyTo?: string | null }): MailMessage =>
  ({ ...renderEmail(T.clubMessage, b, to, o), ...(o.replyTo ? { replyTo: o.replyTo } : {}) });

/** A club event staff cancelled (one, or it and the later ones of its series), with a calendar file that takes it out. Nothing about any family. */
export const clubEventCancelledMail = (b: Brand, to: string, o: { event: string; events: ClubEventWords[]; words: string | null; link: string; calendar: string }): MailMessage =>
  renderEmail(T.calendarEventCancelled, b, to, o);
/** A club event whose day, time or place staff changed: as it is now, what it was, and a calendar file with the new copy. */
export const clubEventChangedMail = (b: Brand, to: string, o: { event: string; now: ClubEventWords; was: ClubEventWords | null; link: string; calendar: string }): MailMessage =>
  renderEmail(T.calendarEventChanged, b, to, o);

/** To the staff member an event names: a student can't make it, or can after all. Never the reason. */
export const absenceNoticeMail = (b: Brand, to: string, o: { student: string; out: boolean; event: string; when: string; link: string }): MailMessage =>
  renderEmail(T.absenceNotice, b, to, o);
/** To the guardian who said a student can't make an event whose day staff moved: please tell us again. */
export const absenceDayMovedMail = (b: Brand, to: string, o: { student: string; event: string; day: string; link: string }): MailMessage =>
  renderEmail(T.absenceDayMoved, b, to, o);

/** To the guardian who placed a store order, when staff mark it sent: what was in it, where it went, the carrier and number when there are any. */
export const storeOrderSentMail = (b: Brand, to: string, o: { items: string[]; address: string[] | null; carrier: string | null; tracking: string | null; link: string }): MailMessage =>
  renderEmail(T.storeOrderSent, b, to, o);

/** To the guardian who paid dues online, once the payment is in: what it was for, the fee, the total and what is still left. Nothing about any other family. */
export const duesPaymentPaidMail = (b: Brand, to: string, o: DuesPaidWords): MailMessage => renderEmail(T.duesPaymentPaid, b, to, o);
/** To the address a buyer typed in the public shop, once their order is read back paid: its number, items, total, how to pick up and its own link. */
export const shopReceiptMail = (b: Brand, to: string, o: { number: string; items: string[]; tax: { amount: string; added: boolean } | null; total: string; pickUp: string; link: string }): MailMessage =>
  renderEmail(T.shopReceipt, b, to, o);

/** Outgoing mail's test: not a template, since it proves the connection. */
export function testMessage(b: Brand, to: string): MailMessage {
  const line = `This is a test from the ${b.clubName} portal. Outgoing mail works.`;
  return { to, subject: `Test email from ${b.clubName}`, text: mailText([{ text: line, html: "" }]), html: frame(b, lineHtml(line)) };
}

/** Lines as a mail with fixed words, for Admins alone. */
const plain = (b: Brand, to: string, subject: string, said: string[]): MailMessage =>
  ({ to, subject, text: mailText(said.map((text) => ({ text, html: "" }))), html: frame(b, said.map(lineHtml).join("")) });
const NAMES = new Intl.ListFormat("en-US", { style: "long", type: "conjunction" });

/** To every other Admin, when one names a reader of students' health details. It names staff, never a student. */
export const healthReaderMessage = (b: Brand, to: string, o: { readers: string[]; by: string }): MailMessage =>
  plain(b, to, "Who can read students' health details", [
    `${NAMES.format(o.readers)} can now read students' health details in the ${b.clubName} portal. ${o.by} added them.`,
    "If that isn't right, change it in Settings, Student health details.",
  ]);

/** To every Admin, on the club's date. `on`: that day, YYYY-MM-DD. */
export const healthDeletedMessage = (b: Brand, to: string, o: { on: string; onAgain: boolean }): MailMessage =>
  plain(b, to, "Students' health details were deleted", [
    `The ${b.clubName} portal deleted every student's health details, as the club chose for ${new Date(`${o.on}T00:00:00Z`).toLocaleDateString("en-US", { dateStyle: "long", timeZone: "UTC" })}. ${o.onAgain ? "An Admin has turned them on again since." : "They are off now."}`,
    ...(o.onAgain ? [] : ["To use them again, pick a new date in Settings, Student health details."]),
  ]);
