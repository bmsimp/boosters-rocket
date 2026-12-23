# Club files — design

**Status:** approved by the owner on 2026-12-22 (his answers are in section 11). Both slices are built: F1, the list
(issue #342), and F2, files for groups (issue #426).
**Issue:** #342. **Research:** #318, section 3.
**Mock:** `design/mocks/club-files/index.html` (the parent's Home card and Club files page; the staff page and its Drawers), with
F1's real words: it doesn't show who a file is for.
**Builds on:** `2026-11-23-club-messages-design.md` (its file checks) and `2026-12-21-groups-everywhere-design.md` (slice 2).

The idea in one line: the handful of papers families look for all season, such as the handbook, sit in one short list.

## 1. What it is, and what it isn't

- One list of files, in the order staff choose. No folders. Each is for every family, or for chosen groups of students.
- It isn't a message. A file that needs attention now is still posted as a message; this is where it can be found later.
- It isn't the board's drive. Every file here is for families. Minutes and budgets the board keeps to itself stay in the
  club's own shared drive.
- It isn't a public page. Only a signed-in parent opens a file.

## 2. What parents see

**Home.** A card at the end of the lists, **Club files**, with the newest file's name and a button, **See club files**. With
no files there is no card.

**Club files** (`/files`, no tab, as Messages). Each row: the file's name, its kind and size, and "Added Dec 2" or "Updated
Dec 20", with a button: **Open** for a picture, **Download** for anything else, as in messages. The button's accessible
name carries the file's name. There is no "new" mark for each
person: a message tells families when it matters.

A file for groups says "For Drumline" on its row, naming only the groups this family's own students are in.

With no files this family may see: "No club files for your family yet." A family the portal may not show gets the same not-set-up box as
elsewhere, and no file.

## 3. What staff see

**Files** (`/staff/files`, in the Families group after Messages), behind `Files.Club.ReadWrite`. The list as families see
it, with these buttons on each row, wrapping side by side on a phone: **Replace this file**, the main one, then **Change the
name**, **Move up**, **Move down** and **Remove this file**. The first row has no Move up, and the last no Move down.
The file's name is a link that opens it, so staff can check what they posted.

- **Add a file**, the page's main button, a `Drawer`: **File**, then **Name families will see**, which starts as the file's
  own name without its ending, and **Who it's for**, everyone or chosen groups, as on a new message, with how many families
  that is. Under the name: "Don't add a file with one family's or student's details." Under Who it's for: "To change this
  later, remove the file and add it again." The new file goes to the top. The list's **For** column says who each file is for.
- **Replace this file** takes a new copy and keeps the name, the place and the address. "Families get the new copy from now on. The
  old one is deleted."
- **Remove this file** asks first: "Families can't open it any more, and this can't be undone."
- Under the list: "Using 34 MB of 100 MB."

A member of staff without the permission has no menu entry. They post files in messages if they may do that.

## 4. The rules

| Limit | Value |
| --- | --- |
| Types | Those a message takes: pictures, PDF, Word, Excel, PowerPoint, read from the bytes and never the name |
| One file | 10 MB |
| Files | 30 |
| In all | 100 MB |

The total matters because files live in the database, so every backup kept, on the server and off it, holds a copy of
each. Over a limit, the Drawer keeps what was typed and says which: "This would take the club's files over 100 MB. Remove one
first."

Two staff adding at once are counted one after the other, under one lock. A Replace or a Change the name made on a page
that is out of date is refused: "Someone changed this file since you opened the page. Reload it and try again."

**Moving the checks.** `fileTypeOf()`, `keptName()`, the types and their words move from `src/lib/messages/` to
`src/lib/files/`, unchanged, and messages import them from there. Each area keeps its own limits.

**Uploading** goes through a route handler, `POST /staff/files/upload`, for the reason messages have one: a server action
takes 1 MB. It checks the session, the permission and the `Origin` first, then the size, before it reads the body. The file
and its row are saved together, so nothing is ever held half-added.

## 5. Tables

| Table | Holds |
| --- | --- |
| `club_file` | `name` (1 to 120 characters), `type`, `size`, `bytes`, `position`, `revision`, `added_by` and `added_at`, `replaced_by` and `replaced_at` |
| `club_file_group` (slice 2) | A file and a group, unique together; and `club_file.audience`, `everyone` or `groups` |

Remove deletes the row. Nothing is keyed by a QuickBooks id. Both tables join `KEPT_TABLES`.

## 6. Privacy and audit

- `GET /files/[id]` checks the parent's session first, then that the family's record is active, then the file. Anything
  else is one 404, the same words each time. It sends `no-store`, `nosniff`, and a fixed file name: nothing staff typed goes
  in a header.
- Staff open a file through `/staff/files/[id]`, with the same headers.
- The page lists names and sizes. The bytes are read only when a file is opened.
- A parent opening a file isn't recorded. Staff presses are: `files.add`, `files.replace`, `files.rename`, `files.move`,
  `files.remove`, each with the file's id, name, type and size, and an add and a remove with who it was for. Only an Admin
  reads the log.
- The service worker stores none of it. Its rules don't change.

## 7. What it must never do

- Give a file an address that opens without a sign-in.
- Hold a file for one family. That is a message to one family (#277) or a signed form.
- Show staff's own files beside families' files, where one wrong tick would publish them.
- Take a file from a parent.

## 8. Slices

1. **F1, the list.** The move of the checks, the table, the staff page, Home's card and the parent's page.
2. **F2, files for groups**, after messages for groups (#255's slice 2). "Who it's for" on a file, with the shared rule of
   `src/lib/groups/`, decided by the session's family. A family it isn't for doesn't see it, and gets the same 404.

Both are the owner's to merge: they add a table, a permission, route handlers and words.

## 9. Tests that hold it

- Each route as nobody, as staff on the parent's route, as a parent of an inactive family, and with an unknown id: the same
  404, no bytes.
- A renamed program, an SVG and an HTML page named `.pdf` are refused, as they are for messages, and messages' own tests
  pass unchanged after the move.
- Two uploads at once can't pass 100 MB together.
- Replace keeps the address and the old bytes are gone from the table.
- In F2, `seedTwoFamilies()` gives each family a file for a group only its own student is in, with its name as a marker.

## 10. Checks a person makes

One goes in the runbook: on a real iPhone, in the installed app, open a PDF and come back to the portal. The file route
sends it as a download, and how the installed app handles that hasn't been tried.

## 11. The owner's answers

| # | Question | His answer (2026-12-22) |
| --- | --- | --- |
| 1 | Where do parents find it: a card on Home, or a tab? | **A card on Home.** The phone's bar already holds five |
| 2 | Is 100 MB in all enough? | **Yes.** A handbook is a few MB, and each backup grows by the total |
| 3 | When staff replace a file, is the old copy kept? | **No.** It is deleted, so families can't open last year's by mistake |
