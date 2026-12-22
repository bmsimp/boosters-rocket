# Add families from a spreadsheet — design

**Status:** approved by the owner, 2026-12-22, and built the same day (issue #259).
**Issue:** #259. **Research:** #247.
**Mock:** `design/mocks/getting-families-in/index.html`, screens 1 to 3, with the real words.
**Changes:** section 10 of `2026-11-18-app-owned-families-design.md`, which left a spreadsheet import out of that change.

The idea in one line: a club with no accounting system fills in a template, looks over what the portal read from it,
and presses one button to add its families, students and guardians.

## 1. The owner's decision (2026-12-21)

Include it now, with a spec first, for a club with no accounting system.

## 2. Who gets it, and where

- On the Roster, beside Add a family: **Add families from a spreadsheet**, to staff with `Roster.Family.ReadWrite`.
- Its page is `/staff/roster/import`. While any books are on it answers `notFound()` and the button isn't drawn: a
  club with QuickBooks has its own reviewed import, and a file there would make families with no customer.
- It is core. No new permission, no new table, no new dependency.

## 3. The template

One row per student. A family with two students has two rows.

| Column | Needed | Rule |
|---|---|---|
| Family | Yes | The family's name, by the portal's own rule (`checkRecordName()`) |
| Student | No | The student's name. A family with none is added with no students |
| Guardian 1, Guardian 1 email | No | Both or neither |
| Guardian 2, Guardian 2 email | No | Both or neither |

- **Download the template** gives a CSV with the headings alone. The page shows two filled-in rows as an example, so
  no example family is ever imported.
- Rows with the same family name (compared as `nameKey()` does) are one family.
- Guardians may be given on every row of a family or only on one.
- Headings are found by name, in any order and any case. Columns the portal doesn't know are ignored, and the review
  names them. A missing Family heading refuses the file.

**What is read.** CSV only, at most 1 MB and 500 rows. Excel's plain "CSV" is often not UTF-8, so a file that isn't
valid UTF-8 is read as Windows-1252; otherwise names with accents would be spoiled. A comma, a semicolon or a tab may
separate the columns. An Excel workbook is refused in words that say how to save it as CSV.

## 4. The review

**Check the file** reads it and saves nothing. The review has up to four parts, each left out when empty:

1. **Rows to fix.** Each names its row number, the family and what is wrong. A family with any row to fix is left out
   whole, so no family is half added. The rest can still be saved.
2. **Look at these first** ("Look at this one first" for one). A family with a guardian whose address someone in the portal already holds, shown with
   that person's name and families. These start **unticked**: saving one gives that person this family too.
3. **Ready to add.** Each family with its students and its guardians' names and addresses. These start ticked.
4. **Already in the portal.** Families whose name an active family has. They are left as they are, and each links to
   its page.

What makes a row one to fix: a name the portal can't take; a guardian with a name and no email, or the reverse; an
address that isn't one; one address under two different names in the file; the address of someone who is blocked; or
**rows that share a family name but list different guardians.** The last matters most: two Smith households must not
become one family. Its words say to give each family its own name, or list the same guardians on each row.

The same student twice in one family is added once, and the review says so. One address in two families of the file is
one person in both, shown as such.

The ticks and the button are the portal's own selection (`BulkSelect`): its bar stays in view with the count and **Add 38
families**, so nobody scrolls past every family to press it. `BulkSelect` starts with nothing ticked today; it learns to
start with some. **Choose another file** is a button beside the rows to fix.

One sentence above the button says who will be emailed: "Welcome emails are on: 70 people will get a link to set up
their sign-in." or "Welcome emails are off, so nobody is emailed."

## 5. Saving

**Add 38 families** saves the ticked families.

- **The file stays in the browser.** The save sends it again with the review's seal. The server works the review out
  afresh and refuses if it no longer matches ("The portal changed since you checked the file. Nothing more was added.
  Check the file again."). Nothing from the file rests in the portal unsaved, so there is no table and no clean-up.
- **In groups of 25 families,** after one press, with a notice that counts them: "Adding 25 of 38 families. Keep this page open
  until it's done." A closed page or a lost connection
  stops after the family being saved.
- **Each family** is one transaction under the records lock (`lockByHand()`): the family, its students and their audit
  rows. Its guardians follow, each in a transaction of its own, through `importGuardian()` (`src/lib/parents/guardians.ts`)
  with no customer to link. That is the order and the locking the QuickBooks import already uses.
- **Welcomes** are owed by the rule every add follows, and the worker sends them.

The answer, drawn in place, says how many families, students and guardians were added, and names each guardian who
wasn't, with why and a link to the family's page.

**The same file again.** Families already added are under Already in the portal and are left alone. So the way to fix
rows is to correct them in the spreadsheet and choose it again. A family there with no guardians says so, since a
save cut off part way can leave one.

## 6. Privacy, audit and what it must never do

- The import's modules are staff only: they join `STAFF_ONLY_IMPORTS` and AGENTS.md's list.
- Everything in a file is untrusted: checked by the server, shown as text only, never put in a link, a header or CSS.
- Audited: `roster.import.checked` when a review names someone the portal already knows, with those people's ids;
  `roster.import.saved` once for each group, with the press's id, the counts and the family ids; and, for each record,
  the rows an add writes today, carrying the same press's id. Never the file, nor its name.
- It never renames, moves, deletes or makes anyone inactive, and never changes a person the portal already has.

## 7. Slices

1. **The review.** The template, the reader (pure, with its own tests), the page and the review. It saves nothing.
2. **Saving.** Families, students and guardians, the counting line, the answer, the same file again.

Slice 1 is merged only with slice 2 ready, so no club meets a page that can't save. They may be one pull request.
The research counted three slices; keeping the rows out of the database removed one.

## 8. Tests that hold it

- The reader: both encodings, all three separators, quoted cells and line breaks, headings in any order, each row to
  fix, and a cell that starts with `=`.
- Two households with one name are never merged.
- The page and its actions refuse while books are on, for someone without the permission, and with a changed seal.
- The same file twice adds nobody twice. A save stopped after a group leaves whole families only.
- An address someone holds is never joined to a family that wasn't ticked.

## 9. Not in this change

A file while books are on; Excel workbooks; phones, addresses, payments, forms or groups from a file; changing
families already in the portal; editing rows on the review page.

## 10. The owner's answers (2026-12-22)

He approved the spec as written, with each of these.

| # | Question | Answer |
|---|---|---|
| 1 | May the good families be saved while other rows still need fixing? | Yes. One bad address shouldn't hold up a hundred families, and the corrected file can be chosen again. |
| 2 | Should a family whose guardian is already in the portal start unticked? | Yes. It gives that person a second family, so someone should look first. |
