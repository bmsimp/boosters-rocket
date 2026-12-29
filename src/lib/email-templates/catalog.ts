import { bigCode, esc, lineHtml, lines, mailHtml, mailText, PARAGRAPH, type Block, type Brand, type Line } from "./frame";
import { checkTemplate, doc, field, fixedPart, para, renderBody, renderSubject, type TemplateDoc, type TemplateRules } from "./body";
import type { MailAttachment, MailMessage } from "@/lib/mail/types";
import { FEE_WORDS } from "@/lib/dues/rules";
import { MESSAGE_EMAILS_COPY } from "@/lib/parents/message-emails-copy";
import { QUESTIONS, requestAddedWords, requestDeclinedWords, WRITE_TO_THE_CLUB } from "@/lib/parents/guardian-request-words";

/*
 * Every email the portal sends to a family, as a template (docs/superpowers/specs/2026-11-28-email-templates-design.md):
 * its fields, its fixed parts (what the portal always writes itself: links, codes, how long they work, the safety
 * lines, the lists, the lines about attachments), and its default words, which are the words the portal sent before
 * the club could change them, so an email the club never changed is the same, byte for byte, as before
 * (tests/unit/mail-templates.test.ts). Pure: the senders, the settings pages and the editor's live preview read it.
 */

export const EMAIL_GROUPS = ["Sign-in", "Forms", "Volunteering", "Season and messages", "Store"] as const;
export type EmailGroup = (typeof EMAIL_GROUPS)[number];

/** A field: its id in the body, its label in the editor and in a subject's braces, and the value a preview and a test use. */
export type FieldDef = { id: string; label: string; sample: string };
/** A fixed part: its label in the editor ("the reset link"), and the blocks it draws for one send. */
type FixedDef<D> = { id: string; label: string; render: (d: D, b: Brand) => Block[] };

export type EmailDef<D = never> = {
  key: string;
  group: EmailGroup;
  /** Its name on the list ("Reset your password"), and when it is sent, in one line. */
  title: string;
  sentWhen: string;
  fields: FieldDef[];
  values: (d: D, b: Brand) => Record<string, string | null>;
  fixed: FixedDef<D>[];
  /** Whether the club's words may hold links of their own: never in a Sign-in email. */
  links: boolean;
  /** The subject: one the club may change, written with fields in braces (and how a variant wraps it), or the portal's own. */
  subject: { default: string; wrap?: (d: D, s: string) => string } | { fixed: (d: D, b: Brand) => string };
  body: TemplateDoc;
  /** What a preview and a test send fill it with: plainly samples, a link that opens nothing. */
  sample: (b: Brand) => D;
  attachments?: (d: D) => MailAttachment[] | undefined;
  /**
   * What the portal writes after the words, whoever wrote them: never a fixed part, so the club's words saved before it
   * was added still stand, and no change of words takes it out.
   */
  closing?: (d: D) => Block[];
};

/** The club's words for the emails it changed: the subject (null where the portal writes it) and the body, as saved. */
export type ClubTemplates = Partial<Record<string, { subject: string | null; body: unknown }>>;

const COMMON: FieldDef[] = [
  { id: "clubName", label: "Club name", sample: "Lakeside Band Boosters" },
  { id: "portal", label: "Portal address", sample: "https://portal.lakesideband.org" },
  { id: "contact", label: "Club contact", sample: "treasurer@lakesideband.org" },
];
const common = (b: Brand, contact?: string | null) => ({ clubName: b.clubName, portal: b.portal ?? null, contact: contact === undefined ? (b.contact ?? null) : contact });
const portalOf = (b: Brand) => b.portal ?? "https://portal.example.org";
const f = field;

/* ---- Shared words ---- */

const NEVER_ASKS = (b: Brand) => `${b.clubName} will never ask you for your password, by email or by phone. Don't share it with anyone.`;
const DID_NOT_ASK = "If you didn't ask for this, you can ignore this email: nothing changes unless the link is used. If these emails keep coming, please tell the club.";
const minutes = (m: number) => (m === 1 ? "1 minute" : `${m} minutes`);
const neverAsks = <D>(): FixedDef<D> => ({ id: "neverAsks", label: "the club never asks for a password", render: (_d, b) => lines([NEVER_ASKS(b)]) });

/** A set-up link as the welcome and the press's mail carry it: its address, its life in words, and whether the club is at Strict. */
export type SetupLinkWords = { url: string; life: string; strict: boolean };
/** A welcome to a person who holds a set-up link that still works: no new link. */
export type EarlierLinkWords = { earlier: true; strict: boolean };
const afterItRunsOut = (appUrl: string, link: SetupLinkWords) => (link.strict
  ? "If the link runs out before you use it, please ask the club to send you a new one."
  : `If the link runs out before you use it, you can ask for a new one at ${appUrl}/sign-in/password`);
const strictLinkLife = (life: string) =>
  `The link works once, for ${life}. Once you've chosen your password, the portal asks you to add a passkey or an authenticator app, which you'll use each time you sign in.`;

/* ---- Volunteering: a shift in words ---- */

export type VolunteerShiftWords = { event: string; role: string | null; when: string; location: string };
export type VolunteerWho = { self: true } | { self: false; name: string };
const helping = (who: VolunteerWho, s: VolunteerShiftWords) => `${who.self ? "You're" : `${who.name} is`} signed up to help at ${s.event}${s.role ? ` (${s.role})` : ""}.`;
const shiftLines = (s: VolunteerShiftWords) => [`When: ${s.when}`, `Where: ${s.location}`];
const calendarFile = (content: string, method: "PUBLISH" | "CANCEL" = "PUBLISH"): MailAttachment => ({ filename: "volunteer-shift.ics", contentType: `text/calendar; charset=utf-8; method=${method}`, content });
const SAMPLE_SHIFT: VolunteerShiftWords = { event: "Fall concert", role: "Ushers", when: "Friday, October 9, 6:00 pm to 8:30 pm", location: "Lakeside High auditorium" };
const SAMPLE_WHO: VolunteerWho = { self: false, name: "Maya Ortiz" };
const SAMPLE_CALENDAR = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Boosters Rocket//sample//EN\r\nEND:VCALENDAR\r\n";
const EVENT: FieldDef = { id: "event", label: "Event", sample: SAMPLE_SHIFT.event };
const HELPING: FieldDef = { id: "helping", label: "Who's helping, and where", sample: helping(SAMPLE_WHO, SAMPLE_SHIFT) };
const SHIFT_CONTACT: FieldDef = { id: "shiftContact", label: "Event contact", sample: "Dana Reyes (dana@lakesideband.org)" };

export type VolunteerDueWords = { title: string; whoMust: string; standing: string };
/** A requirement and where it stands, or (`lent`) a lent piece to bring back and what the family calls the student who has it. */
export type RequirementDueWords = { title: string; forName: string | null; standing: string; lent?: undefined } | { title: string; forName: string; lent: true };
/** A message's body as bodyMail() drew it (src/lib/messages/body.ts): plain text, and HTML with every piece of text escaped. */
export type ClubMessageBody = { text: string; html: string };

const SAMPLE_CODE = "123456";
const sampleLink = (b: Brand, path: string) => `${portalOf(b)}${path}`;

/* ---- The emails ---- */

type CodeData = { code: string; passwordPage?: string; settingsPage?: string; minutes: number };
export const signinCode: EmailDef<CodeData> = {
  key: "signin_code", group: "Sign-in", title: "Sign-in code", sentWhen: "After the right password on a new device.",
  fields: [...COMMON, { id: "code", label: "Sign-in code", sample: SAMPLE_CODE }],
  values: (d, b) => ({ ...common(b), code: d.code }),
  fixed: [
    { id: "bigCode", label: "the code, in large type", render: (d) => [bigCode(d.code)] },
    { id: "life", label: "how long the code works", render: (d) => lines([`It expires in ${minutes(d.minutes)}. We send it after your password was entered correctly on a new device. Nobody can sign in there without it.`]) },
    { id: "notYou", label: "if you didn't just sign in", render: (d) => lines([`If you didn't just sign in, don't share this code: someone may know your password. Set a new one from "Set up or reset my password" at ${d.passwordPage}`]) },
  ],
  links: false,
  subject: { fixed: (d, b) => `Your ${b.clubName} sign-in code: ${d.code}` },
  body: doc(fixedPart("bigCode"), para("Your ", f("clubName"), " sign-in code is ", f("code"), "."), fixedPart("life"), fixedPart("notYou")),
  sample: (b) => ({ code: SAMPLE_CODE, passwordPage: sampleLink(b, "/sign-in/password"), minutes: 10 }),
};

export const changeCode: EmailDef<CodeData> = {
  key: "change_code", group: "Sign-in", title: "Code to confirm a change", sentWhen: "When a parent changes how they sign in.",
  fields: [...COMMON, { id: "code", label: "Sign-in code", sample: SAMPLE_CODE }],
  values: (d, b) => ({ ...common(b), code: d.code }),
  fixed: [
    { id: "bigCode", label: "the code, in large type", render: (d) => [bigCode(d.code)] },
    { id: "what", label: "what the code confirms, and how long it works", render: (d, b) => lines([`Someone signed in to the ${b.clubName} portal as you has asked to change how you sign in. This code confirms that change. It expires in ${minutes(d.minutes)}.`]) },
    { id: "notYou", label: "if that wasn't you", render: (d) => lines([`If that wasn't you, don't share this code. Sign out everywhere from Sign-in settings at ${d.settingsPage}, or ask the club for help.`]) },
  ],
  links: false,
  subject: { fixed: (d, b) => `Your ${b.clubName} sign-in code: ${d.code}, to confirm a change` },
  body: doc(fixedPart("bigCode"), para("Your ", f("clubName"), " sign-in code is ", f("code"), "."), fixedPart("what"), fixedPart("notYou")),
  sample: (b) => ({ code: SAMPLE_CODE, settingsPage: sampleLink(b, "/family/sign-in"), minutes: 10 }),
};

