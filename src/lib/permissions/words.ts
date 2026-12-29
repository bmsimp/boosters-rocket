import { GRANTABLE, type Permission } from "./registry";

/**
 * Every permission in plain words, for the roles checklist: what ticking it lets someone do. One entry per permission
 * in the registry, Admin-only ones too (the Roles page says what only an Admin can do). tests/unit/permission-words.test.ts
 * fails for a permission with no words, so a new permission is written here when it is added to registry.ts.
 */
export const PERMISSION_WORDS: Record<Permission, string> = {
  "Admin.Roles.ReadWrite": "Make, change and delete roles",
  "Staff.Users.Read": "See who is on the staff list",
  "Staff.Users.ReadWrite": "Add staff, give them roles, and turn their sign-in off",
  "Settings.Club.Read": "See the club settings",
  "Settings.Club.ReadWrite": "Change club settings",
  "Audit.Log.Read": "See the audit log",
  "Admin.Health.Read": "See the Health page",
  "Settings.SignIn.ReadWrite": "Change how staff sign in, and set up Google and Microsoft for parents",
  "Settings.Mail.ReadWrite": "Change outgoing mail",
  "Settings.QuickBooks.ReadWrite": "Connect QuickBooks, register the portal with Boosters Rocket, and choose the membership shape",
  "Settings.Integrations.ReadWrite": "See the Integrations page, turn an accounting system on, and choose how payments are kept track of while none is on",
  "Settings.Forms.ReadWrite": "Connect the club's Documenso",
  "Roster.Read": "See the roster: families, students and parents",
  "Roster.Family.ReadWrite": "Add, rename, move and make inactive families, students and parents, and send each change to your books when the club uses them; give or end a guardian's sign-in for a family: add, remove and reinstate its guardians, and let them sign in again after the family, or one of its students, was made active again from the books; and change a family's phone and mailing address, where the books keep them on the family; and, for someone who may also see every parent, change a parent's sign-in email",
  "Settings.Parents.ReadWrite": "Switch parent sign-ins and welcome emails on or off, and email set-up links to parents with no password",
  "Parents.ReadWrite": "See every parent, change a parent's name, block or unblock a parent, and resend a welcome email; and see and change a parent's phone and mailing address (and see a family's, where the books keep them on the family)",
  "Parents.SignInReset.ReadWrite": "Reset a parent's sign-in: sign them out everywhere, remove their password, passkeys and authenticator app, disconnect their Google or Microsoft account, and email them a link to choose a new password; or remove every passkey made at an earlier address; and, while the club is at Strict, change the sign-in email of a parent who has set up their sign-in",
  "Season.Steps.Read": "See the seasons, their steps and requirements",
  "Season.Steps.ReadWrite": "Set seasons up: steps, requirements and the current season",
  "Season.Progress.Read": "See which families have met each requirement",
  "Season.Progress.ReadWrite": "Tick checklist items off, answer a question for a family, and waive a requirement",
  "Finance.Balance.Read": "See what every family owes, and ask for a fresh read from QuickBooks",
  "Volunteer.Event.Read": "See volunteer events, shifts and who signed up",
  "Volunteer.Event.ReadWrite": "Make, change and cancel volunteer events and shifts",
  "Forms.Signature.Read": "See who has signed each form, and download signed forms",
  "Forms.Signature.ReadWrite": "Remind guardians to sign, and start an unfinished form again",
  "Finance.Invoices.ReadWrite": "Bill families in QuickBooks for a payment",
  "Finance.Dues.Read": "See every family's dues payments made online, and download them",
  "Finance.Dues.ReadWrite": "Settle dues payments made online: keep what was paid extra, or say what a refund was for",
  "Finance.Credit.ReadWrite": "Add fundraisers, give families credit, and use it on payments",
  "Lent.Items.Read": "See what the club lends, and which students have it",
  "Lent.Items.ReadWrite": "Manage the list of what the club lends: add, change and retire items and pieces",
  "Volunteer.Credit.ReadWrite": "Add, remove and correct a family's volunteer credit",
  "Accounting.Link.ReadWrite": "Link families to accounting: see every family's link to the books, with every family's guardians' names and sign-in addresses; make a family in the portal from a QuickBooks customer no family is linked to; and take a name, an inactive customer or an active one, or a student's family from the books into the portal; and, with the permission that changes families, send the portal's name, student's family or inactive status of a difference to QuickBooks",
  "Calendar.Event.Read": "See the club's calendar events, with their notes for staff",
  "Calendar.Event.ReadWrite": "Add, change and cancel the club's calendar events",
  "Settings.Calendar.ReadWrite": "Turn families' calendar links off, or on again",
  "Settings.StudentHealth.ReadWrite": "Turn students' health details on or off, and name who can read them",
  "Settings.Fundraising.ReadWrite": "Choose whether the club gives families fundraising credit",
  "Settings.Parts.ReadWrite": "Choose whether forms and volunteering are in use or coming soon, and turn lending on or off",
  "Calendar.Groups.ReadWrite": "Manage the groups of students: make and rename them, and add or remove students",
  "Calendar.Attendance.Read": "See who can't make an event, with their families and any reason given",
  "Calendar.Attendance.ReadWrite": "Mark who came to an event, and download the list",
  "Messages.Post.ReadWrite": "Post messages to every family or to chosen groups, edit your own, and see every message but those to one family, with who it was emailed to",
  "Files.Club.ReadWrite": "Add, replace, rename, reorder and remove the files families can open",
  "Messages.Family.ReadWrite": "Send messages to one family, and read them",
  "Messages.Delete.ReadWrite": "Delete any message for good, with every earlier version and its files",
  "Settings.Messages.ReadWrite": "Allow messages to be emailed to families, or stop it",
  "Settings.Emails.ReadWrite": "Change the words of the emails the portal sends to families, and send yourself a test",
  "Store.Items.ReadWrite": "Add and change store items, and choose which ones families see",
  "Store.Orders.Read": "See every family's store orders",
  "Store.Orders.ReadWrite": "Mark store orders paid at the booster table, picked up or sent, and cancel them",
  "Store.Codes.ReadWrite": "Make, change and end discount codes for the store",
  "Settings.OutsideCalendars.ReadWrite": "Add public calendars, such as a school's, and choose which of their events families see",
  "Settings.Store.ReadWrite": "Say where the club's store is, and connect it",
  "Admin.Backups.ReadWrite": "See backups, make one, download one, restore one, and set up off-site copies",
};

