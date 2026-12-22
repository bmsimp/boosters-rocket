# Lent items

What this covers: the uniforms and instruments the club lends to students: items, their numbered pieces, who has each one, and the switch that turns lending on. The design is `docs/superpowers/specs/2026-12-22-lent-items-design.md`. Built so far: slice L1, the list. Nothing in the portal makes a loan yet (Hand out is L2, Take back L3), parents see nothing of it (L4), and no requirement asks for things back (L5, which adds `requirement.return_of`).

It is the core's, not a plugin: it asks no outside service for anything and stands on students and seasons.

## The switch

- Lending is the third part of the setting `parts.in_use` (`src/lib/settings/parts.ts`; `docs/agents/volunteering.md` has the other two), changed by an Admin on Settings, Forms, volunteering and lending. A value stored before it was built has no `lending`, which is off.
- **Off is not there**, unlike the other two, which say "coming soon" (`ComingSoonPart` leaves lending out, so no page can show it so). No menu entry or hub row (`lentMenu()`, `src/lib/lent/menu.ts`, joined in `staff-entries.ts` as the store's is), every page Not found, every write refused (`LENDING_OFF`), and its permissions left off the roles checklist (`permissionsLeftOut()`, `settings/roles/left-out.ts`). A role saved meanwhile keeps the ones it holds. A new page's second line is `if (!(await partInUse("lending"))) notFound();`.
- Turning it off is refused while a piece is lent, with the count. `setPartInUse()` locks the setting's row for update and each lending write holds it for share (`lendingHeld()`), so a write and the switch take turns: nothing is lent into a portal where lending is off.

## Items, pieces and loans

- Tables (migration `0086_lent_items`): `lent_item`, `lent_piece`, `lent_loan`. Every foreign key is `restrict`, all three are in `KEPT_TABLES`, and none is keyed by a QuickBooks id, so a change of company clears nothing.
- **Whether a piece is lent is read from its open loan** (`ended_on` null; one at most, `lent_loan_open_piece_uq`), never from `lent_piece.state`, which says only whether it may be lent: `ready`, `set_aside`, `lost`, `retired`. Late is an open loan whose `back_by` is before the club's today.
- One active item of a name and one piece of a number within its item, case ignored, by unique indexes (`lent_item_active_name_uq`, `lent_piece_item_number_uq`). A retired item's name is free; a retired piece's number is not.
- **Locks, in one order: the setting, the item, the piece.** Whatever lends or takes back a piece takes the same. Two presses adding the same numbers wait on the item, and the second is told which are taken; it adds none.
- Add pieces is all or nothing, 200 at the most (`numbersFrom()`, `rules.ts`). A range is whole numbers and keeps the zeros in front; one piece alone may be any text and may have a serial number.
- An item or a piece ever lent (an undone loan counts) can't be removed, only retired; one never lent can be removed. Retired is for good: nothing brings an item or a piece back. An item can't be retired while a piece of it is lent, and a retired item and its pieces are changed no more.
- Change this item and Change this piece send what the form began with too: a field left alone keeps what is stored now, and one someone else changed since is refused (`merged()`).
- An item's count of pieces leaves the retired ones out.

## Who may, and the audit

- `Lent.Items.Read` sees the list and which students have what; `Lent.Items.ReadWrite` changes it and brings the first. Neither is Admin only. They show a student's name, never a guardian's contact details.
- Every write is in `src/lib/lent/items.ts`, one transaction with its audit row: `lent.item.add`, `.change`, `.retire`, `.remove`; `lent.piece.add` (one row for a press, with every number), `.change` (a new state too), `.remove`. The pages write no read row: they list students of many families, as the roster and a group do, and show no one family's data.
- The staff note on a piece is for staff. `seedTwoFamilies()` lends each family's student a piece with such a note, so `tests/integration/parent-isolation.test.ts` fails a parent page that shows one, or the other family's item.

## The screens

`/staff/lent` (the items, retired ones apart; `?add=item`), `/staff/lent/[itemId]` (its pieces; `?show=lent|late|ready`, `?add=pieces`, `?change=item`) and `/staff/lent/pieces/[pieceId]` (`?change=piece`), in `src/app/staff/(app)/lent/`. The buttons on a piece follow where it is: Set aside for repair and Retire while it is ready, Put 114 back in use while it is set aside, none of them while it is lent. No button is drawn for a slice not built.

Tests: `tests/integration/lent-items.test.ts`, `tests/unit/lent-rules.test.ts`; helpers in `tests/helpers/lent.ts` (`lending(true)` first: a test's club starts with it off); the browser seed in `tests/e2e/lent-seed.ts`.