type WelcomeData = { appUrl: string; contact: string | null; link: SetupLinkWords | EarlierLinkWords | null };
export const welcome: EmailDef<WelcomeData> = {
  key: "welcome", group: "Sign-in", title: "Welcome", sentWhen: "When the club welcomes a parent to the portal.",
  fields: COMMON,
  values: (d, b) => common(b, d.contact),
  fixed: [
    { id: "howToSignIn", label: "how to sign in, with the link to choose a password", render: (o, b) => lines(o.link === null
      ? [`You can now sign in to ${b.clubName} with this email address and your password, at ${o.appUrl}/sign-in`]
      : "earlier" in o.link ? [
        `You can now sign in to ${b.clubName} at ${o.appUrl} with this email address.`,
        "A link to choose your password was emailed to you earlier, and it still works.",
        o.link.strict ? "If you can't find it, please ask the club to send you a new one." : `If you can't find it, you can ask for a new one at ${o.appUrl}/sign-in/password`,
      ] : [
        `You can now sign in to ${b.clubName} at ${o.appUrl} with this email address. First, choose your password with this link:`,
        { link: o.link.url },
        o.link.strict ? strictLinkLife(o.link.life) : `The link works once, for ${o.link.life}. After that, you sign in with this email address and the password you chose.`,
        afterItRunsOut(o.appUrl, o.link),
      ]) },
    neverAsks(),
  ],
  links: false,
  subject: { default: "You can now sign in to {Club name}" },
  body: doc(fixedPart("howToSignIn"), fixedPart("neverAsks"), para("Questions? Write to ", f("contact"), ".")),
  sample: (b) => ({ appUrl: portalOf(b), contact: b.contact ?? null, link: { url: sampleLink(b, "/sign-in/set-up/sample"), life: "7 days", strict: false } }),
};

type ChooseData = { appUrl: string; contact: string | null; link: SetupLinkWords };
export const choosePassword: EmailDef<ChooseData> = {
  key: "choose_password", group: "Sign-in", title: "Choose your password", sentWhen: "When an Admin sends a set-up link to a parent welcomed before.",
  fields: COMMON,
  values: (d, b) => common(b, d.contact),
  fixed: [
    { id: "setUp", label: "how to sign in, with the link to choose a password", render: (o, b) => lines([
      `You sign in to the ${b.clubName} portal at ${o.appUrl} with this email address and a password. To choose your password, open this link:`,
      { link: o.link.url },
      o.link.strict ? strictLinkLife(o.link.life) : `The link works once, for ${o.link.life}.`,
      afterItRunsOut(o.appUrl, o.link),
      ...(o.link.strict ? [] : ["If you're signed in to the portal on a phone or computer now, it stays signed in, and you'll need your password the next time you sign in."]),
    ]) },
    neverAsks(),
  ],
  links: false,
  subject: { default: "Choose your password for {Club name}" },
  body: doc(fixedPart("setUp"), fixedPart("neverAsks"), para("Questions? Write to ", f("contact"), ".")),
  sample: (b) => ({ appUrl: portalOf(b), contact: b.contact ?? null, link: { url: sampleLink(b, "/sign-in/set-up/sample"), life: "7 days", strict: false } }),
};

type LinkData = { link: string; life: string };
const linkEmail = (o: { key: string; title: string; sentWhen: string; subject: string; lead: (b: Brand) => string; after: string; path: string; life: string }): EmailDef<LinkData> => ({
  key: o.key, group: "Sign-in", title: o.title, sentWhen: o.sentWhen,
  fields: COMMON,
  values: (_d, b) => common(b),
  fixed: [
    { id: "link", label: "the link, and how long it works", render: (d, b) => lines([o.lead(b), { link: d.link }, `The link works once, for ${d.life}.${o.after}`]) },
    neverAsks(),
    { id: "didNotAsk", label: "if you didn't ask for this", render: () => lines([DID_NOT_ASK]) },
  ],
  links: false,
  subject: { default: o.subject },
  body: doc(fixedPart("link"), fixedPart("neverAsks"), fixedPart("didNotAsk")),
  sample: (b) => ({ link: sampleLink(b, o.path), life: o.life }),
});
export const passwordSetup = linkEmail({
  key: "password_setup", title: "Set up your password", sentWhen: "When a parent with no password asks for one.", subject: "Set up your {Club name} password",
  lead: (b) => `We got a request to set up a password for signing in to ${b.clubName} with this email address. To choose your password, open this link:`,
  after: "", path: "/sign-in/set-up/sample", life: "7 days",
});
export const passwordReset = linkEmail({
  key: "password_reset", title: "Reset your password", sentWhen: "When a parent asks to reset their password.", subject: "Reset your {Club name} password",
  lead: (b) => `We got a request to reset the password you use to sign in to ${b.clubName} with this email address. To choose a new password, open this link:`,
  after: " Until you use it, your password stays as it is.", path: "/sign-in/reset/sample", life: "1 hour",
});

export const staffSetup: EmailDef<LinkData> = {
  key: "staff_setup", group: "Sign-in", title: "Set up your staff sign-in", sentWhen: "When an Admin adds someone who will sign in with a passkey or a password, or emails them a new link.",
  fields: COMMON,
  values: (_d, b) => common(b),
  fixed: [
    { id: "link", label: "the link, and how long it works", render: (d, b) => lines([`${b.clubName} added you to its staff. To set up how you sign in, open this link:`, { link: d.link },
      `The link works once, for ${d.life}. If it runs out, ask an Admin to email you a new one.`]) },
    { id: "notYou", label: "if they weren't expecting it", render: () => lines(["Don't forward this email: whoever opens the link first can sign in as you. If you weren't expecting it, please tell the club."]) },
  ],
  links: false,
  subject: { default: "Set up your {Club name} staff sign-in" },
  body: doc(fixedPart("link"), fixedPart("notYou")),
  sample: (b) => ({ link: sampleLink(b, "/staff/sign-in/set-up/sample"), life: "3 days" }),
};

export const staffPasswordReset: EmailDef<LinkData> = {
  key: "staff_password_reset", group: "Sign-in", title: "Reset your staff password", sentWhen: "When a staff member who signs in with a password asks to reset it.",
  fields: COMMON,
  values: (_d, b) => common(b),
  fixed: [
    { id: "link", label: "the link, and how long it works", render: (d, b) => lines([`We got a request to reset your password for the ${b.clubName} staff pages. To choose a new one, open this link:`, { link: d.link },
      `The link works once, for ${d.life}. Until you use it, your password stays as it is. You'll still need your authenticator app or a backup code to sign in.`]) },
    neverAsks(),
    { id: "didNotAsk", label: "if they didn't ask for this", render: () => lines(["If you didn't ask for this, you can ignore this email: nothing changes unless the link is used. If these emails keep coming, please tell an Admin."]) },
  ],
  links: false,
  subject: { default: "Reset your {Club name} staff password" },
  body: doc(fixedPart("link"), fixedPart("neverAsks"), fixedPart("didNotAsk")),
  sample: (b) => ({ link: sampleLink(b, "/staff/sign-in/reset/sample"), life: "1 hour" }),
};

export const staffSigninReset: EmailDef<LinkData> = {
  key: "staff_signin_reset", group: "Sign-in", title: "Your staff sign-in was reset", sentWhen: "When an Admin resets how a staff member signs in.",
  fields: COMMON,
  values: (_d, b) => common(b),
  fixed: [
    { id: "what", label: "what was reset", render: (_d, b) => lines([`An Admin at ${b.clubName} reset how you sign in to the staff pages, and you've been signed out everywhere.`]) },
    { id: "link", label: "the link, and how long it works", render: (d) => lines(["To set up a new sign-in, open this link:", { link: d.link }, `The link works once, for ${d.life}. If it runs out, ask an Admin to email you a new one.`]) },
    { id: "notYou", label: "if they didn't ask for this", render: () => lines(["Don't forward this email: whoever opens the link first can sign in as you. If you didn't ask for this, please call the club."]) },
  ],
  links: false,
  subject: { default: "Your {Club name} staff sign-in was reset" },
  body: doc(fixedPart("what"), fixedPart("link"), fixedPart("notYou")),
  sample: (b) => ({ link: sampleLink(b, "/staff/sign-in/set-up/sample"), life: "3 days" }),
};

type CertificateData = { day: string; dayShort: string; mailStops: boolean; link: string };
export const certificateExpiring: EmailDef<CertificateData> = {
  key: "certificate_expiring", group: "Sign-in", title: "Microsoft certificate expiring", sentWhen: "To every Admin, 30 and 7 days before the certificate for staff sign-in with Microsoft expires.",
  fields: [...COMMON, { id: "expiryDay", label: "Expiry day", sample: "November 9" }],
  values: (d, b) => ({ ...common(b), expiryDay: d.dayShort }),
  fixed: [
    { id: "what", label: "what expires, and when", render: (d) => lines([`The certificate that lets staff sign in with Microsoft expires on ${d.day}.${d.mailStops ? " The portal can't send email after that day either." : ""}`]) },
    { id: "link", label: "the link to replace it", render: (d) => lines(["To replace it, open this link:", { link: d.link }]) },
  ],
  links: false,
  subject: { default: "Staff can't sign in with Microsoft after {Expiry day}" },
  body: doc(fixedPart("what"), fixedPart("link")),
  sample: (b) => ({ day: "November 9, 2028", dayShort: "November 9", mailStops: true, link: sampleLink(b, "/staff/settings/sign-in") }),
};

