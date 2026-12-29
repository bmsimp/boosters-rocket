import { sql } from "drizzle-orm";
import { pgTable, text, timestamp, boolean, uuid, jsonb, uniqueIndex, index, inet, bigserial, bigint, integer, check, date, time, customType, primaryKey } from "drizzle-orm/pg-core";
import type { PgColumn, PgColumnBuilderBase, PgTableExtraConfigValue } from "drizzle-orm/pg-core";
import type { AppFamilyId, AppStudentId } from "../families/ids";
import { FILE_TYPES } from "../files/types";
import { CLUB_EVENT_KINDS } from "../calendar/kinds";
import { PICTURE_TYPES } from "../pictures/picture";
import { LOGO_BEHIND } from "../pictures/club-logo-rules";
import { STORE_CODE_KINDS, STORE_ORDER_STATES, STORE_PHOTO_TYPES } from "../store/rules";
import { CARRIERS, ITEM_SHIPS } from "../store/shipping-rules";
import { DUES_PAYMENT_STATES } from "../dues/rules";
import { LENT_OWNERS, LENT_SORTS, LENT_STATES } from "../lent/rules";
import { FUNDRAISER_WAYS, USE_STATES } from "../fundraising/rules";

const created = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updated = () => timestamp("updated_at", { withTimezone: true }).notNull().defaultNow();
/**
 * A mailing address, one nullable text column per field of the form (ContactValues, src/lib/parents/contact-fields.ts):
 * on a person and a family the portal's own (stage 3's slice 11a), and in the roster cache QuickBooks' billing address.
 */
const mailingAddress = () => ({
  addressLine1: text("address_line1"),
  addressLine2: text("address_line2"),
  addressCity: text("address_city"),
  addressRegion: text("address_region"),
  addressPostalCode: text("address_postal_code"),
  addressCountry: text("address_country"),
});

/** Bytes, as Postgres keeps them. postgres.js reads a bytea as a Buffer and writes a Buffer as one. */
const bytes = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => "bytea" });

/** Key/value runtime settings (club name, color, monogram, …). */
export const setting = pgTable("setting", {
  key: text("key").primaryKey(),
  value: jsonb("value").notNull(),
  updatedAt: updated(),
});

/** Sign-in provider settings entered on the setup page. The secret is sealed (src/lib/crypto/secret-box.ts). */
export const authProvider = pgTable("auth_provider", {
  key: text("key", { enum: ["staff-microsoft", "staff-google", "parent-google", "parent-microsoft"] }).primaryKey(),
  config: jsonb("config").notNull(),               // non-secret values only
  secretCiphertext: text("secret_ciphertext"),   // null for Microsoft providers, which use a certificate
  secretKeyId: text("secret_key_id"),   // null for Microsoft providers, which use a certificate
  secretExpiresAt: timestamp("secret_expires_at", { withTimezone: true }),
  secretUpdatedAt: timestamp("secret_updated_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: updated(),
  updatedBy: uuid("updated_by"),                    // staff_user.id; null when saved from the setup page
});

/** App-generated certificates for the club's Microsoft apps, staff's and parents'. The private key is sealed. */
export const providerCertificate = pgTable("provider_certificate", {
  id: uuid("id").primaryKey().defaultRandom(),
  providerKey: text("provider_key", { enum: ["staff-microsoft", "parent-microsoft"] }).notNull(),
  status: text("status", { enum: ["pending", "active", "retired"] }).notNull(),
  certificatePem: text("certificate_pem").notNull(),
  thumbprintS256: text("thumbprint_s256").notNull(),
  thumbprintSha1: text("thumbprint_sha1").notNull(),
  notAfter: timestamp("not_after", { withTimezone: true }).notNull(),
  privateKeyCiphertext: text("private_key_ciphertext"),
  privateKeyKeyId: text("private_key_key_id"),
  createdAt: created(),
  createdBy: uuid("created_by"),
  activatedAt: timestamp("activated_at", { withTimezone: true }),
  retiredAt: timestamp("retired_at", { withTimezone: true }),
}, (t) => [
  uniqueIndex("provider_certificate_one_pending").on(t.providerKey).where(sql`status = 'pending'`),
  uniqueIndex("provider_certificate_one_active").on(t.providerKey).where(sql`status = 'active'`),
]);

/**
 * People who sign in through the staff door. `contact_email` (club messages, migration 0057) is the address parents see
 * on the staff member's profile beside their messages, set by the staff member alone on Your account
 * (src/lib/staff/contact-email.ts): null means their sign-in address. Stored trimmed and lower-cased.
 */
export const staffUser = pgTable("staff_user", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  email: text("email").notNull(), // stored trimmed + lower-cased
  contactEmail: text("contact_email"),
  status: text("status", { enum: ["invited", "active", "disabled"] }).notNull().default("invited"),
  authUserId: text("auth_user_id"), // staff_auth_user.id once bound at first sign-in
  createdAt: created(),
  updatedAt: updated(),
}, (t) => [
  uniqueIndex("staff_user_email_uq").on(t.email),
  uniqueIndex("staff_user_auth_uq").on(t.authUserId),
]);

export type GuardianStatus = "invited" | "active" | "disabled";
export type DisabledReason = "no_active_students" | "removed" | "inactive" | "family_inactive" | "no_email" | "held" | "address_changed" | "not_in_quickbooks" | "company_changed";
const DISABLED_REASONS = ["no_active_students", "removed", "inactive", "family_inactive", "no_email", "held", "address_changed", "not_in_quickbooks", "company_changed"] as const;

/**
 * One record per parent, whatever families they're in (spec §2). Everything refers to the id, never to the email.
 * `phone` and the mailing address (`address_*`) are the person's own contact details, the portal's own since stage 3's
 * slice 11a (migration 0044, which cleared the phones an earlier migration had copied): one set, whatever families the
 * person is in, shown and changed on /family/details in books with a parent type (src/lib/parents/contact-edits.ts).
 * Filled once from the person's own QuickBooks records by the take-in (src/plugins/quickbooks/books/contact-take-in.ts); nothing
 * QuickBooks holds changes them after that. `contact_version` is raised by every change of either: 0 means nobody
 * has ever set them, which is what the take-in fills.
 * `passkey_offer_declines` (the sign-in release, slice SI-8, migration 0053): how many times the person has pressed
 * "Not now" on the passkey offer on Home, on any device (declinePasskeyOffer(), src/lib/parents/passkey-offer.ts);
 * from the third, Home offers a passkey no more and Sign-in settings is the place to add one (open question 31). Kept
 * by everything that ends or resets a person's sign-in, a staff reset included; never shown, sent to the browser or
 * audited.
 * `message_emails` (migration 0114): whether the person gets club messages by email, on until they turn it off, on
 * Display or from an email's own link (src/lib/parents/message-emails.ts). Theirs alone, for every family they guard;
 * every other email, and a push, goes whatever it says.
 */
export const parent = pgTable("parent", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  email: text("email").notNull(), // stored trimmed + lower-cased
  phone: text("phone"),
  ...mailingAddress(),
  contactVersion: integer("contact_version").notNull().default(0),
  blocked: boolean("blocked").notNull().default(false),
  blockedAt: timestamp("blocked_at", { withTimezone: true }),
  blockedBy: uuid("blocked_by"),                       // staff_user.id
  blockedReason: text("blocked_reason"),               // staff see it; the parent never does
  welcomedAt: timestamp("welcomed_at", { withTimezone: true }),
  welcomeOwed: boolean("welcome_owed").notNull().default(false),
  welcomeTriedAt: timestamp("welcome_tried_at", { withTimezone: true }),
  passkeyOfferDeclines: integer("passkey_offer_declines").notNull().default(0),
  messageEmails: boolean("message_emails").notNull().default(true),
  createdAt: created(),
  updatedAt: updated(),
}, (t) => [uniqueIndex("parent_email_uq").on(t.email)]);

/*
 * ---- The app's own records (stage 1 of docs/superpowers/specs/2026-11-18-app-owned-families-design.md) ----
 * A family and a student with the portal's own ids, and the links that tie each to its QuickBooks customer. Migration
 * 0023 made them from the roster cache, and until stage 3's slice 9c every change of the cache brought them into step
 * with it; since then they stand alone: a staff roster write changes its own record (changeOwnRecord(),
 * src/plugins/quickbooks/writes/writes.ts), and nothing QuickBooks holds changes one (the import that made them,
 * src/plugins/quickbooks/links/roster-import.ts, has no caller in the portal). Every link belongs to the company the cache came
 * from. Nothing deletes a record. A link is removed only by an unlink or a change of company, each of which moves it
 * into `accounting_link_ended` (src/plugins/quickbooks/links/link-writes.ts, src/lib/families/company-change.ts).
 */

/**
 * A family, with the portal's own id: made by migration 0023 (or the import) from a family customer of the roster
 * cache (a member, in flat books), or by a staff member's new family or member once QuickBooks made its customer.
 * Named and made active or inactive by the app alone since stage 3's slice 9c (a staff rename or make-inactive sent to
 * QuickBooks changes it too); what QuickBooks holds changes nothing here. Its QuickBooks customer is in its link
 * (`accounting_link`). `phone`, the mailing address (`address_*`) and `contact_version` are the family's own contact
 * details, the portal's own since stage 3's slice 11a, for books with no parent type (flat, or layered with no parent
 * type: open question 6), where every guardian of the family shares them; as on `parent`, filled once by the take-in
 * and 0 until anyone sets them.
 * `accounting_left_unlinked_at` and `_by` (stage 4's slice M3a, migration 0045) are the accounting links screen's "Left
 * unlinked" mark: when a staff member with the linking permission said this family is to stay with no customer in the
 * books for now, and who (`staff_user.id`, with no foreign key, as `accounting_link.linked_by` has none). While it is
 * set the screen suggests no customer for the family and it takes no part in another family's suggestion. Undo clears
 * both, and so does every path that gives the family a link, in the transaction that makes it
 * (src/lib/families/left-unlinked.ts). `_by` is set only while `_at` is.
 */
export const family = pgTable("family", {
  id: uuid("id").primaryKey().defaultRandom().$type<AppFamilyId>(),
  name: text("name"),                                 // QuickBooks text, shown as text only; null when the portal never knew one
  active: boolean("active").notNull(),
  phone: text("phone"),
  ...mailingAddress(),
  contactVersion: integer("contact_version").notNull().default(0),
  accountingLeftUnlinkedAt: timestamp("accounting_left_unlinked_at", { withTimezone: true }),
  accountingLeftUnlinkedBy: uuid("accounting_left_unlinked_by"), // staff_user.id of who left it unlinked
  // Stage 4's slice M4b: a family made active again from the books, or opened by a student's take, keeps its guardians
  // out (the gate reads it, enterableGuardianRows()) until someone who may change families lets them in on its page.
  signinHeldAt: timestamp("signin_held_at", { withTimezone: true }),
  signinHeldBy: uuid("signin_held_by"), // staff_user.id of whose take set the hold
  createdAt: created(),
  updatedAt: updated(),
}, (t) => [
  check("family_left_unlinked_by_with_at", sql`${t.accountingLeftUnlinkedBy} is null or ${t.accountingLeftUnlinkedAt} is not null`),
  check("family_signin_held_by_with_at", sql`${t.signinHeldBy} is null or ${t.signinHeldAt} is not null`),
]);

/**
 * A student, with the portal's own id: made by migration 0023 (or the import) from a student customer directly under a
 * family of the roster cache, or by a staff member's new student once QuickBooks made its customer. `family_id` is the
 * family the app holds them in: changed only by a move staff make (since stage 3's slice 9c a move made in QuickBooks
 * changes nothing here); null only for an inactive student never held under a family.
 */
export const student = pgTable("student", {
  id: uuid("id").primaryKey().defaultRandom().$type<AppStudentId>(),
  familyId: uuid("family_id").references(() => family.id, { onDelete: "restrict" }).$type<AppFamilyId>(),
  name: text("name"),                                 // QuickBooks text, shown as text only; null when the portal never knew one
  active: boolean("active").notNull(),
  createdAt: created(),
  updatedAt: updated(),
}, (t) => [
  index("student_family_ix").on(t.familyId),
  check("student_active_in_family", sql`not ${t.active} or ${t.familyId} is not null`),
]);

/**
 * "This person is a guardian in this family." Name, email and phone live on the person (`parent`). A row stands on its
 * family record (`family_id`) and its own link (`accounting_link.guardian_id`), and is found by them alone; a person is
 * in a family record at most once (`guardian_family_id_parent_uq`, partial: a previous company's row has no family).
 * Every row has its family but one a change of company closed before stage 4's slice M7a (`company_changed`), which
 * nothing makes now: a change of company keeps every row with its family and ends only the links
 * (`guardian_family_unless_company_changed`). The row's old copies of its customers (`family_qbo_id`, `source_qbo_id`)
 * went in stage 3's slice 12b2 (migration 0049), after 0048 had made a link of each source the import left unlinked.
 */
export const guardian = pgTable("guardian", {
  id: uuid("id").primaryKey().defaultRandom(),
  // The family, the app's own record: written by whoever makes the row (src/lib/parents/guardians.ts), never by a roster
  // read (stage 3's slice 9c). Null only for a row a change of company closed before stage 4's slice M7a, which nothing makes now.
  familyId: uuid("family_id").references(() => family.id, { onDelete: "restrict" }).$type<AppFamilyId>(),
  parentId: uuid("parent_id").notNull().references(() => parent.id, { onDelete: "restrict" }),
  isPrimary: boolean("is_primary").notNull().default(false),
  status: text("status", { enum: ["invited", "active", "disabled"] }).notNull().default("invited"),
  disabledReason: text("disabled_reason", { enum: DISABLED_REASONS }),
  statusBeforeDisable: text("status_before_disable", { enum: ["invited", "active"] }),
  createdAt: created(),
  updatedAt: updated(),
}, (t) => [
  uniqueIndex("guardian_family_id_parent_uq").on(t.familyId, t.parentId).where(sql`family_id is not null`),
  index("guardian_family_id_ix").on(t.familyId),
  index("guardian_parent_ix").on(t.parentId),
  check("guardian_family_unless_company_changed", sql`${t.familyId} is not null or ${t.disabledReason} is not distinct from 'company_changed'`),
]);

/**
 * A link: one app record tied to its customer in the accounting system (today QuickBooks, `system`) of one company
 * (`realm_id`). Exactly one of `family_id`, `student_id` and `guardian_id` is set, and that is the link's kind: a family
 * to the family's customer, a student to theirs, and a membership (a `guardian` row) to the customer record its sign-in
 * came from, where the books give a guardian a record of their own. Within a company a customer has at most one family
 * link and one student link (it can be both, when records name it as both), and each record one link. Several guardian
 * rows may have come from one record (a closed one and the one open now), so a membership link is unique by its row
 * only. `origin` says how the link came to be: every link stage 1 makes is `carried_over` from the roster cache on
 * `linked_at`, with nobody named; one the portal makes for a customer it has just created in QuickBooks (a staff
 * member's new family, member or student, stage 3's slice 9c) is `created`, with `linked_by` the staff member who asked;
 * one "Create a family from this" makes (stage 3's slice 10, src/plugins/quickbooks/books/no-family.ts), for a customer no family
 * was linked to and the students under it, is `confirmed`, with `linked_by` the staff member with the linking
 * permission (Accounting.Link.ReadWrite, not Admin-only) who pressed it, and since stage 4's slice M3c so is a guardian
 * row's link made by Link this guardian on the accounting links screen (src/plugins/quickbooks/links/guardian-links.ts). Since
 * stage 4's slice M3b Unlink from the books moves a family's link, with its student records' and guardian rows' links,
 * to `accounting_link_ended`, and since slice M3c Unlink this guardian moves one open guardian row's link there alone;
 * nothing else removes one but a change of company, which moves every row there too (stage 4's slice M7a). A lookup always asks for one kind (src/plugins/quickbooks/links/links.ts).
 * `synced_token` is the customer's QuickBooks version (its SyncToken) the portal last aligned with, and `synced_at` when
 * (stage 3's slice 9e): set from the answer of a send the portal made that carried the link's own version (or the one
 * resend made after a live read found the field as the portal held it), from a create's answer, from the roster cache
 * row of a change the queue found made by the same rule, and, for a link staff confirm ("Create a family from this",
 * "Link the student to it"), from the cache row of that customer; never from a roster read. A rename is sent with it,
 * so an edit made in QuickBooks since is met as stale, never overwritten. Null when the portal has never aligned with
 * the customer (migration 0041 filled each link of the roster's company from the cache).
 */
export const accountingLink = pgTable("accounting_link", {
  id: uuid("id").primaryKey().defaultRandom(),
  system: text("system", { enum: ["quickbooks"] }).notNull(),
  realmId: text("realm_id").notNull(),                 // the company the customer is in
  customerId: text("customer_id").notNull(),           // the accounting system's own id of the customer (QuickBooks' Customer Id)
  familyId: uuid("family_id").references(() => family.id, { onDelete: "cascade" }).$type<AppFamilyId>(),
  studentId: uuid("student_id").references(() => student.id, { onDelete: "cascade" }).$type<AppStudentId>(),
  guardianId: uuid("guardian_id").references(() => guardian.id, { onDelete: "cascade" }),
  origin: text("origin", { enum: ["carried_over", "created", "confirmed"] }).notNull(),
  linkedAt: timestamp("linked_at", { withTimezone: true }).notNull().defaultNow(),
  linkedBy: uuid("linked_by"),                         // staff_user.id of who asked for it or confirmed it; null for a link carried over
  syncedToken: text("synced_token"),                   // the customer's QuickBooks version the portal last aligned with; null: never
  syncedAt: timestamp("synced_at", { withTimezone: true }),
  createdAt: created(),
  updatedAt: updated(),
}, (t) => [
  uniqueIndex("accounting_link_family_customer_uq").on(t.system, t.realmId, t.customerId).where(sql`family_id is not null`),
  uniqueIndex("accounting_link_student_customer_uq").on(t.system, t.realmId, t.customerId).where(sql`student_id is not null`),
  uniqueIndex("accounting_link_family_uq").on(t.familyId, t.system, t.realmId),
  uniqueIndex("accounting_link_student_uq").on(t.studentId, t.system, t.realmId),
  uniqueIndex("accounting_link_guardian_uq").on(t.guardianId, t.system, t.realmId),
  check("accounting_link_one_record", sql`num_nonnulls(${t.familyId}, ${t.studentId}, ${t.guardianId}) = 1`),
  check("accounting_link_carried_over_by_nobody", sql`${t.origin} <> 'carried_over' or ${t.linkedBy} is null`),
]);

/**
 * A link that was ended, kept for the audit page's record filter (stage 4's slice M3b): the row an `accounting_link` was,
 * with its own id, origin, `linked_at` and `linked_by`, and when it ended, by whom (staff_user.id, with no foreign key,
 * as `linked_by` has none) and how (`unlinked`: Unlink from the books on the accounting links screen, which ends a
 * family's link with every link of its student records and guardian rows, unlinkFamily() in
 * src/plugins/quickbooks/links/link-writes.ts; or, since stage 4's slice M3c, Unlink this guardian, which ends one open guardian
 * row's link alone, unlinkGuardian() in src/plugins/quickbooks/links/guardian-links.ts; `company_changed`: a change of company,
 * which ends every link, guardian rows' included, by the staff member who connected the new company or nobody,
 * src/lib/families/company-change.ts, stage 4's slice M7a). No unique
 * index: a customer may have been several records' in turn, and a record several customers'. Nothing but those unlinks and
 * a change of company writes it, nothing deletes a row, and it is read only by the audit filter (customersOfRecord(),
 * src/lib/audit/query.ts) and, since stage 4's slice M3b2, endedLinksHeld() (src/plugins/quickbooks/links/ended-links.ts): a
 * record's latest ended link whose customer the books still hold, so that no press makes a second customer for a
 * family or student wherever the books hold the first ("Create in QuickBooks and link", the family create prepare()
 * sends), nor a second Parent customer for a guardian row whose old one is directly under the family's customer now
 * (a family relinked to another customer gets one under it: one Parent customer per family), and a family's page and
 * the Families list say so. A link that exists is in `accounting_link`, and every reader of the links that are reads
 * that table alone.
 */
export const accountingLinkEnded = pgTable("accounting_link_ended", {
  id: uuid("id").primaryKey(),                         // the ended link's own id, so audit rows naming a link id still name a row
  system: text("system", { enum: ["quickbooks"] }).notNull(),
  realmId: text("realm_id").notNull(),
  customerId: text("customer_id").notNull(),
  familyId: uuid("family_id").references(() => family.id, { onDelete: "cascade" }).$type<AppFamilyId>(),
  studentId: uuid("student_id").references(() => student.id, { onDelete: "cascade" }).$type<AppStudentId>(),
  guardianId: uuid("guardian_id").references(() => guardian.id, { onDelete: "cascade" }),
  origin: text("origin", { enum: ["carried_over", "created", "confirmed"] }).notNull(),
  linkedAt: timestamp("linked_at", { withTimezone: true }).notNull(),
  linkedBy: uuid("linked_by"),
  endedAt: timestamp("ended_at", { withTimezone: true }).notNull(),
  endedBy: uuid("ended_by"),
  endedHow: text("ended_how", { enum: ["unlinked", "company_changed"] }).notNull(), // no CHECK (migration 0047): a value is added here alone
  createdAt: created(),
}, (t) => [
  index("accounting_link_ended_family_ix").on(t.familyId),
  index("accounting_link_ended_student_ix").on(t.studentId),
  index("accounting_link_ended_guardian_ix").on(t.guardianId),
  index("accounting_link_ended_customer_ix").on(t.system, t.realmId, t.customerId),
  check("accounting_link_ended_one_record", sql`num_nonnulls(${t.familyId}, ${t.studentId}, ${t.guardianId}) = 1`),
  check("accounting_link_ended_carried_over_by_nobody", sql`${t.origin} <> 'carried_over' or ${t.linkedBy} is null`),
]);

/** Sign-in codes (spec §1). Only the hash is stored; only the latest unused code per person exists. */
export const signinCode = pgTable("signin_code", {
  id: uuid("id").primaryKey().defaultRandom(),
  parentId: uuid("parent_id").notNull().references(() => parent.id, { onDelete: "cascade" }),
  codeHash: text("code_hash").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  tries: integer("tries").notNull().default(0),
  usedAt: timestamp("used_at", { withTimezone: true }),
  createdAt: created(),
}, (t) => [uniqueIndex("signin_code_one_live").on(t.parentId).where(sql`used_at IS NULL`)]);

/**
 * A one-time link's token for a person, of the sign-in release (section 6 of the app-owned families spec, "Signing in"):
 * a set-up link, which chooses a first password, or a reset link, which chooses a new one. Only the keyed hash of the
 * token is stored (an HMAC, as a sign-in code's is), never the token. At most one unused token per person and purpose;
 * a token is spent by setting `used_at`. An unused token past its expiry still holds that place until the clean-up
 * deletes it, so making a link first deletes or spends the person's unused link of that purpose, expired or not, under
 * the person's lock and in the same transaction, as a new sign-in code replaces the old one (signin-codes.ts); an insert
 * alone would fail on `parent_signin_token_one_live_uq`. It goes with the person. The daily clean-up deletes an unused one past its
 * expiry, and one spent a code's life ago. A link whose mail is still on its way (slice SI-3a, the request page) is held:
 * `used_at` set to its own `created_at`, so it works for nobody and holds no place, until the mail has been handed over
 * and it is put in place (holdSigninLink(), putHeldLinkInPlace()).
 * Made by mintSigninLink() and spent by choosePasswordFromLink() since slice SI-2 (src/lib/parents/signin-links.ts,
 * password-set.ts); blocking, sign-ins switched off, a confirmed change of sign-in email
 * and closing a person's last open membership delete the unused ones.
 */
export const parentSigninToken = pgTable("parent_signin_token", {
  id: uuid("id").primaryKey().defaultRandom(),
  purpose: text("purpose", { enum: ["setup", "reset"] }).notNull(),
  parentId: uuid("parent_id").notNull().references(() => parent.id, { onDelete: "cascade" }),
  tokenHash: text("token_hash").notNull(),
  createdAt: created(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  usedAt: timestamp("used_at", { withTimezone: true }),
}, (t) => [
  uniqueIndex("parent_signin_token_one_live_uq").on(t.parentId, t.purpose).where(sql`used_at IS NULL`),
  index("parent_signin_token_hash_ix").on(t.tokenHash),
]);

/**
 * A device remembered as having passed the second step of a sign-in, for a person (the sign-in release): the keyed
 * hash of the token its cookie holds, never the token; renewed by use (`last_used_at`, `expires_at`). It goes with the
 * person. The daily clean-up deletes one past its expiry. Made since slice SI-3b (recordStrongSignin(),
 * src/lib/parents/devices.ts), renewed since SI-5b while a session that names it (`parent_auth_session.device_id`) is
 * used, and forgotten by the person on their sign-in settings; since slice SI-2 blocking, sign-ins switched off, a
 * password reset, a confirmed change of sign-in email and closing a person's last open
 * membership delete them (src/lib/parents/sessions.ts).
 * `passkey_offered_at` (the sign-in release, slice SI-8, migration 0053): when "Not now" was last pressed on the
 * passkey offer on Home in a session made on this device, null until it is; the offer comes back on this device only
 * 30 days after it (open question 31; src/lib/parents/passkey-offer-rule.ts). It goes with the row: a device the
 * portal forgets, by whatever path, is a new device to the offer.
 */
export const parentDevice = pgTable("parent_device", {
  id: uuid("id").primaryKey().defaultRandom(),
  parentId: uuid("parent_id").notNull().references(() => parent.id, { onDelete: "cascade" }),
  tokenHash: text("token_hash").notNull(),
  createdAt: created(),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  passkeyOfferedAt: timestamp("passkey_offered_at", { withTimezone: true }),
}, (t) => [
  uniqueIndex("parent_device_token_uq").on(t.tokenHash),
  index("parent_device_parent_ix").on(t.parentId),
]);

/**
 * A parent's own Google or Microsoft account, connected to their sign-in (the spec of 2026-12-21, section 6). `account_id`
 * is the provider's fixed id for the account: Google's `sub`, Microsoft's `tid` and `oid` together. The account is found by
 * it alone, never by `shown_email`, which is what the account said when it was connected and only labels it. `how` is the
 * way it was connected (`settings`; slice 4 adds its own). No token is kept. An account belongs to one person at most, and
 * a person has at most one of each provider.
 */
export const parentConnectedAccount = pgTable("parent_connected_account", {
  id: uuid("id").primaryKey().defaultRandom(),
  parentId: uuid("parent_id").notNull().references(() => parent.id, { onDelete: "cascade" }),
  provider: text("provider").$type<"google" | "microsoft">().notNull(),
  accountId: text("account_id").notNull(),
  shownEmail: text("shown_email"),
  how: text("how").$type<"settings" | "set_up_link" | "matching_address">().notNull(),
  createdAt: created(),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
}, (t) => [
  uniqueIndex("parent_connected_account_provider_account_uq").on(t.provider, t.accountId),
  uniqueIndex("parent_connected_account_parent_provider_uq").on(t.parentId, t.provider),
]);

/**
 * A person's authenticator app (the sign-in release, slice SI-6a; open questions 24, 25 and 35 of the app-owned
 * families spec): at most one per person, being set up or in force. The secret it makes its codes from, sealed with the
 * portal's own box (secretBox(), src/lib/crypto/secret-box.ts, under SETTINGS_ENCRYPTION_KEY, its key id beside it),
 * bound to this row and person, so a copy moved to another row or person doesn't open; never the secret itself.
 * `confirmed_at` is null while a set-up is unfinished, and the app is in force, a second step, only once it is set.
 * `last_used_step` is the newest 30-second step a code was taken for, null until one is: a code is taken only for a
 * newer step, so it works once. Read and written only by src/lib/parents/authenticator.ts. It goes with the person; the
 * daily clean-up deletes an unfinished set-up older than its life (AUTHENTICATOR_SETUP_LIFE_MS). Since SI-6a it is a
 * second step at the door and in asking again; SI-6b sets it up on the sign-in settings and turns it off, and the
 * staff reset (SI-9) removes it. Nothing else that ends a person's sign-in removes it.
 */
export const parentAuthenticator = pgTable("parent_authenticator", {
  id: uuid("id").primaryKey().defaultRandom(),
  parentId: uuid("parent_id").notNull().references(() => parent.id, { onDelete: "cascade" }),
  secretCiphertext: text("secret_ciphertext").notNull(),
  secretKeyId: text("secret_key_id").notNull(),
  confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
  lastUsedStep: bigint("last_used_step", { mode: "number" }),
  createdAt: created(),
}, (t) => [uniqueIndex("parent_authenticator_parent_uq").on(t.parentId)]);

/**
 * A person's backup codes (the sign-in release, slice SI-6a; open question 25): each works once as a second step in
 * place of the authenticator app (and, from SI-7, a passkey). Only the keyed hash of a code is stored (hashBackupCode(),
 * src/lib/parents/backup-codes.ts), never the code; a code is spent by setting `used_at`. Read and written only by
 * src/lib/parents/authenticator.ts; made (ten at a time, shown once) by SI-6b. It goes with the person. The daily
 * clean-up deletes a spent one once a code's life has passed since it was spent, as a spent sign-in code is kept: the
 * sign-in that spent it reads it again at its last check (signinStands(), signin-codes.ts).
 */
export const parentBackupCode = pgTable("parent_backup_code", {
  id: uuid("id").primaryKey().defaultRandom(),
  parentId: uuid("parent_id").notNull().references(() => parent.id, { onDelete: "cascade" }),
  codeHash: text("code_hash").notNull(),
  createdAt: created(),
  usedAt: timestamp("used_at", { withTimezone: true }),
}, (t) => [index("parent_backup_code_parent_ix").on(t.parentId)]);

/** One row per counted event; rate-limit.ts counts rows in a sliding window (spec §1 Rate limits). */
export const rateLimitEvent = pgTable("rate_limit_event", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  kind: text("kind").notNull(),
  subject: text("subject").notNull(), // a normalized email or an IP address
  at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  // Set on the oldest event of a full window when its first refusal is audited; it goes when that event ages out.
  refusalAudited: boolean("refusal_audited").notNull().default(false),
}, (t) => [index("rate_limit_event_ix").on(t.kind, t.subject, t.at)]);

