/**
 * The full permission universe. Every staff action declares one of these (see guards.ts).
 * Add new permissions here; wildcard roles pick them up automatically.
 * Format: Area.Object.Level, Level = Read | ReadWrite. A few older names have two parts (Roster.Read): a role can be
 * given any name in this list as it is written (rules.ts).
 */
export const PERMISSIONS = [
  "Admin.Roles.ReadWrite",      // admin-only: create, change and delete roles
  "Staff.Users.Read",
  "Staff.Users.ReadWrite",      // admin-only: invite staff, assign roles, turn sign-in on or off
  "Settings.Club.Read",
  "Settings.Club.ReadWrite",
  "Audit.Log.Read",             // admin-only: read and export the audit log; its rows hold staff-only notes (block reasons, waiver reasons, removed check-ins)
  "Admin.Health.Read",          // admin-only: the health page (the worker, QuickBooks, mail, backups, the portal's address)
  "Settings.SignIn.ReadWrite",  // admin-only: change how staff and parents sign in (sign-in settings)
  "Settings.Mail.ReadWrite",    // admin-only: change outgoing mail; whoever controls it can read parents' sign-in codes and password links
  "Settings.QuickBooks.ReadWrite", // admin-only: connect QuickBooks and choose the membership shape; it reaches the club's books
  "Settings.Integrations.ReadWrite", // admin-only: the Integrations page, turning an accounting system (a plugin) on, and the payments choice while none is on
  "Settings.Forms.ReadWrite",      // admin-only: connect the club's Documenso; its API token can read every signed form
  "Roster.Read",                   // see families, students and parents (or members) as QuickBooks lists them
  "Roster.Family.ReadWrite",       // create, rename, move and make inactive families, students and parents (or members) in QuickBooks, retry or give up a waiting write, and add, remove and reinstate a family's guardians in the portal (giving or ending an address's sign-in for the family); with Parents.ReadWrite, change a parent's sign-in email (staff-email-change.ts)
  "Settings.Parents.ReadWrite",    // admin-only: switch parent sign-ins and welcome emails on or off, the active-students option, and email set-up links to those with no password
  "Parents.ReadWrite",             // see every parent, change a parent's name, block and unblock a parent, resend a welcome email
  "Parents.SignInReset.ReadWrite", // admin-only: reset a parent's sign-in (open question 22 of the app-owned families spec): end every session, remove their password, passkeys, authenticator app, backup codes and remembered devices, and email them a new set-up link; under Strict the way back for someone who lost everything; or remove every passkey made at an earlier address (slice SI-9b); and, under Strict, change the sign-in email of a parent who has set up (issue #192)
  "Season.Steps.Read",             // see the seasons, their steps and the requirements in them
  "Season.Steps.ReadWrite",        // create and change seasons, steps and requirements, and choose the current season
  "Season.Progress.Read",          // see which families and students have met each requirement
  "Season.Progress.ReadWrite",     // tick checklist items off, answer a question for a family, and waive a requirement for a family or student
  "Finance.Balance.Read",          // see what every family owes and each family's invoices, and ask for every family to be read from QuickBooks again
  "Finance.Invoices.ReadWrite",    // bill families in QuickBooks for a payment, and try again or give up one that is stuck (not Admin-only: a treasurer's role may hold it)
  "Finance.Dues.Read",             // see every family's dues payments made online, and download them (not Admin-only: a treasurer's role may hold it)
  "Finance.Dues.ReadWrite",        // settle a dues payment that needs a person: keep what was paid over what is owed, or say what a refund was for
  "Finance.Credit.ReadWrite",      // fundraising credit: add fundraisers, give families credit the way the club chose, use families' balances on a payment, put it back and take it back; it shows every family's balance (not Admin-only)
  "Volunteer.Event.Read",          // see volunteer events and shifts, and who has signed up for each shift
  "Volunteer.Event.ReadWrite",     // create, change, copy and cancel events and shifts, and set the cancelling cut-off
  "Forms.Signature.Read",          // see who has signed each form, and open and download signed forms with their evidence (the Earlier company archive too)
  "Forms.Signature.ReadWrite",     // remind guardians to sign, set a form's reminder schedule, and start a form that isn't finished again
  "Calendar.Event.Read",           // see the club's calendar events, their notes for staff and how many families each reaches
  "Calendar.Event.ReadWrite",      // add, change and cancel the club's calendar events (a band director's role may hold it; not Admin-only)
  "Calendar.Attendance.Read",      // see who can't make a calendar event that asks, by name with their family and any reason; seen with Calendar.Event.Read
  "Calendar.Attendance.ReadWrite", // mark who came to such an event, and see and download the list
  "Settings.Calendar.ReadWrite",   // admin-only: turn families' private calendar links off, or on again (Settings, Calendar links)
  "Settings.StudentHealth.ReadWrite", // admin-only: turn students' health details on or off, pick the day they are deleted and name who can read them; it lets nobody read them (health_reader)
  "Settings.Fundraising.ReadWrite", // admin-only: choose whether the club gives fundraising credit, and how it is split (a tax question for a 501(c)(3))
  "Settings.Parts.ReadWrite",      // admin-only: choose whether forms and volunteering are each in use or coming soon, and turn lending on or off (Settings, Forms, volunteering and lending)
  "Calendar.Groups.ReadWrite",     // keep the groups of students (Families, Groups) an event or a requirement can be for: make and rename them, add and remove students; seen with Roster.Read, since a group lists every family's students
  "Lent.Items.Read",               // see the uniforms and instruments the club lends and which students have them, by name (never a guardian's contact details)
  "Lent.Items.ReadWrite",          // keep that list: add, change, set aside, retire and remove items and pieces (not Admin-only: a uniform volunteer's role may hold just these)
  "Volunteer.Credit.ReadWrite",    // see a family's volunteer credit, add a missed check-in, remove one, credit volunteering done outside the portal
  "Accounting.Link.ReadWrite",     // link families to accounting: see every family's link to the books (Accounting links, with Roster.Read: every family's guardians' names and sign-in addresses in one list, not audited) and make a family from a QuickBooks customer no family is linked to (open question 1 of the app-owned families spec; not Admin-only, so a treasurer's role can hold it)
  "Messages.Post.ReadWrite",       // see every message staff posted, but those to one family, and its mail results, post a message to every family or to chosen groups, and edit one's own (club messages; not Admin-only)
  "Messages.Family.ReadWrite",     // with Messages.Post.ReadWrite: send a message to one family alone, and see those messages; given to a role only by its exact name (BY_NAME_ONLY)
  "Messages.Delete.ReadWrite",     // admin-only: delete any message outright, every version's content and files, with no undo
  "Files.Club.ReadWrite",          // keep the club files families can open: add, replace, rename, order and remove them (club files; not Admin-only)
  "Settings.Messages.ReadWrite",   // admin-only: allow messages to be emailed to families, or stop it
  "Settings.Emails.ReadWrite",     // change the words of the emails the portal sends (email templates; not Admin-only: a secretary's role may hold it), seen with Settings.Club.Read
  "Store.Items.ReadWrite",         // add and change the portal's own store items, and choose which items families see and their order (the store spec, section 3)
  "Store.Orders.Read",             // see every family's store orders: what each bought, for whom and where it stands
  "Store.Orders.ReadWrite",        // mark store orders picked up or sent (and undo it), correct where one is shipped, and mark orders paid at the booster table or cancel them
  "Store.Codes.ReadWrite",         // make, change and end the store's discount codes, and see how many orders used each (the discount codes spec, section 3)
  "Settings.OutsideCalendars.ReadWrite", // admin-only: add a public calendar from outside and show it to families; it sends the server to an address and puts words in front of every family
  "Settings.Store.ReadWrite",      // admin-only: say where the club's store is (no store, or a store service such as Square or Stripe) and connect it
  "Admin.Backups.ReadWrite",       // admin-only: see the backups on the server, make one, download one, restore one, and set up off-site copies; a backup holds every family's records, staff-only notes, the audit log and sealed secrets
] as const;