/** `accounts`: the Google and Microsoft accounts the reset disconnected, by name; with none, the words say nothing of them. */
type ResetData = { link: string; life: string; contact: string | null; strict: boolean; accounts?: readonly string[] };
export const signinReset: EmailDef<ResetData> = {
  key: "signin_reset", group: "Sign-in", title: "Sign-in was reset", sentWhen: "When an Admin resets a parent's sign-in.",
  fields: COMMON,
  values: (d, b) => common(b, d.contact),
  fixed: [
    { id: "what", label: "what was reset", render: (d, b) => lines([`Someone at ${b.clubName} reset how you sign in to the portal with this email address. Your password, passkeys, authenticator app and backup codes no longer work, and every phone and computer that was signed in has been signed out.${d.accounts?.length ? ` Your ${accountsWere(d.accounts)} too.` : ""}`]) },
    { id: "link", label: "the link, and how long it works", render: (o) => lines(["To choose a new password, open this link:", { link: o.link },
      o.strict ? `The link works once, for ${o.life}. Once you've chosen your password, the portal asks you to add a passkey or an authenticator app before anything else.`
        : `The link works once, for ${o.life}. Once you've chosen your password, you can add a passkey or an authenticator app again under Sign-in settings.`]) },
    { id: "notYou", label: "if you didn't ask the club", render: () => lines(["If you didn't ask the club for this, please contact the club straight away: someone may be trying to get into your account."]) },
    neverAsks(),
  ],
  links: false,
  subject: { default: "Your {Club name} sign-in was reset" },
  body: doc(fixedPart("what"), fixedPart("link"), para("If you asked the club for this, that's all there is to do."), fixedPart("notYou"),
    para("You can write to the club at ", f("contact"), "."), fixedPart("neverAsks")),
  sample: (b) => ({ link: sampleLink(b, "/sign-in/set-up/sample"), life: "7 days", contact: b.contact ?? null, strict: false }),
};

/** `provider`: "Google" or "Microsoft". */
type AccountData = { provider: string; contact: string | null };
export const accountConnected: EmailDef<AccountData> = {
  key: "account_connected", group: "Sign-in", title: "Google or Microsoft account connected", sentWhen: "When a parent connects a Google or Microsoft account.",
  fields: COMMON,
  values: (d, b) => common(b, d.contact),
  fixed: [
    { id: "what", label: "what was connected, and what to do if it wasn't you", render: (d, b) => lines([`A ${d.provider} account can now sign in to ${b.clubName} as you. If you didn't do this, tell the club.`]) },
    neverAsks(),
  ],
  links: false,
  subject: { default: "An account was connected to your {Club name} sign-in" },
  body: doc(fixedPart("what"), para("You can write to the club at ", f("contact"), "."), fixedPart("neverAsks")),
  sample: (b) => ({ provider: "Google", contact: b.contact ?? null }),
};

/**
 * `providers`: the accounts that went, by name, one or two. `passwordFirst`, for a parent with no password: the page that
 * mails them a link to choose one, or, at Strict, that the club sends it. Null for one with a password.
 */
type AccountsGoneData = { providers: readonly string[]; passwordFirst: { page: string } | { askClub: true } | null; contact: string | null };
const accountsWere = (p: readonly string[]) => `${p.join(" and ")} account${p.length === 1 ? " was" : "s were"} disconnected`;
export const accountsDisconnected: EmailDef<AccountsGoneData> = {
  key: "accounts_disconnected", group: "Sign-in", title: "Google or Microsoft account disconnected", sentWhen: "When a parent's sign-in email changes and they had a Google or Microsoft account connected.",
  fields: COMMON,
  values: (d, b) => common(b, d.contact),
  fixed: [
    { id: "what", label: "what was disconnected, and how to connect it again", render: (d, b) => lines([
      `Your sign-in email for ${b.clubName} changed, so your ${accountsWere(d.providers)}.`,
      ...(!d.passwordFirst ? [] : ["page" in d.passwordFirst ? `You haven't chosen a password yet, so do that first, from "Set up or reset my password" at ${d.passwordFirst.page}.`
        : "You haven't chosen a password yet, so ask the club for a link to choose one first."]),
      `To use ${d.providers.length === 1 ? "it" : "them"} again, sign in and connect ${d.providers.length === 1 ? "it" : "them"} in Sign-in settings.`]) },
  ],
  links: false,
  subject: { fixed: (d, b) => `Your ${accountsWere(d.providers)} from ${b.clubName}` },
  body: doc(fixedPart("what"), para("Didn't expect this? Write to ", f("contact"), ".")),
  sample: (b) => ({ providers: ["Google"], passwordFirst: null, contact: b.contact ?? null }),
};

type ChangedData = { passwordPage: string; contact: string | null };
export const passwordChanged: EmailDef<ChangedData> = {
  key: "password_changed", group: "Sign-in", title: "Password was changed", sentWhen: "When a parent changes their password.",
  fields: COMMON,
  values: (d, b) => common(b, d.contact),
  fixed: [
    { id: "what", label: "what changed", render: (_d, b) => lines([`The password you use to sign in to ${b.clubName} with this email address was changed just now, and every phone and computer signed in to the portal was signed out.`]) },
    { id: "notYou", label: "if you didn't change it", render: (o) => lines([`If you didn't change it, please set a new password straight away from "Set up or reset my password" at ${o.passwordPage}, and tell the club.`]) },
    neverAsks(),
  ],
  links: false,
  subject: { default: "Your {Club name} password was changed" },
  body: doc(fixedPart("what"), para("If you changed it, there's nothing more to do. Sign in again with your new password."), fixedPart("notYou"),
    para("You can write to the club at ", f("contact"), "."), fixedPart("neverAsks")),
  sample: (b) => ({ passwordPage: sampleLink(b, "/sign-in/password"), contact: b.contact ?? null }),
};

export const emailChangeConfirm: EmailDef<{ link: string }> = {
  key: "email_change_confirm", group: "Sign-in", title: "Confirm your new email", sentWhen: "To the new address, when a parent changes it.",
  fields: COMMON,
  values: (_d, b) => common(b),
  fixed: [
    { id: "link", label: "the link to confirm, within 24 hours", render: (o, b) => lines([`Someone asked to use this address to sign in to ${b.clubName}. If it was you, open this link within 24 hours to confirm:`, { link: o.link }]) },
    { id: "notYou", label: "if it wasn't you", render: () => lines(["If it wasn't you, ignore this email and nothing changes."]) },
  ],
  links: false,
  subject: { default: "Confirm your new email for {Club name}" },
  body: doc(fixedPart("link"), para("You may be asked to sign in first. If you are, use the address you sign in with now, not this one: this one works once the change is confirmed."), fixedPart("notYou")),
  sample: (b) => ({ link: sampleLink(b, "/family/email/sample") }),
};

export const emailChangeNotice: EmailDef<Record<string, never>> = {
  key: "email_change_notice", group: "Sign-in", title: "Your sign-in email", sentWhen: "To the old address, when a parent changes it.",
  fields: COMMON,
  values: (_d, b) => common(b),
  fixed: [
    { id: "what", label: "what was asked", render: (_d, b) => lines([`Someone asked to change the email address you sign in to ${b.clubName} with. Nothing changes until the new address is confirmed.`]) },
    { id: "notYou", label: "if it wasn't you", render: () => lines(["If it wasn't you, please tell the club."]) },
  ],
  links: false,
  subject: { default: "Your {Club name} sign-in email" },
  body: doc(fixedPart("what"), fixedPart("notYou")),
  sample: () => ({}),
};

export const staffEmailConfirm: EmailDef<{ link: string }> = {
  key: "email_change_staff_confirm", group: "Sign-in", title: "Confirm your new email, asked by the club", sentWhen: "To the new address, when staff change a parent's sign-in email.",
  fields: COMMON,
  values: (_d, b) => common(b),
  fixed: [
    { id: "link", label: "the link to confirm, within 24 hours", render: (o, b) => lines([`The club was asked to make this the email you sign in to ${b.clubName} with. To say yes, open this link within 24 hours:`, { link: o.link }]) },
    { id: "notYou", label: "if they didn't ask", render: () => lines(["If you didn't ask the club for this, ignore this email and nothing changes."]) },
  ],
  links: false,
  subject: { default: "Confirm your new email for {Club name}" },
  body: doc(fixedPart("link"), para("You don't need to sign in first."), fixedPart("notYou")),
  sample: (b) => ({ link: sampleLink(b, "/sign-in/email/sample") }),
};

export const staffEmailNotice: EmailDef<Record<string, never>> = {
  key: "email_change_staff_notice", group: "Sign-in", title: "Your sign-in email, a change asked for by the club", sentWhen: "To the old address, when staff ask to change a parent's sign-in email.",
  fields: COMMON,
  values: (_d, b) => common(b),
  fixed: [
    { id: "what", label: "what was asked", render: (_d, b) => lines([`The club was asked to change the email you sign in to ${b.clubName} with. Nothing changes until the new address is confirmed.`]) },
    { id: "notYou", label: "if they didn't ask", render: () => lines(["If you didn't ask the club for this, please contact the club straight away."]) },
  ],
  links: false,
  subject: { default: "Your {Club name} sign-in email" },
  body: doc(fixedPart("what"), fixedPart("notYou")),
  sample: () => ({}),
};

