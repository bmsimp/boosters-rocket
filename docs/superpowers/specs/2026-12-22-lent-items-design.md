# Uniforms and instruments lent to students — design

**Status:** approved by the owner, who merged it on 2026-12-22. Slices L1 to L6 are built, but for L6's QuickBooks button,
which waits for slice B4 of the bill families spec. L1 is the list (issue #365), L2 Hand out (issue #408), L3 Take back
(issue #422), L4 the parent's side (issue #444), L5 the return requirement (issue #453) and L6 lost pieces (issue #455).
"Who has had it" on a piece's page (section 2), which no slice names, is built too (issue #460).
His answers are in section 11.
**Mock:** `design/mocks/lent-items/index.html`, with the real words.
**Issue:** [#337](https://github.com/bmsimp/boosters-rocket/issues/337). Research:
[#313](https://github.com/bmsimp/boosters-rocket/issues/313).
**Changes when built:** the v1 spec's section 2, where inventory is not in v1, and `PRODUCT.md`'s "Not v1" line. A fifth
kind of requirement joins the v1 spec's section 10.2.
**Builds on:** `2026-12-21-groups-everywhere-design.md` (groups) and `2026-12-21-bill-families-design.md` (slice B4, Bill
this family).

The owner, 2026-12-22: include it now, spec first.

Words used here. An **item** is a sort of thing the club lends: "Marching jacket", "Trombone". A **piece** is one of
them, with its number: jacket 114. A **loan** is one piece with one student, from the day it is handed out until it
ends.

## 1. What changes, in short

Staff keep a list of what the club lends, hand pieces out, and take them back. A parent sees what their own students
have and when it goes back. A season can ask for everything to come back, and the portal answers that by itself.

It is part of the core, not a plugin: no outside service is involved, and it stands on students and seasons. It is off
until an Admin turns it on. While it is off, nothing of it is drawn for anyone.

## 2. What staff see

**Lent items** (`/staff/lent`, an entry under Season, after Volunteering). Two buttons at the top: **Hand out**, the
main one, and **Take back**. Under them, one row for each item: how many pieces, how many are lent, late,
ready to lend, set aside, and lost. **Add an item** is by the list.

**Add an item**, a Drawer: its name, whether it is a uniform, an instrument or something else, who it belongs to (the
club or the school), and what one costs to replace (may be left empty).

**An item's page** (`/staff/lent/[itemId]`): its pieces by number, each with its size, where it is, and its back-by date.
A choice at the top shows All, Lent, Late, or Ready to lend. **Add pieces** is a Drawer: From number, To number, Size. "101
to 180, size M" makes 80 at once, 200 at the most. Leave To number empty for one piece, which may have a serial
number. Ticked rows have two actions: **Take back 12 pieces** and **Change the back-by date**.

**A piece's page** (`/staff/lent/pieces/[pieceId]`): its size, serial number, a note for staff, and who has had it.
**Change this piece** is a Drawer for the first three. The other buttons depend on where the piece is: **Take back** and
**Mark as lost** while it is lent; **Set aside for repair**, so it can't be handed out, and **Retire this piece** while it
is ready; **Put 114 back in use** while it is set aside or lost.

### Hand out

This screen decides whether the feature is used, because it has to beat a paper list with a line at the door. It is two
steps, on a phone.

*Step 1, what you're handing out* (`/staff/lent/out`): tick one or more items, up to six; choose who it is for, everyone
or one group; and a back-by date, which may be left empty. **Start handing out**.

*Step 2, one student at a time.* A student, found by typing part of a name, and one number box for each ticked item. A
box may be left empty. **Lend to Maya** saves at once and clears the form for the next student. Below it, "Just lent"
shows the last few, each with **Undo**, and a line counts who is left: "14 students still have no marching jacket."

- Step 1's choices are in the page's address, so a reload or a second phone picks up at step 2.
- Several volunteers can work at once. The database allows one open loan for a piece, so the second press is told who
  has it.
- Nothing is saved unless every number typed is right. The answer says what to fix, by the box:

| Typed | The answer |
|---|---|
| A number no piece has | "No marching jacket has number 118." |
| A piece another student has | "Marching jacket 118 is lent to Sam Rivera." |
| A piece set aside, lost or retired | "Marching jacket 118 is set aside, so it can't be lent." |
| A second jacket for the same student | A dialog, "Swap marching jacket 114 for 123?": "Number 114 is taken back, and Maya gets 123." **Swap for 123**, or **Keep 114 and lend the rest** |

The swap is the size exchange that happens all evening: it ends the first loan and starts the second in one press. Either
answer also lends the other pieces typed.

### Take back

(`/staff/lent/in`.) One box: a number or a student's name. It lists the matching pieces that are out, each with its
student and **Take back 114**, and **Take back all 3 pieces** when one student has several. A number can bring up a
jacket and bib pants, so every row names both. "Just taken back" shows the last few, each with **Undo**.
A note about a piece's condition is written on the piece's page.

### On other pages

- **A family's page** gains a **Lent items** box: each active student's pieces, with their back-by dates. It is one core
  component, drawn with QuickBooks and without.
- **Making a student or a family inactive** says it first: "Maya still has 2 lent pieces, which stay
  on the list until you take them back." It doesn't stop the press. The loans stay open, and the list
  says "No longer active" beside the name.
- **Staff home** shows one line while any piece is late: "6 lent pieces are past their back-by date."

## 3. What parents see

- **Family** gains a **Lent by the club** box and a **Lent by the school** box, each only when a student has something
  from it: "Marching jacket 114. Maya, size M, back by November 22." There is no new tab.
- **Calendar** shows the back-by day, one line for each student: "Maya: 3 things to bring back". It opens Family.
- **Home and Season** show the season's return step, when the club made one (section 4).

A piece marked as lost leaves the parent's pages. Nothing scolds: if the club wants it paid for, a person decides that
(section 5).

## 4. The season

**A fitting stays a tick**, and a loan agreement stays an ordinary form. Neither changes.

**Bring back lent items** is a new kind of requirement, `return`, beside the four. Staff choose what it asks for:
everything, uniforms, or instruments. It is always per student. The portal answers it from the open loans, and nobody
ticks it:

| The student has | The words | Met |
|---|---|---|
| Something of that sort out | "2 things to bring back", "2 uniform pieces to bring back" or "1 instrument to bring back" | No |
| None of it out, whether returned, lost or never lent | "Nothing to bring back", "No uniform to bring back" or "No instrument to bring back" | Yes |

The words follow what the requirement asks for, so a student with a trombone isn't told there is nothing to bring back.

- A student who was lent nothing holds no one up. Before the hand-out, everyone reads as having nothing out, so staff
  put this in the season's last step.
- It can be waived with a reason, as any requirement can.
- It has the due date and the two reminders a checklist item has, 14 and 3 days before, by email and push, in the words
  above. The push's words don't change.
- When its due date and a piece's back-by date are the same day, Calendar shows the requirement and leaves the other
  line out.
- **Past seasons** follow what is lent now, as they follow groups. The loans and the audit log are the record.

**A back-by date sends reminders of its own** (answer 1), with or without such a requirement: 14 and 3 days before, by
email and push, for each piece still out. The email's line is "Marching jacket 114, for Maya: bring it back." These join
the reminders for payments and checklist items, so a family is never told twice:

- **One email for a family and a day.** Everything due that day goes in it, pieces and requirements together. The table
  that stops a second send, `requirement_reminder`, already allows one for each guardian, family, date and kind.
- **The same day as the return requirement:** the requirement speaks for the pieces it asks for, and they get no line of
  their own. If it was waived for the student, those pieces are left out too.
- **A different day:** each date has its reminders, and the later one names only what is still out.
- A piece taken back or marked as lost before the send is left out. Nothing is sent once the date has passed.
- They follow the switches the due-date reminders have (sign-ins and welcome emails on, mail working). A change to a
  back-by date moves its reminders with it.
- The "Something's due" email keeps its words. Settings, Emails says when it is sent, and that line gains the pieces:
  "Before a payment, a checklist item or a lent piece is due."

## 5. A lost piece

**Mark as lost** ends the loan. Its dialog says: "It leaves Maya's list, and nothing is charged." When it turns
up, **Put 114 back in use** does what it says, and is the main button on a lost piece's page.

Charging is a second, separate press on the piece's page, offered while the piece is lost, to someone who may do it. The
replacement cost fills in the amount, and a line by the button says "You check the amount before anything is billed."

| The club | The button | Where it goes |
|---|---|---|
| QuickBooks on | **Bill Maya's family for 114** | Bill this family, with the student and "Marching jacket 114" filled in. Needs B4, and `Finance.Invoices.ReadWrite` |
| No books, payments by hand | **Ask Maya's family to pay for 114** | A new payment requirement for that one student in the current season, with the title and amount filled in. Needs `Season.Steps.ReadWrite` |
| Payments not tracked | None | |

The core doesn't know QuickBooks: its button is a new optional slot, `lent.bill`, which the plugin fills. The piece's
page doesn't follow the bill afterward. The invoice, or the requirement, says whether it is paid.

## 6. Tables

| Table | Holds |
|---|---|
| `lent_item` | Name (one active item of a name), sort (`uniform`, `instrument`, `other`), belongs to (`club`, `school`), replacement cost in cents or null, active |
| `lent_piece` | Its item, number (text, one of each number in an item, case ignored), size, serial number, staff note, state (`ready`, `set_aside`, `lost`, `retired`) |
| `lent_loan` | Its piece, the student, lent on, back by or null, who lent it, ended on, how it ended (`returned`, `lost`, `undone`), who ended it |
| `requirement.return_of` | `everything`, `uniform` or `instrument`; set for the `return` kind and null for the rest, by a check |

- A partial unique index allows one open loan for a piece. Whether a piece is "lent" is read from its loan, never stored
  twice.
- Every foreign key is `restrict`. An item or a piece that was ever lent is retired, never deleted. One added by mistake
  and never lent can be removed.
- A loan names the student, so a student who moves family takes it along, as they do their groups.
- Nothing is keyed by a QuickBooks id, so a change of company clears nothing. All three join `KEPT_TABLES`.
- The migration only adds.

## 7. Permissions, the switch and audit

- `Lent.Items.Read`: see the items and which students have them. `Lent.Items.ReadWrite`: change the list, hand out and
  take back; it brings the first. Neither is Admin only, so a uniform volunteer can be given just these. They show a
  student's name, never a guardian's contact details. They are an area of their own on the roles checklist, "Lent items".
- **The switch** is a third part on Settings, Forms and volunteering, which becomes **Forms, volunteering and lending**,
  under the permission it has. Unlike the other two, off means not there: no menu entry, no box, no kind of requirement,
  and its pages answer Not found. Turning it off is refused while anything is lent, and says how many pieces are out.
- **Audit**, each row in the transaction of its write: `lent.item.add`, `.change`, `.retire`, `.remove`;
  `lent.piece.add` (one row for a batch, with its numbers), `.change`, `.remove`; `lent.loan.give`, `.back`, `.undo`,
  `.date`, `.lost`, `.found`. Each names the student where there is one.

## 8. Rules it must meet

- **The family comes from the session.** Parent code reads loans in one function that takes `ctx.familyId` and returns
  open loans of that family's active students. No parent page takes a piece's or a loan's id.
- **A parent never sees** who else had a piece, a note staff wrote, its replacement cost, or how many the club has.
- **The server checks again.** Each piece, student and number from the browser is looked up in the write, with the piece's
  row locked.
- **Staff-only modules** (`src/lib/lent/` but its parent reader) join `STAFF_ONLY_IMPORTS`; the parent reader joins
  `PARENT_CODE_ELSEWHERE`.
- **It never** charges a family by itself, sends an email about one student's lost piece, or loses sight of a piece
  because its student left.

## 9. When things go wrong

| What happens | What the portal does |
|---|---|
| Two volunteers lend one piece at once | One is saved. The other is told who has it |
| The phone loses its connection mid-press | The form keeps what was typed. Pressing again finds the loan already made to that student and says so |
| The wrong student was chosen | **Undo** in Just lent, or Take back later. An undone loan is left out of the piece's history, and stays in the audit log |
| A piece comes back that the portal says is in | Take back finds nothing out with that number, and says so |
| A student is made inactive with pieces out | The loans stay open and are marked. Take back still finds them |
| A piece marked as lost turns up after it was billed | **Put 114 back in use** doesn't touch the bill. Its dialog says "If the family was billed for it, you need to void that bill yourself." |

## 10. Slices

| # | Slice | Proves |
|---|---|---|
| L1 | **The list**: the tables, the switch, the permissions, items and pieces | 80 pieces in one press; a number is never doubled |
| L2 | **Hand out**, with undo and the swap; the family's staff page; the inactive warning | Two presses at once make one loan |
| L3 | **Take back**, one, all of a student's, or many; dates; staff home's line | A piece taken back can be lent again at once |
| L4 | **The parent's side**: Family, Calendar, and the reminders before a back-by date | Family A never sees B's piece. One email for a family and a day |
| L5 | **The return requirement**, with its reminders and copying a season | A student lent nothing is never reminded. The same day is never told twice |
| L6 | **Lost**, found, and the way to a bill | Nothing is charged without a second press |

Six slices, one more than #313 counted: taking back is a screen of its own. L1 comes first and L2 to L6 follow in order,
but L5 and L6 can change places. L6's QuickBooks button waits for B4, and the rest of L6 doesn't. Choosing a group in L2
uses the groups the calendar has today.

**Before L2 merges**, a person tries Hand out on a phone with 20 made-up students, against a paper list. If paper wins,
the screen changes first.

`seedTwoFamilies()` gives each family a loan with its own item name, and a staff note on its piece, so
`parent-isolation.test.ts` fails a page that shows the other's, or any note. Screens go through the design review at 390
and 1440. An area document, `docs/agents/lent-items.md`, comes with L1.

**Not in this change:** sheet music, a history of repairs, value that falls each year, a parent asking for a size, a loan
agreement checked before lending, scanning, printed labels, and a spreadsheet import. The last three wait until a club
asks. None of this is in the launch set (#204).

## 11. The owner's answers (2026-12-22)

1. **Reminders:** before every back-by date too, not only from the season's return requirement. The recommendation was
   the requirement alone. Section 4 says how a family is still told once.
2. **Handing out:** one student at a time, with the whole set in one press.
3. **Who it belongs to:** yes, an item says the club or the school, and parents see which.
