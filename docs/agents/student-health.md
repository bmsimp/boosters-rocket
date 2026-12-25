# Students' health details

What this covers: the details a guardian writes for trips, the named readers, trip sheets, and when everything is deleted. The spec is `docs/superpowers/specs/2026-12-21-health-details-design.md` (issue #306); all five of its slices are built. The rules of `AGENTS.md` still apply. This is the most harmful thing the portal holds if it leaked: when in doubt, show less.

## Never traded

- **Off for every club** until an Admin says a lawyer has answered the questions (`docs/student-health-lawyer-questions.md`), picks a delete date within a year and names a reader, all three in one press (`turnOnHealth()`). `healthUntil()` (`src/lib/student-health/state.ts`) is the one answer to "is it on": from the club's date it says no, whether or not the worker has deleted anything yet.
- **Being an Admin isn't enough to read.** A reader is a row of `health_reader`, not a permission: an Admin holds every permission. Their pages start with `requireHealthReaderPage()` and their actions are `healthReaderAction()` (`src/lib/guards.ts`); anyone else gets Not found or a refusal, audited `access.refused` with `not_health_reader`. The pages are listed in `HEALTH_READER_PAGES` (`tests/integration/page-guards.test.ts`).
- **The words go nowhere else:** no mail, push, calendar, plugin or slot, audit row, export, message, search, log or other page. An audit row names the student and never what changed. The modules that open them have a closed list of importers (`tests/unit/health-forgotten.test.ts`), and `student-health.test.ts` ("what a family wrote stays where it belongs") searches every table, mail and log line for them.
- **An empty box is never "none".** `HealthFacts` (`src/app/components/health-facts.tsx`) draws them for the guardian, the reader and the sheet: "Left blank by the family", or "The family says there is nothing to tell." Details that can't be opened say so. A student's name is never in a page's title, and no health field is offered to the browser to remember.

## How it is kept

- Tables (migration `0089_student_health`, none keyed by a QuickBooks id): `student_health` (one row a student: `family_id`, one sealed value, `checked_at`, `checked_by`, `version`), `health_reader`, `health_sheet` (who printed which trip for which students, and when its copies were destroyed; none of the details). The club's choice is the setting `student_health`.
- `seal.ts` seals the whole of `HealthDetails` with `secretBox()`, bound to the student and the family, so a row under another student or family can't be opened. "Nothing to tell" is sealed too. The form's rules (`checkHealth()`, `rules.ts`) are asked when something is saved, never when it is opened.

## The guardian

- `my-health.ts` is parent code: the family is the session's, and the student is looked up in it, active, every time. Family shows each student with "Not added yet" or the day theirs were checked; Home shows "Add Maya's health details" until they are. Neither says what they hold. Details sealed under a key that is gone (`canOpen()`) are asked for again on Family and Home, can still be deleted, and the readers' list says they can't be opened.
- A save sends the `version` it was opened at. If another guardian saved first it is refused, the typed words are kept and theirs are shown (`current`). A save holds the setting (`for share`), then the family (`for share`), then the student (`for update`), in the order every other write takes them, so it is taken in turn with turning off, a make-inactive and a move and none waits for another in a ring. The club's day and zone are read before the transaction (`clock()`): inside one, each read would wait for a second connection.

## The readers

- `/staff/student-health`: every active student with "Not added yet" or the day checked, never who has an allergy or nothing to tell. `readHealthOf()` (`staff.ts`) is the one read: it commits an audit row for each student (`health.read`), then opens.
- Trip sheets (`sheets.ts`): from a calendar event, which ticks the students of its groups (none for an event for everyone), or a trip typed in. Making one records it (`health.sheet.print`) and opens its page, which prints as it opens (`?print=1`, once) and is there, from its row's **Open this sheet**, until the trip is over. From the next day it waits under Printed trip sheets, and on each reader's staff home, for **Mark this sheet destroyed**. The list and its menu entry stay for that after health details are turned off (`sheetsWaiting()`), showing the sheets alone.
- Adding a reader emails every other Admin (`admin-mail.ts`). A staff member whose sign-in is turned off is taken off the list in that write (`dropHealthReader()`), as is everyone who used portal sign-in when it is turned off. A save sends the readers its page was drawn with (`seen`), and one made from an older list is refused with nothing written and nobody emailed: it would put back whoever was taken off since, or take off whoever was added. The page then draws the ticks again from the list as it is now. `setReaders()` (`setting.ts`) holds the setting, then the `staff_user` rows of everyone ticked, everyone on the list and the Admin who presses (`for share`, in id order), then writes `health_reader`; the three writes that call `dropHealthReader()` hold their `staff_user` rows first too, and `turnOffPortalSignin()`, the one that holds several, in id order, so none waits for another in a ring. Whoever isn't active staff once they are held is refused if ticked and taken off if listed, and the Admin who presses must still be active too. Turning on needs a reader; the last one can be taken off later (a leak), and then nobody reads any.

## Deleting

- `delete.ts`: `deleteHealthOf()` and `deleteHealthOfFamily()`, called **in the transaction of every write that makes a student or a family inactive, or moves a student** (`followMovedStudent()` for a move). `tests/unit/health-forgotten.test.ts` finds each such write under `src/` and fails for one that doesn't. A guardian who is removed deletes nothing: the details are the family's.
- The screens that do it hand their form `<HealthNote />` ("Any health details for this student are deleted."), said for every student alike, so it never gives away who has some. The same test holds each form to it.
- The worker (`runHealthJob()`, at each wake): on the club's date deletes everything, turns it off and tells the Admins once; deletes a row whose student isn't active in its family any more (a restored backup brings those back), and every row while it is off; and seals again what an earlier server key sealed. Its mark is the Health page's `student_health` line.

## Tests

- `seedTwoFamilies()` switches it on and adds every student's, their words among the family's markers; `parent-isolation.test.ts` fails any page but the student's own that shows one, to their own family too. `tests/helpers/student-health.ts` has `healthSwitchedOn()` and `seedHealth()`. `tests/integration/student-health.test.ts` holds the rest, and `student-health-reseal.test.ts` the key's change. The browser's seed is `tests/e2e/health-seed.ts`.
