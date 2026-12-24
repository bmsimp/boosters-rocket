# Lent items

What this covers: the uniforms and instruments the club lends to students: items, their numbered pieces, who has each one, and the switch that turns lending on. The design is `docs/superpowers/specs/2026-12-22-lent-items-design.md`. Built so far: slice L1, the list; L2, Hand out with its swap and Undo, a family's Lent items box and the words before a press that makes someone inactive; L3, Take back with its Undo, many pieces at once, back-by dates changed, the staff home's line; L4, what a family sees and the reminders before a back-by date; L5, the season's requirement "Bring back lent items"; and L6, Mark as lost and asking the family to pay. "Who has had it" on a piece's page is in no slice yet. L6's QuickBooks button waits for "Bill this family" (slice B4 of `2026-12-21-bill-families-design.md`), and its slot `lent.bill` comes with it.

It is the core's, not a plugin: it asks no outside service for anything and stands on students and seasons.

## The switch

- Lending is the third part of the setting `parts.in_use` (`src/lib/settings/parts.ts`; `docs/agents/volunteering.md` has the other two), changed by an Admin on Settings, Forms, volunteering and lending. A value stored before it was built has no `lending`, which is off.
- **Off is not there**, unlike the other two, which say "coming soon" (`ComingSoonPart` leaves lending out, so no page can show it so). No menu entry or hub row (`lentMenu()`, `src/lib/lent/menu.ts`, joined in `staff-entries.ts` as the store's is), every page Not found, every write refused (`LENDING_OFF`), and its permissions left off the roles checklist (`permissionsLeftOut()`, `settings/roles/left-out.ts`). A role saved meanwhile keeps the ones it holds. A new page's second line is `if (!(await partInUse("lending"))) notFound();`.
- Turning it off is refused while a piece is lent, with the count. `setPartInUse()` locks the setting's row for update and each lending write holds it for share (`lendingHeld()`), so a write and the switch take turns: nothing is lent into a portal where lending is off.

## Items, pieces and loans

- Tables (migration `0098_lent_items`): `lent_item`, `lent_piece`, `lent_loan`. Every foreign key is `restrict`, all three are in `KEPT_TABLES`, and none is keyed by a QuickBooks id, so a change of company clears nothing.
- **Whether a piece is lent is read from its open loan** (`ended_on` null; one at most, `lent_loan_open_piece_uq`), never from `lent_piece.state`, which says only whether it may be lent: `ready`, `set_aside`, `lost`, `retired`. Late is an open loan whose `back_by` is before the club's today.
- One active item of a name and one piece of a number within its item, case ignored, by unique indexes (`lent_item_active_name_uq`, `lent_piece_item_number_uq`). A retired item's name is free; a retired piece's number is not.
- **Locks, in one order: the setting, the item, the piece.** Whatever lends or takes back a piece takes the same, several items in the order of their ids, then the pieces in theirs, then the student (for share), so two presses never wait for each other in a ring. Two presses adding the same numbers wait on the item, and the second is told which are taken; it adds none.
- Add pieces is all or nothing, 200 at the most (`numbersFrom()`, `rules.ts`). A range is whole numbers and keeps the zeros in front; one piece alone may be any text and may have a serial number.
- An item or a piece ever lent (an undone loan counts) can't be removed, only retired; one never lent can be removed. Retired is for good: nothing brings an item or a piece back. An item can't be retired while a piece of it is lent, and a retired item and its pieces are changed no more.
- Change this item and Change this piece send what the form began with too: a field left alone keeps what is stored now, and one someone else changed since is refused (`merged()`).
- An item's count of pieces leaves the retired ones out.

## Hand out

- `src/lib/lent/hand-out.ts`. Step 1's choices are the address of `/staff/lent/out`: `item` (one to six, `HAND_OUT_MAX`), `group` (empty for everyone), `back`, and `since`, when the visit began, for Just lent (a day at the most). `handOutChoices()` checks them at every load; anything wrong draws step 1 again with the choices kept, and `change` goes back to it.
- **`lendPieces()` saves every piece typed or nothing.** It answers what to fix by box, or the swap to answer first. A piece the student has already counts as lent and is said so, so a press made again after a lost connection makes no second loan. An answer to a swap names the loan it was about; another loan by then is asked about again.
- With a group chosen, only its students can be lent to. Two students of one name are told apart by their family's.
- **A press has no row of its own**: its loans share `lent_by`, `student_id` and `created_at` (the transaction's time), and the loan a swap ended has `updated_at` at that same moment, with `ended_by` the same person. So only the write that ends a loan sets `updated_at` on an ended one (Take back's as a swap's; a changed date is an open loan's alone), and the moment is compared in the database, never as a JavaScript date, which drops the microseconds.
- **Undo** (`undoLend()`) takes back the whole press: its loans end as `undone`, and the loan a swap ended is open again, the same row. Only for one's own press, and only while all of it is still with the student and the piece a swap took back is free and ready. Pressed twice, it changes nothing.
- What the form last lent and what Just lent last undid are held together (`out/answers.tsx`): each clears the other, so no answer on the page is out of date. The boxes can't change while a press is on its way, and a swap's question takes the focus on its words, never on a button.
- The phone trial's 20 students and their paper list are `tests/e2e/lent-trial-seed.ts`, on a pull request's preview only.

## Take back

- `src/lib/lent/take-back.ts`, and `/staff/lent/in`. The page is given every piece that is out and finds in it as the person types (`piecesFound()`, `rules.ts`): a whole number, any case, brings up the pieces with that number alone; part of a name, each student with all they have. `q` in the address is only what the box starts with. A student's family is named when anyone else has their name, with something out or not. Pieces of students no longer active are there, marked.
- **A press names loans, never pieces.** `takeBack()` takes one student's loans, one or many, in one transaction with an audit row each. A loan ended already is said to be back already and changes nothing; a piece lent again since is another loan, which an old page's press never touches and says so. No dialog asks first, since Undo is there.
- After a press the box is empty with the focus in it; when a student found by name still has something else, the name stays. Whatever fails keeps what was typed.
- **Undo** (`undoTakeBack()`) names the press: a loan of it and its moment, `updated_at` to the microsecond as text, compared in the database. One loan can be taken back twice, and the moment tells the two apart. The press is every loan the same person ended for that student at that moment; it opens them again as they were, whoever is still active. Refused once a piece of it is lent again (back since or not, but a loan undone doesn't count), set aside or retired, or its item retired. A swap is not in Just taken back: Hand out undoes it.
- Just taken back is this person's last five presses of the last day, on any page.
- **Many at once**, on an item's page: a lent row's id is its loan's, and Take back and Change the back-by date are `BulkAction`s, each row by `takeBack()` or `changeBackBy()` through `eachRow()`. Each row is a press of its own, so only the last five can be undone. A date is today or later, or No date, a choice of its own: an empty date is refused, so none comes off by a press made too soon (the owner, 2026-12-23). It is changed nowhere else.
- The staff home's line (`lent-home.ts`, `piecesLate()`) counts every late piece, for `Lent.Items.Read`, while lending is on.

## Lost

- `src/lib/lent/lost.ts`, on a piece's own page alone. Every press names the loan, as Take back's does.
- **Mark as lost charges nothing.** `markLost()` ends the loan as `lost` and sets the piece's state to `lost`, whoever is still active; no requirement, no email. From then the piece is in nothing a family reads, and L5's requirement counts it as not out: there is no second rule. No Undo: a mistake is put back in use and handed out again, and Hand out's and Take back's Undo refuse a piece lost since.
- **Who had it last** is the student of the piece's latest loan that ended as lost (`lostPiece()`). A press about an earlier one changes nothing.
- **Put 114 back in use** (`putBackInUse()`, audited `lent.loan.found`) makes it ready; the loan stays ended as `lost`, and no payment is touched. It asks first only where a charge may stand: with accounting on, and by hand once the family was asked.
- **Asking the family to pay** is a press of its own, only while `paymentTracking()` is `byHand`. `askFamilyToPay()` makes one required payment in a step of the current season and its one cover row in one transaction (`addPaymentForStudent()`, `src/lib/seasons/setup.ts`), so it is never asked of anyone else, not even for a moment. The student is the loan's. The permission is the season's, `Season.Steps.ReadWrite`, with `Lent.Items.Read`.
- `requirement.lent_loan_id` (migration `0116_requirement_lent_loan`; unique; payments only, by the check `requirement_lent_loan`) says which loss it is for. A loan is asked for once, in whatever season; removing the payment lets staff ask again, and a copied season leaves it out. It is a payment like any other after that, and the piece's page never says whether it is paid. No parent page reads the column.
- **Its locks are the money's, then lending's, then the season's**: the records' lock, `plugins.on` and `payments.byHand` (`heldByHand()`), the switch, the item, the piece, the student and family (for share), the season (for share), the step.

## On the records' own pages

- `src/lib/lent/on-records.ts`. A family's page has the **Lent items** box (`familyLent()`, `roster/[id]/family-lent.tsx`), with and without the books, after the page's `roster.family.read` row, for `Lent.Items.Read`. None of it is drawn with nothing lent.
- **Every press that makes a student or a family inactive hands its form `<LentNote />`** (`roster/lent-note.tsx`), Accounting links' take of the books' inactive included: how many pieces they still have, and of which items, whatever the reader may see of the list. The press goes through and the loans stay open. `tests/unit/health-forgotten.test.ts` finds a form without it.

## What a family sees

- **`myLent(familyId)` (`src/lib/lent/my-lent.ts`, parent code) is the one read.** It takes the session's family (the link's own row for the calendar link) and answers the open loans of its active students; nothing for a family that isn't active, or while lending is off. No parent page takes a piece's or a loan's id. It never answers who else had a piece, a staff note, a serial number, a cost, a count or a piece's state: a new field there is a decision named in a brief (`sort` is one, issue #453: Calendar's rule needs it, and no page draws it). A student who moves family takes their pieces along.
- Its words and order are `family-words.ts`, pure and parent code too: a student's first name, or the whole name where two of the family's share one. `byNumber` lives there, and `rules.ts`, which is staff only, passes it on.
- **Family** has a box for the club's things and one for the school's (`LentBoxes`, `family-boxes.tsx`), each only with something in it. A date that has passed stays as it is, with no "Late".
- **Calendar** has one line for a student and a day, counted and never named (`docs/agents/calendar.md`).
- **The reminders** are the season's (`docs/agents/seasons.md`): `piecesDueBack()` (`due-back.ts`, staff and worker only) gives `src/lib/seasons/due-reminders.ts` every piece still out that goes back 14 or 3 days from now, and they join the family's one email of that day. A new date is a new day to remind of; a piece given a day whose 14-day email has gone is in the 3-day one, and one given it after that is in none.

## The season asks for them back

- A requirement of kind `return` (issue #453; `docs/agents/seasons.md`) holds what it asks for in `requirement.return_of`: `everything`, `uniform` or `instrument` (the check `requirement_return_of`: this kind always, no other ever). It is asked of students only: everyone, groups or a chosen list.
- **It is met while the student has nothing out of that sort**, returned or never lent, whatever the back-by dates. `outCounts()` (`out-counts.ts`, parent code) counts the open loans of the students it is given by sort, and answers no item, number, note or other student; `returnStanding()` (`return-rules.ts`, pure) says it in words ("2 uniform pieces to bring back", "No uniform to bring back"). An item of the sort "other" counts only for everything. Nobody ticks it; staff may waive it.
- **A family is told of a piece once.** `ownLines()` (`return-rules.ts`) is the one rule for the reminders and Calendar: a requirement of the current season speaks for a piece when it is asked of that student, asks for that sort, and is due the very day the piece goes back, and that piece then has no line of its own, waived or not. An optional one is never emailed, so in the email it speaks only once it is waived; on Calendar it always does. A piece due another day keeps its own line and its own reminders.
- While lending is off it is as an untracked payment is: parents don't see it, it counts toward no step, staff read "Lending is off, so families don't see this.", it isn't offered, and a copied season leaves it out (`uncountedKinds()`, `src/lib/seasons/kinds.ts`).

## Who may, and the audit

- `Lent.Items.Read` sees the list and which students have what; `Lent.Items.ReadWrite` changes it and brings the first. Neither is Admin only. They show a student's name, never a guardian's contact details.
- Every write of the list is in `src/lib/lent/items.ts`, and of a loan in `hand-out.ts`, `take-back.ts` and `lost.ts`, one transaction with its audit row: `lent.item.add`, `.change`, `.retire`, `.remove`; `lent.piece.add` (one row for a press, with every number), `.change` (a new state too), `.remove`; `lent.loan.give` (one row for a press, with every piece), `.back` (one row for each piece, by hand or by a swap: `swappedFor`), `.date` (before and after) and `.undo` (a press of Hand out, or with `how: "returned"` before it, of Take back), `.lost` and `.found`, whose target is the student. Asking a family to pay writes the season's `season.requirement.add`, with the amount, the student and the loan. The pages write no read row: they list students of many families, as the roster and a group do, and show no one family's data.
- The staff note on a piece is for staff. `seedTwoFamilies()` lends each family's student a piece with such a note, and gives each a payment for a piece lost, so `tests/integration/parent-isolation.test.ts` fails a parent page that shows one, or the other family's item.

## The screens

`/staff/lent` (the items, retired ones apart; `?add=item`), `/staff/lent/[itemId]` (its pieces; `?show=lent|late|ready`, `?add=pieces`, `?change=item`) `/staff/lent/pieces/[pieceId]` (`?change=piece`, `?ask=pay`), `/staff/lent/out` (Hand out, the list's main button once a piece is ready) and `/staff/lent/in` (Take back, beside it while anything is lent), in `src/app/staff/(app)/lent/`. The buttons on a piece follow where it is: Set aside for repair and Retire while it is ready, Put 114 back in use while it is set aside or lost, Take back and Mark as lost while it is lent, and Ask Maya's family to pay for 114 while it is lost. No button is drawn for a slice not built.

Tests: `tests/integration/lent-parents.test.ts` (what a family sees), `due-reminders.test.ts` (the reminders), `tests/integration/return-requirement.test.ts` and `tests/unit/return-rules.test.ts` (the requirement), `tests/unit/lent-family-words.test.ts`, `tests/e2e/lent-parents.spec.ts`, `tests/integration/lent-items.test.ts`, `lent-hand-out.test.ts`, `lent-take-back.test.ts`, `lent-lost.test.ts`, `tests/unit/lent-rules.test.ts`, `tests/e2e/lent-hand-out.spec.ts`, `lent-take-back.spec.ts`, `lent-lost.spec.ts`; helpers in `tests/helpers/lent.ts` (`lending(true)` first: a test's club starts with it off, but `seedTwoFamilies()` turns it on and dates its loans from the real today, so a test with fixed days turns it off); the browser seed in `tests/e2e/lent-seed.ts`.