/** The areas of the checklist, in the order the Roles page shows them. Each grantable permission is in exactly one. */
export const PERMISSION_AREAS: { area: string; permissions: readonly Permission[] }[] = [
  { area: "Families", permissions: ["Roster.Read", "Roster.Family.ReadWrite", "Parents.ReadWrite", "Calendar.Groups.ReadWrite", "Accounting.Link.ReadWrite"] },
  { area: "Seasons", permissions: ["Season.Steps.Read", "Season.Steps.ReadWrite", "Season.Progress.Read", "Season.Progress.ReadWrite"] },
  { area: "Forms", permissions: ["Forms.Signature.Read", "Forms.Signature.ReadWrite"] },
  { area: "Volunteering", permissions: ["Volunteer.Event.Read", "Volunteer.Event.ReadWrite", "Volunteer.Credit.ReadWrite"] },
  { area: "Lent items", permissions: ["Lent.Items.Read", "Lent.Items.ReadWrite"] },
  { area: "Calendar", permissions: ["Calendar.Event.Read", "Calendar.Event.ReadWrite", "Calendar.Attendance.Read", "Calendar.Attendance.ReadWrite"] },
  { area: "Money", permissions: ["Finance.Balance.Read", "Finance.Invoices.ReadWrite", "Finance.Dues.Read", "Finance.Dues.ReadWrite", "Finance.Credit.ReadWrite"] },
  { area: "Store", permissions: ["Store.Items.ReadWrite", "Store.Orders.Read", "Store.Orders.ReadWrite", "Store.Codes.ReadWrite"] },
  { area: "Messages", permissions: ["Messages.Post.ReadWrite", "Messages.Family.ReadWrite"] },
  { area: "Files", permissions: ["Files.Club.ReadWrite"] },
  { area: "Staff and club", permissions: ["Staff.Users.Read", "Settings.Club.Read", "Settings.Club.ReadWrite", "Settings.Emails.ReadWrite"] },
];

/**
 * A change whose "see" permission has another name: its pages and actions all need that one too, so the checklist
 * brings it (the roster's changes are made from the roster pages, behind Roster.Read; a family is made from a customer
 * on Reconciliation, a Roster.Read page too; the emails' words are changed on Settings, behind Settings.Club.Read; the groups of students list every family's
 * students, behind Roster.Read; who can't make an event is read on the event's page, behind Calendar.Event.Read; a message to one family is
 * written from the family's page, behind Roster.Read; fundraising credit is put back on a payment's progress page, behind Season.Progress.Read;
 * billing families shows what each owes, behind Finance.Balance.Read).
 */
const SEE_WITH: Partial<Record<Permission, Permission>> = { "Roster.Family.ReadWrite": "Roster.Read", "Accounting.Link.ReadWrite": "Roster.Read", "Settings.Emails.ReadWrite": "Settings.Club.Read",
  "Calendar.Groups.ReadWrite": "Roster.Read", "Calendar.Attendance.Read": "Calendar.Event.Read", "Messages.Family.ReadWrite": "Roster.Read", "Finance.Credit.ReadWrite": "Season.Progress.Read", "Finance.Invoices.ReadWrite": "Finance.Balance.Read" };

/**
 * The permission a ticked one brings with it: a ReadWrite brings its Read (rules.ts gives X.Read to a role that names
 * X.ReadWrite), or the "see" permission named in SEE_WITH, so the checklist shows it ticked too and saves both, and
 * what is saved is what is granted.
 */
export function readTwinOf(p: Permission): Permission | null {
  const named = SEE_WITH[p];
  if (named) return named;
  if (!p.endsWith(".ReadWrite")) return null;
  const twin = `${p.slice(0, -"ReadWrite".length)}Read`;
  return (GRANTABLE as readonly string[]).includes(twin) ? (twin as Permission) : null;
}

/** Everything a ticked permission brings, nearest first: its twin, and what that one is seen with (marking who came brings seeing it, which brings the events). */
export function readTwinsOf(p: Permission): Permission[] {
  const out: Permission[] = [];
  for (let next = readTwinOf(p); next !== null && !out.includes(next); next = readTwinOf(next)) out.push(next);
  return out;
}

/**
 * What a checklist save of these permissions writes: each with the permissions it brings (readTwinsOf). The Roles page
 * starts its ticks from this, so a role written with patterns that holds a change without its "see" permission shows
 * what saving will give it, not a box that reads "comes with" while it isn't granted.
 */
export function withReadTwins(granted: readonly Permission[]): Permission[] {
  const out = new Set(granted);
  for (const p of granted) for (const twin of readTwinsOf(p)) out.add(twin);
  return [...out];
}