/**
 * A parent's own change of sign-in address, waiting for the link mailed to the new address (src/lib/parents/email-change.ts).
 * The token is stored hashed. A request belongs to the person, the link (`guardian_id`) and the family it was asked
 * under; it is confirmed only by that person, signed in to that family through that link. The family is the app's own
 * record (`family_id`, the session's family when it was asked; migration 0037 carried each request's QuickBooks family
 * over to it and 0038 dropped `family_qbo_id`). It names no QuickBooks record: the address is the person's. The link
 * and family were added after the table (0016, 0037): a row without them is never confirmed there. A change of company
 * deletes every row, before the app's records it names.
 *
 * `asked_by_staff` (0079, issue #192) marks a change a staff member asked for (src/lib/parents/staff-email-change.ts):
 * who asked, as `write_queue.asked_by` names one, with no link and no family. Such a request is confirmed only on the
 * page its own link opens, with no session (src/lib/parents/email-link.ts), never on the parent's signed-in page, and a
 * parent's own (null here) never on that one. One live request per person covers both kinds.
 */
export const parentEmailChange = pgTable("parent_email_change", {
  id: uuid("id").primaryKey().defaultRandom(),
  parentId: uuid("parent_id").notNull().references(() => parent.id, { onDelete: "cascade" }),
  guardianId: uuid("guardian_id").references(() => guardian.id, { onDelete: "cascade" }),
  familyId: uuid("family_id").references(() => family.id, { onDelete: "restrict" }).$type<AppFamilyId>(),
  askedByStaff: uuid("asked_by_staff"), // staff_user.id
  newEmail: text("new_email").notNull(),
  tokenHash: text("token_hash").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  usedAt: timestamp("used_at", { withTimezone: true }),
  createdAt: created(),
}, (t) => [
  uniqueIndex("parent_email_change_token_uq").on(t.tokenHash),
  uniqueIndex("parent_email_change_one_live").on(t.parentId).where(sql`used_at IS NULL`),
  index("parent_email_change_family_ix").on(t.familyId),
]);

export type QboEnvironment = "sandbox" | "production";
/** How the portal reaches Intuit: through Boosters Rocket Connect's one Intuit app, or with the club's own app's keys. */
export type QboMode = "own_app" | "relay";

/**
 * The club's logo (issue 195): one row at most, as `qbo_connection`; no row, and the club's short name shows in its
 * place. The picture is a copy the portal keeps (a JPEG or PNG by its bytes, what a camera writes taken out,
 * src/lib/settings/club-logo.ts), here so that a backup holds it. `version` is made from the bytes: the address pages
 * load it from carries it. `behind` is what the logo is drawn on, in the club bar and on the app icons alike. Pages
 * read every column but `bytes`.
 */
export const clubLogo = pgTable("club_logo", {
  id: text("id").primaryKey().default("singleton"),
  type: text("type", { enum: PICTURE_TYPES }).notNull(),
  bytes: bytes("bytes").notNull(),
  version: text("version").notNull(),
  width: integer("width").notNull(),
  height: integer("height").notNull(),
  behind: text("behind", { enum: LOGO_BEHIND }).notNull(),
  updatedAt: updated(),
}, (t) => [
  check("club_logo_singleton", sql`${t.id} = 'singleton'`),
  check("club_logo_bytes", sql`octet_length(${t.bytes}) between 1 and 5242880`),
  // Two checks, not one with "and": a dump and restore writes a check of several parts back with other brackets.
  check("club_logo_width", sql`${t.width} between 1 and 2048`),
  check("club_logo_height", sql`${t.height} between 1 and 2048`),
]);

/**
 * The club's QuickBooks connection (spec §2, §3): the Intuit app's keys and, once connected, the company and its tokens.
 * One row at most: the `qbo_connection_singleton` check allows no `id` but "singleton", and the primary key stops a second. The secret and both tokens are sealed (src/lib/crypto/secret-box.ts).
 * Two modes (docs/superpowers/specs/2026-11-24-connect-through-boosters-rocket-design.md §4): `connect_mode` is what the
 * next Connect does, `token_mode` which app issued the tokens held now (refresh and revoke follow it, never
 * `connect_mode`). The app's keys are needed only for the club's own app: `qbo_connection_own_app_keys` holds them
 * present whenever either mode is `own_app`; a relay club never has them, and a club that moved keeps them. Each mode
 * has its own environment: `environment` the own app's, `relay_environment` the relay's (`qbo_connection_relay_environment`
 * holds it present while tokens or a pending connect are the relay's).
 */
export const qboConnection = pgTable("qbo_connection", {
  id: text("id").primaryKey().default("singleton"),
  // Which QuickBooks the club's own Intuit app's keys are for, saved with them (null for a club that never saved any).
  environment: text("environment", { enum: ["sandbox", "production"] }),
  // Which QuickBooks the relay connects to, chosen with step 2's press: its own column, so a relay connect started and
  // left never changes what the club's own app's keys are for (environmentOf() reads the one for a mode).
  relayEnvironment: text("relay_environment", { enum: ["sandbox", "production"] }),
  connectMode: text("connect_mode", { enum: ["own_app", "relay"] }).notNull().default("relay"),
  tokenMode: text("token_mode", { enum: ["own_app", "relay"] }),   // null while disconnected; set with every store of tokens
  stateMode: text("state_mode", { enum: ["own_app", "relay"] }),   // the mode a pending connect's state was made for
  clientId: text("client_id"),
  clientSecretCiphertext: text("client_secret_ciphertext"),
  clientSecretKeyId: text("client_secret_key_id"),
  // A connect in progress: the state sent to Intuit (SHA-256), who started it, and when it stops being accepted.
  stateHash: text("state_hash"),
  stateStaffUserId: uuid("state_staff_user_id"),
  stateExpiresAt: timestamp("state_expires_at", { withTimezone: true }),
  // Set while connected; all null again after a disconnect.
  realmId: text("realm_id"),
  companyName: text("company_name"),
  accessTokenCiphertext: text("access_token_ciphertext"),
  accessTokenKeyId: text("access_token_key_id"),
  accessExpiresAt: timestamp("access_expires_at", { withTimezone: true }),
  refreshTokenCiphertext: text("refresh_token_ciphertext"),
  refreshTokenKeyId: text("refresh_token_key_id"),
  refreshExpiresAt: timestamp("refresh_expires_at", { withTimezone: true }),
  connectedAt: timestamp("connected_at", { withTimezone: true }),
  connectedBy: uuid("connected_by"),                 // staff_user.id
  lastTokenRefreshAt: timestamp("last_token_refresh_at", { withTimezone: true }),
  lastError: text("last_error"),                     // a fixed sentence and a short code, never a response body
  lastErrorAt: timestamp("last_error_at", { withTimezone: true }),
  updatedAt: updated(),
}, (t) => [
  check("qbo_connection_singleton", sql`${t.id} = 'singleton'`),
  check("qbo_connection_own_app_keys", sql`(${t.connectMode} <> 'own_app' AND ${t.tokenMode} IS DISTINCT FROM 'own_app')
    OR (${t.clientId} IS NOT NULL AND ${t.clientSecretCiphertext} IS NOT NULL AND ${t.clientSecretKeyId} IS NOT NULL AND ${t.environment} IS NOT NULL)`),
  check("qbo_connection_relay_environment", sql`(${t.tokenMode} IS DISTINCT FROM 'relay' AND ${t.stateMode} IS DISTINCT FROM 'relay') OR ${t.relayEnvironment} IS NOT NULL`),
]);

/**
 * The portal's registration with Boosters Rocket Connect (the relay): its Ed25519 key pair and the portal id the relay's
 * owner sent back. One row at most, as `qbo_connection`. No row: not registered yet; a key and no id: waiting for the
 * id; both: ready to connect. The private key (PKCS#8) is sealed under `qbo:relay-key` and is never shown, returned by a
 * view, logged or audited; the public key is the base64url of its 32 raw bytes, as the relay registers it. Not keyed by
 * a QuickBooks id, so a change of company clears nothing here. The core's (src/lib/connect/), one registration for
 * every service the portal connects through the relay; its name is QuickBooks', where it was first made, and is kept.
 */
export const qboRelay = pgTable("qbo_relay", {
  id: text("id").primaryKey().default("singleton"),
  publicKey: text("public_key").notNull(),
  privateKeyCiphertext: text("private_key_ciphertext").notNull(),
  privateKeyKeyId: text("private_key_key_id").notNull(),
  keyMadeAt: timestamp("key_made_at", { withTimezone: true }).notNull(),
  keyMadeBy: uuid("key_made_by"),                    // staff_user.id
  portalId: text("portal_id"),
  portalIdSavedAt: timestamp("portal_id_saved_at", { withTimezone: true }),
  portalIdSavedBy: uuid("portal_id_saved_by"),       // staff_user.id
  updatedAt: updated(),
}, (t) => [
  check("qbo_relay_singleton", sql`${t.id} = 'singleton'`),
  check("qbo_relay_public_key", sql`${t.publicKey} ~ '^[A-Za-z0-9_-]{43}$'`),
  check("qbo_relay_portal_id", sql`${t.portalId} IS NULL OR ${t.portalId} ~ '^brp_[a-z0-9]{16}$'`),
]);