type RequestAnswerData = { name: string; added: boolean; link: string };
export const guardianRequestAnswered: EmailDef<RequestAnswerData> = {
  key: "guardian_request_answered", group: "Sign-in", title: "Your request was answered", sentWhen: "When staff add or decline another guardian a parent asked for.",
  fields: COMMON,
  values: (_d, b) => common(b),
  fixed: [
    // The words of the parent's own card on Family.
    { id: "answer", label: "the club's answer", render: (o) => lines([o.added ? requestAddedWords(o.name) : `${requestDeclinedWords(o.name)} ${QUESTIONS} ${WRITE_TO_THE_CLUB}.`]) },
    { id: "link", label: "the way to their Family page", render: (o) => lines(["Your Family page shows it too:", { link: o.link }]) },
  ],
  links: false,
  subject: { default: "Your request was answered" },
  body: doc(fixedPart("answer"), fixedPart("link")),
  sample: (b) => ({ name: "Sam Rivera", added: true, link: sampleLink(b, "/family") }),
};

export const registrationContinue: EmailDef<{ link: string }> = {
  key: "registration_continue", group: "Sign-in", title: "Continue your registration", sentWhen: "When someone starts on the club's link for new families.",
  fields: COMMON,
  values: (_d, b) => common(b),
  fixed: [
    { id: "link", label: "the link to register, for 24 hours", render: (o, b) => lines([`Open this link to register your family with ${b.clubName}:`, { link: o.link }, "It works for 24 hours."]) },
    { id: "notYou", label: "if they didn't ask", render: () => lines(["If you didn't ask for it, you can ignore this email."]) },
  ],
  links: false,
  subject: { default: "Continue your registration" },
  body: doc(fixedPart("link"), fixedPart("notYou")),
  sample: (b) => ({ link: sampleLink(b, "/sign-in/register/continue/sample") }),
};

export const registrationHasSignIn: EmailDef<{ link: string }> = {
  key: "registration_has_sign_in", group: "Sign-in", title: "You already have a sign-in", sentWhen: "When someone starts to register with the address of a parent who can sign in.",
  fields: COMMON,
  values: (_d, b) => common(b),
  fixed: [
    { id: "link", label: "the way to sign in", render: (o, b) => lines([`Someone asked to register this address with ${b.clubName}. It already has a sign-in, so there's nothing to register. Go to sign in:`, { link: o.link }]) },
    { id: "notYou", label: "if they didn't ask", render: () => lines(["If you didn't ask, you can ignore this email."]) },
  ],
  links: false,
  subject: { default: "You already have a sign-in" },
  body: doc(fixedPart("link"), fixedPart("notYou")),
  sample: (b) => ({ link: sampleLink(b, "/sign-in") }),
};

type RegistrationAddedData = { appUrl: string; signins: boolean; strict: boolean };
export const registrationAdded: EmailDef<RegistrationAddedData> = {
  key: "registration_added", group: "Sign-in", title: "Your family was added", sentWhen: "When staff add a new family's registration, to a guardian who isn't sent the welcome.",
  fields: COMMON,
  values: (_d, b) => common(b),
  fixed: [
    { id: "answer", label: "the club's answer", render: () => lines(["The club added your family to the portal."]) },
    { id: "howToSignIn", label: "how to sign in, and to set up or reset a password", render: (o) => lines(o.signins ? [
      "Use this email address to sign in here:", { link: `${o.appUrl}/sign-in` },
      ...(o.strict ? ["If you haven't set up your sign-in, or can't sign in, please ask the club for help."] : ["To set up or reset your password:", { link: `${o.appUrl}/sign-in/password` }]),
    ] : ["Sign-ins are off right now. Once the club turns them on, use this email address to sign in here:", { link: `${o.appUrl}/sign-in` }]) },
  ],
  links: false,
  subject: { default: "Your family was added" },
  body: doc(fixedPart("answer"), fixedPart("howToSignIn")),
  sample: (b) => ({ appUrl: portalOf(b), signins: true, strict: false }),
};

export const registrationDeclined: EmailDef<Record<string, never>> = {
  key: "registration_declined", group: "Sign-in", title: "About your registration", sentWhen: "When staff decline a new family's registration.",
  fields: COMMON,
  values: (_d, b) => common(b),
  fixed: [
    { id: "answer", label: "the club's answer", render: () => lines([`The club didn't add your family to the portal. ${QUESTIONS} ${WRITE_TO_THE_CLUB}.`]) },
  ],
  links: false,
  subject: { default: "About your registration" },
  body: doc(fixedPart("answer")),
  sample: () => ({}),
};

/**
 * The name of the family an email is about, as its record holds it: offered only by the five emails about one family
 * (Signed copy and the one for a form signed in the portal, Please sign, Volunteering due, Something's due). Null when the record has no name, so a paragraph that
 * holds it is left out.
 */
const FAMILY_NAME: FieldDef = { id: "familyName", label: "Family name", sample: "Ortiz family" };
/** Each sender passes the name of the family it chose the email for: never another's. Optional, so a send with none leaves the field empty. */
type FamilyNamed = { familyName?: string | null };
const familyNameOf = (d: FamilyNamed) => (d.familyName?.trim() ? d.familyName : null);

const FORM_NAME: FieldDef = { id: "formName", label: "Form name", sample: "Medical release 2026" };
type CopyData = FamilyNamed & { formTitle: string; forName: string; pdf: Buffer | null; link: string; parts?: number };
export const formCopy: EmailDef<CopyData> = {
  key: "form_copy", group: "Forms", title: "Signed copy", sentWhen: "When everyone has signed a form.",
  fields: [...COMMON, FAMILY_NAME, FORM_NAME, { id: "forName", label: "Who it's for", sample: "Maya Ortiz" }],
  values: (d, b) => ({ ...common(b), familyName: familyNameOf(d), formName: d.formTitle, forName: d.forName }),
  fixed: [
    { id: "copy", label: "the signed copy: attached, or where to download it", render: (o) => lines([o.pdf ? "The signed form is attached to this email, for your own records."
      : (o.parts ?? 1) > 1 ? `The signed form has ${o.parts} parts. You can download each of them here, after signing in: ${o.link}`
        : `You can download the signed form here, after signing in: ${o.link}`]) },
  ],
  links: true,
  subject: { default: "Signed: {Form name}" },
  body: doc(para("Thank you for signing ", f("formName"), " for ", f("forName"), ". Everyone who needed to sign it has, and the club has kept the signed copy."),
    fixedPart("copy"), para("There's nothing more you need to do.")),
  sample: (b) => ({ familyName: FAMILY_NAME.sample, formTitle: FORM_NAME.sample, forName: "Maya Ortiz", pdf: null, link: sampleLink(b, "/forms") }),
  attachments: (o) => (o.pdf ? [{ filename: "signed-form.pdf", contentType: "application/pdf", content: o.pdf }] : undefined),
};

/** Who signed, as the mail says it: when in the club's own time, and the name they typed only when it isn't the one on file. */
export type SignerWords = { name: string; when: string; typed: string | null };
type WordsCopyData = FamilyNamed & { formTitle: string; forName: string; words: ClubMessageBody; signers: SignerWords[]; code: string;
  /** The page with the signed form; null when the family it is kept under now isn't the reader's. */
  link: string | null };
const mailHeading = (text: string): Block => ({ text, html: `<h2 style="margin:0 0 12px;font-size:18px">${esc(text)}</h2>` });
export const formCopyWords: EmailDef<WordsCopyData> = {
  key: "form_copy_words", group: "Forms", title: "Signed copy, signed in the portal", sentWhen: "When everyone has signed a form that is signed in the portal.",
  fields: formCopy.fields,
  values: (d, b) => ({ ...common(b), familyName: familyNameOf(d), formName: d.formTitle, forName: d.forName }),
  fixed: [
    { id: "words", label: "what was signed, in full", render: (o) => [mailHeading("What was signed"), { text: o.words.text, html: o.words.html }] },
    { id: "signers", label: "who signed, and when", render: (o) => [mailHeading("Who signed"),
      ...lines(o.signers.map((s) => `${s.name}, on ${s.when}${s.typed ? `. Name typed: ${s.typed}` : ""}`))] },
    { id: "link", label: "the link to the signed form", render: (o) => lines(o.link ? ["You can open and print the signed form here, after signing in:", { link: o.link }] : []) },
    { id: "code", label: "the record code", render: (o) => [
      // Broken anywhere: 64 characters with no space would run past a phone's edge.
      { text: `Record code: ${o.code}`, html: `${PARAGRAPH}Record code: <span style="word-break:break-all">${esc(o.code)}</span></p>` },
      ...lines(["Keep this email. This code can show whether the club's record was changed later."])] },
  ],
  links: true,
  subject: { default: "Signed: {Form name}" },
  body: doc(para("Thank you for signing ", f("formName"), " for ", f("forName"), ". Everyone who needed to sign it has, and here is your copy."),
    fixedPart("words"), fixedPart("signers"), fixedPart("link"), para("There's nothing more you need to do."), fixedPart("code")),
  sample: (b) => ({ familyName: FAMILY_NAME.sample, formTitle: FORM_NAME.sample, forName: "Maya Ortiz", link: sampleLink(b, "/forms"), code: "0123456789abcdef".repeat(4),
    signers: [{ name: "Jordan Ortiz", when: "January 14, 2027 at 7:42 PM", typed: null }],
    words: { text: "I give permission for my student to travel with the band this season.", html: `${PARAGRAPH}I give permission for my student to travel with the band this season.</p>` } }),
};