export type Permission = (typeof PERMISSIONS)[number];

/** Never grantable through a custom role; only the built-in Admin holds them. */
export const ADMIN_ONLY: readonly Permission[] = ["Admin.Roles.ReadWrite", "Staff.Users.ReadWrite", "Settings.SignIn.ReadWrite", "Settings.Mail.ReadWrite", "Settings.QuickBooks.ReadWrite", "Settings.OutsideCalendars.ReadWrite", "Settings.Integrations.ReadWrite", "Settings.Parents.ReadWrite", "Audit.Log.Read", "Admin.Health.Read", "Settings.Forms.ReadWrite", "Parents.SignInReset.ReadWrite", "Messages.Delete.ReadWrite", "Settings.Messages.ReadWrite", "Settings.Calendar.ReadWrite", "Settings.StudentHealth.ReadWrite", "Settings.Parts.ReadWrite", "Settings.Fundraising.ReadWrite", "Admin.Backups.ReadWrite", "Settings.Store.ReadWrite"];

/**
 * Given to a role by its exact name alone, never by a pattern: a role saved as `*` or `Messages.*` before this one was
 * added doesn't gain it with an update, since what it opens (messages about one family) is nobody's by default.
 */
export const BY_NAME_ONLY: readonly Permission[] = ["Messages.Family.ReadWrite"];

export const GRANTABLE: readonly Permission[] = PERMISSIONS.filter((p) => !ADMIN_ONLY.includes(p));

export function isPermission(s: string): s is Permission {
  return (PERMISSIONS as readonly string[]).includes(s);
}