/** A reference copy of QuickBooks' customer types (spec §2). Replaced on every refresh. */
export const qboCustomerType = pgTable("qbo_customer_type", {
  qboId: text("qbo_id").primaryKey(),
  name: text("name").notNull(),
  active: boolean("active").notNull(),
  refreshedAt: timestamp("refreshed_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * A reference copy of QuickBooks' customers (spec §2). Never a source of truth. Email, phone and the billing address
 * (`address_*`, kept since stage 3's slice 11a, read as the parent's form once showed it) are kept only for customers
 * whose type the membership shape names. Nothing a parent sees reads them: the take-in read the address once
 * (src/plugins/quickbooks/books/contact-take-in.ts), and stage 4's differences will compare them.
 */
export const qboCustomer = pgTable("qbo_customer", {
  qboId: text("qbo_id").primaryKey(),
  displayName: text("display_name").notNull(),
  active: boolean("active").notNull(),
  parentQboId: text("parent_qbo_id"),
  typeQboId: text("type_qbo_id"),
  email: text("email"),
  phone: text("phone"),
  ...mailingAddress(),
  syncToken: text("sync_token").notNull(),
  qboUpdatedAt: timestamp("qbo_updated_at", { withTimezone: true }),
  refreshedAt: timestamp("refreshed_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("qbo_customer_parent_ix").on(t.parentQboId), index("qbo_customer_type_ix").on(t.typeQboId)]);

/** An invoice as a parent sees it, kept in `family_money.invoices`. Amounts are integer cents; dates are calendar dates (YYYY-MM-DD). */
export type StoredInvoice = {
  qboId: string;
  number: string | null;            // QuickBooks' DocNumber: free text, shown as text only
  customerQboId: string;            // the customer it was raised on: the row is shown only while that customer is still the family's
  forName: string | null;           // the student or parent sub-customer it was raised on; null when on the family itself
  date: string | null;
  dueDate: string | null;
  totalCents: number;
  balanceCents: number;             // what is still due; 0 on a paid invoice
  currency: string;
  payLink: string | null;           // QuickBooks' hosted payment page, only when it passed src/plugins/quickbooks/money/pay-link.ts
  /**
   * The products and services on its lines (each line's ItemRef id, src/plugins/quickbooks/money/invoices.ts), which is what a payment
   * requirement is met by. Missing on a row stored before the portal read them: such a row is read again, never guessed at.
   */
  itemQboIds?: string[];
  /**
   * What the invoice is for, in the club's own words to the family, short and on one line (titleOf in
   * src/plugins/quickbooks/money/invoices.ts): its message to the customer, else its first line's product or description.
   * Never its PrivateNote, the club's own note. QuickBooks text: shown as text only. Null when it has none; missing on a
   * row stored before the portal read it, which is said by its number until the next read.
   */
  title?: string | null;
};

/**
 * QuickBooks' own balance for one customer whose invoices a family is shown, beside the sum of that customer's open
 * invoices as read at the same moment (the cross-check, v1 spec §8.3). They differ when the customer has a credit, an
 * unapplied payment or a charge that isn't an invoice: worth a look for the treasurer, never shown to a parent.
 */
export type CustomerCheck = {
  customerQboId: string;
  name: string | null;              // the student or parent it is; null for the family customer itself
  balanceCents: number;             // QuickBooks' Customer.Balance (sub-customers not included)
  invoicesCents: number;            // the sum of the open invoices raised on this customer
  currency: string;
};

/**
 * What QuickBooks last said one family owes (v1 spec §8.2): one row per family. The read columns are replaced only by
 * a successful read and are all null until the first one; `failed_at` and `failed_code` record the latest try that
 * failed. Never a source of truth. Keyed by the app's own family (`family_id`, a `restrict` foreign key; migrations
 * 0032 and 0033 of stage 2 of the app-owned families spec): a row is only ever written for a family that has a record.
 * What is inside stays QuickBooks': the invoices and the check each name the customer they are of, and those ids
 * belong to the company in `realm_id`. A company change deletes every row (another company's invoices are never shown),
 * and so does a change of membership shape, which changes whose invoices are a family's.
 */
export const familyMoney = pgTable("family_money", {
  familyId: uuid("family_id").primaryKey().references(() => family.id, { onDelete: "restrict" }).$type<AppFamilyId>(),
  realmId: text("realm_id"),                                         // the QuickBooks company the figures were read from
  readAt: timestamp("read_at", { withTimezone: true }),              // when the read that gave the figures first asked QuickBooks
  invoices: jsonb("invoices").$type<StoredInvoice[]>(),              // open invoices, then those paid in the last 12 months
  totalCents: bigint("total_cents", { mode: "number" }),             // the sum of the open invoices
  balanceWithJobsCents: bigint("balance_with_jobs_cents", { mode: "number" }), // QuickBooks' own figure, a cross-check only; null when it would count customers the total leaves out
  currency: text("currency"),                                        // null when the open invoices are in more than one
  mismatchAuditedAt: timestamp("mismatch_audited_at", { withTimezone: true }), // the last time a differing cross-check was audited
  checkedAt: timestamp("checked_at", { withTimezone: true }),         // when the worker last compared each customer's balance with its invoices
  customerChecks: jsonb("customer_checks").$type<CustomerCheck[]>(), // what that comparison found, one entry per customer compared
  failedAt: timestamp("failed_at", { withTimezone: true }),
  failedCode: text("failed_code"),                                   // a short code, never a response body
  staleAt: timestamp("stale_at", { withTimezone: true }),             // a buy-out invoice was made or voided since `read_at`: the next page load reads QuickBooks (src/plugins/quickbooks/buyouts/writes.ts)
  updatedAt: updated(),
});

/**
 * QuickBooks' products and services, as the worker or a staff member last read them (`select * from Item`), for staff to
 * choose what a payment requirement is met by, and, since the store spec's section 9 (slice Q1), the club's store items
 * when the store is in QuickBooks. Never a source of truth. The ids belong to the company in `realm_id`; a company change
 * deletes every row, and each read replaces them all.
 */
export const qboItem = pgTable("qbo_item", {
  qboId: text("qbo_id").primaryKey(),
  name: text("name").notNull(),                       // QuickBooks text: shown as text only
  type: text("type"),                                 // Service, NonInventory, Inventory, Group, ...
  active: boolean("active").notNull(),
  description: text("description").notNull().default(""), // QuickBooks text, cut to 4,000 characters
  unitPriceCents: integer("unit_price_cents"),        // its UnitPrice; null when it has none
  taxable: boolean("taxable"),                        // US sales tax; null when QuickBooks gave no answer
  qtyOnHand: integer("qty_on_hand"),                  // an Inventory item's count, while it tracks one
  category: text("category"),                         // the start of its FullyQualifiedName ("Spirit wear"), or null
  realmId: text("realm_id").notNull(),
  readAt: timestamp("read_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * What a call to the QuickBooks data API was (src/plugins/quickbooks/connection/call-counts.ts), as Intuit meters them:
 * `write` is a create, an update or a void of anything, one kind so that a day's count never says what was written. A
 * value added to one of these three lists needs a migration, for the table's own check of it.
 */
export const QBO_CALL_KINDS = ["query", "record", "company_info", "preferences", "cdc", "batch", "other_read", "write"] as const;
export type QboCallKind = (typeof QBO_CALL_KINDS)[number];
/**
 * What a call was for. Never a reason only one family could cause: a buy-out's reads count with the parents' pages, the
 * staff's or the queue's, and its writes with the queue's, and a family's "Check again" with every order's. No write is
 * ever `parent` (QboWriteReason, and the table's check): only a guardian's buy-out would be one. `store_items` is the store's products and the
 * accounts and preferences read for them, `store_orders` every call for a store order, whoever or whatever makes it.
 */
export const QBO_CALL_REASONS = ["money_run", "parent", "staff", "roster", "write_queue", "store_items", "store_orders", "check"] as const;
export type QboCallReason = (typeof QBO_CALL_REASONS)[number];
/** What a write was for: never `parent`, which would name a buy-out (above). */
export type QboWriteReason = Exclude<QboCallReason, "parent">;
/** How a call ended: answered with a 2xx, answered with anything else, or not answered (Intuit may still have counted it). */
export const QBO_CALL_OUTCOMES = ["2xx", "other", "no_answer"] as const;
export type QboCallOutcome = (typeof QBO_CALL_OUTCOMES)[number];
const oneOf = (values: readonly string[]) => sql.raw(`(${values.map((v) => `'${v}'`).join(", ")})`);

/**
 * How many calls the portal made to the QuickBooks data API each UTC day, by the environment the call used and the
 * lists above: the estimate on the Health page. These six columns are all that is kept of a call, and no more may be
 * added: no company, customer, invoice, family, staff or user, no address, text, amount, time or error. It names no
 * company, so a change of company keeps it (the calls were the portal's whichever company they read). Kept 90 days.
 */
export const qboCallCount = pgTable("qbo_call_count", {
  day: date("day", { mode: "string" }).notNull(),     // the UTC day the answer came, or the try was given up
  environment: text("environment", { enum: ["sandbox", "production"] }).notNull(),
  kind: text("kind", { enum: QBO_CALL_KINDS }).notNull(),
  reason: text("reason", { enum: QBO_CALL_REASONS }).notNull(),
  outcome: text("outcome", { enum: QBO_CALL_OUTCOMES }).notNull(),
  count: integer("count").notNull(),
}, (t) => [
  primaryKey({ columns: [t.day, t.environment, t.kind, t.reason, t.outcome] }),
  check("qbo_call_count_environment", sql`${t.environment} in ('sandbox', 'production')`),
  check("qbo_call_count_kind", sql`${t.kind} in ${oneOf(QBO_CALL_KINDS)}`),
  check("qbo_call_count_reason", sql`${t.reason} in ${oneOf(QBO_CALL_REASONS)}`),
  check("qbo_call_count_outcome", sql`${t.outcome} in ${oneOf(QBO_CALL_OUTCOMES)}`),
  check("qbo_call_count_no_parent_write", sql`not (${t.kind} = 'write' and ${t.reason} = 'parent')`),
  check("qbo_call_count_some", sql`${t.count} > 0`),
]);

/** One row per run of a scheduled or hand-started job (spec §4). `outcome` is null while it runs. */
export const jobRun = pgTable("job_run", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  job: text("job").notNull(),                        // "quickbooks.token_refresh" | "roster.refresh" | "cleanup.daily"
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
  outcome: text("outcome", { enum: ["ok", "failed"] }),
  detail: text("detail"),                            // counts, or a fixed sentence and a code
  startedBy: text("started_by").notNull(),           // "worker" or a staff_user.id
}, (t) => [index("job_run_job_ix").on(t.job, t.startedAt)]);

/** Who a roster write is about, in the membership shape's words: a family (layered), a student or parent under one, or a member (flat). */
export type RosterRole = "family" | "student" | "parent" | "member";
/**
 * One staff change to the roster, as it is sent to QuickBooks (src/plugins/quickbooks/writes/writes.ts), kept in `write_queue.request`.
 * Every id is a QuickBooks id of the company the queue row names, because each is what is sent or what the roster
 * cache is compared with (a move's families feed its follow-ups, a create's family is looked for after a refresh); a
 * create holds the customer type it was given. The app's records the item is filed under are the row's own columns.
 */
export type RosterWrite =
  | { op: "create"; role: RosterRole; name: string; typeQboId: string; familyQboId: string | null; email: string | null; guardianId?: string }
  /**
   * A rename: `was`, for a linked family, member or student (saved in the portal first since stage 3's slice 9e), the
   * portal's own name of the record before this change, which a stale answer's live read is compared with (a parent's,
   * and one sent before that slice: the cache's name). `syncToken` is the link's own version (empty when the link has
   * none, and then nothing is sent before a live read); `checked`, that it was sent with a version read live after the
   * name read as the portal held it (or by "Send the portal's value", whose `was` is then the name its row showed, which
   * a later try compares QuickBooks' with), so its answer aligns the link. Neither is sent.
   */
  | { op: "rename"; role: RosterRole; qboId: string; syncToken: string; name: string; was: string; checked?: true; guardianId?: string }
  /**
   * A move of a linked student, saved in the portal first since stage 3's slice 9f (moveStudent()): `syncToken` is the
   * student link's own version (empty when it has none, and then nothing is sent before a live read);
   * `fromFamilyQboId`, the move's before-value, the customer of the family left (or, for a move that takes the place
   * of a refused one, that one's), which a stale answer's live read is compared with (empty when there is none;
   * `top`, TOP_OF_TREE in src/plugins/quickbooks/writes/writes.ts, for a student QuickBooks has under no customer, set by "Send the
   * portal's value" when its row showed them so);
   * `toFamilyQboId`, the customer of the family joined (empty while that family has no link: the item is kept refused
   * until it has one). `fromFamilyId` and `toFamilyId` are the app's own families left and joined (none on a move
   * queued before that slice); `checked`, that it was sent with a version read live after the parent read as the
   * before-value, so its answer aligns the link. Only `Id`, `SyncToken` and `ParentRef` are sent.
   */
  | { op: "move"; role: "student"; qboId: string; syncToken: string; fromFamilyQboId: string; toFamilyQboId: string; fromFamilyId?: AppFamilyId; toFamilyId?: AppFamilyId; checked?: true }
  /**
   * `other`: a customer under a family that is neither its student nor its parent (a deeper sub-customer, or one of a
   * type the shape doesn't name), made inactive only as part of making its family inactive, which is never queued.
   * `syncToken` is, since stage 3's slice 9g, the record's link's own version for a linked student or member (a Parent
   * customer's: the version its page was shown; an item queued before that slice: its page's), and `checked` says it
   * was sent with the version a live read just showed (a link with none, a customer with no link of its own in the
   * family action, or a resend after a stale answer whose read showed the customer still active and with no balance),
   * so its answer aligns the link. Neither is sent but the version.
   * `guardianId`, on a parent's create, rename or make-inactive (stage 3's slice 9h): the `guardian` row (a membership)
   * whose own Parent customer it makes or changes, saved in the portal first. Never sent; an item queued before that
   * slice names none and goes on as before, linking nothing.
   */
  | { op: "deactivate"; role: RosterRole | "other"; qboId: string; syncToken: string; checked?: true; guardianId?: string }
  /**
   * A guardian's phone and mailing address, saved in the portal first by a parent (stage 3's slice 11b,
   * src/plugins/quickbooks/parent/contact-queue.ts) and sent on by the queue's worker with today's body (CUSTOMER_UPDATE): `role`
   * `parent` for a person's own details, sent to the own Parent customer of the membership `guardianId` names; `family`
   * or `member` for a family's, in books with no parent type, sent to the family's own linked customer. `change` holds
   * the fields the save changed, as the portal holds them now (the address whole when any part changed); `was`, the same
   * fields as the portal held them before (or as an earlier change this one took the place of held them), which the
   * cache and a live read are compared with; `orWas`, what each earlier change that may have been sent asked for (one
   * entry per change, any of which QuickBooks may hold instead). A change that took the place of earlier ones, or that
   * follows one that may have been sent, carries every field they changed, so closing them loses nothing.
   * `syncToken` is the link's own version (empty when it has none: then nothing is sent before a live read); `checked`,
   * that it was sent with a version read live after the fields read as `was` or `orWas`, so its answer aligns the link.
   * Only `Id`, `SyncToken` and the fields of `change` are sent.
   */
  | { op: "contact"; role: "parent" | "family" | "member"; qboId: string; syncToken: string; change: ContactDetails; was: ContactDetails; orWas?: ContactDetails[];
      checked?: true; guardianId?: string }
  /**
   * A guardian's sign-in email, changed in the portal first by the parent's confirmed change (stage 3's slice S11e,
   * queued in the confirm's own transaction by src/plugins/quickbooks/parent/contact-queue.ts) and sent on by the queue's worker with
   * today's body (EMAIL_UPDATE, the whole field): `role` `parent` for the own Parent customer of the membership
   * `guardianId` names; `family` or `member` for the family's own linked customer, in books with no parent type, where
   * `guardianId` still names the membership whose person's address it is (so two guardians' changes of one family's
   * field are never taken for one). `from` is the person's sign-in address before the change, `to` after it (both
   * trimmed and lower-cased); `orFrom`, the `to` of each earlier change of the same record and membership that may have
   * been sent (and what each of those accepted so), any of which QuickBooks may hold instead of `from`. The field sent
   * is made at each try from the field as read live, never stored: `from` (or an `orFrom` address) replaced by `to`,
   * every other address left exactly as it was. `syncToken` is the link's own version (empty when it has none);
   * `checked`, that it was sent with a version read live after the field read as `from` or `orFrom`. Only `Id`,
   * `SyncToken` and the field are sent. `add` (issue #191: Send the app's to QuickBooks on Accounting links): where the
   * field holds none of the addresses it replaces, `to` is added by the rule "Send the portal's value" adds by (first on
   * a Parent customer's own record or a member's, at the end of a family's), never a field over 100 characters.
   */
  | { op: "email"; role: "parent" | "family" | "member"; qboId: string; syncToken: string; from: string; to: string; orFrom?: string[]; checked?: true; guardianId?: string; add?: true };
/** A phone and a mailing address as a contact item carries them (RosterWrite `contact`): each part a field of the portal's form. */
export type ContactDetails = { phone?: string; address?: { line1: string; line2: string; city: string; region: string; postalCode: string; country: string } };
/**
 * A volunteer buy-out's write to QuickBooks (v1 spec §11.5, src/plugins/quickbooks/buyouts/writes.ts), kept in `write_queue.request`
 * beside the roster writes: the invoice made for one buy-out, and its void. Every id is a QuickBooks id of the company
 * the queue row names, from the roster cache when the guardian chose (what is sent); the family that chose it is the
 * row's `family_id`, the buy-out's own. A row written before migration 0034 also carries the family's customer as
 * `familyQboId`, which was never sent and which nothing reads. `buyoutId` is the portal's own `buyout.id`, which
 * the invoice carries in its private note so the portal can find it again. `billEmail` is the sign-in address of the
 * guardian who chose the buy-out, taken from their session when they chose (decided by the owner on 2026-11-17:
 * QuickBooks gives a Pay link only to an invoice that carries an email address). Every try sends that address, never
 * one looked up again. A create queued before then has none, and is sent without one, as it was then.
 */
export type BuyoutWrite =
  | { op: "invoice_create"; buyoutId: string; customerQboId: string; itemQboId: string; units: number; unitCents: number; billEmail?: string }
  | { op: "invoice_void"; buyoutId: string; invoiceQboId: string; customerQboId: string; why: "switched_back" | "student_moved" };
/**
 * A store order's invoice (the store spec, slice P3): one line per order line, each a QuickBooks product, how many, the
 * price of one in cents and the line's words (the item, the size, and for whom), and the ordering guardian's sign-in
 * address as the bill-to, kept with the queued create so every try sends the same one; and its void, after 7 days unpaid,
 * or at once when it can't stand (`why`, left out for an order not paid in time). `discount`: what the order's code took
 * off, in cents, with the code's word (issue #467), left out when it has none, as on every one queued before then. A
 * shipped order's (slice H4 of the shipping spec) has shipping as its last line, and `shipTo`: whether its address goes,
 * true or false, never the address, which is read from the order's own row as it is sent. An order to pick up has none.
 */
export type StoreInvoiceWrite =
  | { op: "store_invoice_create"; orderId: string; customerQboId: string; lines: { itemQboId: string; quantity: number; unitCents: number; description: string }[]; discount?: { cents: number; description: string }; shipTo?: boolean; billEmail: string }
  | { op: "store_invoice_void"; orderId: string; invoiceQboId: string; customerQboId: string; why?: "wrong_total" | "order_closed" };
/**
 * One family's or student's bill (docs/superpowers/specs/2026-12-21-bill-families-design.md, slice B2): one line of the
 * product at the amount staff confirmed, the day it is due, the club's day it was asked for (the invoice's own date), and
 * the bill-to address, all kept with the queued create so every try sends the same invoice. No address: none was on
 * file, and the invoice has no Pay link. `billId` is `qbo_bill.id`, which the invoice carries in its private note.
 * `onFamily`: a student ticked though the check showed staff an invoice on their family.
 */
export type BillWrite = { op: "bill_create"; billId: string; customerQboId: string; itemQboId: string; amountCents: number; dueOn: string; billedOn: string; onFamily?: true; billEmail?: string };
/**
 * Everything the write queue holds: the staff roster writes, the buy-out invoice writes and the store invoice writes, as
 * they are sent, in QuickBooks ids. Who an item is for in the app is `write_queue.family_id` and `student_id`, never read from here.
 */
/**
 * What staff add to a new store item beside its source's own fields: a held photo, by its id, and the sizes kept here,
 * each with its price in cents (null: it follows the source's) and its stock (null: not counted).
 */
export type StoreItemAdditions = { photo: string | null; sizes: { name: string; priceCents: number | null; stock: number | null }[] };
/**
 * A new QuickBooks item for the club's store (the store spec's section 9.4, slice Q1): what Create an item in QuickBooks
 * sends, every try the same. `fromItemId`: the portal's own item from before (9.5) that becomes it once it is made.
 * `additions` (issue #343): what the portal saves with it once it is made, never sent; left out when there is nothing,
 * as on every one queued before it was built. The photo is kept for it while it waits (`waitsWithCreate()`).
 */
export type StoreItemWrite = {
  op: "store_item_create"; name: string; type: "Service" | "NonInventory" | "Inventory"; priceCents: number; description: string;
  incomeAccountQboId: string; incomeAccountName: string; taxable: boolean;
  inventory: { qtyOnHand: number; startDate: string; assetAccountQboId: string; assetAccountName: string; expenseAccountQboId: string; expenseAccountName: string } | null;
  fromItemId: string | null;
  additions?: StoreItemAdditions;
};
/** The fields of a QuickBooks item that Change in QuickBooks may change: never its income account or its count. */
export type StoreItemFields = { name: string; priceCents: number | null; description: string; taxable: boolean | null };
/**
 * A change to a QuickBooks item the store sells (2026-12-22-quickbooks-item-changes-design.md, slice I1). `change` holds
 * only the fields staff changed; `was` is the whole item as last read (`qbo_item`), which QuickBooks must still agree
 * with, for those fields, before anything is sent. Each try reads the item's version; `sentVersion` is the one it was
 * last sent with, so a change that may have been made and was then undone there is told from one that never arrived.
 * `keptAt`, the database's clock: when the store last took the item's words from QuickBooks for this change, made or not.
 */
export type StoreItemChange = { op: "store_item_update"; itemQboId: string; was: StoreItemFields; change: Partial<StoreItemFields>; sentVersion?: string; keptAt?: string };
/**
 * A QuickBooks item the store sells made inactive there (retired), or active again (brought back): slice I2 of the same
 * spec. `active` is what is asked, `name` the item's as the press found it. `sentVersion` and `keptAt` are as a change's.
 */
export type StoreItemActive = { op: "store_item_active"; itemQboId: string; active: boolean; name: string; sentVersion?: string; keptAt?: string };
export type QueuedWrite = RosterWrite | BuyoutWrite | StoreInvoiceWrite | StoreItemWrite | StoreItemChange | StoreItemActive | BillWrite;

/**
 * Staff roster writes and buy-out invoice writes that QuickBooks didn't take at the time and may take later (v1 spec §4,
 * §8.4): it was busy, it throttled, or it couldn't be reached or didn't answer. `sent` says whether QuickBooks may have
 * acted on the last try: such an item is never simply sent again (src/plugins/quickbooks/writes/queue.ts looks in a fresh roster
 * first). What is sent, and the customer it changes (`target_qbo_id`, the key of "one change waiting on a record"),
 * stay QuickBooks'. Since stage 3 of the app-owned families spec (migrations 0034 and 0035) the item names the app's
 * own records it is filed under, each a `restrict` foreign key: `family_id`, the family it is under or about (a new
 * student's or parent's family, a changed student's or parent's, the family itself, a member's own in flat books, the
 * family a student moves from, the family that chose a buy-out), and `student_id`, the student a rename, move or
 * make-inactive is for. Each is null where there is no such record: a new family or member (made after QuickBooks
 * answers), a parent's own customer, an invoice's student. A done or given-up item is kept 30 days, and longer while something still decides by it (the daily
 * clean-up); when a different company is connected every item still to go (waiting, stuck or refused) is given up, with
 * one note, and one done or given up is kept as it was (stage 4's slice M7a).
 * `refused` (stage 3's slice 9e): a change the portal saved first (a rename of a linked family, member or student, or a
 * student's create filed under the student record; since slice 11b a parent's phone and mailing address too) that
 * QuickBooks refused, or the portal held back: the portal keeps its value, and the item
 * holds what was asked, as sent, and QuickBooks' short code, until staff send the portal's value again, give it up, or
 * a later change to the same record takes its place. It is never tried by the worker and blocks nothing; the clean-up
 * keeps it.
 */
export const writeQueue = pgTable("write_queue", {
  id: uuid("id").primaryKey().defaultRandom(),
  realmId: text("realm_id").notNull(),               // the company it is for: never sent to another
  request: jsonb("request").$type<QueuedWrite>().notNull(),
  // The key its Intuit `requestid` is made from with the request (src/plugins/quickbooks/connection/request-id.ts): kept
  // from before its first send, so a try of the same request sends the same ID, and a changed request a new one.
  requestKey: uuid("request_key").notNull().defaultRandom(),
  targetQboId: text("target_qbo_id"),                // the customer it changes; null for a create
  familyId: uuid("family_id").references(() => family.id, { onDelete: "restrict" }).$type<AppFamilyId>(),     // the family it is filed under
  studentId: uuid("student_id").references(() => student.id, { onDelete: "restrict" }).$type<AppStudentId>(), // the student it is for
  state: text("state", { enum: ["waiting", "stuck", "done", "given_up", "refused"] }).notNull().default("waiting"),
  sent: boolean("sent").notNull(),                    // QuickBooks may have acted on the last try
  tries: integer("tries").notNull().default(1),
  lastCode: text("last_code"),                        // the last short code, never QuickBooks' words
  lastIntuitTid: text("last_intuit_tid"),             // Intuit's reference (intuit_tid) for the last failed try, when it gave one
  lastTriedAt: timestamp("last_tried_at", { withTimezone: true }).notNull().defaultNow(),
  nextTryAt: timestamp("next_try_at", { withTimezone: true }),
  readWaitSeconds: integer("read_wait_seconds").notNull().default(0), // how long in all it waited past its due times for roster reads: never part of its age
  askedBy: uuid("asked_by"),                          // staff_user.id
  askedByLabel: text("asked_by_label"),
  resultQboId: text("result_qbo_id"),                 // the customer QuickBooks made or changed, once done
  note: text("note"),                                 // why staff gave up: staff only
  finishedAt: timestamp("finished_at", { withTimezone: true }),
  createdAt: created(),
  updatedAt: updated(),
}, (t) => [
  index("write_queue_state_ix").on(t.state, t.nextTryAt),
  index("write_queue_target_ix").on(t.targetQboId),
  index("write_queue_family_id_ix").on(t.familyId),
  index("write_queue_student_ix").on(t.studentId),
]);

/**
 * What one request of the check of the portal's own QuickBooks requests found (src/plugins/quickbooks/sandbox-check/), kept in
 * `qbo_check_run.results`: the expectation's key, its outcome, a short code, and what was learned as short codes, counts
 * and host names only. Never a customer's name, an amount, an address or any other QuickBooks text.
 */
export type CheckOutcome = "as_expected" | "not_as_expected" | "learned" | "not_run";
export type CheckLearned = Record<string, string | number | boolean | string[]>;
export type CheckResult = { key: string; outcome: CheckOutcome; code: string | null; learned: CheckLearned };

/**
 * One run of the check of the portal's QuickBooks requests (src/plugins/quickbooks/sandbox-check/): when, by whom, against
 * which company and environment, and what each request did. The writes run only against an Intuit sandbox company
 * (`writes`). `outcome` is null while it runs; a run found unfinished by a later one is `cut_off`; one asked to try the
 * writes that left any of them untried is `incomplete`, never `passed`. Kept: a few rows a
 * year, read by the check's page and the Health page.
 */
export const qboCheckRun = pgTable("qbo_check_run", {
  id: uuid("id").primaryKey().defaultRandom(),
  realmId: text("realm_id").notNull(),               // the company checked: its id, never its name
  environment: text("environment", { enum: ["sandbox", "production"] }).notNull(),
  writes: boolean("writes").notNull(),                // whether the writes were allowed to run (sandbox only)
  tag: text("tag").notNull(),                        // what the check's own records are named after: "2026-11-17 a1b2"
  startedBy: uuid("started_by"),                      // staff_user.id
  startedByLabel: text("started_by_label"),
  outcome: text("outcome", { enum: ["passed", "not_as_expected", "incomplete", "stopped", "cut_off"] }),
  stopCode: text("stop_code"),                        // why a run stopped early: a short code
  results: jsonb("results").$type<CheckResult[]>().notNull().default(sql`'[]'::jsonb`),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
}, (t) => [index("qbo_check_run_started_ix").on(t.startedAt)]);

/**
 * A record the check made in a sandbox company: the only records it ever writes to. Every write it sends names an id
 * listed here for its own run (or, to make it inactive, for an earlier run that was cut off). `closed_at` is set once
 * the customer is inactive or the invoice voided; a row left open is made inactive by the next run first. The ids
 * belong to the company in `realm_id`; a change of company deletes every row (clearRosterOfOtherCompanyLocked).
 * A row is written before its create is sent, with no `qbo_id`: a create whose answer was lost is then found again by
 * its name, which no other record can have (QuickBooks keeps names unique, and each run's names carry a random tag).
 */
export const qboCheckRecord = pgTable("qbo_check_record", {
  id: uuid("id").primaryKey().defaultRandom(),
  runId: uuid("run_id").notNull().references(() => qboCheckRun.id, { onDelete: "restrict" }),
  realmId: text("realm_id").notNull(),
  kind: text("kind", { enum: ["family", "student", "parent", "invoice"] }).notNull(),
  qboId: text("qbo_id"),                              // null until QuickBooks answers the create
  name: text("name").notNull(),                       // the check's own name for it; for an invoice, the marker in its private note
  closedAt: timestamp("closed_at", { withTimezone: true }),
  lastCode: text("last_code"),                        // the last short code when closing it failed
  createdAt: created(),
}, (t) => [
  uniqueIndex("qbo_check_record_uq").on(t.realmId, t.kind, t.qboId),
  index("qbo_check_record_run_ix").on(t.runId),
]);

/* ---- Seasons, steps and requirements (v1 spec §10). Calendar dates are `date` columns read as YYYY-MM-DD, in the club's own time zone. ---- */

export type RequirementKind = "form" | "payment" | "volunteer" | "checklist" | "question" | "return";
/** A question's setting (`requirement.question`): an optional line of help, and its choices in the order they are read. An answer names a choice by its id, so its words can be fixed without touching an answer. */
export type QuestionSetting = { help: string | null; choices: { id: string; label: string }[] };

/**
 * A form signed in the portal (docs/superpowers/specs/2026-12-21-signing-design.md, section 2), kept in
 * `requirement.form`: only that, and who must sign. Its words are the newest `form_version` of the requirement.
 */
export type PortalFormSetting = {
  signedIn: "portal";
  signers: "any" | "every";           // any one guardian, or every guardian with a sign-in
};
/**
 * A form signed in a signing service (v1 spec §9.1): the template staff attached, as it was when the portal read and
 * checked it, and who must sign. A template is known by its id and its last-changed time, which is what every service
 * gives. A setting saved before forms could be signed in the portal has no `signedIn`, and is Documenso's
 * (serviceOf(), src/lib/forms/how.ts).
 */
export type ServiceFormSetting = {
  signedIn?: string;                  // the signing plugin's key
  templateId: string;                 // the service's id of the template
  templateTitle: string;              // the service's name for it, shown to staff only
  templateUpdatedAt: string;          // the service's last-changed time when staff attached it (ISO)
  signerRoles: 1 | 2;                 // how many signer roles the template had then
  signers: "any" | "every";           // any one guardian, or every guardian with a sign-in (up to the template's roles)
  attachedAt: string;                 // when staff attached it (ISO)
};
/** What a form requirement points at, kept in `requirement.form`: how it is signed, and who must sign. */
export type FormSetting = PortalFormSetting | ServiceFormSetting;

/** A season, such as "Fall 2027". At most one is the current season, the one parents see (`season_current_uq`). */
export const season = pgTable("season", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  isCurrent: boolean("is_current").notNull().default(false),
  createdAt: created(),
  updatedAt: updated(),
}, (t) => [uniqueIndex("season_current_uq").on(t.isCurrent).where(sql`is_current`)]);

/** A season's steps, in the order of `position` (the sets of the season ruler). Both dates are optional. */
export const seasonStep = pgTable("season_step", {
  id: uuid("id").primaryKey().defaultRandom(),
  seasonId: uuid("season_id").notNull().references(() => season.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  position: integer("position").notNull(),
  startsOn: date("starts_on", { mode: "string" }),
  endsOn: date("ends_on", { mode: "string" }),
  createdAt: created(),
  updatedAt: updated(),
}, (t) => [index("season_step_season_ix").on(t.seasonId, t.position)]);

/**
 * Something a step asks of each family or each student (v1 spec §10.1). `kind` and `applies_to` are fixed once it is
 * made. `amount` and `amount_unit` are for the volunteer kind only. `covers` says whether it is asked of everyone, of
 * the families or students listed in `requirement_cover` (`chosen`), or of the students in the groups named in
 * `requirement_cover_group` (`groups`: src/lib/groups/rule.ts).
 */
export const requirement = pgTable("requirement", {
  id: uuid("id").primaryKey().defaultRandom(),
  stepId: uuid("step_id").notNull().references(() => seasonStep.id, { onDelete: "cascade" }),
  kind: text("kind", { enum: ["form", "payment", "volunteer", "checklist", "question", "return"] }).notNull(), // how each is met: src/lib/seasons/kinds.ts
  title: text("title").notNull(),                       // in the club's own words
  required: boolean("required").notNull().default(true), // an optional one shows progress and never holds a step open
  appliesTo: text("applies_to", { enum: ["family", "student"] }).notNull(),
  amount: integer("amount"),
  amountUnit: text("amount_unit", { enum: ["shifts", "hours"] }),
  dueOn: date("due_on", { mode: "string" }),
  covers: text("covers", { enum: ["everyone", "chosen", "groups"] }).notNull().default("everyone"),
  itemQboId: text("item_qbo_id"),                      // payment: the QuickBooks product or service it is met by (src/plugins/quickbooks/money/payment-rule.ts); volunteer: what a buy-out is billed with
  buyoutUnitCents: integer("buyout_unit_cents"),       // volunteer only: a buy-out's price per shift or hour still owed, in cents; null when no buy-out is offered (src/plugins/quickbooks/buyouts/)
  owedCents: integer("owed_cents"),                    // payment only, tracked by hand: what each family or student owes, in cents ("$150 owed"); null for no amount (src/lib/seasons/by-hand.ts)
  countInvoicesFrom: date("count_invoices_from", { mode: "string" }), // payment only, met by the books: an invoice dated before this day doesn't count toward it; null counts every invoice (src/plugins/quickbooks/money/payment-rule.ts)
  position: integer("position").notNull(),
  form: jsonb("form").$type<FormSetting>(),              // the form kind only: how it is signed and who must sign; null until staff write it or attach a template
  formReminders: jsonb("form_reminders").$type<FormReminders>(), // the form kind only: when reminders go (staff Forms page); null for none
  question: jsonb("question").$type<QuestionSetting>(), // a question, always: its line of help and its choices (src/lib/seasons/question.ts)
  returnOf: text("return_of", { enum: ["everything", "uniform", "instrument"] }), // bringing back lent items, always: which sort of item it asks for (src/lib/lent/return-rules.ts)
  lentLoanId: uuid("lent_loan_id").references(() => lentLoan.id, { onDelete: "restrict" }), // payment only: the loan of a lost piece its student's family is asked to pay for, asked once at most (src/lib/lent/lost.ts); null for every other
  createdAt: created(),
  updatedAt: updated(),
}, (t) => [
  index("requirement_step_ix").on(t.stepId, t.position),
  uniqueIndex("requirement_lent_loan_uq").on(t.lentLoanId),
  check("requirement_owed_cents", sql`${t.owedCents} is null or (${t.kind} = 'payment' and ${t.owedCents} > 0)`),
  check("requirement_count_invoices_from", sql`${t.countInvoicesFrom} is null or ${t.kind} = 'payment'`),
  check("requirement_question", sql`(${t.kind} = 'question') = (${t.question} is not null)`),
  check("requirement_return_of", sql`(${t.kind} = 'return') = (${t.returnOf} is not null)`),
  check("requirement_lent_loan", sql`${t.lentLoanId} is null or ${t.kind} = 'payment'`),
]);

/**
 * The families or students a requirement with `covers = 'chosen'` is asked of: the app's own records, a family for a
 * per-family requirement and a student for a per-student one (exactly one of `family_id` and `student_id`; which one
 * follows the requirement's `applies_to`, as src/lib/seasons/ writes them). A record is never deleted while anything
 * names it, so one that has left the roster stays listed and is simply not shown.
 */
export const requirementCover = pgTable("requirement_cover", {
  requirementId: uuid("requirement_id").notNull().references(() => requirement.id, { onDelete: "cascade" }),
  familyId: uuid("family_id").references(() => family.id, { onDelete: "restrict" }).$type<AppFamilyId>(),
  studentId: uuid("student_id").references(() => student.id, { onDelete: "restrict" }).$type<AppStudentId>(),
  createdAt: created(),
}, (t) => [
  uniqueIndex("requirement_cover_family_uq").on(t.requirementId, t.familyId),
  uniqueIndex("requirement_cover_student_uq").on(t.requirementId, t.studentId),
  index("requirement_cover_family_ix").on(t.familyId),
  index("requirement_cover_student_ix").on(t.studentId),
  check("requirement_cover_one_subject", sql`num_nonnulls(${t.familyId}, ${t.studentId}) = 1`),
]);

/**
 * The groups a requirement with `covers = 'groups'` is asked of (docs/superpowers/specs/2026-12-21-groups-everywhere-design.md).
 * Who that is is never stored: it is read from the groups as they are now, by src/lib/groups/rule.ts.
 */
export const requirementCoverGroup = pgTable("requirement_cover_group", {
  requirementId: uuid("requirement_id").notNull().references(() => requirement.id, { onDelete: "cascade" }),
  groupId: uuid("group_id").notNull().references(() => clubGroup.id, { onDelete: "restrict" }),
  createdAt: created(),
}, (t) => [uniqueIndex("requirement_cover_group_uq").on(t.requirementId, t.groupId), index("requirement_cover_group_group_ix").on(t.groupId)]);

/**
 * What is recorded for one family or one student against one requirement: that it is met, a waiver, or both. A row
 * exists only while it records something. It names the app's own family (`family_id`) for a per-family requirement
 * and the app's own student (`student_id`) for a per-student one, exactly one of the two. `met_at` is a checklist
 * item's tick, or a payment's mark by hand (stage 5's slice P5b: `paid_cents` received on the club's date `paid_on`,
 * with `paid_note`, a staff note a parent never reads); the other kinds are judged from their own records and leave it
 * null. A waiver always has a reason. The row keeps the requirement from being deleted.
 */
export const requirementProgress = pgTable("requirement_progress", {
  id: uuid("id").primaryKey().defaultRandom(),
  requirementId: uuid("requirement_id").notNull().references(() => requirement.id, { onDelete: "restrict" }),
  familyId: uuid("family_id").references(() => family.id, { onDelete: "restrict" }).$type<AppFamilyId>(),
  studentId: uuid("student_id").references(() => student.id, { onDelete: "restrict" }).$type<AppStudentId>(),
  metAt: timestamp("met_at", { withTimezone: true }),
  metBy: uuid("met_by"),                                 // staff_user.id
  waivedAt: timestamp("waived_at", { withTimezone: true }),
  waivedBy: uuid("waived_by"),                           // staff_user.id
  waivedReason: text("waived_reason"),
  paidCents: integer("paid_cents"),                      // a payment marked paid by hand: the amount received, in cents
  paidOn: date("paid_on", { mode: "string" }),           // and the club's date it was paid
  paidNote: text("paid_note"),                           // staff only: never on a parent's page (src/lib/seasons/by-hand.ts)
  createdAt: created(),
  updatedAt: updated(),
}, (t) => [
  uniqueIndex("requirement_progress_family_uq").on(t.requirementId, t.familyId),
  uniqueIndex("requirement_progress_student_uq").on(t.requirementId, t.studentId),
  index("requirement_progress_family_ix").on(t.familyId),
  index("requirement_progress_student_ix").on(t.studentId),
  check("requirement_progress_one_subject", sql`num_nonnulls(${t.familyId}, ${t.studentId}) = 1`),
  check("requirement_progress_records_something", sql`${t.metAt} is not null or ${t.waivedAt} is not null`),
  check("requirement_progress_waiver_reason", sql`(${t.waivedAt} is null) = (${t.waivedReason} is null)`),
  check("requirement_progress_paid", sql`(${t.paidOn} is null) = (${t.paidCents} is null) and (${t.paidOn} is null or ${t.metAt} is not null) and (${t.paidCents} is null or ${t.paidCents} >= 0) and (${t.paidNote} is null or ${t.paidOn} is not null)`),
]);

/**
 * What a family answered to a question (a requirement of kind `question`): one row for each question and family, or
 * student for a per-student one (exactly one of the two), naming the choice by its id in `requirement.question`, never
 * its words. `answered_by_parent` or `answered_by_staff` is who chose it last, exactly one: a parent reads "You chose"
 * or "The club chose". The row keeps the question from being deleted. A student's answer goes with the student.
 */
export const requirementAnswer = pgTable("requirement_answer", {
  id: uuid("id").primaryKey().defaultRandom(),
  requirementId: uuid("requirement_id").notNull().references(() => requirement.id, { onDelete: "restrict" }),
  familyId: uuid("family_id").references(() => family.id, { onDelete: "restrict" }).$type<AppFamilyId>(),
  studentId: uuid("student_id").references(() => student.id, { onDelete: "restrict" }).$type<AppStudentId>(),
  choiceId: uuid("choice_id").notNull(),                 // one of requirement.question's choices, held by the writes (a choice someone picked can't be removed)
  answeredByParent: uuid("answered_by_parent").references(() => parent.id, { onDelete: "restrict" }),
  answeredByStaff: uuid("answered_by_staff").references(() => staffUser.id, { onDelete: "restrict" }),
  createdAt: created(),
  updatedAt: updated(),
}, (t) => [
  uniqueIndex("requirement_answer_family_uq").on(t.requirementId, t.familyId),
  uniqueIndex("requirement_answer_student_uq").on(t.requirementId, t.studentId),
  index("requirement_answer_family_ix").on(t.familyId),
  index("requirement_answer_student_ix").on(t.studentId),
  check("requirement_answer_one_subject", sql`num_nonnulls(${t.familyId}, ${t.studentId}) = 1`),
  check("requirement_answer_one_answerer", sql`num_nonnulls(${t.answeredByParent}, ${t.answeredByStaff}) = 1`),
]);

/**
 * One payment of a family's dues, made on a payment service's own page (docs/superpowers/specs/2026-12-21-online-dues-payment-design.md,
 * section 4; docs/agents/dues.md): what it was for is its lines (dues_payment_line). `family_id` is the session's, never
 * a value from a page. `plugin` is the service it was started on, `provider_ref` that service's own id for it once its page
 * is made, and `pay_url` the page (an open payment's way back to it). `total_cents`, what the parent was shown, is
 * the dues and the online fee (0 for none). Its state moves only forward: open, clearing (a bank payment on its way), then paid or closed
 * unpaid; a paid one may become refunded. `taken_cents` and `refunded_cents` are what the service said it took and gave
 * back when it was last read, never worked out here: an open one with `taken_cents` arrived short, and is never paid.
 * `settled_at` and `settled_by` say who last settled what needed a person on it, and when (src/lib/dues/settle.ts). Kept (KEPT_TABLES); no QuickBooks id is in it.
 */
export const duesPayment = pgTable("dues_payment", {
  id: uuid("id").primaryKey().defaultRandom(),
  familyId: uuid("family_id").notNull().references(() => family.id, { onDelete: "restrict" }).$type<AppFamilyId>(),
  startedBy: uuid("started_by").notNull().references(() => parent.id, { onDelete: "restrict" }),
  duesCents: integer("dues_cents").notNull(),
  feeCents: integer("fee_cents").notNull().default(0),
  totalCents: integer("total_cents").notNull(),
  plugin: text("plugin").notNull(),
  providerRef: text("provider_ref"),
  payUrl: text("pay_url"),
  state: text("state", { enum: DUES_PAYMENT_STATES }).notNull().default("open"),
  takenCents: integer("taken_cents"),
  refundedCents: integer("refunded_cents").notNull().default(0),
  paidAt: timestamp("paid_at", { withTimezone: true }),
  closedAt: timestamp("closed_at", { withTimezone: true }),
  settledAt: timestamp("settled_at", { withTimezone: true }),
  settledBy: uuid("settled_by").references(() => staffUser.id, { onDelete: "restrict" }),
  createdAt: created(),
  updatedAt: updated(),
}, (t) => [
  uniqueIndex("dues_payment_provider_ref_uq").on(t.plugin, t.providerRef).where(sql`provider_ref is not null`),
  index("dues_payment_family_ix").on(t.familyId, t.createdAt),
  index("dues_payment_state_ix").on(t.state, t.createdAt),
  check("dues_payment_state", sql`${t.state} in ('open', 'clearing', 'paid', 'refunded', 'closed')`),
  check("dues_payment_total", sql`${t.duesCents} > 0 and ${t.feeCents} >= 0 and ${t.totalCents} = ${t.duesCents} + ${t.feeCents}`),
  check("dues_payment_taken", sql`${t.refundedCents} >= 0 and (${t.takenCents} is null or ${t.takenCents} >= 0)`),
  check("dues_payment_paid_at", sql`(${t.paidAt} is not null) = (${t.state} in ('paid', 'refunded'))`),
  check("dues_payment_closed_at", sql`(${t.closedAt} is not null) = (${t.state} in ('refunded', 'closed'))`),
  check("dues_payment_settled_together", sql`(${t.settledAt} is null) = (${t.settledBy} is null)`),
]);

/**
 * One line of a dues payment: a payment requirement, for the family or one student (exactly one of the two), with its
 * title and the student's first name as they were, the cents paid on it and the cents given back. `underway` is true
 * while its payment is open or clearing: one such line at most for each requirement and family or student, so two
 * guardians pressing at once make one payment. A line counts toward its requirement once its payment is paid
 * (src/lib/dues/standings.ts), and keeps the requirement from being deleted.
 */
export const duesPaymentLine = pgTable("dues_payment_line", {
  id: uuid("id").primaryKey().defaultRandom(),
  paymentId: uuid("payment_id").notNull().references(() => duesPayment.id, { onDelete: "restrict" }),
  requirementId: uuid("requirement_id").notNull().references(() => requirement.id, { onDelete: "restrict" }),
  familyId: uuid("family_id").references(() => family.id, { onDelete: "restrict" }).$type<AppFamilyId>(),
  studentId: uuid("student_id").references(() => student.id, { onDelete: "restrict" }).$type<AppStudentId>(),
  title: text("title").notNull(),
  forName: text("for_name"),
  cents: integer("cents").notNull(),
  refundedCents: integer("refunded_cents").notNull().default(0),
  keptCents: integer("kept_cents").notNull().default(0), // paid over what is owed, and staff kept it (docs/agents/dues.md, "Needs a look")
  underway: boolean("underway").notNull(),
  position: integer("position").notNull(),
  createdAt: created(),
}, (t) => [
  uniqueIndex("dues_payment_line_family_underway_uq").on(t.requirementId, t.familyId).where(sql`underway`),
  uniqueIndex("dues_payment_line_student_underway_uq").on(t.requirementId, t.studentId).where(sql`underway`),
  index("dues_payment_line_payment_ix").on(t.paymentId),
  index("dues_payment_line_requirement_ix").on(t.requirementId),
  index("dues_payment_line_family_ix").on(t.familyId),
  index("dues_payment_line_student_ix").on(t.studentId),
  check("dues_payment_line_one_subject", sql`num_nonnulls(${t.familyId}, ${t.studentId}) = 1`),
  check("dues_payment_line_cents", sql`${t.cents} > 0 and ${t.refundedCents} >= 0 and ${t.refundedCents} <= ${t.cents}`),
  check("dues_payment_line_kept", sql`${t.keptCents} >= 0 and ${t.keptCents} <= ${t.cents}`),
]);

/**
 * The email that a dues payment is in (docs/agents/dues.md, "The email"): one row for each payment that was ever paid,
 * written in the transaction that made it paid, to the guardian who started it. The worker sends it and reads the
 * payment, what is still left and who may still be told right before (src/lib/dues/paid-mail.ts), so a row holds no
 * address and no amount. `reason` is why the last try failed, a short sentence. Kept with the payment (KEPT_TABLES).
 */
export const duesPaymentMail = pgTable("dues_payment_mail", {
  id: uuid("id").primaryKey().defaultRandom(),
  paymentId: uuid("payment_id").notNull().references(() => duesPayment.id, { onDelete: "restrict" }),
  toParentId: uuid("to_parent_id").notNull().references(() => parent.id, { onDelete: "restrict" }),
  status: text("status", { enum: ["queued", "sent", "failed"] }).notNull().default("queued"),
  tries: integer("tries").notNull().default(0),
  reason: text("reason"),
  sentAt: timestamp("sent_at", { withTimezone: true }),
  nextTryAt: timestamp("next_try_at", { withTimezone: true }),
  /** When a send last failed for a reason that wasn't its address (src/lib/mail/queue.ts): it goes behind the others. */
  lastTriedAt: timestamp("last_tried_at", { withTimezone: true }),
  /** That failure hasn't counted a try: it does once an email of any queue goes after it. */
  tryUncounted: boolean("try_uncounted").notNull().default(false),
  createdAt: created(),
}, (t) => [
  uniqueIndex("dues_payment_mail_payment_uq").on(t.paymentId),
  index("dues_payment_mail_queued_ix").on(t.createdAt).where(sql`status = 'queued'`),
  check("dues_payment_mail_status", sql`${t.status} in ('queued', 'sent', 'failed') and (${t.sentAt} is not null) = (${t.status} = 'sent')`),
  check("dues_payment_mail_reason_length", sql`${t.reason} is null or char_length(${t.reason}) <= 200`),
]);

/**
 * The reminders before a required payment's, checklist item's or question's due date, or a lent piece's back-by date
 * (src/lib/seasons/due-reminders.ts), one row per email: to one guardian of one family, about what is due on `due_on`, sent 14 or 3 days before
 * it (`kind`). Claimed before it is sent, so two wakes never send it twice; `outcome` is null while the send is under
 * way, and a failed one may be claimed again after a while. The family is the app's own record. Deleted after a year by
 * the daily clean-up.
 */
export const requirementReminder = pgTable("requirement_reminder", {
  id: uuid("id").primaryKey().defaultRandom(),
  kind: text("kind", { enum: ["due_14", "due_3"] }).notNull(),
  familyId: uuid("family_id").notNull().references(() => family.id, { onDelete: "restrict" }).$type<AppFamilyId>(),
  parentId: uuid("parent_id").notNull(),
  dueOn: date("due_on", { mode: "string" }).notNull(),     // the club's date
  triedAt: timestamp("tried_at", { withTimezone: true }).notNull(),
  outcome: text("outcome", { enum: ["sent", "failed"] }),
  createdAt: created(),
}, (t) => [
  uniqueIndex("requirement_reminder_family_uq").on(t.kind, t.familyId, t.dueOn, t.parentId),
  index("requirement_reminder_family_ix").on(t.familyId),
  index("requirement_reminder_created_ix").on(t.createdAt),
]);

/* ---- Volunteering (v1 spec §11). An event's date and a shift's times are the club's own wall-clock time, read in the club's time zone (src/lib/volunteer/clock.ts). ---- */

/**
 * A volunteer event (v1 spec §11.1): a name, the day, where, what it is, and who to contact. A cancelled event stays,
 * with its shifts and sign-ups, so what happened can still be read; parents no longer see it. `copied_from` names the
 * event it was copied from ("every home game").
 */
export const volunteerEvent = pgTable("volunteer_event", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  onDate: date("on_date", { mode: "string" }).notNull(),
  location: text("location").notNull(),
  description: text("description").notNull().default(""),
  contactName: text("contact_name").notNull(),
  contactEmail: text("contact_email"),                 // stored trimmed + lower-cased
  copiedFrom: uuid("copied_from"),
  cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
  cancelledBy: uuid("cancelled_by"),                   // staff_user.id
  createdAt: created(),
  updatedAt: updated(),
}, (t) => [index("volunteer_event_date_ix").on(t.onDate)]);

/**
 * One shift of an event: its start and end on the event's day (an end at or before the start is the next morning), the
 * number of places, and an optional role ("concessions"). `revision` goes up whenever its time or place changes, so a
 * calendar that holds the shift takes the newer copy. A cancelled shift stays, with its sign-ups.
 */
export const volunteerShift = pgTable("volunteer_shift", {
  id: uuid("id").primaryKey().defaultRandom(),
  eventId: uuid("event_id").notNull().references(() => volunteerEvent.id, { onDelete: "restrict" }),
  startsAt: time("starts_at").notNull(),
  endsAt: time("ends_at").notNull(),
  places: integer("places").notNull(),
  role: text("role"),
  revision: integer("revision").notNull().default(0),
  // The shift's check-in code (v1 spec §11.4): random, never the shift's id, which parents see in addresses. Staff can
  // make a new one (src/lib/volunteer/check-in-codes.ts); the old one then opens nothing.
  checkinCode: text("checkin_code").notNull().default(sql`replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '')`),
  cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
  cancelledBy: uuid("cancelled_by"),                   // staff_user.id
  createdAt: created(),
  updatedAt: updated(),
}, (t) => [index("volunteer_shift_event_ix").on(t.eventId), uniqueIndex("volunteer_shift_checkin_code_uq").on(t.checkinCode), check("volunteer_shift_places", sql`${t.places} >= 1`)]);

/** The volunteer requirements a shift can count toward (v1 spec §11.1). The portal's own ids on both sides. */
export const volunteerShiftRequirement = pgTable("volunteer_shift_requirement", {
  shiftId: uuid("shift_id").notNull().references(() => volunteerShift.id, { onDelete: "cascade" }),
  requirementId: uuid("requirement_id").notNull().references(() => requirement.id, { onDelete: "cascade" }),
  createdAt: created(),
}, (t) => [uniqueIndex("volunteer_shift_requirement_uq").on(t.shiftId, t.requirementId), index("volunteer_shift_requirement_requirement_ix").on(t.requirementId)]);

/**
 * One place on a shift, taken by a guardian for themselves or for one of their students (v1 spec §11.2). `family_id`
 * is the app's own family it was taken from, and `student_id` the app's own student who fills it (stage 2 of the
 * app-owned families spec; migrations 0026 and 0027): a place belongs to that family only while its student is still
 * active and in it (src/lib/volunteer/my-volunteer.ts), so one whose student moved is nobody's. `signed_up_by` is the
 * guardian who took it (parent.id), and `filler_name` the name of whoever fills it, as it was then. A cancelled
 * sign-up keeps its row and frees its place. One person holds one place on a shift at most.
 */
export const volunteerSignup = pgTable("volunteer_signup", {
  id: uuid("id").primaryKey().defaultRandom(),
  shiftId: uuid("shift_id").notNull().references(() => volunteerShift.id, { onDelete: "restrict" }),
  familyId: uuid("family_id").notNull().references(() => family.id, { onDelete: "restrict" }).$type<AppFamilyId>(),
  signedUpBy: uuid("signed_up_by").notNull(),          // parent.id
  fillerKind: text("filler_kind", { enum: ["guardian", "student"] }).notNull(),
  fillerParentId: uuid("filler_parent_id"),            // parent.id, when a guardian fills it
  studentId: uuid("student_id").references(() => student.id, { onDelete: "restrict" }).$type<AppStudentId>(), // when a student fills it
  fillerName: text("filler_name").notNull(),
  cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
  cancelledByDoor: text("cancelled_by_door", { enum: ["parent", "staff"] }),
  cancelledBy: uuid("cancelled_by"),                   // parent.id or staff_user.id
  createdAt: created(),
}, (t) => [
  index("volunteer_signup_shift_ix").on(t.shiftId),
  index("volunteer_signup_family_id_ix").on(t.familyId),
  index("volunteer_signup_student_id_ix").on(t.studentId),
  uniqueIndex("volunteer_signup_guardian_uq").on(t.shiftId, t.fillerParentId).where(sql`cancelled_at is null and filler_kind = 'guardian'`),
  uniqueIndex("volunteer_signup_student_id_uq").on(t.shiftId, t.studentId).where(sql`cancelled_at is null and filler_kind = 'student'`),
  check("volunteer_signup_filler_record", sql`(${t.fillerKind} = 'guardian' and ${t.fillerParentId} is not null and ${t.studentId} is null) or (${t.fillerKind} = 'student' and ${t.studentId} is not null and ${t.fillerParentId} is null)`),
]);

/**
 * One person's place in line for one shift that is full (the waitlist spec, 2026-12-21, section 7): a guardian, or one
 * of the family's students, with sign-up's own columns and check for who it is for. `asked_by` is the guardian who put
 * them there and the only one told about it. The line is in the order of `created_at`, then the id. A wait that ended
 * keeps its row: when, why, and the sign-up it became when the worker gave it a place. `tell` is the email owed about
 * it, written in the change's own transaction: the place given, a place that opened after the turnover, or a shift
 * the club changed or cancelled. `tried_at` with no `outcome` is a send under way; once `sent`, `tell` stays, saying
 * what the asker was last told (so a place that opened is told once until the shift fills again). One person has one
 * live wait on a shift at most.
 */
export const volunteerWaitlist = pgTable("volunteer_waitlist", {
  id: uuid("id").primaryKey().defaultRandom(),
  shiftId: uuid("shift_id").notNull().references(() => volunteerShift.id, { onDelete: "restrict" }),
  familyId: uuid("family_id").notNull().references(() => family.id, { onDelete: "restrict" }).$type<AppFamilyId>(),
  askedBy: uuid("asked_by").notNull(),                 // parent.id
  fillerKind: text("filler_kind", { enum: ["guardian", "student"] }).notNull(),
  fillerParentId: uuid("filler_parent_id"),            // parent.id, when a guardian waits
  studentId: uuid("student_id").references(() => student.id, { onDelete: "restrict" }).$type<AppStudentId>(), // when a student waits
  fillerName: text("filler_name").notNull(),
  createdAt: created(),
  endedAt: timestamp("ended_at", { withTimezone: true }),
  endedWhy: text("ended_why", { enum: ["left", "given", "signed_up", "shift_changed", "cancelled", "moved", "started"] }),
  signupId: uuid("signup_id").references(() => volunteerSignup.id, { onDelete: "restrict" }), // the place it was given
  tell: text("tell", { enum: ["place", "opened", "changed", "cancelled"] }),
  triedAt: timestamp("tried_at", { withTimezone: true }),
  outcome: text("outcome", { enum: ["sent", "failed"] }),
}, (t) => [
  index("volunteer_waitlist_shift_ix").on(t.shiftId, t.createdAt, t.id),
  index("volunteer_waitlist_family_id_ix").on(t.familyId),
  index("volunteer_waitlist_student_id_ix").on(t.studentId),
  index("volunteer_waitlist_tell_ix").on(t.tell).where(sql`tell is not null and outcome is distinct from 'sent'`),
  uniqueIndex("volunteer_waitlist_guardian_uq").on(t.shiftId, t.fillerParentId).where(sql`ended_at is null and filler_kind = 'guardian'`),
  uniqueIndex("volunteer_waitlist_student_id_uq").on(t.shiftId, t.studentId).where(sql`ended_at is null and filler_kind = 'student'`),
  check("volunteer_waitlist_filler_record", sql`(${t.fillerKind} = 'guardian' and ${t.fillerParentId} is not null and ${t.studentId} is null) or (${t.fillerKind} = 'student' and ${t.studentId} is not null and ${t.fillerParentId} is null)`),
  check("volunteer_waitlist_ended", sql`(${t.endedAt} is null) = (${t.endedWhy} is null)`),
  check("volunteer_waitlist_given", sql`(${t.signupId} is not null) = (${t.endedWhy} is not distinct from 'given')`),
]);

/**
 * Confirmed volunteer credit (v1 spec §11.4), one row per credit. A check-in (`checkin`, by the guardian with the
 * shift's code, or `staff_checkin`, added by staff for one that was missed) names the sign-up it came from, and so its
 * shift, family and filler; it credits the shift's length in minutes as it was then, and one shift. Volunteering done
 * outside the portal (`outside`) names the family, the student when it is one student's, the one requirement it counts
 * toward, and the amount in that requirement's unit (`minutes` for hours, `shifts` for shifts); its `note` is for staff
 * only. How credit fills requirements is src/lib/volunteer/allocation.ts. A removed credit keeps its row, with who and
 * why (the reason is for staff only), and counts for nothing. A sign-up holds one live credit at most. The family and
 * the student are the app's own records (migrations 0026 and 0027): credit stays with the family it was earned for.
 */
export const volunteerCredit = pgTable("volunteer_credit", {
  id: uuid("id").primaryKey().defaultRandom(),
  kind: text("kind", { enum: ["checkin", "staff_checkin", "outside"] }).notNull(),
  signupId: uuid("signup_id").references(() => volunteerSignup.id, { onDelete: "restrict" }),
  familyId: uuid("family_id").notNull().references(() => family.id, { onDelete: "restrict" }).$type<AppFamilyId>(),
  // Outside credit for one student; a check-in's filler is its sign-up's.
  studentId: uuid("student_id").references(() => student.id, { onDelete: "restrict" }).$type<AppStudentId>(),
  requirementId: uuid("requirement_id").references(() => requirement.id, { onDelete: "cascade" }),
  minutes: integer("minutes").notNull(),
  shifts: integer("shifts").notNull(),
  note: text("note"),                                  // staff only
  createdByDoor: text("created_by_door", { enum: ["parent", "staff"] }).notNull(),
  createdBy: uuid("created_by").notNull(),             // parent.id or staff_user.id
  removedAt: timestamp("removed_at", { withTimezone: true }),
  removedBy: uuid("removed_by"),                       // staff_user.id
  removedReason: text("removed_reason"),               // staff only
  createdAt: created(),
}, (t) => [
  index("volunteer_credit_family_id_ix").on(t.familyId),
  index("volunteer_credit_student_id_ix").on(t.studentId),
  uniqueIndex("volunteer_credit_signup_uq").on(t.signupId).where(sql`removed_at is null`),
  check("volunteer_credit_source_record", sql`(${t.kind} in ('checkin', 'staff_checkin') and ${t.signupId} is not null and ${t.requirementId} is null and ${t.studentId} is null) or (${t.kind} = 'outside' and ${t.signupId} is null and ${t.requirementId} is not null)`),
  check("volunteer_credit_amount", sql`${t.minutes} >= 0 and ${t.shifts} >= 0 and ${t.minutes} + ${t.shifts} > 0`),
]);

/**
 * The volunteer reminders the worker sends (v1 spec §11.3), one row per email, claimed before it is sent so two
 * wakes never send it twice: the day-before reminder of one sign-up (`key` is the sign-up and the shift's date), and a
 * due-date nudge to one guardian of one family (`key` is the app's family, the due date and the guardian; `kind` says
 * which nudge). `outcome` is null while the send is under way; a failed one may be claimed again after a while. The
 * family is the app's own record (migrations 0026 and 0027, which carried every claim over with its key rewritten).
 */
export const volunteerReminder = pgTable("volunteer_reminder", {
  id: uuid("id").primaryKey().defaultRandom(),
  kind: text("kind", { enum: ["day_before", "due_14", "due_3"] }).notNull(),
  key: text("key").notNull(),
  familyId: uuid("family_id").notNull().references(() => family.id, { onDelete: "restrict" }).$type<AppFamilyId>(),
  triedAt: timestamp("tried_at", { withTimezone: true }).notNull(),
  outcome: text("outcome", { enum: ["sent", "failed"] }),
  createdAt: created(),
}, (t) => [uniqueIndex("volunteer_reminder_kind_key_uq").on(t.kind, t.key), index("volunteer_reminder_family_id_ix").on(t.familyId)]);

/**
 * A family's or one student's choice to pay instead of volunteering (v1 spec §11.5), and its QuickBooks invoice: the
 * only invoice the portal ever creates. `family_id` is the app's own family that chose it; a per-student requirement's
 * names the app's own student it is for (`student_id`), and a per-family one's none, its subject being the family
 * (stage 2 of the app-owned families spec; migrations 0030 and 0031). What it bills stays QuickBooks': `customer_qbo_id`
 * is who the invoice is billed to (the family customer, or the student's own), read from the roster cache for the
 * session's family, with the item, the invoice and the company it is in. The price is fixed when the guardian confirms:
 * credit earned later does not lower it. One live buy-out at most per requirement and family where it is the family's
 * (`buyout_family_live_uq`), and per requirement and student whichever family chose it (`buyout_student_live_uq`), so a
 * guardian can never make two invoices for one requirement. `flag` is set for the treasurer (the daily check, a move, a
 * paid invoice the portal would not void) and shown on the Reconciliation page. Never expires; a company change ends
 * every unpaid live one (`earlier_company`, below), marks paid first an invoiced one its family's stored figures show paid (slice M7b2), and keeps every other as it is (stage 4's slice M7a). The row keeps the requirement, the family and the student from being deleted.
 */
export const buyout = pgTable("buyout", {
  id: uuid("id").primaryKey().defaultRandom(),
  requirementId: uuid("requirement_id").notNull().references(() => requirement.id, { onDelete: "restrict" }),
  familyId: uuid("family_id").notNull().references(() => family.id, { onDelete: "restrict" }).$type<AppFamilyId>(),
  studentId: uuid("student_id").references(() => student.id, { onDelete: "restrict" }).$type<AppStudentId>(), // a per-student requirement's student; null for a per-family one
  customerQboId: text("customer_qbo_id").notNull(),
  itemQboId: text("item_qbo_id").notNull(),
  unitCents: integer("unit_cents").notNull(),
  units: integer("units").notNull(),
  amountCents: integer("amount_cents").notNull(),
  // Where it stands (src/plugins/quickbooks/buyouts/rules.ts). All but voided and refused are live: one at most per requirement and subject.
  state: text("state", { enum: ["being_invoiced", "invoiced", "paid", "being_voided", "voided", "refused", "stuck"] }).notNull(),
  // Why a voided one ended: its invoice voided (switched back, student moved, or in QuickBooks), or closed by staff from
  // Reconciliation once no unpaid invoice of it stood, with nothing sent to QuickBooks (src/plugins/quickbooks/buyouts/close.ts), or
  // ended by a change of company while unpaid, with nothing sent either, its invoice left in the old company's books
  // (`earlier_company`: src/plugins/quickbooks/buyouts/company-change.ts). No CHECK (migration 0020): a value is added here alone.
  endReason: text("end_reason", { enum: ["switched_back", "student_moved", "voided_in_quickbooks", "closed_by_staff", "earlier_company"] }),
  invoiceQboId: text("invoice_qbo_id"),
  invoiceSyncToken: text("invoice_sync_token"),
  realmId: text("realm_id").notNull(),                 // the QuickBooks company the invoice is in
  chosenBy: uuid("chosen_by").notNull(),               // parent.id
  chosenByLabel: text("chosen_by_label"),
  lastCode: text("last_code"),                         // the last short code from QuickBooks, never its words
  flag: text("flag", { enum: ["missing", "other_customer", "student_moved", "paid_before_void", "void_refused", "given_up"] }), // for staff, on Reconciliation (src/plugins/quickbooks/buyouts/staff.ts)
  flaggedAt: timestamp("flagged_at", { withTimezone: true }),
  createdAt: created(),
  updatedAt: updated(),
}, (t) => [
  // One live buy-out per requirement and subject: a per-family one's by its family, a per-student one's by its student
  // across every family (a student another family's live buy-out still holds is offered no choice).
  uniqueIndex("buyout_family_live_uq").on(t.requirementId, t.familyId).where(sql`state not in ('voided', 'refused') and student_id is null`),
  uniqueIndex("buyout_student_live_uq").on(t.requirementId, t.studentId).where(sql`state not in ('voided', 'refused') and student_id is not null`),
  index("buyout_family_id_ix").on(t.familyId),
  index("buyout_student_id_ix").on(t.studentId),
  index("buyout_state_ix").on(t.state),
  check("buyout_amount", sql`${t.unitCents} > 0 and ${t.units} > 0 and ${t.amountCents} = ${t.unitCents} * ${t.units}`),
]);
export type BuyoutState = (typeof buyout.$inferSelect)["state"];

/**
 * An invoice the portal makes for a payment, staff having confirmed its amount (docs/superpowers/specs/2026-12-21-bill-families-design.md,
 * section 5; slice B2): one row a family, or a student for a payment asked of each student. The customer, the product,
 * the invoice and the company are QuickBooks'; who it is for is the app's own. Whether it is paid isn't kept here: the
 * invoice says so. At most one live bill a payment and family (`qbo_bill_family_live_uq`) or student
 * (`qbo_bill_student_live_uq`), so two presses at once make one invoice. A bill ends `refused` (QuickBooks said no, it no
 * longer fitted when its turn came, or staff gave it up: `last_code`), or `voided` (its invoice was voided in
 * QuickBooks, or a change of company ended it, its invoice left in the old company's books). A row names its family and
 * student and is never deleted; it keeps its payment from being removed.
 */
export const qboBill = pgTable("qbo_bill", {
  id: uuid("id").primaryKey().defaultRandom(),
  requirementId: uuid("requirement_id").references(() => requirement.id, { onDelete: "restrict" }), // the payment; null for a bill to one family (slice B4)
  familyId: uuid("family_id").notNull().references(() => family.id, { onDelete: "restrict" }).$type<AppFamilyId>(),
  studentId: uuid("student_id").references(() => student.id, { onDelete: "restrict" }).$type<AppStudentId>(), // null for the family's own
  customerQboId: text("customer_qbo_id").notNull(),
  itemQboId: text("item_qbo_id").notNull(),
  realmId: text("realm_id").notNull(),                 // the QuickBooks company the invoice is in
  amountCents: integer("amount_cents").notNull(),
  dueOn: date("due_on", { mode: "string" }).notNull(),
  words: text("words"),                                // what it is for, in staff's words (slice B4); null for a payment's, whose title says so
  state: text("state", { enum: ["being_made", "made", "being_voided", "voided", "refused", "stuck"] }).notNull(),
  invoiceQboId: text("invoice_qbo_id"),
  invoiceNumber: text("invoice_number"),               // QuickBooks' DocNumber, as it answered: shown as text only; null when it gave none
  invoiceSyncToken: text("invoice_sync_token"),
  askedBy: uuid("asked_by").notNull(),                 // staff_user.id
  lastCode: text("last_code"),                         // the last short code from QuickBooks or the portal, never QuickBooks' words
  createdAt: created(),
  updatedAt: updated(),
}, (t) => [
  uniqueIndex("qbo_bill_family_live_uq").on(t.requirementId, t.familyId).where(sql`state not in ('voided', 'refused') and student_id is null`),
  uniqueIndex("qbo_bill_student_live_uq").on(t.requirementId, t.studentId).where(sql`state not in ('voided', 'refused') and student_id is not null`),
  index("qbo_bill_requirement_ix").on(t.requirementId),
  index("qbo_bill_family_id_ix").on(t.familyId),
  index("qbo_bill_student_id_ix").on(t.studentId),
  index("qbo_bill_state_ix").on(t.state),
  check("qbo_bill_amount", sql`${t.amountCents} > 0 and ${t.amountCents} <= 1000000`),
  check("qbo_bill_made", sql`${t.state} not in ('made', 'being_voided') or ${t.invoiceQboId} is not null`),
]);
export type BillState = (typeof qboBill.$inferSelect)["state"];

/**
 * What QuickBooks held for one family or student when staff last checked who to bill: nothing for this payment, an
 * invoice that counts (its number, what is left on it, and how many there are), or, for a student, one raised on the
 * family's own customer instead, which staff look at themselves.
 */
export type BillFound = { as: "none" } | { as: "invoiced" | "on_family"; invoices: number; number: string | null; balanceCents: number };
/**
 * The last Check who to bill of one staff member for one payment (the billing spec, section 2): what they typed, and what
 * QuickBooks held for everyone asked then. Kept here, never taken from the browser: Bill names it by its id, new at every
 * check, and is refused once what it was made from has changed. Replaced by the next check; the daily clean-up deletes it.
 */
export const qboBillCheck = pgTable("qbo_bill_check", {
  id: uuid("id").primaryKey().defaultRandom(),
  staffUserId: uuid("staff_user_id").notNull().references(() => staffUser.id, { onDelete: "cascade" }),
  requirementId: uuid("requirement_id").notNull().references(() => requirement.id, { onDelete: "cascade" }),
  realmId: text("realm_id").notNull(),
  itemQboId: text("item_qbo_id").notNull(),
  amountCents: integer("amount_cents").notNull(),
  dueOn: date("due_on", { mode: "string" }).notNull(),
  countFrom: date("count_from", { mode: "string" }).notNull(),
  paymentDueOn: date("payment_due_on", { mode: "string" }), // the payment's own due date then, which a change of refuses Bill
  readAt: timestamp("read_at", { withTimezone: true }).notNull(), // when the read of QuickBooks began
  found: jsonb("found").$type<Record<string, BillFound & { read: string[] }>>().notNull(), // by the app's own family or student id; `read`: the customers whose invoices were read for them
  createdAt: created(),
}, (t) => [uniqueIndex("qbo_bill_check_uq").on(t.staffUserId, t.requirementId), index("qbo_bill_check_requirement_ix").on(t.requirementId)]);

/* ---- Forms: signed in the portal (docs/superpowers/specs/2026-12-21-signing-design.md) or in a signing service (its section 5; v1 spec §9) ---- */

/** Where a request's signatures are, or a kept form's were, made: in the portal itself, or in the signing service whose plugin has this key ("documenso"). */
export type SignedIn = "portal" | (string & {});

export type SignatureRequestState = "not_opened" | "waiting" | "signed" | "complete" | "declined";
/**
 * A guardian a request waits for or was signed by: one the service's document was made for, or, signed in the portal,
 * one of those who had to sign when the first of them did. A service's signing place is never kept: it is read at each open.
 */
export type RequestSigner = {
  parentId: string;                   // parent.id: the signed-in person this signer is
  recipientId: string | null;         // the service's id of them on this document; null when signed in the portal
  name: string;                       // as filled into the document, or as on file when the first guardian signed in the portal
  email: string;
  signedAt: string | null;            // when they signed (ISO): the service's time, or the portal's
};

/**
 * One saved state of the words of a form signed in the portal: never changed once saved, numbered from 1 for its
 * requirement; the newest is the one signed next. `body` is the exact text that is hashed (`sha256`): the JSON of the
 * document checkBody() rebuilt from its allowlist (src/lib/messages/body.ts), kept as text so its bytes stay the same.
 * A requirement anyone has signed for can't be removed; an unsigned one's versions go with it (src/lib/forms/removal.ts).
 */
export const formVersion = pgTable("form_version", {
  id: uuid("id").primaryKey().defaultRandom(),
  requirementId: uuid("requirement_id").notNull().references(() => requirement.id, { onDelete: "restrict" }),
  n: integer("n").notNull(),
  body: text("body").notNull(),
  sha256: text("sha256").notNull(),
  savedBy: uuid("saved_by"),                               // staff_user.id, with no foreign key: the record outlives the person's row
  savedAt: timestamp("saved_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("form_version_n_uq").on(t.requirementId, t.n),
  check("form_version_n_positive", sql`${t.n} >= 1`),
]);

/**
 * One form to be signed for one family or one student: one row per form requirement and subject, and so per season.
 * `signed_in` says where its signatures are made, null while it is not opened. A request signed in the portal has no
 * document: it is waiting once one guardian of several has signed, and complete the moment the last one does, with its
 * evidence stored in the same transaction (src/lib/forms/sign-here.ts); it is never "signed" or "declined".
 * In a signing service, the document carries this row's id. `state` is what the portal last read from the
 * service, never what a webhook said: not opened (no document), waiting for a guardian, signed by everyone and
 * waiting for the sealed copy, complete (the service has sealed it: the only state that meets the requirement), or
 * declined. `family_id` is the app's own family whose request it is: every parent lookup starts from it. A per-student
 * form names the app's own student it is signed for (`student_id`); a per-family form names none, its subject being the
 * family (stage 2 of the app-owned families spec; migrations 0028 and 0029). A complete request moves with its student
 * to another family; any other is reset under the new family (src/lib/forms/moved.ts). `evidence_owed` is set when a
 * request becomes complete and cleared by whatever stores its sealed PDF and audit record. The row keeps the
 * requirement, the family and the student from being deleted.
 */
export const signatureRequest = pgTable("signature_request", {
  id: uuid("id").primaryKey().defaultRandom(),
  requirementId: uuid("requirement_id").notNull().references(() => requirement.id, { onDelete: "restrict" }),
  familyId: uuid("family_id").notNull().references(() => family.id, { onDelete: "restrict" }).$type<AppFamilyId>(),
  studentId: uuid("student_id").references(() => student.id, { onDelete: "restrict" }).$type<AppStudentId>(), // a per-student form's student; null for a per-family form
  state: text("state", { enum: ["not_opened", "waiting", "signed", "complete", "declined"] }).notNull().default("not_opened"),
  signedIn: text("signed_in").$type<SignedIn>(),            // "portal", or the signing plugin's key
  // The document in the signing service, and what it was made from. All null while there is none, and always for a form signed in the portal.
  documentId: text("document_id"),
  documentStatus: text("document_status"),                 // the service's own word, as last read
  templateId: text("template_id"),
  templateUpdatedAt: timestamp("template_updated_at", { withTimezone: true }), // the template's last-changed time when this document was made
  signersMode: text("signers_mode", { enum: ["any", "every"] }),
  subjectName: text("subject_name"),                       // the student's or family's name as filled in
  signers: jsonb("signers").$type<RequestSigner[]>().notNull().default([]),
  preparingAt: timestamp("preparing_at", { withTimezone: true }), // set while a document is being made or replaced, so two opens can't make two
  documentCreatedAt: timestamp("document_created_at", { withTimezone: true }),
  checkedAt: timestamp("checked_at", { withTimezone: true }),     // when the service was last read for it
  allSignedAt: timestamp("all_signed_at", { withTimezone: true }), // when the portal first read that every signer had signed
  sealAskedAt: timestamp("seal_asked_at", { withTimezone: true }), // when the portal last asked the service to seal it again
  completedAt: timestamp("completed_at", { withTimezone: true }),  // the service's completion time
  declinedAt: timestamp("declined_at", { withTimezone: true }),
  evidenceOwed: boolean("evidence_owed").notNull().default(false),
  // The worker's tries at fetching the evidence (src/lib/signed-forms/evidence-job.ts): how many failed, the last short code, and when to try again.
  evidenceTries: integer("evidence_tries").notNull().default(0),
  evidenceError: text("evidence_error"),
  evidenceNextAt: timestamp("evidence_next_at", { withTimezone: true }),
  createdAt: created(),
  updatedAt: updated(),
}, (t) => [
  // One request per form and subject: a per-family form's by its family, a per-student form's by its student.
  uniqueIndex("signature_request_family_uq").on(t.requirementId, t.familyId).where(sql`student_id is null`),
  uniqueIndex("signature_request_student_uq").on(t.requirementId, t.studentId).where(sql`student_id is not null`),
  // A document is one service's: two services may give the same id.
  uniqueIndex("signature_request_document_uq").on(t.signedIn, t.documentId).where(sql`document_id is not null`),
  index("signature_request_family_id_ix").on(t.familyId),
  index("signature_request_student_id_ix").on(t.studentId),
  index("signature_request_state_ix").on(t.state, t.checkedAt),
  check("signature_request_portal", sql`${t.signedIn} is distinct from 'portal' or (${t.documentId} is null and ${t.state} in ('waiting', 'complete'))`),
  // Whose document it is, is always known.
  check("signature_request_document", sql`${t.documentId} is null or ${t.signedIn} is not null`),
]);

/**
 * One guardian's signature on a form signed in the portal: the version of the words they had on the screen, the name
 * they typed beside the name on file, and when, from which address and in which browser. One open row per request and
 * guardian. Starting the request again stamps `ended_at`; no row is ever changed otherwise or deleted.
 */
export const formSignature = pgTable("form_signature", {
  id: uuid("id").primaryKey().defaultRandom(),
  requestId: uuid("request_id").notNull().references(() => signatureRequest.id, { onDelete: "restrict" }),
  parentId: uuid("parent_id").notNull(),                   // parent.id, with no foreign key: the record outlives the person's row
  versionId: uuid("version_id").notNull().references(() => formVersion.id, { onDelete: "restrict" }),
  formTitle: text("form_title").notNull(),                 // the form's title when they signed: staff can rename it before the next guardian does
  typedName: text("typed_name").notNull(),
  name: text("name").notNull(),                            // as the portal knew them then
  email: text("email").notNull(),
  signedAt: timestamp("signed_at", { withTimezone: true }).notNull(),
  ip: inet("ip"),
  userAgent: text("user_agent"),
  endedAt: timestamp("ended_at", { withTimezone: true }),
}, (t) => [
  uniqueIndex("form_signature_open_uq").on(t.requestId, t.parentId).where(sql`ended_at is null`),
  index("form_signature_version_ix").on(t.versionId),
  check("form_signature_typed_name", sql`char_length(${t.typedName}) between 1 and 200`),
]);

/**
 * A guardian's agreement to sign one form electronically (v1 spec §9.2): who, when, from which address, and which
 * version of the consent text they were shown (src/lib/forms/consent.ts). Without a row for the signed-in guardian no
 * document is made and no signing token is handed out. Kept with the request as part of its evidence (§9.4). The
 * request is the family's (signature_request.family_id), and a company change keeps it and these (stage 4's slice M7a).
 */
export const signatureConsent = pgTable("signature_consent", {
  id: uuid("id").primaryKey().defaultRandom(),
  requestId: uuid("request_id").notNull().references(() => signatureRequest.id, { onDelete: "cascade" }),
  parentId: uuid("parent_id").notNull(),                   // parent.id, with no foreign key: the record outlives the person's row
  parentName: text("parent_name").notNull(),               // as the portal knew them then
  parentEmail: text("parent_email").notNull(),
  textVersion: text("text_version").notNull(),
  agreedAt: timestamp("agreed_at", { withTimezone: true }).notNull().defaultNow(),
  ip: inet("ip"),
  userAgent: text("user_agent"),
}, (t) => [uniqueIndex("signature_consent_uq").on(t.requestId, t.parentId, t.textVersion)]);

/* ---- Signed forms kept (v1 spec §9.4): the evidence of each completed form, the copies sent, and reminders ---- */


/** A signer of a kept form, as the request recorded them when the evidence was stored. */
export type EvidenceSigner = { parentId: string | null; name: string; email: string; signedAt: string | null };
/** A guardian's consent to sign electronically, copied from signature_consent as it was when the evidence was stored. */
export type EvidenceConsent = { parentId: string; name: string; email: string; textVersion: string; agreedAt: string; ip: string | null; userAgent: string | null };
/** The original PDF of each part of the document, as the service holds it. Only its hash is kept. */
export type EvidenceOriginal = { itemId: string; sha256: string; size: number };

/**
 * The evidence of one signed form (v1 spec §9.4, as the Documenso verification changed it): one row per completed
 * request, stored once every file of it is in signed_form_file. A form signed in the portal (`signed_in`) has no
 * document, so `document_id` is null exactly then, and its one file is the portal's own record (`portal_record`). It is the club's record and outlives everything it came
 * from: it has no foreign key to the request, the requirement or the consents, and nothing in the portal deletes it.
 * The names, signers and consents are copies as they were. `realm_id` is the QuickBooks company the family belonged to
 * (the roster cache's company then), or null when the family had no link there, or the roster named no company: a
 * family the club keeps by hand signs forms like any other. Since stage 4's slice M7a a change of company leaves the row
 * as it is: the family it names is kept, and it is still that family's, whatever company copy it holds. Before that
 * slice a change of company cut `request_id` and set `earlier_company_at`, and such a row is shown only in the staff
 * archive: its QuickBooks ids may name another family in the new company. `mismatch_at` is set when a later fetch gave a stored file
 * a different hash.
 *
 * `family_qbo_id`, `subject_qbo_id` and `subject_kind` are the record's own copies of whose form it was, in QuickBooks'
 * ids: the customers the family's and the subject's own links named when it was kept, each null when that record had
 * no link then (migration 0036; kept with a company only, so both are null when `realm_id` is). Never changed or
 * removed once stored (a link made later fills nothing in), and never used to find a family. The current company's evidence also
 * names the app's own family whose form it is now (`family_id`, which moves with a student, as the request does) and,
 * for a per-student form, the app's own student (`student_id`): that is how the portal finds a family's evidence
 * (stage 2 of the app-owned families spec; migration 0028 filled them). Evidence archived as an earlier company's names
 * neither, and never gains them (signed_form_evidence_app_records): it is matched to nobody.
 */
export const signedFormEvidence = pgTable("signed_form_evidence", {
  id: uuid("id").primaryKey().defaultRandom(),
  requestId: uuid("request_id"),                           // signature_request.id, with no foreign key; null once archived as an earlier company's
  realmId: text("realm_id"),                               // the QuickBooks company the request's family belonged to; null with no link
  earlierCompanyAt: timestamp("earlier_company_at", { withTimezone: true }),
  requirementId: uuid("requirement_id"),                   // requirement.id, with no foreign key
  familyQboId: text("family_qbo_id"),                      // the record's copy, null with no link: never changed, never matched to a family
  subjectQboId: text("subject_qbo_id"),                    // the record's copy, null with no link: never changed, never matched to a family
  subjectKind: text("subject_kind", { enum: ["family", "student"] }).notNull(),
  familyId: uuid("family_id").references(() => family.id, { onDelete: "restrict" }).$type<AppFamilyId>(),   // every row but an archived one
  studentId: uuid("student_id").references(() => student.id, { onDelete: "restrict" }).$type<AppStudentId>(), // a per-student form's, every row but an archived one
  formTitle: text("form_title").notNull(),                 // the names as they were
  familyName: text("family_name"),
  subjectName: text("subject_name"),
  seasonName: text("season_name"),
  signedIn: text("signed_in").$type<SignedIn>().notNull(),   // "portal", or the signing plugin's key
  documentId: text("document_id"),                         // the service's document; null exactly when signed in the portal
  templateId: text("template_id"),
  templateUpdatedAt: timestamp("template_updated_at", { withTimezone: true }),
  signers: jsonb("signers").$type<EvidenceSigner[]>().notNull(),
  consents: jsonb("consents").$type<EvidenceConsent[]>().notNull(),
  originals: jsonb("originals").$type<EvidenceOriginal[]>().notNull(),
  completedAt: timestamp("completed_at", { withTimezone: true }),   // the service's completion time
  copiesDoneAt: timestamp("copies_done_at", { withTimezone: true }), // when the guardians' copies were all dealt with
  mismatchAt: timestamp("mismatch_at", { withTimezone: true }),
  storedAt: timestamp("stored_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("signed_form_evidence_request_uq").on(t.requestId).where(sql`request_id is not null`),
  index("signed_form_evidence_family_ix").on(t.familyQboId),
  index("signed_form_evidence_family_id_ix").on(t.familyId),
  index("signed_form_evidence_student_id_ix").on(t.studentId),
  index("signed_form_evidence_earlier_ix").on(t.earlierCompanyAt),
  check("signed_form_evidence_document", sql`(${t.signedIn} = 'portal') = (${t.documentId} is null)`),
  // An earlier company's evidence names no app record; the current company's names its family, and its student exactly when it is a student's.
  check("signed_form_evidence_app_records", sql`(${t.earlierCompanyAt} is not null and ${t.familyId} is null and ${t.studentId} is null) or (${t.earlierCompanyAt} is null and ${t.familyId} is not null and (${t.studentId} is null) = (${t.subjectKind} = 'family'))`),
]);

/**
 * One file of a signed form's evidence, its bytes kept in the portal's database: each item's sealed PDF, the signing
 * certificate and the audit log as PDFs, and the audit log as JSON (every page, in order). The certificate and the
 * audit log are kept as their own files whether or not the service also put them inside the sealed PDF. A form signed in
 * the portal has one file, the portal's own record as JSON (`portal_record`, src/lib/forms/portal-record.ts). Never deleted.
 */
export const signedFormFile = pgTable("signed_form_file", {
  id: uuid("id").primaryKey().defaultRandom(),
  evidenceId: uuid("evidence_id").notNull().references(() => signedFormEvidence.id, { onDelete: "restrict" }),
  kind: text("kind", { enum: ["sealed_pdf", "certificate_pdf", "audit_log_pdf", "audit_log_json", "portal_record"] }).notNull(),
  position: integer("position").notNull().default(1),     // the item's place, for a document of several items
  itemId: text("item_id"),                                 // Documenso's envelope item, for a sealed PDF
  bytes: bytes("bytes").notNull(),
  size: integer("size").notNull(),
  sha256: text("sha256").notNull(),
  createdAt: created(),
}, (t) => [uniqueIndex("signed_form_file_uq").on(t.evidenceId, t.kind, t.position)]);

/**
 * The copy of a signed form each guardian who signed it is sent, once: the row is the claim, made in one statement
 * before the send, so two wakes can't send twice. Kept with the evidence.
 */
export const signedFormCopy = pgTable("signed_form_copy", {
  id: uuid("id").primaryKey().defaultRandom(),
  evidenceId: uuid("evidence_id").notNull().references(() => signedFormEvidence.id, { onDelete: "restrict" }),
  parentId: uuid("parent_id").notNull(),                   // parent.id, with no foreign key
  outcome: text("outcome", { enum: ["sending", "sent", "failed", "skipped"] }).notNull().default("sending"),
  how: text("how", { enum: ["attached", "link", "words"] }), // "words": signed in the portal, the words and who signed in the email itself
  claimedAt: timestamp("claimed_at", { withTimezone: true }).notNull().defaultNow(),
  doneAt: timestamp("done_at", { withTimezone: true }),
}, (t) => [uniqueIndex("signed_form_copy_uq").on(t.evidenceId, t.parentId)]);

/**
 * When a form's reminders go (v1 spec §9.3), set on the staff Forms page: on any of these days before the
 * requirement's due date, and, optionally, once a week after it, at most four times.
 */
export type FormReminders = { before: (14 | 7 | 3 | 1)[]; weeklyAfter: boolean };

/**
 * One reminder to one guardian about one form on one day of the club's calendar: the claim, made before the send. At
 * most one per guardian per form a day, whatever is pressed. Deleted after a year by the daily clean-up, and on a
 * change of company.
 */
export const formReminderClaim = pgTable("form_reminder_claim", {
  id: uuid("id").primaryKey().defaultRandom(),
  requirementId: uuid("requirement_id").notNull(),
  parentId: uuid("parent_id").notNull(),
  onDate: date("on_date", { mode: "string" }).notNull(),   // the club's date
  createdAt: created(),
}, (t) => [uniqueIndex("form_reminder_claim_uq").on(t.requirementId, t.parentId, t.onDate), index("form_reminder_claim_created_ix").on(t.createdAt)]);

/** A scheduled round of reminders for one form on one club day: claimed before it is sent, so each goes once. Cleaned like the claims. */
export const formReminderRound = pgTable("form_reminder_round", {
  id: uuid("id").primaryKey().defaultRandom(),
  requirementId: uuid("requirement_id").notNull(),
  onDate: date("on_date", { mode: "string" }).notNull(),
  createdAt: created(),
}, (t) => [uniqueIndex("form_reminder_round_uq").on(t.requirementId, t.onDate), index("form_reminder_round_created_ix").on(t.createdAt)]);

/** Why a document is to be withdrawn. `not_asked_for` and `never_finished` are found when an Admin turns the service off. */
export const WITHDRAWAL_REASONS = ["student_moved", "signer_gone", "signed_in_portal", "not_asked_for", "never_finished"] as const;
export type WithdrawalReason = (typeof WITHDRAWAL_REASONS)[number];

/**
 * A document to withdraw in its signing service after a transaction that could not call it, and why: deleted when
 * nobody had signed it, cancelled when someone had. The worker does it and removes the row. Written only by
 * leaveToWithdraw() (src/lib/forms/withdrawals.ts).
 */
export const formWithdrawal = pgTable("form_withdrawal", {
  signedIn: text("signed_in").$type<SignedIn>().notNull(),  // the signing plugin's key
  documentId: text("document_id").notNull(),
  anySigned: boolean("any_signed").notNull(),
  tries: integer("tries").notNull().default(0),             // the times the service answered and refused: silence counts none
  reason: text("reason", { enum: WITHDRAWAL_REASONS }).notNull().default("student_moved"), // the default is for rows queued before the column
  createdAt: created(),
}, (t) => [primaryKey({ name: "form_withdrawal_pk", columns: [t.signedIn, t.documentId] })]);

/** Roles. The built-in Admin role has key 'admin' and builtin=true. */
export const role = pgTable("role", {
  id: uuid("id").primaryKey().defaultRandom(),
  key: text("key").notNull(),
  name: text("name").notNull(),
  builtin: boolean("builtin").notNull().default(false),
  createdAt: created(),
  updatedAt: updated(),
}, (t) => [uniqueIndex("role_key_uq").on(t.key)]);

export const roleRule = pgTable("role_rule", {
  id: uuid("id").primaryKey().defaultRandom(),
  roleId: uuid("role_id").notNull().references(() => role.id, { onDelete: "cascade" }),
  kind: text("kind", { enum: ["include", "exclude"] }).notNull(),
  pattern: text("pattern").notNull(),
}, (t) => [index("role_rule_role_ix").on(t.roleId)]);

export const roleAssignment = pgTable("role_assignment", {
  roleId: uuid("role_id").notNull().references(() => role.id, { onDelete: "cascade" }),
  staffUserId: uuid("staff_user_id").notNull().references(() => staffUser.id, { onDelete: "cascade" }),
  createdAt: created(),
}, (t) => [uniqueIndex("role_assignment_uq").on(t.roleId, t.staffUserId)]);

/**
 * Append-only audit trail (spec §13). The audit page reads it newest first, a page at a time by id, filtered by action,
 * by who acted or by the record acted on (src/lib/audit/query.ts): each of those has an index that ends in the id.
 */
export const auditLog = pgTable("audit_log", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  door: text("door", { enum: ["staff", "parent", "system"] }).notNull(),
  actorId: text("actor_id"),        // staff_user.id, parent.id, or null for system
  actorLabel: text("actor_label"),  // name/email at the time
  action: text("action").notNull(), // e.g. "role.assign", "signin.refused"
  permission: text("permission"),
  targetType: text("target_type"),
  targetId: text("target_id"),
  before: jsonb("before"),
  after: jsonb("after"),
  ip: inet("ip"),
}, (t) => [
  index("audit_at_ix").on(t.at),
  index("audit_action_ix").on(t.action, t.id),
  index("audit_actor_ix").on(t.actorId, t.id),
  index("audit_target_ix").on(t.targetType, t.targetId, t.id),
]);

/* ---- Better Auth tables, one set per door (Better Auth core schema) ---- */
function authTables<
  U extends Record<string, PgColumnBuilderBase> = Record<never, never>,
  S extends Record<string, PgColumnBuilderBase> = Record<never, never>,
>(prefix: "staff_auth" | "parent_auth", extraUser: U = {} as U, extraSession: S = {} as S,
  sessionIndexes: (t: Record<string, PgColumn>) => PgTableExtraConfigValue[] = () => []) {
  const user = pgTable(`${prefix}_user`, {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    email: text("email").notNull(),
    emailVerified: boolean("email_verified").notNull().default(false),
    image: text("image"),
    ...extraUser,
    createdAt: created(),
    updatedAt: updated(),
  });
  const session = pgTable(`${prefix}_session`, {
    id: text("id").primaryKey(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    token: text("token").notNull().unique(),
    createdAt: created(),
    updatedAt: updated(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    ...extraSession,
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  }, (t) => sessionIndexes(t as unknown as Record<string, PgColumn>));
  const account = pgTable(`${prefix}_account`, {
    id: text("id").primaryKey(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: timestamp("access_token_expires_at", { withTimezone: true }),
    refreshTokenExpiresAt: timestamp("refresh_token_expires_at", { withTimezone: true }),
    scope: text("scope"),
    password: text("password"),
    createdAt: created(),
    updatedAt: updated(),
  });
  const verification = pgTable(`${prefix}_verification`, {
    id: text("id").primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: created(),
    updatedAt: updated(),
  });
  return { user, session, account, verification };
}

// `proved_at`: when the person last showed it's them again in this session, for a change to how they sign in
// (src/lib/staff/signin/proof.ts). The portal's own column, written there alone; null until then.
const staffAuth = authTables("staff_auth", {}, { provedAt: timestamp("proved_at", { withTimezone: true }) });
export const staffAuthUser = staffAuth.user;
export const staffAuthSession = staffAuth.session;
export const staffAuthAccount = staffAuth.account;
export const staffAuthVerification = staffAuth.verification;

/**
 * A staff member's passkeys (staff portal sign-in, slice 1; docs/superpowers/specs/2026-12-21-staff-portal-sign-in-design.md):
 * the staff door's alone, with the columns of `parent_auth_passkey` (below, which says what each holds) under the names
 * the passkey library's adapter matches. The library never inserts, updates or deletes one: the portal does, in its own
 * transactions with their audit rows (src/lib/staff/signin/). `origin` is the portal's address it was made at, since a
 * passkey works only there. Gone with the sign-in account, which turning portal sign-in off deletes.
 */
export const staffAuthPasskey = pgTable("staff_auth_passkey", {
  id: text("id").primaryKey(),
  name: text("name"),
  publicKey: text("public_key").notNull(),
  userId: text("user_id").notNull().references(() => staffAuthUser.id, { onDelete: "cascade" }),
  credentialID: text("credential_id").notNull(),
  counter: bigint("counter", { mode: "number" }).notNull(),
  deviceType: text("device_type").notNull(),
  backedUp: boolean("backed_up").notNull(),
  transports: text("transports"),
  createdAt: created(),
  aaguid: text("aaguid"),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  // The portal's own column, which the library never writes, so it can't be required: every set-up fills it (setup.ts).
  origin: text("origin"),
}, (t) => [
  index("staff_auth_passkey_user_ix").on(t.userId),
  uniqueIndex("staff_auth_passkey_credential_id_uq").on(t.credentialID),
]);

/**
 * A staff member's one-time set-up link (the same slice): the keyed hash of the token its address carries, never the
 * token. It works once, for 3 days, and only while the person has no sign-in (src/lib/staff/signin/links.ts). One unused
 * link a person: a new one deletes the last. The daily clean-up deletes one 30 days past its expiry, so until then
 * Settings, Staff can say when it was emailed.
 */
export const staffSigninToken = pgTable("staff_signin_token", {
  id: uuid("id").primaryKey().defaultRandom(),
  purpose: text("purpose", { enum: ["setup", "reset"] }).notNull(),
  staffUserId: uuid("staff_user_id").notNull().references(() => staffUser.id, { onDelete: "cascade" }),
  tokenHash: text("token_hash").notNull(),
  createdAt: created(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  usedAt: timestamp("used_at", { withTimezone: true }),
}, (t) => [
  uniqueIndex("staff_signin_token_one_live_uq").on(t.staffUserId, t.purpose).where(sql`used_at IS NULL`),
  uniqueIndex("staff_signin_token_hash_uq").on(t.tokenHash),
]);

/**
 * A staff member's authenticator app (staff portal sign-in, slice 2, issue #405): one to a sign-in account, made only
 * once its first code was right, in the transaction that made the account and its password (a `credential` row of
 * `staff_auth_account`). The secret is sealed under SETTINGS_ENCRYPTION_KEY, bound to this row and account, so a copy
 * moved to another doesn't open. `last_used_step` is the newest 30-second step a code was taken for: a code is taken
 * only for a newer one, so it works once. Read and written only in src/lib/staff/signin/. Gone with the sign-in account.
 */
export const staffAuthenticator = pgTable("staff_authenticator", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: text("user_id").notNull().references(() => staffAuthUser.id, { onDelete: "cascade" }),
  secretCiphertext: text("secret_ciphertext").notNull(),
  secretKeyId: text("secret_key_id").notNull(),
  lastUsedStep: bigint("last_used_step", { mode: "number" }).notNull(),
  createdAt: created(),
}, (t) => [uniqueIndex("staff_authenticator_user_uq").on(t.userId)]);

/**
 * A staff member's backup codes (the same slice): each works once in place of the app's code, after the password. Only
 * a keyed hash is stored, under the staff door's own purpose (src/lib/staff/signin/authenticator.ts); a code is spent by
 * setting `used_at`. Ten to an account, made with its app. Gone with the sign-in account.
 */
export const staffBackupCode = pgTable("staff_backup_code", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: text("user_id").notNull().references(() => staffAuthUser.id, { onDelete: "cascade" }),
  codeHash: text("code_hash").notNull(),
  createdAt: created(),
  usedAt: timestamp("used_at", { withTimezone: true }),
}, (t) => [uniqueIndex("staff_backup_code_hash_uq").on(t.codeHash), index("staff_backup_code_user_ix").on(t.userId)]);

// A parent session's family (Better Auth's additional field `familyId`, src/lib/auth/parent-auth.ts): the app's own
// family record the session chose, null until it chooses one. The gate matches it to the person's own open guardian
// rows by their `family_id` on every request (src/lib/auth/resolve.ts); it is never a QuickBooks id. Migration 0037
// carried each session's QuickBooks family over to it (clearing one it couldn't), and 0038 dropped `family_qbo_id`. A
// change of company leaves every session as it is (stage 4's slice M7a): the family it chose is kept.
// `strong_at` (the sign-in release, slice SI-1): when this session last proved the password and the second step, null
// until a later slice stamps it. It is the portal's alone: it is not a Better Auth additional field, so the library
// never names it. Its drizzle adapter inserts and updates only the fields its own schema knows, leaving this column at
// its null, and returns only those fields (so /get-session never answers it, and a session the library makes again
// from an old one starts with none). Nullable for that reason; no backfill.
// `device_id` (the sign-in release, slice SI-5b, migration 0043): the remembered device (`parent_device`) this session
// was made on, written with `strong_at` by a sign-in's strong step (recordStrongSignin(), src/lib/parents/devices.ts):
// the new device's row for a code's or a set-up link's sign-in, the remembered one for a device's. A page request never
// carries the device's cookie (its path is the door's), so the session's renewal (renewParentSession(),
// src/lib/parents/sessions.ts), which runs while a page renders, renews the device it names through this; and the
// sign-in settings mark "This device" by it. Like `strong_at` it is the portal's alone and not a Better Auth additional
// field. `ON DELETE SET NULL`: forgetting a device, a block, a reset, a password change and the clean-up delete
// device rows, and the sessions they named go on with none. Null for a session made
// before SI-5b (nothing tells which device made it), and for one whose device is gone.
// `enrol_until` (the sign-in release, slice SI-10a, migration 0054): set on a session that is enrolling, one made under
// Strict by a password alone for a person with no second factor (a password at the door, or a set-up link's), to the
// sign-in's time plus ENROL_WINDOW_MS (src/lib/parents/enrolment-rule.ts), by the one finish before any cookie
// (src/lib/auth/parent-signin-finish.ts); cleared, with `strong_at` set, in the transaction that puts the person's first
// factor in force (src/lib/parents/enrolment.ts). While it is set the gate lets the session reach /one-more-step and
// nothing else (sessionStanding(), src/lib/auth/resolve.ts). Like `strong_at` it is the portal's alone and not a Better
// Auth additional field, read by the portal's own query by the session's id. Null for every other session; no fill, no index.
const parentAuth = authTables("parent_auth",
  { parentId: uuid("parent_id").notNull().unique().references(() => parent.id, { onDelete: "cascade" }) },
  { familyId: uuid("family_id").references(() => family.id, { onDelete: "restrict" }).$type<AppFamilyId>(),
    strongAt: timestamp("strong_at", { withTimezone: true }),
    deviceId: uuid("device_id").references(() => parentDevice.id, { onDelete: "set null" }),
    enrolUntil: timestamp("enrol_until", { withTimezone: true }) },
  (t) => [index("parent_auth_session_family_ix").on(t.familyId!), index("parent_auth_session_device_ix").on(t.deviceId!)]);
export const parentAuthUser = parentAuth.user;
export const parentAuthSession = parentAuth.session;
export const parentAuthAccount = parentAuth.account;
export const parentAuthVerification = parentAuth.verification;

/**
 * A guardian's passkeys (the sign-in release, slice SI-7a; section 6 of the app-owned families spec, "Passkeys
 * anywhere", and open questions 24, 30 and 35): the parent door's alone, beside its Better Auth tables and not through
 * authTables(), so the staff door has none. Its columns are the ones @better-auth/passkey's model names, under the
 * library's own JavaScript names, which its drizzle adapter matches by (`credentialID` above all): `public_key` is the
 * COSE public key, standard base64 (`base64.encode()` of @better-auth/utils); `credential_id` the credential's id,
 * base64url as the browser sends it (unique here: one credential is one row, the portal's own rule, where the library
 * marks it indexed only); `counter` the signature counter, written by the library itself after each verified
 * assertion, an unsigned 32-bit number as WebAuthn defines it (up to 4294967295), so a bigint, read as a number;
 * `transports` comma-joined. `last_used_at` is the portal's alone (the library neither writes nor returns
 * it, as with the session's `strong_at`), set when a passkey signs someone in (src/lib/parents/passkeys.ts, the only
 * portal module that writes this table and reads it for one person; switches.ts and signin-reset.ts, staff only, count
 * it for the whole club). A passkey belongs to APP_URL's host (the relying party id): a club
 * that changes its address leaves them unusable. `origin`, the portal's alone too (slice SI-9b), is the origin the add
 * recorded it for, so an Admin can remove every passkey made at an earlier address in one press (signin-reset.ts).
 * Kept until the guardian removes one (SI-7b), a staff reset removes them all (SI-9a) or that press removes those from
 * an earlier address, and gone with the person's sign-in account; nothing else that ends a person's sign-in removes it.
 */
export const parentAuthPasskey = pgTable("parent_auth_passkey", {
  id: text("id").primaryKey(),
  name: text("name"),
  publicKey: text("public_key").notNull(),
  userId: text("user_id").notNull().references(() => parentAuthUser.id, { onDelete: "cascade" }),
  credentialID: text("credential_id").notNull(),
  counter: bigint("counter", { mode: "number" }).notNull(),
  deviceType: text("device_type").notNull(),
  backedUp: boolean("backed_up").notNull(),
  transports: text("transports"),
  createdAt: created(),
  aaguid: text("aaguid"),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  // The portal's own, as last_used_at is (slice SI-9b): the origin the passkey was made for, stamped by the add's
  // record (recordPasskeyOrigin(), passkeys.ts); null on a row the library inserted that the portal never recorded.
  origin: text("origin"),
}, (t) => [
  index("parent_auth_passkey_user_ix").on(t.userId),
  uniqueIndex("parent_auth_passkey_credential_id_uq").on(t.credentialID),
]);

// --- Club messages (docs/superpowers/specs/2026-11-23-club-messages-design.md, migration 0057) ---
// A message's content is the same for every family; whether a parent has read it is that parent's alone, and the mail
// rows hold every parent's address (staff only). None of these is keyed by a QuickBooks id: a change of company clears
// nothing here. docs/agents/messages.md.

/**
 * A message staff posted: who posted it and when, and who it is for (`audience`: everyone, or the groups in
 * `message_group`; src/lib/messages/audience.ts is the one place that decides), fixed once posted. Its title, body and files are its versions'. Never
 * deleted: an Admin's delete erases every version's content and files and stamps `deleted_at` and `deleted_by`, so the
 * staff list can say who deleted it and when. Exported as `clubMessage`: `message` is a common local name (an HMAC's
 * input, an action's answer) that tests/unit/audit-rows.test.ts would take for this table.
 */
export const clubMessage = pgTable("message", {
  id: uuid("id").primaryKey().defaultRandom(),
  postedBy: uuid("posted_by").notNull().references(() => staffUser.id, { onDelete: "restrict" }),
  postedAt: timestamp("posted_at", { withTimezone: true }).notNull().defaultNow(),
  audience: text("audience", { enum: ["everyone", "groups", "family"] }).notNull().default("everyone"),
  /** The one family a message with `audience = 'family'` is for (issue #277); an Admin's delete clears it. */
  familyId: uuid("family_id").$type<AppFamilyId>().references(() => family.id, { onDelete: "restrict" }),
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
  deletedBy: uuid("deleted_by"), // staff_user.id of the Admin who deleted it
  /** While it is pinned to the top of everyone's list: when and by whom. One message at most, never one to a family. */
  pinnedAt: timestamp("pinned_at", { withTimezone: true }),
  pinnedBy: uuid("pinned_by"), // staff_user.id
}, (t) => [
  uniqueIndex("message_one_pinned_uq").on(sql`(${t.pinnedAt} is not null)`).where(sql`${t.pinnedAt} is not null`),
  check("message_pinned_by_with_at", sql`(${t.pinnedBy} is null) = (${t.pinnedAt} is null)`),
  check("message_family_never_pinned", sql`${t.pinnedAt} is null or ${t.audience} <> 'family'`),
  check("message_family_with_audience", sql`(${t.audience} = 'family') = (${t.familyId} is not null) or (${t.familyId} is null and ${t.deletedAt} is not null)`),
  index("message_family_ix").on(t.familyId),
  index("message_posted_at_ix").on(t.postedAt),
  index("message_posted_by_ix").on(t.postedBy),
  check("message_deleted_by_with_at", sql`(${t.deletedBy} is null) = (${t.deletedAt} is null)`),
]);

/**
 * The groups a message with `audience = 'groups'` is for (docs/superpowers/specs/2026-12-21-groups-everywhere-design.md).
 * Who that is is never stored: it is read from the groups as they are now, by src/lib/messages/audience.ts.
 */
export const messageGroup = pgTable("message_group", {
  messageId: uuid("message_id").notNull().references(() => clubMessage.id, { onDelete: "restrict" }),
  groupId: uuid("group_id").notNull().references(() => clubGroup.id, { onDelete: "restrict" }),
  createdAt: created(),
}, (t) => [uniqueIndex("message_group_uq").on(t.messageId, t.groupId), index("message_group_group_ix").on(t.groupId)]);

/**
 * One saved state of a message: version 1 is the post, each edit adds the next. A version is never changed. `body` is
 * the editor's document JSON as checkBody() rebuilt it from its allowlist (src/lib/messages/body.ts, slice 2);
 * `emailed` says whether this version was queued to be emailed to families. `search_text` is its title and words with no
 * accents or capitals (searchText(), src/lib/messages/search.ts), which Find a message looks in.
 */
export const messageVersion = pgTable("message_version", {
  id: uuid("id").primaryKey().defaultRandom(),
  messageId: uuid("message_id").notNull().references(() => clubMessage.id, { onDelete: "restrict" }),
  n: integer("n").notNull(),
  title: text("title").notNull(),
  body: jsonb("body").notNull(),
  savedAt: timestamp("saved_at", { withTimezone: true }).notNull().defaultNow(),
  emailed: boolean("emailed").notNull().default(false),
  searchText: text("search_text").notNull().default(""),
}, (t) => [
  uniqueIndex("message_version_n_uq").on(t.messageId, t.n),
  check("message_version_n_positive", sql`${t.n} >= 1`),
  check("message_version_title_length", sql`char_length(${t.title}) between 1 and 120`),
]);

/**
 * A picture or file uploaded for a message, its bytes in the database so the nightly backup carries it. While a staff
 * member's form holds it before the post or edit saves, `held_by` names them (and `message_id` the message, for an
 * edit, or null for a new one); the save clears `held_by` and the file belongs to the versions that list it
 * (message_version_file). A scheduled message's files stay held by its writer, with `scheduled_id`, until it posts. A
 * held file over 24 hours old is removed by the daily clean-up, but for those a scheduled message lists. `name` is the original name,
 * cut to 200 characters, shown only as text on a page; `type` is what the bytes are (src/lib/files/types.ts).
 */
export const messageFile = pgTable("message_file", {
  id: uuid("id").primaryKey().defaultRandom(),
  messageId: uuid("message_id").references(() => clubMessage.id, { onDelete: "restrict" }),
  heldBy: uuid("held_by").references(() => staffUser.id, { onDelete: "restrict" }),
  /** The scheduled message this held file is for, saved with it or uploaded for its edit; null once it posts. */
  scheduledId: uuid("scheduled_id").references(() => messageScheduled.id, { onDelete: "restrict" }),
  name: text("name").notNull(),
  type: text("type", { enum: FILE_TYPES }).notNull(),
  size: integer("size").notNull(),
  bytes: bytes("bytes").notNull(),
  uploadedAt: timestamp("uploaded_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("message_file_message_ix").on(t.messageId),
  index("message_file_scheduled_ix").on(t.scheduledId),
  index("message_file_held_ix").on(t.heldBy),
  check("message_file_held_or_posted", sql`${t.heldBy} is not null or ${t.messageId} is not null`),
  check("message_file_name_length", sql`char_length(${t.name}) between 1 and 200`),
  check("message_file_size", sql`${t.size} between 0 and 10485760`),
]);

/**
 * A message written now for the worker to post at `post_at` (docs/superpowers/specs/2026-12-21-messages-next-design.md,
 * section 4): never a `message` with a future date, so nothing a parent can open reads it. `body` is checked as a
 * version's is; `email` is the box as it was ticked. `file_ids` are its files in order: a file held for it
 * (message_file.scheduled_id) that isn't among them is an upload its edit never saved. `waiting` until it posts, and
 * then the row goes; `stopped`, with why, when it couldn't. `failed_at`: when a try to post it last went wrong, so a
 * late one says that and not that the portal was off. Staff only.
 */
export const messageScheduled = pgTable("message_scheduled", {
  id: uuid("id").primaryKey().defaultRandom(),
  writtenBy: uuid("written_by").notNull().references(() => staffUser.id, { onDelete: "restrict" }),
  title: text("title").notNull(),
  body: jsonb("body").notNull(),
  audience: text("audience", { enum: ["everyone", "groups", "family"] }).notNull(),
  familyId: uuid("family_id").$type<AppFamilyId>().references(() => family.id, { onDelete: "restrict" }),
  email: boolean("email").notNull(),
  fileIds: uuid("file_ids").array().notNull(),
  postAt: timestamp("post_at", { withTimezone: true }).notNull(),
  state: text("state", { enum: ["waiting", "stopped"] }).notNull().default("waiting"),
  reason: text("reason", { enum: ["signin", "permission", "groups", "family", "late", "failed"] }),
  failedAt: timestamp("failed_at", { withTimezone: true }),
  createdAt: created(),
  updatedAt: updated(),
}, (t) => [
  check("message_scheduled_family_with_audience", sql`(${t.audience} = 'family') = (${t.familyId} is not null)`),
  check("message_scheduled_reason_when_stopped", sql`(${t.state} = 'stopped') = (${t.reason} is not null)`),
  check("message_scheduled_title_length", sql`char_length(${t.title}) between 1 and 120`),
  index("message_scheduled_due_ix").on(t.state, t.postAt),
  index("message_scheduled_written_by_ix").on(t.writtenBy),
  index("message_scheduled_family_ix").on(t.familyId),
]);

/** The groups a scheduled message with `audience = 'groups'` is for; gone with it. */
export const messageScheduledGroup = pgTable("message_scheduled_group", {
  scheduledId: uuid("scheduled_id").notNull().references(() => messageScheduled.id, { onDelete: "cascade" }),
  groupId: uuid("group_id").notNull().references(() => clubGroup.id, { onDelete: "restrict" }),
  createdAt: created(),
}, (t) => [uniqueIndex("message_scheduled_group_uq").on(t.scheduledId, t.groupId), index("message_scheduled_group_group_ix").on(t.groupId)]);

/** Which files a version has, in order, its pictures in the body included. An edit that keeps a file points at the same row. */
export const messageVersionFile = pgTable("message_version_file", {
  id: uuid("id").primaryKey().defaultRandom(),
  versionId: uuid("version_id").notNull().references(() => messageVersion.id, { onDelete: "cascade" }),
  fileId: uuid("file_id").notNull().references(() => messageFile.id, { onDelete: "restrict" }),
  position: integer("position").notNull(),
}, (t) => [
  uniqueIndex("message_version_file_uq").on(t.versionId, t.fileId),
  uniqueIndex("message_version_file_position_uq").on(t.versionId, t.position),
  index("message_version_file_file_ix").on(t.fileId),
]);

/**
 * That a parent has read a message, and which version: one row per message and parent, read and written only for the
 * session's own parent (src/lib/messages/parent.ts, slice 3). Gone with the person.
 */
export const messageRead = pgTable("message_read", {
  id: uuid("id").primaryKey().defaultRandom(),
  messageId: uuid("message_id").notNull().references(() => clubMessage.id, { onDelete: "cascade" }),
  parentId: uuid("parent_id").notNull().references(() => parent.id, { onDelete: "cascade" }),
  versionN: integer("version_n").notNull(),
  readAt: timestamp("read_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("message_read_uq").on(t.messageId, t.parentId),
  index("message_read_parent_ix").on(t.parentId),
]);

/**
 * One email of one emailed version to one address (a parent's sign-in address, trimmed and lower-cased, once however
 * many families it is in), queued in the post's or edit's transaction and sent by the worker (slice 4): staff only,
 * since it holds every family's addresses. `reason` is short, with no secret. `tries` counts the tries this
 * address was refused, and those that failed another way while other mail went (src/lib/mail/queue.ts); an outage counts
 * none and puts the queue off (`next_try_at`, migration 0058).
 * Rows of a version saved over 90 days ago are removed by the daily clean-up.
 */
export const messageMail = pgTable("message_mail", {
  id: uuid("id").primaryKey().defaultRandom(),
  versionId: uuid("version_id").notNull().references(() => messageVersion.id, { onDelete: "cascade" }),
  address: text("address").notNull(),
  status: text("status", { enum: ["queued", "sent", "failed"] }).notNull().default("queued"),
  tries: integer("tries").notNull().default(0),
  reason: text("reason"),
  sentAt: timestamp("sent_at", { withTimezone: true }),
  /** While the mail itself is failing (not this address), not tried before this time: 5, 15, then every 60 minutes. Null: due now. */
  nextTryAt: timestamp("next_try_at", { withTimezone: true }),
  /** When a send last failed for a reason that wasn't its address (src/lib/mail/queue.ts): it goes behind the others. */
  lastTriedAt: timestamp("last_tried_at", { withTimezone: true }),
  /** That failure hasn't counted a try: it does once an email of any queue goes after it. */
  tryUncounted: boolean("try_uncounted").notNull().default(false),
  createdAt: created(),
}, (t) => [
  uniqueIndex("message_mail_address_uq").on(t.versionId, t.address),
  index("message_mail_queued_ix").on(t.status).where(sql`status = 'queued'`),
  check("message_mail_address_lower", sql`${t.address} = lower(btrim(${t.address}))`),
  check("message_mail_reason_length", sql`${t.reason} is null or char_length(${t.reason}) <= 200`),
]);

/**
 * What staff asked the backup service to do (docs/superpowers/specs/2026-11-28-in-app-backups-design.md): back up now,
 * prepare a download, restore a backup, or stage a backup for its off-site copy. The app writes a row, audited; the
 * agent on the server (scripts/backup-agent.sh), which alone has the tools and the folder, claims it, does it and writes
 * the outcome with one line of words (never a secret or a family's data). `backup_at` names a pair of files by their
 * time; the agent checks it against the pairs it listed itself. `requested_by` is null for the agent's own nightly
 * backup and its uploads. One unfinished request of each kind at a time. Rows finished over 90 days ago are cleaned.
 */
export const backupRequest = pgTable("backup_request", {
  id: uuid("id").primaryKey().defaultRandom(),
  kind: text("kind", { enum: ["backup", "download", "restore", "upload"] }).notNull(),
  backupAt: text("backup_at"),
  requestedBy: text("requested_by"),
  requestedLabel: text("requested_label"),
  requestedAt: timestamp("requested_at", { withTimezone: true }).notNull().defaultNow(),
  claimedAt: timestamp("claimed_at", { withTimezone: true }),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
  outcome: text("outcome", { enum: ["ok", "failed", "refused"] }),
  words: text("words"),
  result: jsonb("result"),
}, (t) => [
  uniqueIndex("backup_request_unfinished_uq").on(t.kind).where(sql`finished_at is null`),
  index("backup_request_requested_ix").on(t.requestedAt),
  check("backup_request_backup_at_shape", sql`${t.backupAt} is null or ${t.backupAt} ~ '^[0-9]{8}T[0-9]{6}Z$'`),
  check("backup_request_words_length", sql`${t.words} is null or char_length(${t.words}) <= 500`),
  check("backup_request_finished_with_outcome", sql`(${t.finishedAt} is null) = (${t.outcome} is null)`),
]);

/**
 * The backups on the server, as the agent last listed the folder: one row per pair of files with one time in their
 * names. A mirror of the folder, rewritten by the agent at each look (a pair it no longer sees is deleted), kept by the
 * clean-up. `schema_at` is the time of the last migration in the portal's dump (drizzle's `created_at`), so a restore
 * can tell a backup made by another version of the portal. The off-site columns are the worker's, after an upload.
 */
export const backupFile = pgTable("backup_file", {
  backupAt: text("backup_at").primaryKey(),
  portalBytes: bigint("portal_bytes", { mode: "number" }).notNull(),
  documensoBytes: bigint("documenso_bytes", { mode: "number" }),
  schemaAt: bigint("schema_at", { mode: "number" }),
  seenAt: timestamp("seen_at", { withTimezone: true }).notNull().defaultNow(),
  offsiteAt: timestamp("offsite_at", { withTimezone: true }),
  offsiteOutcome: text("offsite_outcome", { enum: ["ok", "failed"] }),
}, (t) => [
  check("backup_file_backup_at_shape", sql`${t.backupAt} ~ '^[0-9]{8}T[0-9]{6}Z$'`),
]);

/**
 * The club's words for one email the portal sends (email templates, docs/superpowers/specs/2026-11-28-email-templates-
 * design.md, section 5): one row per save, version 1 the club's first, each save the next, never changed. The current
 * words are the newest version; an email with no row is sent with its default words, which are in code
 * (src/lib/email-templates/catalog.ts) and never stored. `email_key` is one of that file's keys; `subject` is null where the
 * portal writes the subject itself; `body` is the template as checkTemplate() rebuilt it; `reset` marks the default
 * words saved again ("Use the default words"). Not keyed by a QuickBooks id: a change of company clears nothing here.
 */
export const emailTemplateVersion = pgTable("email_template_version", {
  id: uuid("id").primaryKey().defaultRandom(),
  emailKey: text("email_key").notNull(),
  n: integer("n").notNull(),
  subject: text("subject"),
  body: jsonb("body").notNull(),
  reset: boolean("reset").notNull().default(false),
  savedBy: uuid("saved_by").notNull().references(() => staffUser.id, { onDelete: "restrict" }),
  savedAt: timestamp("saved_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("email_template_version_n_uq").on(t.emailKey, t.n),
  check("email_template_version_n_positive", sql`${t.n} >= 1`),
  check("email_template_version_key_shape", sql`${t.emailKey} ~ '^[a-z_]{1,40}$'`),
  check("email_template_version_subject_length", sql`${t.subject} is null or char_length(${t.subject}) between 1 and 200`),
]);

// ---- The calendar (docs/superpowers/specs/2026-11-29-calendar-design.md, docs/agents/calendar.md) ----
// None of these is keyed by a QuickBooks id: a change of company clears nothing here.

/**
 * Something the club does that staff add to every family's calendar it is for (spec section 2): a practice, a game,
 * a concert. Its day (`starts_on`, and `ends_on` for one over several days, the same day otherwise) and times are the
 * club's wall-clock time, read in the club's zone as volunteer times are (src/lib/volunteer/clock.ts); `all_day` has no
 * times. Who it is for is `audience`: every family whose record is active, or the families with an active student in
 * one of its groups (`club_event_group`); src/lib/calendar/audience.ts is the one place that decides. `staff_note` is
 * for staff only: no parent query and no calendar link reads it. A weekly repeat is an event of its own in one series
 * (`series_id`, the first one's), so one can move or be cancelled alone. `revision` goes up with a new date, time or
 * place (a calendar file's SEQUENCE). A cancelled event stays, with the words staff wrote for families; nothing is deleted.
 * `asks_absence` asks families to say if a student can't make it (docs/superpowers/specs/2026-12-22-cant-make-it-design.md),
 * off unless staff turn it on, and `absence_told_to` is the staff member emailed each time one does, or nobody.
 */
export const clubEvent = pgTable("club_event", {
  id: uuid("id").primaryKey().defaultRandom(),
  seriesId: uuid("series_id").notNull(),
  title: text("title").notNull(),
  kind: text("kind", { enum: CLUB_EVENT_KINDS }).notNull(),
  startsOn: date("starts_on", { mode: "string" }).notNull(),
  endsOn: date("ends_on", { mode: "string" }).notNull(),
  allDay: boolean("all_day").notNull(),
  startsAt: time("starts_at"),
  endsAt: time("ends_at"),
  place: text("place").notNull().default(""),
  details: text("details").notNull().default(""),
  audience: text("audience", { enum: ["everyone", "groups"] }).notNull().default("everyone"),
  staffNote: text("staff_note").notNull().default(""),
  asksAbsence: boolean("asks_absence").notNull().default(false),
  absenceToldTo: uuid("absence_told_to").references(() => staffUser.id, { onDelete: "restrict" }),
  revision: integer("revision").notNull().default(0),
  cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
  cancelledBy: uuid("cancelled_by").references(() => staffUser.id, { onDelete: "restrict" }),
  cancelWords: text("cancel_words"),
  createdBy: uuid("created_by").notNull().references(() => staffUser.id, { onDelete: "restrict" }),
  createdAt: created(),
  updatedAt: updated(),
}, (t) => [
  index("club_event_starts_on_ix").on(t.startsOn),
  index("club_event_series_ix").on(t.seriesId, t.startsOn),
  check("club_event_days", sql`${t.endsOn} >= ${t.startsOn}`),
  check("club_event_times", sql`(${t.allDay} and ${t.startsAt} is null and ${t.endsAt} is null) or (not ${t.allDay} and ${t.startsAt} is not null and ${t.endsAt} is not null)`),
  check("club_event_one_day_ends_after_start", sql`${t.allDay} or ${t.endsOn} > ${t.startsOn} or ${t.endsAt} > ${t.startsAt}`),
  check("club_event_title_length", sql`char_length(${t.title}) between 1 and 120`),
  check("club_event_cancelled_together", sql`(${t.cancelledAt} is null) = (${t.cancelledBy} is null) and (${t.cancelWords} is null or ${t.cancelledAt} is not null)`),
  check("club_event_revision", sql`${t.revision} >= 0`),
  check("club_event_told_to_asks", sql`${t.absenceToldTo} is null or ${t.asksAbsence}`),
]);

/**
 * A group of the app's students that staff keep ("Drumline", "Color guard"), for an event, a message or a club file that is
 * for some families only and for a requirement asked of some students only. A parent sees a group's name on each of
 * those, never who else is in it. An inactive group is offered for nothing new and reaches nobody on an event still to come; an event whose last
 * day was before `inactive_since` (the club's date it was made inactive) keeps it, so a group's past stays as it was.
 * A requirement it is already on still asks its students, and a message or a club file already for it stays theirs to read.
 */
export const clubGroup = pgTable("club_group", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  active: boolean("active").notNull().default(true),
  inactiveSince: date("inactive_since", { mode: "string" }),
  createdAt: created(),
  updatedAt: updated(),
}, (t) => [
  check("club_group_name_length", sql`char_length(${t.name}) between 1 and 60`),
  check("club_group_inactive_since", sql`${t.active} = (${t.inactiveSince} is null)`),
]);

/**
 * A student in a group: the app's own student, so a student who moves takes their groups with them, and the new family
 * sees the group's events while the old one doesn't. The student is read active and in the family each time
 * (src/lib/calendar/audience.ts).
 */
export const clubGroupMember = pgTable("club_group_member", {
  groupId: uuid("group_id").notNull().references(() => clubGroup.id, { onDelete: "restrict" }),
  studentId: uuid("student_id").notNull().references(() => student.id, { onDelete: "restrict" }).$type<AppStudentId>(),
  addedBy: uuid("added_by").references(() => staffUser.id, { onDelete: "restrict" }),
  createdAt: created(),
}, (t) => [uniqueIndex("club_group_member_uq").on(t.groupId, t.studentId), index("club_group_member_student_ix").on(t.studentId)]);

/** The groups an event with `audience = 'groups'` is for: it reaches a family with an active student in any of them. */
export const clubEventGroup = pgTable("club_event_group", {
  eventId: uuid("event_id").notNull().references(() => clubEvent.id, { onDelete: "restrict" }),
  groupId: uuid("group_id").notNull().references(() => clubGroup.id, { onDelete: "restrict" }),
  createdAt: created(),
}, (t) => [uniqueIndex("club_event_group_uq").on(t.eventId, t.groupId), index("club_event_group_group_ix").on(t.groupId)]);

/**
 * One device's Web Push subscription (docs/superpowers/specs/2026-11-29-native-apps-design.md, section 6): the browser's
 * push address and keys, held against the parent session that turned it on, and gone with it (`ON DELETE CASCADE`):
 * signing out, Sign out everywhere, a block, a reset, a password change, sign-ins switched off and the clean-up of
 * expired sessions all end the session row, and with it this one, so a signed-out device is sent nothing (forgetting a device ends no session, but it deletes the subscriptions of the person's sessions made on it: src/lib/parents/signin-settings.ts). One per
 * session and one per push address: turning it on again on the same browser replaces the row. `endpoint` is the push
 * service's address, kept only when its host is a known push service's (src/lib/push/rules.ts), so the
 * portal never posts anywhere else. The kinds are the parent's choices on the Display page. Written by the parent's own
 * presses (src/lib/push/mine.ts) and read for sending by the worker (src/lib/push/queue.ts, staff only).
 */
export const pushSubscription = pgTable("push_subscription", {
  id: uuid("id").primaryKey().defaultRandom(),
  sessionId: text("session_id").notNull().references(() => parentAuthSession.id, { onDelete: "cascade" }),
  parentId: uuid("parent_id").notNull().references(() => parent.id, { onDelete: "cascade" }),
  endpoint: text("endpoint").notNull(),
  p256dh: text("p256dh").notNull(),
  auth: text("auth").notNull(),
  messages: boolean("messages").notNull().default(true),
  dueDates: boolean("due_dates").notNull().default(true),
  shifts: boolean("shifts").notNull().default(true),
  createdAt: created(),
  updatedAt: updated(),
}, (t) => [
  uniqueIndex("push_subscription_session_uq").on(t.sessionId),
  uniqueIndex("push_subscription_endpoint_uq").on(t.endpoint),
  index("push_subscription_parent_ix").on(t.parentId),
  check("push_subscription_endpoint_length", sql`char_length(${t.endpoint}) <= 1024`),
]);

/**
 * One push waiting to go to one subscription: its kind and the portal page a press opens, nothing else. Queued by the
 * paths that already send the mail (a club message's post, a due-date reminder, a shift's day-before reminder) and sent
 * by the worker with backoff (src/lib/push/queue.ts). The words are made at sending from the kind and the club's name
 * alone, so no family's data is ever stored or sent. A row goes once it is sent or has failed for good, or when its
 * subscription goes; one older than a day is dropped unsent. `message_id` is the club message it is about, so a deleted
 * message pushes nothing more.
 */
export const pushSend = pgTable("push_send", {
  id: uuid("id").primaryKey().defaultRandom(),
  subscriptionId: uuid("subscription_id").notNull().references(() => pushSubscription.id, { onDelete: "cascade" }),
  kind: text("kind", { enum: ["message", "message_update", "due", "shift", "waitlist_place", "waitlist_opened"] }).notNull(),
  path: text("path").notNull(),
  messageId: uuid("message_id").references(() => clubMessage.id, { onDelete: "cascade" }),
  tries: integer("tries").notNull().default(0),
  nextTryAt: timestamp("next_try_at", { withTimezone: true }).notNull().defaultNow(),
  createdAt: created(),
}, (t) => [
  index("push_send_due_ix").on(t.nextTryAt),
  index("push_send_subscription_ix").on(t.subscriptionId),
  check("push_send_path", sql`${t.path} ~ '^/([A-Za-z0-9_-][A-Za-z0-9/_-]{0,199})?$'`),
]);

/**
 * A guardian's private calendar link for one family (the calendar spec, section 5; slice C3): one live row per
 * guardian and family, so one guardian making a new link never stops another's. The link's token is 32 random bytes
 * that live only in its address (/api/calendar/<token>.ics): `token_hash` is its keyed hash (HMAC-SHA256 with the
 * server secret, hashFeedToken(), src/lib/calendar/feed.ts), the one thing a fetch looks a link up by; the token itself
 * is kept only sealed (`token_ciphertext`, `token_key_id`, secretBox() bound to the row, its family and its person), so
 * the Drawer can show its own guardian the same link again. Never in plain text, an audit row or a log line. A new link
 * replaces the row's hash and seal; turning the link off, or an Admin's reset of the person's sign-in, deletes the row.
 * The family's record, the person's row and the guardian row are read again at every fetch.
 */
export const calendarFeed = pgTable("calendar_feed", {
  id: uuid("id").primaryKey().defaultRandom(),
  familyId: uuid("family_id").notNull().references(() => family.id, { onDelete: "restrict" }).$type<AppFamilyId>(),
  parentId: uuid("parent_id").notNull().references(() => parent.id, { onDelete: "cascade" }),
  tokenHash: text("token_hash").notNull(),
  tokenCiphertext: text("token_ciphertext").notNull(),
  tokenKeyId: text("token_key_id").notNull(),
  createdAt: created(),
  updatedAt: updated(),
}, (t) => [
  uniqueIndex("calendar_feed_family_parent_uq").on(t.familyId, t.parentId),
  uniqueIndex("calendar_feed_token_hash_uq").on(t.tokenHash),
  index("calendar_feed_parent_ix").on(t.parentId),
]);

/**
 * The mail about a club event staff cancelled or changed (the calendar spec, section 6; slice C5), one row per address,
 * staff only. Queued in the cancel's or change's own transaction while the club allows email (`messages.email_allowed`)
 * and the staff member left "Email the families" ticked: the sign-in address of every person who isn't blocked and has a
 * guardian row that counts at the gate in a family the event is for (src/lib/calendar/mail.ts). `kind` is `cancelled`
 * (`event_ids` every event that one cancel cancelled, in order, the one pressed first) or `changed` (`event_ids` the one
 * event, `revision` the one it was changed to, `was_when` and `was_place` what it was before). The worker reads the events
 * as they are at the send, sends `queued` rows a batch at a wake, and keeps `queued`, `tries`, `reason` and `next_try_at`
 * as `message_mail` does: src/lib/mail/queue.ts says what counts a try (three, then `failed`) and
 * when a failure puts the queue off, 5, 15, then 60 minutes. Not keyed by a QuickBooks id. Rows over 90 days old are removed by
 * the daily clean-up.
 */
export const calendarMail = pgTable("calendar_mail", {
  id: uuid("id").primaryKey().defaultRandom(),
  eventId: uuid("event_id").notNull().references(() => clubEvent.id, { onDelete: "restrict" }),
  kind: text("kind", { enum: ["cancelled", "changed"] }).notNull(),
  eventIds: uuid("event_ids").array().notNull(),
  revision: integer("revision").notNull(),
  wasWhen: text("was_when"),
  wasPlace: text("was_place"),
  address: text("address").notNull(),
  status: text("status", { enum: ["queued", "sent", "failed"] }).notNull().default("queued"),
  tries: integer("tries").notNull().default(0),
  reason: text("reason"),
  sentAt: timestamp("sent_at", { withTimezone: true }),
  /** While the mail itself is failing (not this address), not tried before this time: 5, 15, then every 60 minutes. Null: due now. */
  nextTryAt: timestamp("next_try_at", { withTimezone: true }),
  /** When a send last failed for a reason that wasn't its address (src/lib/mail/queue.ts): it goes behind the others. */
  lastTriedAt: timestamp("last_tried_at", { withTimezone: true }),
  /** That failure hasn't counted a try: it does once an email of any queue goes after it. */
  tryUncounted: boolean("try_uncounted").notNull().default(false),
  createdAt: created(),
}, (t) => [
  uniqueIndex("calendar_mail_address_uq").on(t.eventId, t.kind, t.revision, t.address),
  index("calendar_mail_queued_ix").on(t.status).where(sql`status = 'queued'`),
  check("calendar_mail_address_lower", sql`${t.address} = lower(btrim(${t.address}))`),
  check("calendar_mail_reason_length", sql`${t.reason} is null or char_length(${t.reason}) <= 200`),
  check("calendar_mail_events", sql`cardinality(${t.eventIds}) >= 1 and cardinality(${t.eventIds}) <= 60 and ${t.eventIds}[1] = ${t.eventId}`),
  check("calendar_mail_was", sql`${t.kind} = 'changed' or (${t.wasWhen} is null and ${t.wasPlace} is null)`),
]);

/**
 * A family said a student can't make a club event that asks (docs/superpowers/specs/2026-12-22-cant-make-it-design.md):
 * one row per event and student; taking it back deletes it. `reason` is a parent's own few words, for staff who may see
 * who is out and the student's own family: never in an email, a download or an audit row, deleted when the event's day
 * moves, when the student moves family and 14 days after the event. `day_moved_at` is set when the event's day moved
 * after it was said: the student then no longer counts as out, and the family is asked again. A student who moves family
 * takes the row along. Deleted a year after the event. Not keyed by a QuickBooks id.
 */
export const eventAbsence = pgTable("event_absence", {
  id: uuid("id").primaryKey().defaultRandom(),
  eventId: uuid("event_id").notNull().references(() => clubEvent.id, { onDelete: "restrict" }),
  studentId: uuid("student_id").notNull().references(() => student.id, { onDelete: "restrict" }).$type<AppStudentId>(),
  saidBy: uuid("said_by").notNull().references(() => parent.id, { onDelete: "restrict" }),
  saidAt: timestamp("said_at", { withTimezone: true }).notNull().defaultNow(),
  reason: text("reason"),
  dayMovedAt: timestamp("day_moved_at", { withTimezone: true }),
}, (t) => [
  uniqueIndex("event_absence_uq").on(t.eventId, t.studentId),
  index("event_absence_student_ix").on(t.studentId),
  check("event_absence_reason_length", sql`${t.reason} is null or char_length(${t.reason}) between 1 and 200`),
  check("event_absence_moved_no_reason", sql`${t.dayMovedAt} is null or ${t.reason} is null`),
]);

/**
 * Who came to a club event that asks, as staff marked it (the same spec, section 4): one row per event and student. The
 * club's own list, never the school's attendance. A family reads its own students' marks once the event has ended.
 * Deleted a year after the event.
 */
export const eventAttendance = pgTable("event_attendance", {
  id: uuid("id").primaryKey().defaultRandom(),
  eventId: uuid("event_id").notNull().references(() => clubEvent.id, { onDelete: "restrict" }),
  studentId: uuid("student_id").notNull().references(() => student.id, { onDelete: "restrict" }).$type<AppStudentId>(),
  came: boolean("came").notNull(),
  markedBy: uuid("marked_by").notNull().references(() => staffUser.id, { onDelete: "restrict" }),
  markedAt: timestamp("marked_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [uniqueIndex("event_attendance_uq").on(t.eventId, t.studentId), index("event_attendance_student_ix").on(t.studentId)]);

/**
 * The mail about who can't make an event (the same spec, sections 3 and 4), staff only, one row per press, queued in the
 * press's own transaction: `said` and `undone` to the staff member the event names, `moved` to the guardian who said it
 * when the day moves. It holds ids alone, never the reason; who it goes to, and whether they may still be told, is read
 * at the send (src/lib/calendar/absence-mail.ts), which keeps `status`, `tries`, `reason` (why a send failed) and
 * `next_try_at` as `calendar_mail` does. Rows over 90 days old are removed by the daily clean-up.
 */
export const absenceMail = pgTable("absence_mail", {
  id: uuid("id").primaryKey().defaultRandom(),
  eventId: uuid("event_id").notNull().references(() => clubEvent.id, { onDelete: "restrict" }),
  studentId: uuid("student_id").notNull().references(() => student.id, { onDelete: "restrict" }).$type<AppStudentId>(),
  kind: text("kind", { enum: ["said", "undone", "moved"] }).notNull(),
  toStaffId: uuid("to_staff_id").references(() => staffUser.id, { onDelete: "restrict" }),
  toParentId: uuid("to_parent_id").references(() => parent.id, { onDelete: "restrict" }),
  status: text("status", { enum: ["queued", "sent", "failed"] }).notNull().default("queued"),
  tries: integer("tries").notNull().default(0),
  reason: text("reason"),
  sentAt: timestamp("sent_at", { withTimezone: true }),
  nextTryAt: timestamp("next_try_at", { withTimezone: true }),
  /** When a send last failed for a reason that wasn't its address (src/lib/mail/queue.ts): it goes behind the others. */
  lastTriedAt: timestamp("last_tried_at", { withTimezone: true }),
  /** That failure hasn't counted a try: it does once an email of any queue goes after it. */
  tryUncounted: boolean("try_uncounted").notNull().default(false),
  createdAt: created(),
}, (t) => [
  index("absence_mail_queued_ix").on(t.status).where(sql`status = 'queued'`),
  index("absence_mail_event_ix").on(t.eventId, t.studentId),
  check("absence_mail_to_one", sql`(${t.kind} = 'moved' and ${t.toParentId} is not null and ${t.toStaffId} is null) or (${t.kind} <> 'moved' and ${t.toStaffId} is not null and ${t.toParentId} is null)`),
  check("absence_mail_reason_length", sql`${t.reason} is null or char_length(${t.reason}) <= 200`),
]);

// ---- The club store (docs/superpowers/specs/2026-11-29-store-plugin-design.md, docs/agents/store.md) ----
// The core's own tables, whichever store the club chose (`store.where`, src/lib/store/where.ts). None is keyed by a
// QuickBooks id: a change of company clears nothing here.

/**
 * An item's photo, a copy kept in the portal (spec section 4): its type read from the bytes alone (JPEG or PNG), with
 * what a camera writes about where and when it was taken stripped before it is kept (src/lib/store/photos.ts). Held by
 * the staff member whose Add an item or Change this item form uploaded it (`held_by`) until the item is saved with it;
 * then `held_by` is null and an item names it. A held photo no item names is cleared by the daily clean-up after a day,
 * unless an item on its way to QuickBooks waits with it (`StoreItemWrite.additions`, from when `uploaded_at` starts again),
 * and a photo an item stops naming is deleted with the save. A photo the portal copied from a store plugin's item
 * (src/lib/store/photo-copy.ts) is saved with its item and never held. Served by the portal's own routes, never from elsewhere.
 */
export const storePhoto = pgTable("store_photo", {
  id: uuid("id").primaryKey().defaultRandom(),
  heldBy: uuid("held_by").references(() => staffUser.id, { onDelete: "restrict" }),
  type: text("type", { enum: STORE_PHOTO_TYPES }).notNull(),
  size: integer("size").notNull(),
  bytes: bytes("bytes").notNull(),
  uploadedAt: timestamp("uploaded_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("store_photo_held_ix").on(t.heldBy),
  check("store_photo_size", sql`${t.size} between 1 and 5242880`),
]);

/**
 * An item families may buy (spec section 4). `source` is where it comes from: "portal" for the portal's own store, or
 * a store plugin's key, whose catalog the core copies here (`source_id` its own id, null for the portal's), so every
 * parent page reads this table and asks the source nothing. Its words are the source's, stored and drawn as text only.
 * Families see it only while `shown`, in `place` order, and only while its source is the store the club chose. An item
 * the source no longer sells is kept, `gone_at` set, so orders still name it; it is never shown again. `ships` is
 * staff's: pickup only (`no`, how every item starts), can ship (`yes`), or `heavy`, which pays the extra for each piece
 * (docs/superpowers/specs/2026-12-22-store-shipping-design.md).
 */
export const storeItem = pgTable("store_item", {
  id: uuid("id").primaryKey().defaultRandom(),
  source: text("source").notNull(),
  sourceId: text("source_id"),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  photoId: uuid("photo_id").references(() => storePhoto.id, { onDelete: "restrict" }),
  // Where the photo was copied from, when the portal copied it from the item's source (src/lib/store/photo-copy.ts): an
  // unchanged address is never fetched again. Null for a photo staff added, and for none. Never sent to a page.
  photoUrl: text("photo_url"),
  shown: boolean("shown").notNull().default(false),
  // Staff sell it in the public shop too (docs/superpowers/specs/2026-12-22-public-shop-design.md). It counts only while `shown`.
  publicShop: boolean("public_shop").notNull().default(false),
  place: integer("place").notNull().default(0),
  // Sizes kept in the portal on one item of the source (the store spec's section 9.3, "Sizes here"): its sizes have no
  // source id of their own, and the catalog's read leaves them as they are, but for a price that follows (`price_follows`).
  ownSizes: boolean("own_sizes").notNull().default(false),
  // While its sizes are kept here: the source's price of the item as last read, in cents, for the sizes that follow it.
  // Null when none was read, or it wasn't above 0; and for any other item, whose own size holds the source's price.
  sourcePriceCents: integer("source_price_cents"),
  // The store's own description of an item whose words are its source's (section 9.3): blank shows the source's.
  ownDescription: text("own_description").notNull().default(""),
  ships: text("ships", { enum: ITEM_SHIPS }).notNull().default("no"),
  goneAt: timestamp("gone_at", { withTimezone: true }),
  // When staff made it inactive at its source from the portal (Retire, QuickBooks'): what Retired items lists. Null once
  // it is brought back, or a read finds it active again.
  retiredAt: timestamp("retired_at", { withTimezone: true }),
  createdAt: created(),
  updatedAt: updated(),
}, (t) => [
  uniqueIndex("store_item_source_uq").on(t.source, t.sourceId).where(sql`source_id is not null`),
  uniqueIndex("store_item_photo_uq").on(t.photoId).where(sql`photo_id is not null`),
  index("store_item_shown_ix").on(t.source, t.shown, t.place),
  check("store_item_source_shape", sql`${t.source} ~ '^[a-z][a-z0-9-]{0,39}$'`),
  check("store_item_source_id", sql`(${t.source} = 'portal') = (${t.sourceId} is null)`),
  check("store_item_name_length", sql`char_length(${t.name}) between 1 and 200`),
  check("store_item_description_length", sql`char_length(${t.description}) <= 4000`),
  check("store_item_photo_url_length", sql`char_length(${t.photoUrl}) <= 1000`),
  check("store_item_source_price", sql`${t.sourcePriceCents} is null or (${t.sourcePriceCents} > 0 and ${t.sourcePriceCents} <= 10000000)`),
  check("store_item_ships", sql`${t.ships} in ('no', 'yes', 'heavy')`),
]);

/**
 * One size of an item ("Youth M"; an item with no sizes has one, "One size"): its price in cents and its stock (null:
 * not counted). `held` is what orders waiting for payment, or to pay at the table, hold of it: what a family may still
 * add is `stock - held`. A size the source no longer sells is kept with `gone_at`, as an item is.
 */
export const storeOption = pgTable("store_option", {
  id: uuid("id").primaryKey().defaultRandom(),
  itemId: uuid("item_id").notNull().references(() => storeItem.id, { onDelete: "restrict" }),
  sourceId: text("source_id"),
  name: text("name").notNull(),
  priceCents: integer("price_cents").notNull(),
  // A size kept here whose price staff left blank: each read sets `price_cents`, still what families pay, to the item's
  // `source_price_cents` (a read with no price above 0 leaves it).
  priceFollows: boolean("price_follows").notNull().default(false),
  stock: integer("stock"),
  // The source counts this size's stock (a QuickBooks Inventory item): the catalog's read sets `stock`, and staff can't.
  stockAtSource: boolean("stock_at_source").notNull().default(false),
  held: integer("held").notNull().default(0),
  place: integer("place").notNull().default(0),
  goneAt: timestamp("gone_at", { withTimezone: true }),
  createdAt: created(),
  updatedAt: updated(),
}, (t) => [
  uniqueIndex("store_option_source_uq").on(t.itemId, t.sourceId).where(sql`source_id is not null`),
  index("store_option_item_ix").on(t.itemId, t.place),
  check("store_option_name_length", sql`char_length(${t.name}) between 1 and 100`),
  check("store_option_price", sql`${t.priceCents} >= 0 and ${t.priceCents} <= 10000000`),
  check("store_option_stock", sql`${t.stock} is null or ${t.stock} >= 0`),
  check("store_option_held", sql`${t.held} >= 0`),
]);

/**
 * A family's bag (spec section 2, the owner's answer 4): what it means to buy, kept in the portal, never in the
 * browser, so both guardians see the same one. One line per size and whom it is for (a student of the family, or the
 * family: `for_student_id` null). Nothing in it is held; checkout reads it again and empties it.
 */
export const storeBagLine = pgTable("store_bag_line", {
  id: uuid("id").primaryKey().defaultRandom(),
  familyId: uuid("family_id").notNull().references(() => family.id, { onDelete: "restrict" }).$type<AppFamilyId>(),
  optionId: uuid("option_id").notNull().references(() => storeOption.id, { onDelete: "restrict" }),
  forStudentId: uuid("for_student_id").references(() => student.id, { onDelete: "restrict" }).$type<AppStudentId>(),
  quantity: integer("quantity").notNull(),
  addedBy: uuid("added_by").notNull().references(() => parent.id, { onDelete: "restrict" }),
  createdAt: created(),
  updatedAt: updated(),
}, (t) => [
  uniqueIndex("store_bag_line_student_uq").on(t.familyId, t.optionId, t.forStudentId).where(sql`for_student_id is not null`),
  uniqueIndex("store_bag_line_family_uq").on(t.familyId, t.optionId).where(sql`for_student_id is null`),
  index("store_bag_line_option_ix").on(t.optionId),
  check("store_bag_line_quantity", sql`${t.quantity} between 1 and 20`),
]);

/**
 * A discount code of the club's own (docs/superpowers/specs/2026-12-22-store-discount-codes-design.md): the word as staff
 * typed it and in capitals, by which a family's typing is matched; an amount off an order or a percentage of it; from
 * the whole bag or only from its chosen items (`chosen_items`, store_code_item); the last day it works, by the club's
 * clock; how many orders may use it, and whether each family may once. Its uses are counted from the orders, never kept
 * here. One that ended stays, for the orders that name it; two that haven't can't share a word. `in_public_shop` is for
 * the shop with no sign-in (the spec's slice C4): nothing sets it yet.
 */
export const storeCode = pgTable("store_code", {
  id: uuid("id").primaryKey().defaultRandom(),
  words: text("words").notNull(),
  capitals: text("capitals").notNull(),
  kind: text("kind", { enum: STORE_CODE_KINDS }).notNull(),
  amountCents: integer("amount_cents"),
  percent: integer("percent"),
  chosenItems: boolean("chosen_items").notNull(),
  endsOn: date("ends_on", { mode: "string" }),
  usesMax: integer("uses_max"),
  onceEach: boolean("once_each").notNull(),
  inPublicShop: boolean("in_public_shop").notNull().default(false),
  madeBy: uuid("made_by").notNull().references(() => staffUser.id, { onDelete: "restrict" }),
  endedAt: timestamp("ended_at", { withTimezone: true }),
  createdAt: created(),
  updatedAt: updated(),
}, (t) => [
  uniqueIndex("store_code_running_uq").on(t.capitals).where(sql`ended_at is null`),
  check("store_code_words", sql`${t.words} ~ '^[A-Za-z0-9-]{3,20}$'`),
  check("store_code_capitals", sql`${t.capitals} = upper(${t.words})`),
  check("store_code_one_kind", sql`num_nonnulls(${t.amountCents}, ${t.percent}) = 1`),
  check("store_code_kind", sql`(${t.kind} = 'amount') = (${t.amountCents} is not null)`),
  check("store_code_amount", sql`${t.amountCents} between 1 and 100000`),
  check("store_code_percent", sql`${t.percent} between 1 and 100`),
  check("store_code_uses_max", sql`${t.usesMax} between 1 and 100000`),
  check("store_code_public_not_once", sql`not (${t.inPublicShop} and ${t.onceEach})`),
]);

/** An item a code for chosen items takes money off: the portal's own item, so every size of it counts. */
export const storeCodeItem = pgTable("store_code_item", {
  codeId: uuid("code_id").notNull().references(() => storeCode.id, { onDelete: "cascade" }),
  itemId: uuid("item_id").notNull().references(() => storeItem.id, { onDelete: "restrict" }),
}, (t) => [
  primaryKey({ columns: [t.codeId, t.itemId] }),
  index("store_code_item_item_ix").on(t.itemId),
]);

/** The code in a family's bag, one at most: for both guardians, worked out again at every read, and gone with the bag. */
export const storeBagCode = pgTable("store_bag_code", {
  familyId: uuid("family_id").primaryKey().references(() => family.id, { onDelete: "restrict" }).$type<AppFamilyId>(),
  codeId: uuid("code_id").notNull().references(() => storeCode.id, { onDelete: "restrict" }),
  addedBy: uuid("added_by").notNull().references(() => parent.id, { onDelete: "restrict" }),
  createdAt: created(),
}, (t) => [index("store_bag_code_code_ix").on(t.codeId)]);

/**
 * One checkout of a family's bag (spec section 2): every line it held, paid for once. `family_id` is the session's,
 * never a value from a page. `source` is the store it was placed with; `pay_plugin` the plugin whose payment page it is
 * paid on (the store plugin, or the books for the portal's store; null at the booster table), `provider_ref` that
 * plugin's own id for it once the page is made, and `pay_url` the page (a waiting order's way back to it). Its state moves only forward:
 * waiting or table, then paid, or closed unpaid (expired, cancelled); a paid one may become refunded. Picking up is
 * marked by staff beside it. `total_cents` is what the family has to pay: its lines, which keep their full price, less
 * the discount code's (`code_id`, its word as it was, and the cents it took off; all three or none), and what shipping
 * cost. One a code left nothing to pay on is made paid, with no plugin and nobody's mark.
 * `taken_cents` and `tax_cents` are what the plugin says it took and the sales tax in it, as
 * read back from it, never worked out here: null until then, when it didn't say, and for an order paid before they were kept.
 * `ship_cents` is what shipping cost, on an order to ship; no code takes anything off it, and
 * null is an order to pick up. One to ship is never paid at the booster table nor picked up: staff mark it sent
 * (`sent_at`, `sent_by`, with the carrier and tracking number when there are any). Its address is store_order_address.
 * `family_id` and `placed_by` are both null for one bought in the public shop, by someone with no sign-in: who that was
 * is its store_buyer row, and no family is ever put on it.
 */
export const storeOrder = pgTable("store_order", {
  id: uuid("id").primaryKey().defaultRandom(),
  familyId: uuid("family_id").references(() => family.id, { onDelete: "restrict" }).$type<AppFamilyId>(),
  placedBy: uuid("placed_by").references(() => parent.id, { onDelete: "restrict" }),
  source: text("source").notNull(),
  state: text("state", { enum: STORE_ORDER_STATES }).notNull(),
  totalCents: integer("total_cents").notNull(),
  payPlugin: text("pay_plugin"),
  providerRef: text("provider_ref"),
  payUrl: text("pay_url"),
  takenCents: integer("taken_cents"),
  taxCents: integer("tax_cents"),
  paidAt: timestamp("paid_at", { withTimezone: true }),
  closedAt: timestamp("closed_at", { withTimezone: true }),
  pickedUpAt: timestamp("picked_up_at", { withTimezone: true }),
  pickedUpBy: uuid("picked_up_by").references(() => staffUser.id, { onDelete: "restrict" }),
  // Paid at the booster table (slice C2): the staff member who marked it paid, the amount received and the club's date.
  paidBy: uuid("paid_by").references(() => staffUser.id, { onDelete: "restrict" }),
  paidCents: integer("paid_cents"),
  paidOn: date("paid_on", { mode: "string" }),
  // Cancelled by staff at the booster table (slice C2): who.
  cancelledBy: uuid("cancelled_by").references(() => staffUser.id, { onDelete: "restrict" }),
  staffNote: text("staff_note"),                       // staff only: never on a parent's page (src/lib/store/my-store.ts)
  codeId: uuid("code_id").references(() => storeCode.id, { onDelete: "restrict" }),
  codeWords: text("code_words"),
  discountCents: integer("discount_cents"),
  shipCents: integer("ship_cents"),
  sentAt: timestamp("sent_at", { withTimezone: true }),
  sentBy: uuid("sent_by").references(() => staffUser.id, { onDelete: "restrict" }),
  carrier: text("carrier", { enum: CARRIERS }),
  tracking: text("tracking"),
  createdAt: created(),
  updatedAt: updated(),
}, (t) => [
  check("store_order_family_with_parent", sql`(${t.familyId} is null) = (${t.placedBy} is null)`),
  uniqueIndex("store_order_provider_ref_uq").on(t.payPlugin, t.providerRef).where(sql`provider_ref is not null`),
  check("store_order_ref_with_plugin", sql`${t.providerRef} is null or ${t.payPlugin} is not null`),
  check("store_order_table_no_plugin", sql`${t.state} <> 'table' or ${t.payPlugin} is null`),
  index("store_order_family_ix").on(t.familyId, t.createdAt),
  index("store_order_state_ix").on(t.state, t.createdAt),
  check("store_order_total", sql`${t.totalCents} >= 0`),
  index("store_order_code_ix").on(t.codeId).where(sql`code_id is not null`),
  check("store_order_code_together", sql`num_nonnulls(${t.codeId}, ${t.codeWords}, ${t.discountCents}) in (0, 3)`),
  check("store_order_discount", sql`${t.discountCents} > 0`),
  check("store_order_paid_at", sql`(${t.paidAt} is null) = (${t.state} in ('waiting', 'table', 'expired', 'cancelled'))`),
  check("store_order_paid_by_hand", sql`(${t.paidBy} is null) = (${t.paidCents} is null) and (${t.paidBy} is null) = (${t.paidOn} is null) and (${t.paidBy} is null or (${t.state} in ('paid', 'refunded') and ${t.payPlugin} is null and ${t.paidCents} >= 0))`),
  check("store_order_taken", sql`${t.takenCents} is null or (${t.state} in ('paid', 'refunded') and ${t.payPlugin} is not null and ${t.takenCents} >= 0)`),
  check("store_order_tax", sql`${t.taxCents} is null or (${t.takenCents} is not null and ${t.taxCents} between 0 and ${t.takenCents})`),
  check("store_order_cancelled_by", sql`${t.cancelledBy} is null or ${t.state} = 'cancelled'`),
  check("store_order_staff_note", sql`${t.staffNote} is null or char_length(${t.staffNote}) between 1 and 500`),
  check("store_order_picked_up_together", sql`(${t.pickedUpAt} is null) = (${t.pickedUpBy} is null) and (${t.pickedUpAt} is null or ${t.state} in ('paid', 'refunded'))`),
  check("store_order_ship", sql`${t.shipCents} is null or (${t.shipCents} >= 0 and ${t.shipCents} <= ${t.totalCents} and ${t.state} <> 'table' and ${t.pickedUpAt} is null)`),
  check("store_order_sent", sql`(${t.sentAt} is null) = (${t.sentBy} is null) and (${t.sentAt} is null or (${t.shipCents} is not null and ${t.state} in ('paid', 'refunded')))`),
  check("store_order_carrier", sql`${t.carrier} is null or (${t.sentAt} is not null and ${t.carrier} in ('usps', 'ups', 'fedex', 'another'))`),
  check("store_order_tracking", sql`${t.tracking} is null or (${t.sentAt} is not null and ${t.tracking} ~ '^[A-Za-z0-9 ]{8,40}$')`),
]);

/**
 * Where one shipped order goes (docs/superpowers/specs/2026-12-22-store-shipping-design.md, section 5): the name and US
 * address the family typed at checkout, for that order alone, and nothing else. Read by the family that placed it and by
 * staff who send it. Deleted when the order closes unpaid, and by the daily clean-up 90 days after it was sent or
 * refunded (CLEANED_TABLES). Never in the audit log.
 */
export const storeOrderAddress = pgTable("store_order_address", {
  orderId: uuid("order_id").primaryKey().references(() => storeOrder.id, { onDelete: "restrict" }),
  name: text("name").notNull(),
  line1: text("line1").notNull(),
  line2: text("line2"),
  city: text("city").notNull(),
  state: text("state").notNull(),
  zip: text("zip").notNull(),
  createdAt: created(),
  updatedAt: updated(),
}, (t) => [
  check("store_order_address_lengths", sql`char_length(${t.name}) >= 1 and char_length(${t.name}) <= 100 and char_length(${t.line1}) between 1 and 100 and (${t.line2} is null or char_length(${t.line2}) between 1 and 100) and char_length(${t.city}) between 1 and 100`),
  check("store_order_address_state", sql`${t.state} ~ '^[A-Z]{2}$'`),
  check("store_order_address_zip", sql`${t.zip} ~ '^[0-9]{5}(-[0-9]{4})?$'`),
]);

/**
 * The email that says a shipped order is on its way (docs/superpowers/specs/2026-12-22-store-shipping-design.md, slice
 * H2): one row each time staff mark an order sent, written in that transaction, to the guardian who placed it. The
 * worker sends it and reads the order, the address and who may still be told right before (src/lib/store/sent-mail.ts),
 * so a row holds no address; Undo sent takes away one still queued. `reason` is why the last try failed, a short
 * sentence. Deleted 90 days after it was queued (CLEANED_TABLES).
 */
export const storeOrderMail = pgTable("store_order_mail", {
  id: uuid("id").primaryKey().defaultRandom(),
  orderId: uuid("order_id").notNull().references(() => storeOrder.id, { onDelete: "restrict" }),
  toParentId: uuid("to_parent_id").notNull().references(() => parent.id, { onDelete: "restrict" }),
  status: text("status", { enum: ["queued", "sent", "failed"] }).notNull().default("queued"),
  tries: integer("tries").notNull().default(0),
  reason: text("reason"),
  sentAt: timestamp("sent_at", { withTimezone: true }),
  nextTryAt: timestamp("next_try_at", { withTimezone: true }),
  /** When a send last failed for a reason that wasn't its address (src/lib/mail/queue.ts): it goes behind the others. */
  lastTriedAt: timestamp("last_tried_at", { withTimezone: true }),
  /** That failure hasn't counted a try: it does once an email of any queue goes after it. */
  tryUncounted: boolean("try_uncounted").notNull().default(false),
  createdAt: created(),
}, (t) => [
  uniqueIndex("store_order_mail_queued_uq").on(t.orderId).where(sql`status = 'queued'`),
  index("store_order_mail_order_ix").on(t.orderId, t.createdAt),
  check("store_order_mail_status", sql`${t.status} in ('queued', 'sent', 'failed') and (${t.sentAt} is not null) = (${t.status} = 'sent')`),
  check("store_order_mail_reason_length", sql`${t.reason} is null or char_length(${t.reason}) <= 200`),
]);

/**
 * Who bought an order in the public shop (docs/superpowers/specs/2026-12-22-public-shop-design.md, sections 5 and 6): one
 * row for each order with no family. The name, the email and the name of anyone else who may collect it are what the
 * buyer typed, for that order alone: never looked up among the portal's people, never in the audit log, on a line of the
 * order or told to the payment service. The daily clean-up removes them (`removed_at`) 12 months after the order was
 * paid, or 7 days after it closed unpaid; the row and the order stay. `press_id` is the bag page's own random id of one
 * press, so pressing twice makes one order. The email that it is paid is store_receipt_mail's.
 */
export const storeBuyer = pgTable("store_buyer", {
  orderId: uuid("order_id").primaryKey().references(() => storeOrder.id, { onDelete: "restrict" }),
  name: text("name"),
  email: text("email"),
  pickupName: text("pickup_name"),
  pressId: uuid("press_id").notNull().unique("store_buyer_press_uq"),
  removedAt: timestamp("removed_at", { withTimezone: true }),
  createdAt: created(),
}, (t) => [
  check("store_buyer_removed", sql`(${t.removedAt} is null) = (${t.name} is not null) and (${t.removedAt} is null) = (${t.email} is not null) and (${t.removedAt} is null or ${t.pickupName} is null)`),
  check("store_buyer_name_length", sql`char_length(${t.name}) between 1 and 100`),
  check("store_buyer_email_length", sql`char_length(${t.email}) between 3 and 254`),
  check("store_buyer_pickup_name_length", sql`char_length(${t.pickupName}) between 1 and 100`),
]);

/**
 * The one receipt of a buyer's order in the public shop: a row from the transaction that marks it paid, sent by the
 * worker (src/lib/store/receipt-mail.ts) on every mail queue's rule (src/lib/mail/queue.ts). It holds no address: the
 * worker reads store_buyer's right before. Send the receipt again queues the same row once more. Deleted when the order
 * is refunded before it goes, and when the buyer's details are removed, since `reason` may quote the address.
 */
export const storeReceiptMail = pgTable("store_receipt_mail", {
  id: uuid("id").primaryKey().defaultRandom(),
  orderId: uuid("order_id").notNull().unique("store_receipt_mail_order_uq").references(() => storeOrder.id, { onDelete: "restrict" }),
  status: text("status", { enum: ["queued", "sent", "failed"] }).notNull().default("queued"),
  tries: integer("tries").notNull().default(0),
  reason: text("reason"),
  sentAt: timestamp("sent_at", { withTimezone: true }),
  nextTryAt: timestamp("next_try_at", { withTimezone: true }),
  lastTriedAt: timestamp("last_tried_at", { withTimezone: true }),
  tryUncounted: boolean("try_uncounted").notNull().default(false),
  /** When it was queued, the last time it was. */
  createdAt: created(),
}, (t) => [
  check("store_receipt_mail_status", sql`${t.status} in ('queued', 'sent', 'failed') and (${t.sentAt} is not null) = (${t.status} = 'sent')`),
  check("store_receipt_mail_reason_length", sql`${t.reason} is null or char_length(${t.reason}) <= 200`),
]);

/**
 * A line of an order: the size, for whom and the price, with the item's and size's words as they were when it was placed.
 * `for_name` is empty on a line bought in the public shop: who may collect it is store_buyer's, removed on its day.
 */
export const storeOrderLine = pgTable("store_order_line", {
  id: uuid("id").primaryKey().defaultRandom(),
  orderId: uuid("order_id").notNull().references(() => storeOrder.id, { onDelete: "restrict" }),
  optionId: uuid("option_id").notNull().references(() => storeOption.id, { onDelete: "restrict" }),
  itemName: text("item_name").notNull(),
  optionName: text("option_name").notNull(),
  forStudentId: uuid("for_student_id").references(() => student.id, { onDelete: "restrict" }).$type<AppStudentId>(),
  forName: text("for_name").notNull(),
  quantity: integer("quantity").notNull(),
  priceCents: integer("price_cents").notNull(),
  createdAt: created(),
}, (t) => [
  index("store_order_line_order_ix").on(t.orderId),
  check("store_order_line_quantity", sql`${t.quantity} between 1 and 20`),
  check("store_order_line_price", sql`${t.priceCents} >= 0`),
]);

/**
 * The Stripe store plugin's connection (src/plugins/stripe/, the store spec's slice P2): one row at most. `way` is how
 * it was connected: `own`, a key the club pasted from its own Stripe account, the only way the code writes since issue
 * #236 removed `relay` (through Boosters Rocket's shared Stripe app); the column and its check are kept as they were.
 * The club's key is sealed under `stripe:key`, and the signing secret of the webhook endpoint the portal made on the
 * account under `stripe:webhook`; neither is ever shown, returned by a view, logged or audited. `state_hash` and
 * `refusal` were the relay connect's, no longer written: a connect clears them.
 * `sales_tax` is the club's choice to have Stripe add sales tax to its orders (the store sales tax spec, slice T2). It
 * belongs to the account: a connect and Disconnect both leave it off.
 * Not keyed by a QuickBooks id. Kept (KEPT_TABLES): it is the connection, cleared by Disconnect.
 */
export const stripeConnection = pgTable("stripe_connection", {
  id: text("id").primaryKey().default("singleton"),
  way: text("way"),
  accountId: text("account_id"),
  accountName: text("account_name"),
  livemode: boolean("livemode"),
  keyCiphertext: text("key_ciphertext"),
  keyKeyId: text("key_key_id"),
  webhookEndpointId: text("webhook_endpoint_id"),
  webhookSecretCiphertext: text("webhook_secret_ciphertext"),
  webhookSecretKeyId: text("webhook_secret_key_id"),
  salesTax: boolean("sales_tax").notNull().default(false), // an Admin's choice: orders ask Stripe Tax for sales tax
  connectedAt: timestamp("connected_at", { withTimezone: true }),
  connectedBy: uuid("connected_by"),                 // staff_user.id
  stateHash: text("state_hash"),
  stateStaffUserId: uuid("state_staff_user_id"),     // staff_user.id
  stateExpiresAt: timestamp("state_expires_at", { withTimezone: true }),
  refusal: text("refusal"),
  refusalAt: timestamp("refusal_at", { withTimezone: true }),
  updatedAt: updated(),
}, (t) => [
  check("stripe_connection_singleton", sql`${t.id} = 'singleton'`),
  check("stripe_connection_way", sql`${t.way} IS NULL OR ${t.way} IN ('relay', 'own')`),
  check("stripe_connection_account", sql`${t.accountId} IS NULL OR ${t.accountId} ~ '^acct_[A-Za-z0-9]{1,64}$'`),
  // Connected means every part of it: the way, the account, its mode and the sealed key, together or not at all.
  check("stripe_connection_whole", sql`(${t.way} IS NULL) = (${t.accountId} IS NULL) AND (${t.way} IS NULL) = (${t.keyCiphertext} IS NULL)
    AND (${t.way} IS NULL) = (${t.livemode} IS NULL) AND (${t.keyCiphertext} IS NULL) = (${t.keyKeyId} IS NULL)`),
  check("stripe_connection_webhook", sql`(${t.webhookSecretCiphertext} IS NULL) = (${t.webhookSecretKeyId} IS NULL)
    AND (${t.webhookSecretCiphertext} IS NULL) = (${t.webhookEndpointId} IS NULL)`),
  check("stripe_connection_state", sql`(${t.stateHash} IS NULL) = (${t.stateExpiresAt} IS NULL) AND (${t.stateHash} IS NULL) = (${t.stateStaffUserId} IS NULL)`),
]);

/**
 * The Square store plugin's connection (src/plugins/square/, the store spec's slice P1): one row. How the portal connects
 * (`connect_mode`: through Boosters Rocket Connect, the relay, or the club's own Square app, whose application id and
 * sealed secret and webhook signature key are kept here), which Square (`environment`), a connect in progress (the
 * state's SHA-256, for whom and until when), and while connected the seller (`merchant_id`), the location its orders are
 * made at, and the sealed tokens. `merchant_name` and `location_name` are Square's text, drawn as text only.
 * `relay_forward_key` is the relay's public key for the notices it passes on from Square (base64url, 32 raw bytes).
 */
export const squareConnection = pgTable("square_connection", {
  id: text("id").primaryKey().default("singleton"),
  connectMode: text("connect_mode", { enum: ["relay", "own_app"] }).notNull().default("relay"),
  environment: text("environment", { enum: ["production", "sandbox"] }).notNull().default("production"),
  applicationId: text("application_id"),
  applicationSecretCiphertext: text("application_secret_ciphertext"),
  applicationSecretKeyId: text("application_secret_key_id"),
  webhookKeyCiphertext: text("webhook_key_ciphertext"),
  webhookKeyKeyId: text("webhook_key_key_id"),
  stateHash: text("state_hash"),
  stateMode: text("state_mode", { enum: ["relay", "own_app"] }),
  stateEnvironment: text("state_environment", { enum: ["production", "sandbox"] }),
  stateStaffUserId: uuid("state_staff_user_id"),
  stateExpiresAt: timestamp("state_expires_at", { withTimezone: true }),
  tokenMode: text("token_mode", { enum: ["relay", "own_app"] }),
  tokenEnvironment: text("token_environment", { enum: ["production", "sandbox"] }),
  merchantId: text("merchant_id"),
  merchantName: text("merchant_name"),
  locationId: text("location_id"),
  locationName: text("location_name"),
  accessTokenCiphertext: text("access_token_ciphertext"),
  accessTokenKeyId: text("access_token_key_id"),
  accessExpiresAt: timestamp("access_expires_at", { withTimezone: true }),
  refreshTokenCiphertext: text("refresh_token_ciphertext"),
  refreshTokenKeyId: text("refresh_token_key_id"),
  relayForwardKey: text("relay_forward_key"),
  connectedAt: timestamp("connected_at", { withTimezone: true }),
  connectedBy: uuid("connected_by"),                 // staff_user.id
  lastError: text("last_error"),                     // a fixed code, never Square's text
  lastErrorAt: timestamp("last_error_at", { withTimezone: true }),
  updatedAt: updated(),
}, (t) => [
  check("square_connection_singleton", sql`${t.id} = 'singleton'`),
  check("square_connection_tokens_together", sql`(${t.tokenMode} is null) = (${t.accessTokenCiphertext} is null) and (${t.tokenMode} is null) = (${t.merchantId} is null)`),
  check("square_connection_forward_key", sql`${t.relayForwardKey} is null or ${t.relayForwardKey} ~ '^[A-Za-z0-9_-]{43}$'`),
]);

/**
 * A Square payment link the portal made, for one store order (slice P1) or one dues payment (the online dues spec's slice
 * D3), never both: Square's order id (the `provider_ref` of either), the link's id (to close it), which of the portal's
 * records it is for, and the location and seller it was made at. A notice or a read-back
 * is believed only for an order named here, at the seller and location it was made at.
 */
export const squarePaymentLink = pgTable("square_payment_link", {
  squareOrderId: text("square_order_id").primaryKey(),
  paymentLinkId: text("payment_link_id").notNull(),
  orderId: uuid("order_id").references(() => storeOrder.id, { onDelete: "restrict" }),
  duesPaymentId: uuid("dues_payment_id").references(() => duesPayment.id, { onDelete: "restrict" }),
  merchantId: text("merchant_id").notNull(),
  locationId: text("location_id").notNull(),
  createdAt: created(),
}, (t) => [
  uniqueIndex("square_payment_link_order_uq").on(t.orderId),
  uniqueIndex("square_payment_link_dues_uq").on(t.duesPaymentId),
  check("square_payment_link_one_use", sql`(${t.orderId} is null) <> (${t.duesPaymentId} is null)`),
]);

/**
 * The QuickBooks product (a `qbo_item`) each item of the portal's own store sells to (the store spec, slice P3): one
 * line of the order's invoice carries it. QuickBooks' own: in the company the roster was read from (`realm_id`), and
 * cleared when a different company is connected (src/plugins/quickbooks/store/company-change.ts). The QuickBooks plugin's.
 * Kept after the store moves into QuickBooks (section 9.5), when no new one is written: an order placed just before
 * still finds its product.
 */
export const qboStoreItem = pgTable("qbo_store_item", {
  itemId: uuid("item_id").primaryKey().references(() => storeItem.id, { onDelete: "restrict" }),
  itemQboId: text("item_qbo_id").notNull(),
  realmId: text("realm_id").notNull(),
  updatedAt: updated(),
});

/** Where a store order's QuickBooks invoice stands (src/plugins/quickbooks/store/writes.ts). */
const STORE_INVOICE_STATES = ["being_invoiced", "invoiced", "paid", "being_voided", "voided", "refused", "stuck", "ended"] as const;
export type StoreInvoiceState = (typeof STORE_INVOICE_STATES)[number];

/**
 * A store order paid through QuickBooks (the store spec, slice P3): one invoice on the family's own customer, its lines
 * the order's. `order_id` is the order the core made from the session's family's bag, and `family_id` that order's
 * family, never a value from a page. What it bills is QuickBooks': the customer, the invoice, its version, its Pay
 * online link (`pay_url`, https only) and the company (`realm_id`). `flag` is for the treasurer: something was paid on
 * an invoice the portal would have voided, it is gone from the customer's invoices, it landed on another customer, or an
 * invoice whose total isn't its order's was paid before it could be voided.
 * A change of company ends a live one (`ended`), its invoice left in the old company's books.
 */
export const qboStoreInvoice = pgTable("qbo_store_invoice", {
  orderId: uuid("order_id").primaryKey().references(() => storeOrder.id, { onDelete: "restrict" }),
  familyId: uuid("family_id").notNull().references(() => family.id, { onDelete: "restrict" }).$type<AppFamilyId>(),
  customerQboId: text("customer_qbo_id").notNull(),
  realmId: text("realm_id").notNull(),
  state: text("state", { enum: STORE_INVOICE_STATES }).notNull(),
  invoiceQboId: text("invoice_qbo_id"),
  invoiceSyncToken: text("invoice_sync_token"),
  payUrl: text("pay_url"),
  flag: text("flag", { enum: ["missing", "part_paid", "void_refused", "other_customer", "wrong_total"] }),
  lastCode: text("last_code"),
  createdAt: created(),
  updatedAt: updated(),
}, (t) => [
  index("qbo_store_invoice_state_ix").on(t.state),
  check("qbo_store_invoice_made", sql`${t.state} in ('being_invoiced', 'refused', 'stuck', 'ended', 'voided') or ${t.invoiceQboId} is not null`),
  check("qbo_store_invoice_pay_url", sql`${t.payUrl} is null or (${t.payUrl} like 'https://%' and char_length(${t.payUrl}) <= 2000)`),
]);

/**
 * What a guardian wrote about one student for trips (docs/superpowers/specs/2026-12-21-health-details-design.md): one
 * row a student, sealed as one value bound to the student and the family (src/lib/student-health/seal.ts), so the
 * database alone says only that a guardian answered, and when. `version` is new at every save, so a save made from an
 * older one is refused. Deleted, never closed: when the student is made inactive or moves family, on the club's date,
 * and when a guardian asks (src/lib/student-health/delete.ts).
 */
export const studentHealth = pgTable("student_health", {
  studentId: uuid("student_id").primaryKey().references(() => student.id, { onDelete: "restrict" }).$type<AppStudentId>(),
  familyId: uuid("family_id").notNull().references(() => family.id, { onDelete: "restrict" }).$type<AppFamilyId>(),
  detailsCiphertext: text("details_ciphertext").notNull(),
  detailsKeyId: text("details_key_id").notNull(),
  checkedAt: timestamp("checked_at", { withTimezone: true }).notNull(),
  checkedBy: uuid("checked_by").notNull().references(() => parent.id, { onDelete: "restrict" }),
  version: uuid("version").notNull(),
  createdAt: created(),
  updatedAt: updated(),
}, (t) => [index("student_health_family_ix").on(t.familyId)]);

/** The staff an Admin named to read students' health details: a list of people, not a permission, so no role and no Admin has it unasked. Taking one off deletes the row. */
export const healthReader = pgTable("health_reader", {
  staffUserId: uuid("staff_user_id").primaryKey().references(() => staffUser.id, { onDelete: "restrict" }),
  addedBy: uuid("added_by").notNull().references(() => staffUser.id, { onDelete: "restrict" }),
  addedAt: timestamp("added_at", { withTimezone: true }).notNull().defaultNow(),
});

/** A trip sheet a reader printed: who, when, for which trip and students, and when its copies were destroyed. It holds none of the details. */
export const healthSheet = pgTable("health_sheet", {
  id: uuid("id").primaryKey().defaultRandom(),
  tripName: text("trip_name").notNull(),
  tripOn: date("trip_on").notNull(),
  tripEndsOn: date("trip_ends_on").notNull(),
  studentIds: uuid("student_ids").array().notNull(),
  printedBy: uuid("printed_by").notNull().references(() => staffUser.id, { onDelete: "restrict" }),
  printedAt: timestamp("printed_at", { withTimezone: true }).notNull().defaultNow(),
  destroyedAt: timestamp("destroyed_at", { withTimezone: true }),
  destroyedBy: uuid("destroyed_by").references(() => staffUser.id, { onDelete: "restrict" }),
}, (t) => [
  check("health_sheet_days", sql`${t.tripEndsOn} >= ${t.tripOn}`),
  check("health_sheet_destroyed", sql`(${t.destroyedAt} is null) = (${t.destroyedBy} is null)`),
]);

/**
 * A public calendar from outside the club, a school's or a district's (the outside calendars plugin's:
 * docs/superpowers/specs/2026-12-21-outside-calendars-design.md, section 7). Its address is sealed, since a school's may
 * carry a token; pages, Health and the audit log name its host alone. `shown_at` null: families see none of it.
 * `failures` counts the reads failed in a row and `last_code` says why the last one did (src/plugins/outside-calendars/job.ts).
 */
export const outsideCalendar = pgTable("outside_calendar", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  addressCiphertext: text("address_ciphertext").notNull(),
  addressKeyId: text("address_key_id").notNull(),
  host: text("host").notNull(),
  shownAt: timestamp("shown_at", { withTimezone: true }),
  triedAt: timestamp("tried_at", { withTimezone: true }),
  readAt: timestamp("read_at", { withTimezone: true }),
  failures: integer("failures").notNull().default(0),
  lastCode: text("last_code"),
  eventsFound: integer("events_found").notNull().default(0),
  eventsLeftOff: integer("events_left_off").notNull().default(0),
  addedBy: uuid("added_by").notNull().references(() => staffUser.id, { onDelete: "restrict" }),
  createdAt: created(),
  updatedAt: updated(),
}, (t) => [
  check("outside_calendar_name_length", sql`char_length(${t.name}) between 1 and 120`),
  check("outside_calendar_counts", sql`${t.failures} >= 0 and ${t.eventsFound} >= 0 and ${t.eventsLeftOff} >= 0`),
  check("outside_calendar_code_while_failing", sql`(${t.failures} = 0) = (${t.lastCode} is null)`),
]);

/**
 * The portal's copy of an outside calendar's events, on the club's clock and in plain text: a cache, replaced whole at
 * each read. `key` is a hash of the calendar, the event's id in the file and a repeat's original start, so an event
 * keeps its page's address when it is renamed or moved. A timed event may have no end; a title may be empty.
 */
export const outsideCalendarEvent = pgTable("outside_calendar_event", {
  key: text("key").primaryKey(),
  calendarId: uuid("calendar_id").notNull().references(() => outsideCalendar.id, { onDelete: "cascade" }),
  title: text("title").notNull(),
  place: text("place").notNull(),
  details: text("details").notNull(),
  startsOn: date("starts_on", { mode: "string" }).notNull(),
  endsOn: date("ends_on", { mode: "string" }).notNull(),
  allDay: boolean("all_day").notNull(),
  startsAt: time("starts_at"),
  endsAt: time("ends_at"),
  cancelled: boolean("cancelled").notNull(),
}, (t) => [
  index("outside_calendar_event_calendar_ix").on(t.calendarId, t.startsOn),
  check("outside_calendar_event_days", sql`${t.endsOn} >= ${t.startsOn}`),
  check("outside_calendar_event_times", sql`(${t.allDay} and ${t.startsAt} is null and ${t.endsAt} is null) or (not ${t.allDay} and ${t.startsAt} is not null and (${t.endsAt} is not null or ${t.endsOn} = ${t.startsOn}))`),
]);

/** A title staff leave out of an outside calendar: every event of that calendar with it is hidden from families (slice 2). */
export const outsideCalendarLeftOut = pgTable("outside_calendar_left_out", {
  calendarId: uuid("calendar_id").notNull().references(() => outsideCalendar.id, { onDelete: "cascade" }),
  title: text("title").notNull(),
  createdAt: created(),
}, (t) => [primaryKey({ columns: [t.calendarId, t.title] })]);

/** Where a parent's ask for another guardian stands (src/lib/parents/guardian-requests.ts). */
export const GUARDIAN_REQUEST_STATES = ["waiting", "added", "declined", "taken_back"] as const;
export type GuardianRequestState = (typeof GUARDIAN_REQUEST_STATES)[number];

/**
 * A parent's ask for another guardian of their family (docs/superpowers/specs/2026-12-21-guardian-requests-design.md):
 * the family and who asked, both the session's, and the name and address they typed. It gives nobody anything: staff
 * add the person (addGuardian()) or decline, or the parent takes it back. `note` is staff's, about a decline, and is
 * never sent to a parent. The clean-up deletes one 90 days after it was answered or taken back; a waiting one stays.
 * Nothing here is keyed by a QuickBooks id: a change of company clears nothing.
 */
export const guardianRequest = pgTable("guardian_request", {
  id: uuid("id").primaryKey().defaultRandom(),
  familyId: uuid("family_id").notNull().references(() => family.id, { onDelete: "restrict" }).$type<AppFamilyId>(),
  askedBy: uuid("asked_by").notNull().references(() => parent.id, { onDelete: "restrict" }),
  name: text("name").notNull(),
  email: text("email").notNull(), // as normalizeEmail() leaves it
  state: text("state", { enum: GUARDIAN_REQUEST_STATES }).notNull().default("waiting"),
  note: text("note"),
  answeredBy: uuid("answered_by").references(() => staffUser.id, { onDelete: "restrict" }),
  answeredAt: timestamp("answered_at", { withTimezone: true }), // when it stopped waiting, taken back included
  createdAt: created(),
}, (t) => [
  uniqueIndex("guardian_request_waiting_uq").on(t.familyId, t.askedBy, t.email).where(sql`${t.state} = 'waiting'`),
  index("guardian_request_asked_ix").on(t.familyId, t.askedBy, t.createdAt),
  index("guardian_request_state_ix").on(t.state, t.createdAt),
  check("guardian_request_state", sql`${t.state} in ('waiting', 'added', 'declined', 'taken_back')`),
  check("guardian_request_name_length", sql`char_length(${t.name}) between 1 and 100`),
  check("guardian_request_email_length", sql`char_length(${t.email}) between 3 and 320`),
  check("guardian_request_answered_at", sql`(${t.state} = 'waiting') = (${t.answeredAt} is null)`),
  check("guardian_request_answered_by", sql`(${t.state} in ('added', 'declined')) = (${t.answeredBy} is not null)`),
  check("guardian_request_note", sql`${t.note} is null or ${t.state} = 'declined'`),
  check("guardian_request_note_length", sql`${t.note} is null or char_length(${t.note}) between 1 and 500`),
]);

/**
 * An address someone asked to register with (docs/superpowers/specs/2026-12-21-family-registration-design.md, section
 * 5): the keyed hash of the link mailed to it, never the link. Read before sign-in, by that hash alone. A press of Send
 * uses up every link the address still has. The clean-up deletes a row a day after its link stops working.
 */
export const registrationAsk = pgTable("registration_ask", {
  id: uuid("id").primaryKey().defaultRandom(),
  email: text("email").notNull(), // as normalizeEmail() leaves it
  tokenHash: text("token_hash").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  usedAt: timestamp("used_at", { withTimezone: true }),
  createdAt: created(),
}, (t) => [
  uniqueIndex("registration_ask_token_uq").on(t.tokenHash),
  index("registration_ask_email_ix").on(t.email),
  index("registration_ask_expires_ix").on(t.expiresAt),
  check("registration_ask_email_length", sql`char_length(${t.email}) between 3 and 320`),
]);

/** Where a new family's registration stands (src/lib/registration/). */
export const REGISTRATION_STATES = ["waiting", "added", "declined", "closed"] as const;
export type RegistrationState = (typeof REGISTRATION_STATES)[number];

/**
 * A family that isn't in the portal, as one of its guardians typed it: `email` was confirmed by the link mailed to it,
 * `other_email` was not. It is nobody's record until staff press Add. `family_id` is the family that press made, written
 * in the transaction that made it, so an add stopped part way (books that take their time) carries on without making
 * anyone twice, and `own_guardian_id` and `other_guardian_id` the guardian rows it opened for the two addresses; the
 * registration waits until its students and guardians are added too. `note` is staff's, about a
 * decline, and is never sent. The clean-up deletes one 30 days after it was answered; a waiting one stays. Nothing here
 * is keyed by a QuickBooks id: a change of company clears nothing.
 */
export const registration = pgTable("registration", {
  id: uuid("id").primaryKey().defaultRandom(),
  email: text("email").notNull(), // as normalizeEmail() leaves it
  name: text("name").notNull(),
  familyName: text("family_name").notNull(),
  otherName: text("other_name"),
  otherEmail: text("other_email"),
  state: text("state", { enum: REGISTRATION_STATES }).notNull().default("waiting"),
  familyId: uuid("family_id").references(() => family.id, { onDelete: "restrict" }).$type<AppFamilyId>(),
  ownGuardianId: uuid("own_guardian_id").references(() => guardian.id, { onDelete: "set null" }),
  otherGuardianId: uuid("other_guardian_id").references(() => guardian.id, { onDelete: "set null" }),
  note: text("note"),
  answeredBy: uuid("answered_by").references(() => staffUser.id, { onDelete: "restrict" }),
  answeredAt: timestamp("answered_at", { withTimezone: true }),
  createdAt: created(),
}, (t) => [
  index("registration_state_ix").on(t.state, t.createdAt),
  check("registration_state", sql`${t.state} in ('waiting', 'added', 'declined', 'closed')`),
  check("registration_email_length", sql`char_length(${t.email}) between 3 and 320`),
  check("registration_name_length", sql`char_length(${t.name}) between 1 and 100`),
  check("registration_family_name_length", sql`char_length(${t.familyName}) between 1 and 100`),
  check("registration_other", sql`(${t.otherName} is null) = (${t.otherEmail} is null)`),
  check("registration_other_name_length", sql`${t.otherName} is null or char_length(${t.otherName}) between 1 and 100`),
  check("registration_other_email_length", sql`${t.otherEmail} is null or char_length(${t.otherEmail}) between 3 and 320`),
  check("registration_answered", sql`(${t.state} = 'waiting') = (${t.answeredAt} is null) and (${t.state} = 'waiting') = (${t.answeredBy} is null)`),
  check("registration_family", sql`(${t.state} <> 'added' or ${t.familyId} is not null) and (${t.state} <> 'declined' or ${t.familyId} is null)`),
  check("registration_note", sql`${t.note} is null or (${t.state} = 'declined' and char_length(${t.note}) between 1 and 500)`),
]);

/** A student a registration names, in the order typed, and the student staff's add made of it (`student_id`, written as it is made). */
export const registrationStudent = pgTable("registration_student", {
  registrationId: uuid("registration_id").notNull().references(() => registration.id, { onDelete: "cascade" }),
  position: integer("position").notNull(),
  name: text("name").notNull(),
  studentId: uuid("student_id").references(() => student.id, { onDelete: "restrict" }).$type<AppStudentId>(),
}, (t) => [
  primaryKey({ columns: [t.registrationId, t.position] }),
  check("registration_student_position", sql`${t.position} between 1 and 8`),
  check("registration_student_name_length", sql`char_length(${t.name}) between 1 and 100`),
]);

/**
 * Club files (docs/superpowers/specs/2026-12-22-club-files-design.md): the short list of papers families can open all
 * season, such as the handbook, its bytes in the database so a backup carries them. `audience` is who a file is for,
 * every family or the groups in `club_file_group`, fixed once it is added. `name` is what families see,
 * typed by staff; `type` is what the bytes are (src/lib/files/types.ts). `position` is the place in the one list, from 1
 * at the top. `revision` goes up with each new copy and each change of name, so a press from a page that is out of date
 * is refused. A new copy replaces the bytes in the same row, the old ones gone; Remove deletes the row.
 */
export const clubFile = pgTable("club_file", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  type: text("type", { enum: FILE_TYPES }).notNull(),
  size: integer("size").notNull(),
  bytes: bytes("bytes").notNull(),
  audience: text("audience", { enum: ["everyone", "groups"] }).notNull().default("everyone"),
  position: integer("position").notNull(),
  revision: integer("revision").notNull().default(1),
  addedBy: uuid("added_by").notNull().references(() => staffUser.id, { onDelete: "restrict" }),
  addedAt: timestamp("added_at", { withTimezone: true }).notNull().defaultNow(),
  replacedBy: uuid("replaced_by").references(() => staffUser.id, { onDelete: "restrict" }),
  replacedAt: timestamp("replaced_at", { withTimezone: true }),
}, (t) => [
  check("club_file_name_length", sql`char_length(${t.name}) between 1 and 120`),
  check("club_file_size", sql`${t.size} between 1 and 10485760`),
  check("club_file_position", sql`${t.position} >= 1`),
  check("club_file_revision", sql`${t.revision} >= 1`),
  check("club_file_replaced_by_with_at", sql`(${t.replacedBy} is null) = (${t.replacedAt} is null)`),
]);

/**
 * The groups a club file with `audience = 'groups'` is for, gone with the file. Which families that is is never stored:
 * it is read from the groups as they are now, by src/lib/files/club-audience.ts.
 */
export const clubFileGroup = pgTable("club_file_group", {
  fileId: uuid("file_id").notNull().references(() => clubFile.id, { onDelete: "cascade" }),
  groupId: uuid("group_id").notNull().references(() => clubGroup.id, { onDelete: "restrict" }),
  createdAt: created(),
}, (t) => [uniqueIndex("club_file_group_uq").on(t.fileId, t.groupId), index("club_file_group_group_ix").on(t.groupId)]);

/**
 * A sort of thing the club lends to students: "Marching jacket", "Trombone"
 * (docs/superpowers/specs/2026-12-22-lent-items-design.md, section 6; docs/agents/lent-items.md). One active item of a
 * name, case ignored. One that was ever lent is retired (`active` false), never deleted.
 */
export const lentItem = pgTable("lent_item", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  sort: text("sort", { enum: LENT_SORTS }).notNull(),
  belongsTo: text("belongs_to", { enum: LENT_OWNERS }).notNull(),
  replacementCents: integer("replacement_cents"),   // what one costs to replace, for staff; null when they don't know
  active: boolean("active").notNull().default(true),
  createdAt: created(),
  updatedAt: updated(),
}, (t) => [
  uniqueIndex("lent_item_active_name_uq").on(sql`lower(${t.name})`).where(sql`${t.active}`),
  check("lent_item_name_length", sql`char_length(${t.name}) between 1 and 60`),
  check("lent_item_sort", sql`${t.sort} in ('uniform', 'instrument', 'other')`),
  check("lent_item_belongs_to", sql`${t.belongsTo} in ('club', 'school')`),
  check("lent_item_replacement_cents", sql`${t.replacementCents} > 0`),
]);

/**
 * One piece of an item, by its number: jacket 114. A number is text and is there once in an item, case ignored, a
 * retired piece's too. Whether a piece is lent is read from its open loan and never stored here: `state` says only
 * whether it may be lent. The note is for staff.
 */
export const lentPiece = pgTable("lent_piece", {
  id: uuid("id").primaryKey().defaultRandom(),
  itemId: uuid("item_id").notNull().references(() => lentItem.id, { onDelete: "restrict" }),
  number: text("number").notNull(),
  size: text("size"),
  serialNumber: text("serial_number"),
  staffNote: text("staff_note"),
  state: text("state", { enum: LENT_STATES }).notNull().default("ready"),
  createdAt: created(),
  updatedAt: updated(),
}, (t) => [
  uniqueIndex("lent_piece_item_number_uq").on(t.itemId, sql`lower(${t.number})`),
  check("lent_piece_number_length", sql`char_length(${t.number}) between 1 and 20`),
  check("lent_piece_state", sql`${t.state} in ('ready', 'set_aside', 'lost', 'retired')`),
]);

/**
 * One piece with one student, from the day it is handed out until the loan ends. Open while `ended_on` is null, and a
 * piece has one open loan at most. It names the student, so one who moves family takes it along. Kept for good, an
 * undone one too.
 */
export const lentLoan = pgTable("lent_loan", {
  id: uuid("id").primaryKey().defaultRandom(),
  pieceId: uuid("piece_id").notNull().references(() => lentPiece.id, { onDelete: "restrict" }),
  studentId: uuid("student_id").notNull().references(() => student.id, { onDelete: "restrict" }).$type<AppStudentId>(),
  lentOn: date("lent_on", { mode: "string" }).notNull(),
  backBy: date("back_by", { mode: "string" }),
  lentBy: uuid("lent_by").notNull().references(() => staffUser.id, { onDelete: "restrict" }),
  endedOn: date("ended_on", { mode: "string" }),
  endedHow: text("ended_how", { enum: ["returned", "lost", "undone"] }),
  endedBy: uuid("ended_by").references(() => staffUser.id, { onDelete: "restrict" }),
  createdAt: created(),
  updatedAt: updated(),
}, (t) => [
  uniqueIndex("lent_loan_open_piece_uq").on(t.pieceId).where(sql`${t.endedOn} is null`),
  index("lent_loan_piece_ix").on(t.pieceId),
  index("lent_loan_student_ix").on(t.studentId),
  check("lent_loan_ended_together", sql`(${t.endedOn} is null) = (${t.endedHow} is null) and (${t.endedOn} is null) = (${t.endedBy} is null)`),
  check("lent_loan_ended_how", sql`${t.endedHow} in ('returned', 'lost', 'undone')`),
]);

/**
 * Something the club ran, and what it raised (docs/superpowers/specs/2026-12-22-fundraising-credit-design.md, section 4;
 * docs/agents/fundraising.md). `way`: how its credit was given, written with it and true while any of it is live. What was given is its credits,
 * never stored here, and what is over stays with the club.
 */
export const fundraiser = pgTable("fundraiser", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  heldOn: date("held_on", { mode: "string" }).notNull(),
  raisedCents: integer("raised_cents").notNull(),
  way: text("way", { enum: FUNDRAISER_WAYS }).notNull().default("equal"),
  addedBy: uuid("added_by").notNull().references(() => staffUser.id, { onDelete: "restrict" }),
  createdAt: created(),
  updatedAt: updated(),
}, (t) => [
  check("fundraiser_name_length", sql`char_length(${t.name}) between 1 and 60`),
  check("fundraiser_raised", sql`${t.raisedCents} between 1 and 100000000`),
  check("fundraiser_way", sql`${t.way} in ('equal', 'family')`),
]);

/**
 * An amount of a fundraiser given to a family, with the student the share was counted for, if any. The balance is the
 * family's, whoever it was counted for, and is worked out from these and the uses (src/lib/fundraising/standings.ts),
 * never stored. `taken_back_cents` is what staff returned to the club: a credit taken back in full is no longer live, and
 * a fundraiser has one live credit at most for each family or student. Kept for good.
 */
export const fundraisingCredit = pgTable("fundraising_credit", {
  id: uuid("id").primaryKey().defaultRandom(),
  fundraiserId: uuid("fundraiser_id").notNull().references(() => fundraiser.id, { onDelete: "restrict" }),
  familyId: uuid("family_id").notNull().references(() => family.id, { onDelete: "restrict" }).$type<AppFamilyId>(),
  studentId: uuid("student_id").references(() => student.id, { onDelete: "restrict" }).$type<AppStudentId>(),
  cents: integer("cents").notNull(),
  givenBy: uuid("given_by").notNull().references(() => staffUser.id, { onDelete: "restrict" }),
  takenBackCents: integer("taken_back_cents").notNull().default(0),
  takenBackAt: timestamp("taken_back_at", { withTimezone: true }),
  takenBackBy: uuid("taken_back_by").references(() => staffUser.id, { onDelete: "restrict" }),
  createdAt: created(),
}, (t) => [
  uniqueIndex("fundraising_credit_live_student_uq").on(t.fundraiserId, t.studentId).where(sql`student_id is not null and taken_back_cents < cents`),
  uniqueIndex("fundraising_credit_live_family_uq").on(t.fundraiserId, t.familyId).where(sql`student_id is null and taken_back_cents < cents`),
  index("fundraising_credit_fundraiser_ix").on(t.fundraiserId),
  index("fundraising_credit_family_ix").on(t.familyId),
  index("fundraising_credit_student_ix").on(t.studentId),
  check("fundraising_credit_cents", sql`${t.cents} > 0 and ${t.takenBackCents} between 0 and ${t.cents}`),
  check("fundraising_credit_taken_back_together", sql`(${t.takenBackCents} > 0) = (${t.takenBackAt} is not null) and (${t.takenBackAt} is null) = (${t.takenBackBy} is null)`),
]);

/**
 * Credit used on a payment requirement: whose balance it came from (`family_id`) and the family or one student it came
 * off for (exactly one of the two). It stays with the student's payment when they move family, so `family_id` may then
 * be another family than the student's, which no parent is told. Only `used` counts toward the payment; every state but
 * `put_back` counts against the balance. `waiting` and `stuck` are for QuickBooks (slice F3). Kept for good, and it keeps
 * the requirement from being deleted.
 */
export const fundraisingUse = pgTable("fundraising_use", {
  id: uuid("id").primaryKey().defaultRandom(),
  familyId: uuid("family_id").notNull().references(() => family.id, { onDelete: "restrict" }).$type<AppFamilyId>(),
  requirementId: uuid("requirement_id").notNull().references(() => requirement.id, { onDelete: "restrict" }),
  forFamilyId: uuid("for_family_id").references(() => family.id, { onDelete: "restrict" }).$type<AppFamilyId>(),
  forStudentId: uuid("for_student_id").references(() => student.id, { onDelete: "restrict" }).$type<AppStudentId>(),
  cents: integer("cents").notNull(),
  state: text("state", { enum: USE_STATES }).notNull(),
  usedBy: uuid("used_by").notNull().references(() => staffUser.id, { onDelete: "restrict" }),
  putBackAt: timestamp("put_back_at", { withTimezone: true }),
  putBackBy: uuid("put_back_by").references(() => staffUser.id, { onDelete: "restrict" }),
  createdAt: created(),
}, (t) => [
  index("fundraising_use_family_ix").on(t.familyId),
  index("fundraising_use_requirement_ix").on(t.requirementId),
  index("fundraising_use_for_family_ix").on(t.forFamilyId),
  index("fundraising_use_for_student_ix").on(t.forStudentId),
  check("fundraising_use_one_subject", sql`num_nonnulls(${t.forFamilyId}, ${t.forStudentId}) = 1 and (${t.forFamilyId} is null or ${t.forFamilyId} = ${t.familyId})`),
  check("fundraising_use_cents", sql`${t.cents} > 0`),
  check("fundraising_use_state", sql`${t.state} in ('waiting', 'used', 'put_back', 'stuck')`),
  check("fundraising_use_put_back_together", sql`(${t.state} = 'put_back') = (${t.putBackAt} is not null) and (${t.putBackAt} is null) = (${t.putBackBy} is null)`),
]);