type ReminderData = FamilyNamed & { formTitle: string; forNames: string[]; due: string | null; pastDue?: boolean; link: string };
const namesOf = (n: string[]) => (n.length <= 1 ? n.join("") : `${n.slice(0, -1).join(", ")} and ${n.at(-1)}`);
export const formReminder: EmailDef<ReminderData> = {
  key: "form_reminder", group: "Forms", title: "Please sign", sentWhen: "A reminder that a form still needs a signature.",
  fields: [...COMMON, FAMILY_NAME, FORM_NAME, { id: "forNames", label: "Who it's for", sample: "Maya Ortiz" }, { id: "due", label: "Due date", sample: "Friday, September 4" }],
  values: (d, b) => ({ ...common(b), familyName: familyNameOf(d), formName: d.formTitle, forNames: namesOf(d.forNames), due: d.due }),
  fixed: [
    { id: "due", label: "when it's due", render: (o) => lines(o.due ? [o.pastDue ? `It was due ${o.due}. It's not too late to sign it.` : `It's due ${o.due}.`] : []) },
    { id: "link", label: "the link to the form", render: (o) => lines([`You can read and sign it here: ${o.link}`]) },
  ],
  links: true,
  subject: { default: "Please sign: {Form name}" },
  body: doc(para("A friendly reminder: ", f("formName"), " for ", f("forNames"), " still needs your signature."), fixedPart("due"), fixedPart("link"),
    para("If you've signed it in the last day or so, thank you, and you can ignore this email.")),
  sample: (b) => ({ familyName: FAMILY_NAME.sample, formTitle: FORM_NAME.sample, forNames: ["Maya Ortiz"], due: "Friday, September 4", link: sampleLink(b, "/forms") }),
};

const calendarLine = <D>(words: string): FixedDef<D> => ({ id: "calendar", label: "the calendar file", render: () => lines([words]) });
const shiftFixed = <D extends { shift: VolunteerShiftWords }>(): FixedDef<D> => ({ id: "shift", label: "when and where", render: (o) => lines(shiftLines(o.shift)) });
const VOLUNTEER_FIELDS = [...COMMON, EVENT, HELPING, SHIFT_CONTACT];
const volunteerValues = (d: { who: VolunteerWho; shift: VolunteerShiftWords; contact: string }, b: Brand) => ({ ...common(b), event: d.shift.event, helping: helping(d.who, d.shift), shiftContact: d.contact });

type SignupData = { who: VolunteerWho; shift: VolunteerShiftWords; contact: string; cancelUntil: string | null; link: string; calendar: string };
const cancelLines = (o: SignupData) => lines([o.cancelUntil ? `Plans change? You can cancel on the portal until ${o.cancelUntil}: ${o.link}` : `If you can't make it after all, please let ${o.contact} know.`]);
export const volunteerSignup: EmailDef<SignupData> = {
  key: "volunteer_signup", group: "Volunteering", title: "Signed up", sentWhen: "When a parent takes a shift.",
  fields: VOLUNTEER_FIELDS, values: volunteerValues,
  fixed: [
    shiftFixed(),
    { id: "cancel", label: "how to cancel", render: cancelLines },
    calendarLine("The calendar file with this email adds the shift to your calendar."),
  ],
  links: true,
  subject: { default: "You're signed up: {Event}" },
  body: doc(para("Thank you! ", f("helping")), fixedPart("shift"), fixedPart("cancel"), para("Questions about the shift? Contact ", f("shiftContact"), "."), fixedPart("calendar")),
  sample: (b) => ({ who: SAMPLE_WHO, shift: SAMPLE_SHIFT, contact: SHIFT_CONTACT.sample, cancelUntil: "Wednesday, October 7", link: sampleLink(b, "/volunteer"), calendar: SAMPLE_CALENDAR }),
  attachments: (o) => [calendarFile(o.calendar)],
};

type ChangeData = { who: VolunteerWho; before: VolunteerShiftWords; after: VolunteerShiftWords; contact: string; link: string; calendar: string };
export const volunteerChange: EmailDef<ChangeData> = {
  key: "volunteer_change", group: "Volunteering", title: "Shift changed", sentWhen: "When staff change a shift's time or place.",
  fields: VOLUNTEER_FIELDS, values: (d, b) => volunteerValues({ who: d.who, shift: d.after, contact: d.contact }, b),
  fixed: [
    { id: "shift", label: "when and where, and what they were", render: (o) => {
      const moved = (label: string, was: string, now: string) => (was === now ? [`${label}: ${now}`] : [`${label}: ${now} (it was ${was})`]);
      return lines([...moved("When", o.before.when, o.after.when), ...moved("Where", o.before.location, o.after.location)]);
    } },
    { id: "link", label: "the link to their sign-ups", render: (o) => lines([`If the new time doesn't work for you, you can see your sign-ups here: ${o.link}. Or contact ${o.contact}.`]) },
    calendarLine("The calendar file with this email replaces the one you had."),
  ],
  links: true,
  subject: { default: "A volunteer shift has changed: {Event}" },
  body: doc(para("The club has changed a shift you signed up for. ", f("helping")), fixedPart("shift"), fixedPart("link"), fixedPart("calendar")),
  sample: (b) => ({ who: SAMPLE_WHO, before: { ...SAMPLE_SHIFT, when: "Friday, October 9, 5:30 pm to 8:00 pm" }, after: SAMPLE_SHIFT, contact: SHIFT_CONTACT.sample, link: sampleLink(b, "/volunteer"), calendar: SAMPLE_CALENDAR }),
  attachments: (o) => [calendarFile(o.calendar)],
};

