# Students' health details for trips — design

**Status:** approved by the owner on 2026-12-21, with every recommendation in section 13, built on 2026-12-22 (issue #306), all five slices. `docs/agents/student-health.md` describes the code.
**Asked for by:** the owner, on 2026-12-21 (issue #261, question 3; issue #270).
**Mock:** `design/mocks/health-details/index.html` (open it from a checkout).
**Overrides:** "medical forms" in the lists of what isn't in v1 (`PRODUCT.md`, and section 2 of the v1 spec).
**It may be built before a lawyer has answered section 9, but no family uses it until then.** The switch in section 3 holds the portal to that.
**Not for the pilot:** #204 waits for none of this.

Words used here. **Health details** are what a guardian enters for one student. A **reader** is a staff member an Admin
has named to see them. A **trip sheet** is the printed page a chaperone carries.

## 1. What it is, and what it isn't

A guardian enters what a chaperone would need in an emergency. A few named staff can read it, and print it for one trip.
On one date a year, the portal deletes all of it.

It isn't a signed form: signed forms are kept for good, and these must not be. It isn't permission to treat a
student, which is a form with a lawyer's words. It isn't a medical record, and nothing in the portal says "HIPAA".

## 2. What is asked

| Asked, for each student | How |
| --- | --- |
| Allergies, and what to do | Words, up to 1,000 characters |
| Medicines they take | Words, up to 1,000 characters |
| Anything else a chaperone should know | Words, up to 1,000 characters |
| Emergency contacts, one or two | Name, how they know the student, phone |

The guardian either writes in at least one of the first three or ticks **Maya has no allergies, medicines or anything
else to tell**. Both at once is refused, and nothing typed is lost: "You ticked nothing to tell, but wrote something
below. Clear one of them." One emergency contact is required.

An empty box is never shown as "none", because a chaperone could take that for "no medicines". Readers and the printed
sheet say "Left blank by the family", or "The family says there is nothing to tell."

Left out on purpose: date of birth, insurance numbers, doctors, diagnoses by name, vaccinations, photos and files.
Each would make a leak worse and help a chaperone little. A guardian can still type any of them, so the page says
"Write only what a chaperone needs to know."

## 3. Turning it on

A new Settings item, **Student health details** (Settings has a **Health** page already, about the portal itself),
changed only by an Admin (`Settings.StudentHealth.ReadWrite`, in `ADMIN_ONLY`). It is
off for every club. Turning it on takes three things on one page:

1. A tick: "A lawyer has answered the club's questions about keeping health details." Who ticked it, and when, is kept.
2. **Delete all health details on**: a date in the next 12 months. A season has no end date in the portal, only its steps do, so the club gives one. By it: "Health details also turn off that day, until an Admin picks a new date."
3. At least one reader.

Turning it off deletes them all, after a `ConfirmDialog`: "This deletes every student's health details now. Families
would have to enter them again."

## 4. Who can see them

- **Every guardian of the family who has a sign-in.** Separated parents may share a family.
- **Readers.** An Admin names each by name on the Settings page. No role holds it, and being an Admin isn't enough.
- **Chaperones who are handed a trip sheet.** Each sees every student on that sheet.

The guardian's page says all three before the first box: "Write only what a chaperone needs to know. Staff the club has
named, chaperones on a trip, and every guardian with a sign-in for your family can see it."

This is a list of people (`health_reader`), not a permission: an Admin holds every permission
(`effectivePermissions()`), and a role gives one to whoever joins it later. An Admin can name themselves. That is
audited, and every other Admin is emailed when a reader is added. In a club with one Admin nobody gets that email, and
the audit log is the only trace.

A reader who is no longer active staff can't read, and is dropped from the list. Readers have a menu entry, and
everyone else gets Not found.

## 5. The screens

**Parent.** On Family, each student has a row, **Health details**: "Not added yet", or "Checked January 14". Its page has
the fields in section 2, then **Save Maya's health details**. A saved page shows the details, with **Confirm
Maya's details are still right**, which only moves the date. If another guardian saved first, the save is refused and
says so, with the typed words kept. Home shows one line, "Add Maya's health details", until they are added. It never
says what they hold.

**Readers, Students' health details** (`/staff/student-health`). The active students by name, each with "Added" or "Not added yet" and
the day a guardian last checked them. It never shows who has an allergy, nor who has nothing to tell. A name opens
that student's page. An audit row is written before anything is read.

**Readers, a trip sheet.** **Print a trip sheet** opens a `Drawer`: a calendar event, which fills in the students of its
groups, or students picked one by one. It says "Everyone who holds this sheet can read every student on it. Print one
for each chaperone's group." The page that prints has one block for each student, those with nothing to tell
or not added included, each marked so. Its head names the trip, who printed it and when, and says "Destroy this after
the trip."

Phones often have no signal on the road, so paper is the plan. The portal keeps nothing on a phone for offline use.

**After the trip.** Each printed sheet is a row under **Printed trip sheets**. From the day after the trip it has the
button **Mark this sheet destroyed**, with a `ConfirmDialog`: "Only press this once every copy is destroyed." From
that day until it is pressed, the reader's staff home says "1 trip sheet to destroy".

## 6. How it is kept

| Table | What it holds |
| --- | --- |
| `student_health` | One row for each student: `student_id`, `family_id`, the details sealed as one value, `checked_at`, `checked_by`, `version` |
| `health_reader` | `staff_user_id`, `added_by`, `added_at`. Taking a reader off deletes the row; the audit log keeps the history |
| `health_sheet` | A printed sheet: who, when, the trip's name and day, the students' ids, `destroyed_at`. No details |

- **Sealed** with `secretBox()`, bound to the student and the family. A row moved to another student can't be opened. A changed server key is handled as for authenticator apps: the worker seals each row again.
- **"Nothing to tell" is sealed too.** Without the key, the database says only that a guardian answered, and when.
- **Audit rows name the student and never the details**, not even which field changed: `health.save`, `health.check`, `health.read`, `health.sheet.print`, `health.sheet.destroyed`, `health.delete`, `health.reader.add`, `health.reader.remove`, `settings.health.change`.

### When they are deleted

| What happens | Then |
| --- | --- |
| The club's date comes | The worker deletes every row that night, turns the switch off and tells the Admins. Turning it on again asks for a new date |
| A student is made inactive | Deleted in the same transaction |
| A student moves family | Deleted in the same transaction. The new family adds its own, and the old one keeps nothing |
| A guardian is removed | Kept: they are the family's. The removed guardian can no longer open them |
| A guardian presses **Delete Maya's health details** | Deleted at once, after a dialog: "This deletes them from the portal now. Printed sheets and the club's backups may still hold a copy." |

The staff screens that make a student inactive or move one say, while this is on: "Any health details for this student
are deleted." They say it for every student, so it never gives away who has some.

**Backups.** A deleted row stays, sealed, in backups made before. A club keeps the newest 14 nightly copies unless it
chose otherwise (1 to 60), and the portal never deletes a copy kept off-site: the storage's own rule does. The key that
opens the rows is not in a backup. After a restore the worker deletes again whatever is past the date, but details
deleted for another reason come back with the rest of that day. The restore runbook gets a line on it.

## 7. Where they never go

Mail, push, the calendar and its feed, QuickBooks or any plugin, the audit log, exports, messages, search, logs, error
reports, and any page but the four in section 5. No plugin slot is given them. Every one of those pages is `no-store`.

Tests hold this:

- `seedTwoFamilies()` gives each family health details as markers, and `parent-isolation.test.ts` fails any page of another family that shows one.
- The staff modules join `STAFF_ONLY_IMPORTS`. The parent's own reader takes the family from the session and joins the student to it (`studentsStillIn()`).
- A new test looks for the markers in every mail, audit row and log line made while saving, reading and printing.
- An Admin who isn't a reader gets Not found on every page, and is refused by every action.

## 8. If something leaks

A new runbook page, written with the lawyer's answers: read who opened what in the audit log; turn the
switch off, which deletes everything, once the lawyer agrees nothing must be kept; and tell families, by when and in what words. Sealing helps with a stolen database or a stolen
backup. It doesn't help with a stolen server, which holds the key, a reader's open screen, or a lost sheet of paper.

## 9. Questions only a lawyer can answer

| # | Question | What the answer could change |
| --- | --- | --- |
| 1 | Does the club act for the school when it collects these, so that FERPA and district rules apply? | Who may be a reader; whether the school must agree first |
| 2 | Which state laws apply to the club, and what must it do after a leak? | Section 8, and whether a club may turn this on at all |
| 3 | How long must a medical release be kept, and may the details be deleted sooner? | The delete date and section 6 |
| 4 | Is a parent's electronic consent to treatment accepted by hospitals in the states the club travels to? | Whether the club's treatment form can be signed in the portal (#266) or stays on paper |
| 5 | What duty does a volunteer take on by holding these details? | Who is named a reader, and the words on the trip sheet |
| 6 | Does the club's insurance cover it? | Whether the club turns this on |

The answers are the club's, not the product's: each club asks its own lawyer. The setting's page links to these
questions in the public documentation.

## 10. Slices

1. **The setting and the readers:** the switch with its three needs, `health_reader`, the email to other Admins.
2. **The guardian's page:** `student_health`, Save, Confirm, Delete, the row on Family and the line on Home.
3. **Readers' pages:** the list, a student's page, their audit rows.
4. **Trip sheets:** the Drawer, the printed page, Mark this sheet destroyed, the staff home's line.
5. **Deleting:** the club's date, an inactive student and a move with their screens' warning, the key's change, the runbook pages for a leak and a restore.

All five ship in one release. Slice 5 is not left for later: the switch can't be turned on in a release without it.

## 11. Out of scope

Giving out medicines and recording doses, consent to treatment, files from doctors, reminders by email, staff typing
details for a family, offline use on a phone, and any claim about HIPAA.

## 12. Risks

- **It is built before the lawyer's answers,** so an answer may mean changing what was built, or leaving it off.
- **The research recommended leaving this out,** and its reason stands: this would be the most harmful thing the portal holds if it leaked.
- **Paper is the weakest point.** The portal can ask that a sheet be destroyed; it can't see that it was.
- **Old details can mislead.** A sheet shows the day each student's were last checked, and a chaperone should still ask.
- **A guardian may put health details elsewhere,** such as a message or a form. #273 asks staff not to invite it.

## 13. The owner's answers

Answered on 2026-12-21, each as recommended.

| # | Question | Answer | Why |
| --- | --- | --- | --- |
| 1 | Can every Admin read them? | No, only people named one by one | An Admin sets the portal up; few of them go on a trip |
| 2 | When are they deleted? | On one date a year the club picks | Families then enter fresh details each year, which keeps them right |
| 3 | What happens when a student moves family? | Deleted, and the new family adds its own | The old family may have written things the new one shouldn't read |
| 4 | Do chaperones see them on a phone? | No, on paper only | There may be no signal, and a chaperone would need a staff sign-in |
| 5 | Is a guardian made to answer? | No, asked on Home only | A required answer invites a false "nothing to tell", and a trip sheet marks who hasn't answered |
