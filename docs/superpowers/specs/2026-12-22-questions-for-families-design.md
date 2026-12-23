# Questions for families — design

**Status:** the owner answered its questions on 2026-12-22 (section 11). Built in one pull request, slices Q1 to Q3,
with the column in "Download this list" (#341) added as it was merged.
**Issue:** #333. **Research:** #318, section 1.
**Mock:** `design/mocks/questions/index.html` (the parent's Home and answering page; staff writing a question and reading the
answers), with the real words.
**Builds on:** the seasons part of the v1 spec (section 10) and `2026-12-21-groups-everywhere-design.md`.

The idea in one line: a season can ask families a question with set choices, such as a shirt size, and staff read every
answer in one list.

## 1. What it is, and what it isn't

- A question is a fifth **kind of requirement**, beside a form, a payment, volunteering and a checklist item. So it already
  has a step, a due date, who it is asked of, required or optional, waivers, and a place on Home, Season and the calendar.
- It has **set choices**, and a family picks one. There is no typed answer at first (question 1).
- It isn't a form: nobody signs it. It isn't a form builder: one requirement is one question. It isn't a poll: families
  never see how others answered.
- It never asks about health. Those details have a record of their own (`2026-12-21-health-details-design.md`).

## 2. What parents see

**Home and Season.** The question is a line like any other: "Shirt size", with "Not answered yet" and its due date. On
Home's To do it has a button, **Answer**, which opens `/season/questions`.

**Questions** (`/season/questions`). Every question of the current season asked of this family, one card for each student
and one for the family. A question's help line and due date sit with it, as the control's own hint. Each
question shows its choices as a `ChoiceGroup`, or a `Select` when there are more than six. One button at the end: **Save
answers**. A parent may answer some now and the rest later. The answer in place: "Saved. You have 1 question left."

**After answering.** The line reads "Done", with "You chose Adult M" on the Questions page. Either guardian sees it and may
change it until the due date has passed. The line "You can change an answer until its due date." is shown only when a
question has a due date ahead. With no due date, an answer can change for as long as the season is the current one.

**After the due date** the question is closed to parents, answered or not. It closes at the end of that day by the club's
clock, and opens again if staff move the date later.

- Answered: "The due date has passed. Ask the club if this needs to change."
- Not answered: the row reads "Not answered", with "The due date has passed. Ask the club to answer this for you." Home's To
  do keeps the line with those words, and with no **Answer** button. It goes once staff answer or waive it.
- A page opened before the date passed, and saved after it, is refused with the same words, and says which answers were
  saved.

With no question asked, the page says "The club has no questions for you right now."

## 3. What staff see

**Writing one** (a season's page, Add a requirement, kind **Question**, `Season.Steps.ReadWrite`). The title is the
question's short name, "Shirt size". Two more fields: **Choices**, one on each line, 2 to 30, each up to 60 characters; and
**A line of help**, optional. By the choices: "Don't ask about health, allergies or medicines here."

**Changing one.** Staff can add a choice, reorder them, or fix a choice's words, which fixes them on every answer. A choice
someone picked can't be removed: "4 families chose Youth S. Change their answers first." The kind, and whether it is asked
per family or per student, stay fixed as for every requirement.

**Reading the answers** (the requirement's progress page, `Season.Progress.Read`):

- A first card, **Answers**: each choice with its count, "Adult M: 14", then "Not answered: 9".
- The table that is there today gains an **Answer** column, in words, and a filter by choice.
- **Download this list** (#341) gains the same column.
- **Change this answer**, on a row, or **Answer for them** where there is none, opens a `Drawer` for staff with `Season.Progress.ReadWrite`: for the family that emailed
  instead. The parent then reads "The club chose Adult M for you." Staff may do this after the due date too, and
  then it is the only way.

A family's progress page shows its answers as well. That page is already audited.

## 4. The rules

- **Met** when an answer stands. Waived works as today.
- **Whose answer.** A per-student answer belongs to the student and goes with them to another family. A size is safe to
  carry; this is one reason typed answers wait.
- **Leaving a group** keeps the answer, and it counts again if the student comes back, as every other record does.
- **Two guardians at once.** The last save stands. The page sends what it was shown, and a save over a newer answer is
  refused: "Someone answered this since you opened the page. Reload it to see."
- **Reminders** 14 and 3 days before the due date include unanswered required questions, in the email that goes today:
  "Shirt size, for Maya: not answered yet". `isReminded()` and `DueItem` gain the kind.
- **Copying a season** copies the question, its choices and its help, and no answer.
- **Removing** a question that has an answer is refused, as for a tick.
- **An old season's** answers stay for staff to read, like its ticks.

## 5. Tables

| Table | Change |
| --- | --- |
| `requirement` | `kind` gains `question`. `question` (json): the help line, and the choices, each with an id of its own, its words and its order |
| `requirement_answer` (new) | `requirement_id`, exactly one of `family_id` and `student_id`, `choice_id`, `answered_by_parent` or `answered_by_staff` (exactly one), `updated_at`. All `restrict`. One row for each requirement and family or student |

An answer keeps the choice's id, never its words, so fixing a choice's words fixes them everywhere. Nothing is keyed by a
QuickBooks id, so a change of company clears nothing. The new table joins `KEPT_TABLES`.

`KIND_RULES` gains one entry, `question`, which reads the answers. Every place that lists the kinds by hand is found by the
compiler or by search: `actions.ts` and `forms.tsx` under seasons, `due-reminder-rules.ts`, `due-reminders.ts`, and the
calendar's `DUE_HREF`.

## 6. Privacy and audit

- The family comes from the session. The page and the action read the questions through `loadMySeason(ctx)`, so a question
  that covers nobody in the family doesn't exist for it.
- The action takes requirement, student and choice ids from the browser. Each is looked up again inside the transaction:
  the requirement is a question of the current season, it is asked of this family or of a student in it, and the choice is
  one of its own. Anything else gets the usual refusal, and nothing is saved.
- `season.answer.save` (a parent), `season.answer.change` (staff): written in the save's transaction, with the choice's id
  before and after.
- The answers page lists many families and isn't audited, like the rest of the progress page. A download is.
- An answer is never in a push or a calendar link. The reminder email says only that there isn't one.
- The table's modules that read every family are `STAFF_ONLY_IMPORTS`.

## 7. What it must never do

- Show a family how anyone else answered, or how many did.
- Take a health detail. The words by the field say so, and the choices are staff's own.
- Change money: a shirt's price belongs to a payment or the store.

## 8. Slices

1. **Q1, ask and answer.** The kind, the table, writing and changing a question, the Questions page, Home and Season, staff
   answering or changing an answer for a family, and copying a season.
2. **Q2, read the answers.** The counts, the column, the filter, and the column in the download
   (after #341, or without it until then).
3. **Q3, reminders.** The due-date email and the notification that goes with it.

Each is the owner's to merge: Q1 changes the database, all three change words, and Q3 changes mail.

## 9. Tests that hold it

- `seedTwoFamilies()` gives each family a question for a group only its own student is in, with an answer. The question and
  the choice are that family's markers, so `parent-isolation.test.ts` fails a page that shows the other's.
- The action, called as family A with B's requirement, student and choice ids in every field, changes nothing of B's.
- A choice of another question, a past season's question, and a first answer or a change after the due date are each
  refused. Staff may do both.
- A student who moves family takes the answer along, and the old family no longer sees it.
- A renamed choice reads the same on the parent's page, the staff table and the download.

## 10. Out of scope

Typed answers, picking several, files, questions that depend on another answer, answers from people with no sign-in, and
anything about health.

## 11. The owner's answers

| # | Question | His answer (2026-12-22) |
| --- | --- | --- |
| 1 | Should families only pick from choices, or also type short answers, such as a name for a jacket? | **Choices only at first.** Typed answers invite private details, and would need rules for a student who moves family |
| 2 | Can a parent change an answer after the due date? | **A due date always locks the answers**, and a family that never answered can't answer late: they ask the club, and staff answer for them. With no due date, answers stay open to changes |
| 3 | May staff answer for a family? | **Yes**, and the parent sees that the club did it |