type CancelData = { who: VolunteerWho; shift: VolunteerShiftWords; whole: "event" | "shift"; contact: string; calendar: string };
export const volunteerCancel: EmailDef<CancelData> = {
  key: "volunteer_cancel", group: "Volunteering", title: "Shift cancelled", sentWhen: "When staff cancel a shift or an event.",
  fields: VOLUNTEER_FIELDS, values: volunteerValues,
  fixed: [
    { id: "cancelled", label: "what was cancelled", render: (o) => lines([`The club has cancelled ${o.whole === "event" ? o.shift.event : `a shift at ${o.shift.event}`}, so ${o.who.self ? "you don't" : `${o.who.name} doesn't`} need to come.`]) },
    { id: "shift", label: "the shift it was", render: (o) => lines([`The shift was: ${o.shift.when}${o.shift.role ? `, ${o.shift.role}` : ""}, at ${o.shift.location}.`]) },
    calendarLine("If you added it to your calendar, opening the calendar file with this email takes it out again."),
  ],
  links: true,
  subject: { default: "Cancelled: {Event}" },
  body: doc(fixedPart("cancelled"), fixedPart("shift"), fixedPart("calendar"), para("There's nothing you need to do. Questions? Contact ", f("shiftContact"), ". Thank you for offering your time.")),
  sample: () => ({ who: SAMPLE_WHO, shift: SAMPLE_SHIFT, whole: "shift", contact: SHIFT_CONTACT.sample, calendar: SAMPLE_CALENDAR }),
  attachments: (o) => [calendarFile(o.calendar, "CANCEL")],
};

type RemovedData = { who: VolunteerWho; shift: VolunteerShiftWords; why: "staff" | "moved" | "inactive"; contact: string; link: string | null; calendar: string };
export const volunteerRemoved: EmailDef<RemovedData> = {
  key: "volunteer_removed", group: "Volunteering", title: "Place freed", sentWhen: "When staff take someone off a shift, or a student moves or is no longer active.",
  fields: VOLUNTEER_FIELDS, values: volunteerValues,
  fixed: [
    { id: "removed", label: "why the place was freed", render: (o) => {
      const where = `a shift at ${o.shift.event}${o.shift.role ? ` (${o.shift.role})` : ""}`;
      return lines([o.why === "staff"
        ? `The club has taken ${o.who.self ? "your place" : `${o.who.name}'s place`} off ${where}, so ${o.who.self ? "you don't" : `${o.who.name} doesn't`} need to come.`
        : `${o.who.self ? "Your" : `${o.who.name}'s`} place on ${where} has been freed, because ${o.why === "inactive"
          ? `${o.who.self ? "your family" : o.who.name} is no longer active`
          : `${o.who.self ? "you're" : `${o.who.name} is`} no longer listed with your family`} in the club's records.`]);
    } },
    { id: "shift", label: "the shift it was", render: (o) => lines([`The shift was: ${o.shift.when}, at ${o.shift.location}.`]) },
    calendarLine("If you added it to your calendar, opening the calendar file with this email takes it out again."),
    { id: "link", label: "who to contact, and their other sign-ups", render: (o) => lines([`If this is a surprise, please contact ${o.contact}.${o.link === null ? "" : ` Your other sign-ups are here: ${o.link}`}`]) },
  ],
  links: true,
  subject: { default: "Your place has been freed: {Event}" },
  body: doc(fixedPart("removed"), fixedPart("shift"), fixedPart("calendar"), fixedPart("link")),
  sample: (b) => ({ who: SAMPLE_WHO, shift: SAMPLE_SHIFT, why: "staff", contact: SHIFT_CONTACT.sample, link: sampleLink(b, "/volunteer"), calendar: SAMPLE_CALENDAR }),
  attachments: (o) => [calendarFile(o.calendar, "CANCEL")],
};

/** "Fall concert (Ushers)": the event, and the role when the shift has one. */
const shiftName = (s: VolunteerShiftWords) => `${s.event}${s.role ? ` (${s.role})` : ""}`;
const WAITLIST_FIELDS = [...COMMON, EVENT, SHIFT_CONTACT];
const waitlistValues = (d: { shift: VolunteerShiftWords; contact: string }, b: Brand) => ({ ...common(b), event: d.shift.event, shiftContact: d.contact });

export const waitlistPlace: EmailDef<SignupData> = {
  key: "waitlist_place", group: "Volunteering", title: "Place from the waitlist", sentWhen: "When a place opens and the next person waiting gets it.",
  fields: VOLUNTEER_FIELDS, values: volunteerValues,
  fixed: [
    { id: "place", label: "who has the place, and where", render: (o) => lines([o.who.self
      ? `Good news! A place opened up, and it's yours. You're helping at ${shiftName(o.shift)}.`
      : `Good news! A place opened up, and ${o.who.name} has the place. They're helping at ${shiftName(o.shift)}.`]) },
    shiftFixed(),
    { id: "cancel", label: "how to cancel", render: cancelLines },
    calendarLine("The calendar file with this email adds the shift to your calendar."),
  ],
  links: true,
  subject: { default: "You have a place: {Event}" },
  body: doc(fixedPart("place"), fixedPart("shift"), fixedPart("cancel"), para("Questions about the shift? Contact ", f("shiftContact"), "."), fixedPart("calendar")),
  sample: (b) => volunteerSignup.sample(b),
  attachments: (o) => [calendarFile(o.calendar)],
};

type WaitlistOpenedData = { who: VolunteerWho; shift: VolunteerShiftWords; contact: string; link: string };
export const waitlistOpened: EmailDef<WaitlistOpenedData> = {
  key: "waitlist_opened", group: "Volunteering", title: "A place has opened", sentWhen: "When a place opens close to the shift, to everyone waiting for it.",
  fields: WAITLIST_FIELDS, values: waitlistValues,
  fixed: [
    { id: "opened", label: "that a place has opened, and who gets it", render: (o) => lines([`A place has opened on a shift ${o.who.self ? "you're" : `${o.who.name} is`} on the waitlist for. The first to sign up gets it.`]) },
    shiftFixed(),
    { id: "link", label: "the link to sign up", render: (o) => lines([`Sign up here: ${o.link}`]) },
  ],
  links: true,
  subject: { default: "A place has opened: {Event}" },
  body: doc(fixedPart("opened"), fixedPart("shift"), fixedPart("link")),
  sample: (b) => ({ who: SAMPLE_WHO, shift: SAMPLE_SHIFT, contact: SHIFT_CONTACT.sample, link: sampleLink(b, "/volunteer/shifts/sample") }),
};

type WaitlistEndedData = { who: VolunteerWho; shift: VolunteerShiftWords; why: "changed" | "cancelled"; contact: string; link: string };
export const waitlistEnded: EmailDef<WaitlistEndedData> = {
  key: "waitlist_ended", group: "Volunteering", title: "Off the waitlist", sentWhen: "When staff change a shift's day or time, or cancel it, to everyone waiting for it.",
  fields: WAITLIST_FIELDS, values: waitlistValues,
  fixed: [
    { id: "ended", label: "why the waitlist ended", render: (o) => lines([o.why === "changed"
      ? `The club changed when this shift is, so ${o.who.self ? "you're" : `${o.who.name} is`} no longer on its waitlist.`
      : "The club cancelled this shift, so its waitlist is closed. There's nothing you need to do."]) },
    { id: "shift", label: "when and where it is now, or was", render: (o) => lines([`${o.why === "changed" ? "It's now" : "The shift was"}: ${o.shift.when}, at ${o.shift.location}.`]) },
    { id: "link", label: "the link to sign up again, when the shift is still on", render: (o) => (o.why === "changed" ? lines([`If that works for you, you can sign up or join the waitlist again: ${o.link}`]) : []) },
  ],
  links: true,
  subject: { default: "You're off the waitlist: {Event}" },
  body: doc(fixedPart("ended"), fixedPart("shift"), fixedPart("link")),
  sample: (b) => ({ who: SAMPLE_WHO, shift: SAMPLE_SHIFT, why: "changed", contact: SHIFT_CONTACT.sample, link: sampleLink(b, "/volunteer/shifts/sample") }),
};

type TomorrowData = { who: VolunteerWho; shift: VolunteerShiftWords; contact: string; link: string };
export const volunteerReminder: EmailDef<TomorrowData> = {
  key: "volunteer_reminder", group: "Volunteering", title: "Shift tomorrow", sentWhen: "The day before a shift.",
  fields: VOLUNTEER_FIELDS, values: volunteerValues,
  fixed: [
    { id: "tomorrow", label: "who is helping tomorrow, and where", render: (o) => lines([`A friendly reminder: ${o.who.self ? "you're" : `${o.who.name} is`} helping at ${o.shift.event}${o.shift.role ? ` (${o.shift.role})` : ""} tomorrow.`]) },
    shiftFixed(),
    { id: "link", label: "the link to their sign-ups", render: (o) => lines([`Your sign-ups are here: ${o.link}`]) },
  ],
  links: true,
  subject: { default: "Tomorrow: {Event}" },
  body: doc(fixedPart("tomorrow"), fixedPart("shift"),
    para("When you get there, scan the club's check-in code to be checked in. Questions, or can't make it? Contact ", f("shiftContact"), "."),
    para("Scanning the code opens your phone's web browser. If you use the portal as an app on your home screen, sign in to the portal in your browser too before you go, so you're ready to check in."),
    fixedPart("link"), para("Thank you for giving your time!")),
  sample: (b) => ({ who: SAMPLE_WHO, shift: SAMPLE_SHIFT, contact: SHIFT_CONTACT.sample, link: sampleLink(b, "/volunteer") }),
};

const DUE: FieldDef = { id: "due", label: "Due date", sample: "Friday, September 4" };
const DAYS_LEFT: FieldDef = { id: "daysLeft", label: "Days left", sample: "7" };
type VolunteerDueData = FamilyNamed & { dueWords: string; daysLeft: number; items: VolunteerDueWords[]; link: string };
export const volunteerDue: EmailDef<VolunteerDueData> = {
  key: "volunteer_due", group: "Volunteering", title: "Volunteering due", sentWhen: "Before a family's volunteering is due.",
  fields: [...COMMON, FAMILY_NAME, DUE, DAYS_LEFT],
  values: (d, b) => ({ ...common(b), familyName: familyNameOf(d), due: d.dueWords, daysLeft: String(d.daysLeft) }),
  fixed: [
    { id: "items", label: "what the family still has to do", render: (o) => lines(o.items.map((i) => `${i.title}: ${i.standing}. ${i.whoMust}.`)) },
    { id: "link", label: "the link to pick a shift", render: (o) => lines([`You can pick a shift here: ${o.link}`]) },
  ],
  links: true,
  subject: { default: "Volunteering due {Due date}" },
  body: doc(para("Just a heads-up: some of the volunteering the club asks of your family is due ", f("due"), ", ", f("daysLeft"), " days from now."),
    fixedPart("items"), fixedPart("link"), para("Thank you for everything you do for the club!")),
  sample: (b) => ({ familyName: FAMILY_NAME.sample, dueWords: DUE.sample, daysLeft: 7, items: [{ title: "Volunteer 6 hours", standing: "2 of 6 hours done", whoMust: "Any guardian can help" }], link: sampleLink(b, "/volunteer") }),
};

type RequirementDueData = FamilyNamed & { dueWords: string; daysLeft: number; items: RequirementDueWords[]; /** Null when only lent pieces are due: the season page shows none. */ season: string | null; payments: string | null; /** Where a payment among them can be paid online, with no accounting system on. */ pay?: string | null; /** The Family page, when a lent piece is among them. */ family?: string | null };
export const requirementDue: EmailDef<RequirementDueData> = {
  key: "requirement_due", group: "Season and messages", title: "Something's due", sentWhen: "Before a payment, checklist item, question or lent piece is due.",
  fields: [...COMMON, FAMILY_NAME, DUE, DAYS_LEFT, { id: "whatsDue", label: "What's due", sample: "Band fee" }],
  values: (d, b) => ({ ...common(b), familyName: familyNameOf(d), due: d.dueWords, daysLeft: String(d.daysLeft), whatsDue: d.items.length === 1 ? d.items[0]!.title : `${d.items.length} things for the club` }),
  fixed: [
    { id: "intro", label: "what is due, and when", render: (o) => {
      const one = o.items.length === 1;
      return lines([`A friendly reminder: ${one ? "something" : "a few things"} the club asks of your family ${one ? "is" : "are"} due ${o.dueWords}, ${o.daysLeft} days from now.`]);
    } },
    { id: "items", label: "the list of what's due", render: (o) => lines(o.items.map((i) => i.lent ? `${i.title}, for ${i.forName}: bring it back.` : `${i.title}${i.forName ? ` for ${i.forName}` : ""}: ${i.standing}.`)) },
    { id: "links", label: "the links to pay, Family and the season", render: (o) => lines([
      ...(o.payments ? [`You can see what's owed and pay on the Payments page: ${o.payments}`] : []),
      ...(o.pay ? [`You can pay online here: ${o.pay}`] : []),
      ...(o.family ? [`You can see what your students have here: ${o.family}`] : []),
      ...(o.season ? [`Everything the club asks this season is here: ${o.season}`] : []),
    ]) },
  ],
  links: true,
  subject: { default: "Due {Due date}: {What's due}" },
  body: doc(fixedPart("intro"), fixedPart("items"), fixedPart("links"), para("If you've taken care of this in the last day or so, thank you, and you can ignore this email.")),
  sample: (b) => ({ familyName: FAMILY_NAME.sample, dueWords: DUE.sample, daysLeft: 7, items: [{ title: "Band fee", forName: "Maya Ortiz", standing: "Not paid yet" }], season: sampleLink(b, "/season"), payments: sampleLink(b, "/payments") }),
};

type ClubMessageData = { poster: string; title: string; update: boolean; /** For a message to one family. */ oneFamily?: boolean; body: ClubMessageBody; files: string[]; link: string; /** This parent's own link to stop these emails (src/lib/parents/message-emails.ts). */ stop: string };
export const clubMessage: EmailDef<ClubMessageData> = {
  key: "club_message", group: "Season and messages", title: "Club message", sentWhen: "When staff post or update a message and email families.",
  fields: [...COMMON, { id: "poster", label: "Posted by", sample: "Dana Reyes" }, { id: "title", label: "Message title", sample: "Uniform fittings on Saturday" }],
  values: (d, b) => ({ ...common(b), poster: d.poster, title: d.title }),
  fixed: [
    { id: "lead", label: "who posted it", render: (o, b) => lines([`${o.poster} ${o.update ? "updated a message" : "posted a message"} for ${o.oneFamily ? "your family" : `the families of ${b.clubName}`}.`]) },
    { id: "message", label: "the message, with its title and files", render: (o) => {
      const download = "Open the message in the portal to download them.";
      return [
        { text: o.title, html: `<h1 style="margin:0 0 16px;font-size:22px">${esc(o.title)}</h1>` },
        { text: o.body.text ? o.body.text : null, html: o.body.html },
        ...(o.files.length ? [{ text: `Files with this message:\n${o.files.map((x) => `- ${x}`).join("\n")}\n${download}`,
          html: `${PARAGRAPH}Files with this message:</p><ul style="margin:0 0 16px">${o.files.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>${PARAGRAPH}${download}</p>` }] : []),
      ];
    } },
    { id: "link", label: "the link to the message", render: (o) => {
      const open = o.update ? "Read it, and its earlier versions, in the portal:" : "Read it in the portal:";
      return [{ text: open, html: lineHtml(open) }, { text: o.link, html: lineHtml({ link: o.link }) }];
    } },
  ],
  links: true,
  subject: { default: "{Message title}", wrap: (d, s) => (d.update ? `Updated: ${s}` : s) },
  body: doc(fixedPart("lead"), fixedPart("message"), fixedPart("link")),
  closing: (o) => [{ text: `${MESSAGE_EMAILS_COPY.stop}:\n${o.stop}`, html: `${PARAGRAPH}<a href="${esc(o.stop)}">${esc(MESSAGE_EMAILS_COPY.stop)}</a></p>` }],
  sample: (b) => ({ poster: "Dana Reyes", title: "Uniform fittings on Saturday", update: false, files: [], link: sampleLink(b, "/messages"), stop: sampleLink(b, "/sign-in/stop-emails/sample"),
    body: { text: "Fittings are in the band room from 9 to noon. Bring the shoes you'll march in.",
      html: `${PARAGRAPH}Fittings are in the band room from 9 to noon. Bring the shoes you&#39;ll march in.</p>` } }),
};

/* ---- The club's calendar: an event cancelled or changed (the calendar spec, section 6; slice C5) ---- */

/** A club event's day and place in words, as the mail shows them. */
export type ClubEventWords = { when: string; place: string };
const CLUB_EVENT: FieldDef = { id: "event", label: "Event", sample: "Home game vs. Central" };
const CLUB_WHEN: FieldDef = { id: "when", label: "When", sample: "Friday, October 9, 7:00 pm to 9:30 pm" };
const SAMPLE_CLUB_EVENT: ClubEventWords = { when: CLUB_WHEN.sample, place: "Lakeside High stadium" };
const clubEventFile = (content: string, method: "PUBLISH" | "CANCEL"): MailAttachment => ({ filename: "club-event.ics", contentType: `text/calendar; charset=utf-8; method=${method}`, content });
const clubEventLines = (e: ClubEventWords) => [`When: ${e.when}`, ...(e.place ? [`Where: ${e.place}`] : [])];
const questions = () => para("Questions? Write to ", f("contact"), ".");

type EventCancelledData = { event: string; events: ClubEventWords[]; words: string | null; link: string; calendar: string };
export const calendarEventCancelled: EmailDef<EventCancelledData> = {
  key: "calendar_event_cancelled", group: "Season and messages", title: "Event cancelled", sentWhen: "When staff cancel a club event and email families.",
  fields: [...COMMON, CLUB_EVENT, CLUB_WHEN],
  values: (d, b) => ({ ...common(b), event: d.event, when: d.events[0]?.when ?? null }),
  fixed: [
    { id: "events", label: "the days cancelled", render: (o) => lines(o.events.length === 1
      ? clubEventLines(o.events[0]!)
      : [`These ${o.events.length} days are cancelled:`, ...o.events.map((e) => e.when)]) },
    { id: "words", label: "the club's words about it", render: (o) => lines(o.words ? [`The club says: “${o.words}”`] : []) },
    { id: "link", label: "the link to the calendar", render: (o) => lines([`See it on your family's calendar: ${o.link}`]) },
    calendarLine("If you added it to your calendar, opening the calendar file with this email takes it out again."),
  ],
  links: true,
  subject: { default: "Cancelled: {Event}" },
  body: doc(para("The club has cancelled ", f("event"), "."), fixedPart("events"), fixedPart("words"), fixedPart("link"), fixedPart("calendar"), questions()),
  sample: (b) => ({ event: CLUB_EVENT.sample, events: [SAMPLE_CLUB_EVENT], words: "The field is flooded. We'll play Thursday instead.", link: sampleLink(b, "/calendar"), calendar: SAMPLE_CALENDAR }),
  attachments: (o) => [clubEventFile(o.calendar, "CANCEL")],
};

type EventChangedData = { event: string; now: ClubEventWords; was: ClubEventWords | null; link: string; calendar: string };
export const calendarEventChanged: EmailDef<EventChangedData> = {
  key: "calendar_event_changed", group: "Season and messages", title: "Event changed", sentWhen: "When staff change a club event's day, time or place and email families.",
  fields: [...COMMON, CLUB_EVENT, CLUB_WHEN],
  values: (d, b) => ({ ...common(b), event: d.event, when: d.now.when }),
  fixed: [
    { id: "event", label: "when and where, and what they were", render: (o) => {
      const when = o.was === null || o.was.when === o.now.when ? `When: ${o.now.when}` : `When: ${o.now.when} (it was ${o.was.when})`;
      const was = o.was?.place ?? o.now.place;
      const where = was === o.now.place ? (o.now.place ? [`Where: ${o.now.place}`] : [])
        : !o.now.place ? [`Where: no place now (it was ${was})`] : !was ? [`Where: ${o.now.place} (no place was given before)`] : [`Where: ${o.now.place} (it was ${was})`];
      return lines([when, ...where]);
    } },
    { id: "link", label: "the link to the calendar", render: (o) => lines([`See it on your family's calendar: ${o.link}`]) },
    calendarLine("The calendar file with this email adds it to your calendar, or replaces the one you had."),
  ],
  links: true,
  subject: { default: "Changed: {Event}" },
  body: doc(para("The club has changed the day, time or place of ", f("event"), "."), fixedPart("event"), fixedPart("link"), fixedPart("calendar"), questions()),
  sample: (b) => ({ event: CLUB_EVENT.sample, now: SAMPLE_CLUB_EVENT, was: { ...SAMPLE_CLUB_EVENT, when: "Thursday, October 8, 7:00 pm to 9:30 pm" }, link: sampleLink(b, "/calendar"), calendar: SAMPLE_CALENDAR }),
  attachments: (o) => [clubEventFile(o.calendar, "PUBLISH")],
};

/* ---- Who can't make an event (docs/superpowers/specs/2026-12-22-cant-make-it-design.md) ---- */

type AbsenceNoticeData = { student: string; out: boolean; event: string; when: string; link: string };
const absenceLine = (o: AbsenceNoticeData) => `${o.student} ${o.out ? "can't make it" : "can make it after all"}: ${o.event}, ${o.when}.`;
export const absenceNotice: EmailDef<AbsenceNoticeData> = {
  key: "absence_notice", group: "Season and messages", title: "A student can't make an event", sentWhen: "To the staff member an event names, when a parent says a student can't make it or takes it back.",
  fields: COMMON, values: (_d, b) => common(b),
  fixed: [
    { id: "who", label: "who can't make it, and which event", render: (o) => lines([absenceLine(o)]) },
    { id: "link", label: "the link to the event", render: (o) => lines([`See everyone who can't make it: ${o.link}`]) },
  ],
  links: true,
  subject: { fixed: (o) => `${o.student} ${o.out ? "can't make it" : "can make it after all"}: ${o.event}` },
  body: doc(fixedPart("who"), fixedPart("link")),
  sample: (b) => ({ student: "Maya Ortiz", out: true, event: "Rehearsal", when: "Tuesday, January 12, 6:00 pm", link: sampleLink(b, "/staff/calendar") }),
};

type AbsenceMovedData = { student: string; event: string; day: string; link: string };
export const absenceDayMoved: EmailDef<AbsenceMovedData> = {
  key: "absence_day_moved", group: "Season and messages", title: "The day moved, so please tell us again", sentWhen: "To the parent who said a student can't make an event, when staff move its day.",
  fields: [...COMMON, CLUB_EVENT, { id: "day", label: "New day", sample: "Thursday, January 14" }],
  values: (d, b) => ({ ...common(b), event: d.event, day: d.day }),
  fixed: [
    { id: "ask", label: "what moved, and what to do", render: (o) => lines([`${o.event} moved to ${o.day}. You told us ${o.student} can't make the old day. If ${o.student} can't make the new one, please tell us again.`]) },
    { id: "link", label: "the link to the event", render: (o) => lines([`Tell us here: ${o.link}`]) },
  ],
  links: true,
  subject: { default: "{Event} moved to {New day}" },
  body: doc(fixedPart("ask"), fixedPart("link")),
  sample: (b) => ({ student: "Maya Ortiz", event: CLUB_EVENT.sample, day: "Thursday, January 14", link: sampleLink(b, "/calendar") }),
};

/* ---- A dues payment is in (docs/superpowers/specs/2026-12-21-online-dues-payment-design.md, slice D2) ---- */

/** `left`: what this family still owes on the line now; null when nothing, or when it isn't theirs any more, and then nothing is said. */
export type DuesPaidWords = { familyName?: string | null; lines: { what: string; amount: string; left: string | null }[]; fee: string | null; total: string; link: string };
export const duesPaymentPaid: EmailDef<DuesPaidWords> = {
  key: "dues_payment_paid", group: "Season and messages", title: "Payment received", sentWhen: "To the guardian who paid dues online, once the payment is in.",
  fields: [...COMMON, FAMILY_NAME], values: (d, b) => ({ ...common(b), familyName: familyNameOf(d) }),
  fixed: [
    { id: "lines", label: "what it was for", render: (o) => lines(["What it was for:", ...o.lines.map((l) => `${l.what}: ${l.amount}`)]) },
    { id: "fee", label: "the online payment fee", render: (o) => lines(o.fee ? [`${FEE_WORDS}: ${o.fee}`] : []) },
    { id: "total", label: "the amount paid", render: (o) => lines([`Total paid: ${o.total}`]) },
    { id: "left", label: "what is still left", render: (o) => lines(o.lines.flatMap((l) => (l.left ? [`Still left on ${l.what}: ${l.left}`] : []))) },
    { id: "link", label: "the link to the payment", render: (o) => lines([`See your payment: ${o.link}`]) },
  ],
  links: true,
  subject: { default: "Your payment to {Club name} is in" },
  body: doc(para("Thank you. Your payment to ", f("clubName"), " is in."), fixedPart("lines"), fixedPart("fee"), fixedPart("total"), fixedPart("left"), fixedPart("link"), questions()),
  sample: (b) => ({ familyName: FAMILY_NAME.sample, lines: [{ what: "Band camp fee, for Maya", amount: "$150.00", left: null }, { what: "Band camp fee, for Leo", amount: "$50.00", left: "$40.00" }], fee: "$4.00", total: "$204.00", link: sampleLink(b, "/season") }),
};

/* ---- A store order on its way (docs/superpowers/specs/2026-12-22-store-shipping-design.md, slice H2) ---- */

type OrderSentData = { items: string[]; address: string[] | null; carrier: string | null; tracking: string | null; link: string };
export const storeOrderSent: EmailDef<OrderSentData> = {
  key: "store_order_sent", group: "Store", title: "Store order sent", sentWhen: "To the guardian who placed a store order, when staff mark it sent.",
  fields: COMMON, values: (_d, b) => common(b),
  fixed: [
    { id: "items", label: "what was sent", render: (o) => lines(["In the parcel:", ...o.items]) },
    { id: "address", label: "where it was sent", render: (o) => lines(o.address ? [`Sent to: ${o.address.join(", ")}`] : []) },
    { id: "carrier", label: "the carrier and tracking number", render: (o) => lines([...(o.carrier ? [`Carrier: ${o.carrier}`] : []), ...(o.tracking ? [`Tracking number: ${o.tracking}`] : [])]) },
    { id: "link", label: "the link to the order", render: (o) => lines([`See your order: ${o.link}`]) },
  ],
  links: true,
  subject: { default: "Your {Club name} store order is on its way" },
  body: doc(para("Your store order from ", f("clubName"), " has been sent."), fixedPart("items"), fixedPart("address"), fixedPart("carrier"), fixedPart("link"), questions()),
  sample: (b) => ({ items: ["Band hoodie, Medium, 2 for Maya"], address: ["Ana Ortiz", "12 Example Street", "Springfield, IL 62701"], carrier: "USPS", tracking: "9400 1000 0000 0000 0000 00", link: sampleLink(b, "/store") }),
};

/* ---- A buyer's receipt (docs/superpowers/specs/2026-12-22-public-shop-design.md, section 6) ---- */

type ShopReceiptData = { number: string; items: string[]; tax: { amount: string; added: boolean } | null; total: string; pickUp: string; link: string };
export const shopReceipt: EmailDef<ShopReceiptData> = {
  key: "shop_receipt", group: "Store", title: "Shop receipt", sentWhen: "To someone who bought from the public shop, once their order is paid.",
  fields: COMMON, values: (_d, b) => common(b),
  fixed: [
    { id: "items", label: "the order's number and what was bought", render: (o) => lines([`Order ${o.number}`, ...o.items]) },
    { id: "total", label: "the total paid", render: (o) => lines([...(o.tax?.added ? [`Sales tax: ${o.tax.amount}`] : []), `Total paid: ${o.total}`, ...(o.tax && !o.tax.added ? [`Includes ${o.tax.amount} sales tax.`] : [])]) },
    { id: "pickUp", label: "how to pick up", render: (o) => lines(o.pickUp ? ["How to pick up:", ...o.pickUp.split("\n").filter((l) => l.trim() !== "")] : []) },
    { id: "link", label: "the link to the order", render: (o) => lines([`See your order: ${o.link}`]) },
  ],
  links: true,
  subject: { default: "Your {Club name} shop receipt" },
  body: doc(para("Thank you for your order from ", f("clubName"), ". It's paid."), fixedPart("items"), fixedPart("total"), fixedPart("pickUp"), fixedPart("link"), questions()),
  sample: (b) => ({ number: "7f3a91c2", items: ["Band hoodie, Medium: 1 at $38.00"], tax: null, total: "$38.00", pickUp: "At the booster table, any home game.", link: sampleLink(b, "/shop") }),
};

/* eslint-disable @typescript-eslint/no-explicit-any */
/** Every email, in the list's order. */
export const EMAILS = [
  signinCode, changeCode, welcome, choosePassword, passwordSetup, passwordReset, signinReset, passwordChanged, accountConnected, accountsDisconnected, emailChangeConfirm, emailChangeNotice, staffEmailConfirm, staffEmailNotice, guardianRequestAnswered, registrationContinue, registrationHasSignIn, registrationAdded, registrationDeclined, staffSetup, staffPasswordReset, staffSigninReset, certificateExpiring,
  formReminder, formCopy, formCopyWords,
  volunteerSignup, volunteerChange, volunteerCancel, volunteerRemoved, waitlistPlace, waitlistOpened, waitlistEnded, volunteerReminder, volunteerDue,
  requirementDue, duesPaymentPaid, clubMessage, calendarEventCancelled, calendarEventChanged, absenceNotice, absenceDayMoved,
  storeOrderSent, shopReceipt,
] as const satisfies readonly EmailDef<any>[];
/* eslint-enable @typescript-eslint/no-explicit-any */
type AnyEmail = EmailDef<unknown>;

export const emailByKey = (key: unknown): AnyEmail | null =>
  typeof key === "string" ? ((EMAILS as readonly unknown[]).find((e) => (e as AnyEmail).key === key) as AnyEmail | undefined) ?? null : null;

/** What checkTemplate() needs of an email. */
export const rulesOf = (e: { fields: readonly { id: string; label: string }[]; fixed: readonly { id: string; label: string }[]; links: boolean; subject: object }): TemplateRules =>
  ({ fields: e.fields, fixed: e.fixed, links: e.links, subjectFixed: "fixed" in e.subject });

/** The email's default words, as a template: what "Use the default words" saves. */
export const defaultTemplate = (e: AnyEmail): { subject: string | null; body: TemplateDoc } =>
  ({ subject: "default" in e.subject ? e.subject.default : null, body: e.body });

/**
 * The words one email is sent with: the club's, when it saved some that still pass this release's rules, or the
 * default. `usable` is false when the club's saved words no longer pass (a release changed the email's fields or
 * fixed parts): the email is then sent with its default, and the settings page says the club's words need a look.
 */
export function wordsFor(e: AnyEmail, saved: { subject: string | null; body: unknown } | undefined): { subject: string | null; body: TemplateDoc; club: boolean; usable: boolean } {
  if (saved) {
    const c = checkTemplate(rulesOf(e), saved);
    if (c.ok) return { subject: c.subject, body: c.body, club: true, usable: true };
    return { ...defaultTemplate(e), club: false, usable: false };
  }
  return { ...defaultTemplate(e), club: false, usable: true };
}

/** One email, drawn for one send from the given words (the club's or the default) and this send's data. */
export function renderEmail<D>(e: EmailDef<D>, b: Brand, to: string, d: D, words?: { subject: string | null; body: TemplateDoc }): MailMessage {
  const w = words ?? wordsFor(e as unknown as AnyEmail, b.templates?.[e.key]);
  const values = e.values(d, b);
  const blocks = [...renderBody(w.body, values, (id) => e.fixed.find((x) => x.id === id)?.render(d, b) ?? []), ...(e.closing?.(d) ?? [])];
  const subject = "fixed" in e.subject ? e.subject.fixed(d, b)
    : (e.subject.wrap ?? ((_d: D, s: string) => s))(d, renderSubject(w.subject ?? e.subject.default, e.fields, values));
  const attachments = e.attachments?.(d);
  return { to, subject, text: mailText(blocks), html: mailHtml(b, blocks), ...(attachments ? { attachments } : {}) };
}

/** One email filled with its samples: the preview, and Send me a test. */
export const sampleEmail = (e: AnyEmail, b: Brand, to: string, words: { subject: string | null; body: TemplateDoc }): MailMessage =>
  renderEmail(e, b, to, e.sample(b), words);

/** Each field's sample, with the club's own name, address and contact; one the club hasn't set says so, as the preview leaves its lines out. */
export const NOT_SET = "Not set, so lines with it are left out";
export function sampleValues(e: AnyEmail, b: Brand): FieldDef[] {
  const v = e.values(e.sample(b), b);
  return e.fields.map((x) => ({ ...x, sample: v[x.id] ?? NOT_SET }));
}

export type { Line };
