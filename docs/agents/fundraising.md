# Fundraising credit

What this covers: what a fundraiser raised, given to families and taken off their dues, as the same share for everyone or as an amount for each family: the setting, fundraisers and their credits, families' balances, using one on a payment, and what a parent reads. The design is `docs/superpowers/specs/2026-12-22-fundraising-credit-design.md`. Built so far: slices F1 (Equal shares) and F2 (By family), with payments tracked by hand. Credit memos in QuickBooks (F3) are not built, and no screen offers them.

It is the core's, not a plugin. It holds no money and takes none: a credit lowers what a family owes the club, and is never called a donation, a gift, tax-deductible or the family's money, on any screen.

## The setting, and when it works

- `fundraising.credit` (`src/lib/fundraising/setting.ts`), kept as `{ way }`: `off` until an Admin changes it on Settings, Fundraising credit (`Settings.Fundraising.ReadWrite`, Admin only). `equal` is Equal shares, `family` By family.
- **By family is a tax risk for a 501(c)(3)**, so its warning (`TAX_WARNING`) shows whenever it is picked, and changing to it needs its line ticked (`TAX_TICK`), every time, from Off or from Equal shares. The server refuses it without (`NOT_TICKED`), and the tick is never filled in. The audit row of the change keeps the line (`after.ticked`), with who and when; no page shows it. Saving with nothing changed asks for no tick. The portal gives no tax advice beyond the spec's words.
- **It works only while payments are tracked by hand** (`paymentTracking()`). Otherwise the setting can't be turned on, and giving and using are refused in one sentence (`NOT_BY_HAND`). Balances are kept, and Season says nothing of them. Take back and Put it back work whatever is tracked, since they only return what was given.
- Off gives nothing new. Balances still show and can still be used. Changing the setting changes nothing already given.
- `lockToWrite()` holds the setting to what a press gives: Give shares needs `equal`, Give credits `family`; adding a fundraiser and Give the same share need either.
- The pages, for `Finance.Credit.ReadWrite`, are there while the setting isn't Off or once any credit was ever given (`fundraisingShown()`, and `fundraisingMenu()` for the menu's Money group). Otherwise they are Not found. Every page's second line asks it.
- With no books, Fundraising may be the Money group's only page, so `/staff/money` is a page of the core as the other hubs are: it opens for anyone with a page in the group.

## What is stored

- Migration `0111_fundraising_credit`: `fundraiser`, `fundraising_credit` (a share or a credit given: `cents`, `taken_back_cents`) and `fundraising_use` (credit used on a payment, for a family or a student). Every foreign key is `restrict`, all three are in `KEPT_TABLES`, and none is keyed by a QuickBooks id.
- **A balance is worked out, never stored** (`creditBalances()`, `standings.ts`): what was given less what was taken back, less every use not put back. A family's balance is one sum, whichever student or fundraiser it came from, and carries to the next season.
- A credit is live while some of it isn't taken back. One live credit for each student, or family, of a fundraiser, by two partial unique indexes. Which way a fundraiser was given (`fundraiser.way`, written with its credits and meaning nothing until then: a new one says `equal`), who shares are for and the share itself are all fixed while there is one live credit (`givenAs()`). With none, a fundraiser follows the club's setting. A credit taken back in full may be given again; one taken back in part still counts as given.
- A use is `used` or `put_back`. `waiting` and `stuck` are for F3: they would hold the balance and not yet count on the payment. A use's amount never changes: returning part of one ends it and writes another for what still counts.

## The sums

- `rules.ts` is pure, shared by the forms and the server. `evenSplit()`: whole cents, what is over stays with the club. Every active family or student counts, whoever took part. A share may be lowered, never raised above the split.
- `comesOff()`: on each ticked line, the smaller of what is owed and what the family has left when its turn comes.
- **What is left on a payment has one rule, `leftOn()`** (`src/lib/seasons/by-hand.ts`): the amount, less credit used, less what was paid online, never below zero. `partStanding()` gives its words. Home, Season, Pay your dues, the reminder emails, the progress page and every write ask these. Never subtract a credit anywhere else. How much too much was paid is `extraOn()`, beside it.
- "Paid with fundraising credit" only when credit alone covers it; with any money paid online beside it, "Paid". A part reads "$50.00 left of $150.00" with "Fundraising credit: $100.00 off." under it to a parent, and "$100.00 fundraising credit, $50.00 left" to staff. A reminder email says only what is left.
- With books on, credit used counts as an online payment does (`docs/agents/dues.md`): in full it stays paid, and a part is left to the books' words.

## The one lock order

Every write of credit is one transaction, and takes its locks in this order, so no two wait for each other in a ring:

1. the records' lock, `RECORDS_LOCK`, alone (`lockRecords()`);
2. the settings, for share: `plugins.on`, `payments.byHand`, then `fundraising.credit` (its own save holds that row for update);
3. the fundraiser, for update;
4. the families whose balances are read or written, by id, for no key update (`lockFamilies()`);
5. the payment requirement, for update;
6. its uses, credits and marks;
7. dues payments, by id, for update (`docs/agents/dues.md`, "Mark paid and an open payment"): last, since a payment coming in takes its own lock alone.

- The season's setup and Mark paid lock the requirement (5) before its marks (6). `setRequirementOwed()` returns credit, so it takes 1 and 4 first (`lockCreditOn()`).
- `startDuesPayment()` holds the records' lock shared, then locks the requirements. So a use of credit and a dues payment for one line take turns: whichever is second works out what is owed again and is refused. Read what is under way before what is paid, so a payment that lands between the two reads is seen.
- `changeFundraiser()` takes the fundraiser alone.

## What each press does

- Each page hands its press a **stamp** of what it showed (`stampOf()`): who counts, what is owed, each balance. The library works all of it out again under the locks, and refuses any difference (`CHANGED`). Two presses at once are taken in turn, and the second is refused.
- **Give shares** (`giveShares()`): once for a fundraiser, everyone or nobody. **Give the same share** (`giveSameShare()`): for someone with none who joined or came back, while a whole share is left. A student already counted gets no second one after moving family.
- **Give credits** (`giveCredits()`, By family): an amount typed for each active family with none from this fundraiser, an empty box or a zero giving nothing. All of a press's credits are given or none. The sum is added up again under the lock on the fundraiser, with what was given before, and never passes what was raised; the rest stays with the club. Staff may come back for a family left out while money is left. It is for families, never a student. There is no change button: a credit is taken back in full, any use of it put back first, and given again. Two families of one name are told apart by their students' names.
- One given by family never takes a share, nor one given as shares a credit. Give the same share goes on in either setting, since it is equal for everyone.
- **Use credit** (`applyCredit()`, `using.ts`): the current season's payments with an amount, optional ones too. It leaves out lines marked paid or waived, and inactive families. A line with a dues payment open or clearing is listed without a tick and refused.
- **Take back this credit** (`takeBack()`): the smaller of what is left of that credit and what its family has left. It is also how an inactive family's balance goes back to the club.
- **Put it back** (`putBack()`), on the payment's progress page and only for `Finance.Credit.ReadWrite`, which brings `Season.Progress.Read` with it on the roles checklist (`SEE_WITH`): to the family whose balance it was.
- **A fundraiser** can have its name, date and total changed, never to less than was given. A higher total changes no share. Nothing removes one.
- **A payment's amount lowered** returns what is over to the balance in the same transaction, the newest use first (`returnExcess()`); cleared, it returns all of it. What is over is counted as `leftOn()` counts, credit and what was paid online: money on a mark made by hand isn't, since a mark settles the line whatever was received. While a line with credit on it is being paid online, an amount too low for both is refused (`creditAwaitsDues()`), because that money could land with nothing to return the credit then. Waiving a line leaves its credit there.
- Mark paid for one fills in what is left. Mark paid for many leaves out lines with credit on them, and the server refuses them. Each press says how much credit the page showed, and is refused when it is another now (`markPaid()`, `credit`).
- A requirement, step or season credit was ever used on can't be removed, put back or not (`creditHeld()`).

## A student who moves family

Credit used on a student's payment stays with the payment, and a balance stays with the family that has it. The new family reads "Paid" or "$50.00 owed", never that credit or another family was involved: `creditUsed()` says how much was `byOthers`, and `partStanding()` leaves it out of a parent's words.

## Privacy, audit and tests

- Parent code: `my-credit.ts` (one figure, the session family's), `standings.ts` (only the families and students asked about; null, everyone, is for staff), `rules.ts`. Staff only: `setting.ts`, `menu.ts`, `fundraisers.ts`, `using.ts`. A parent never reads a fundraiser's name, the club's total, who gave a credit or which way it was given: their words are the same in both settings. No email or push is sent.
- Audit: a row for each family in the write's transaction, `target_type` `family`: `fundraising.credit.given`, `.taken_back`, `.used`, `.put_back`; and `fundraising.fundraiser.added`, `.changed`, `fundraising.setting.changed`. What a lowered amount returns has `why: "amount_lowered"`.
- `tests/integration/fundraising.test.ts` (the setting, giving shares, taking back, permissions), `fundraising-by-family.test.ts` (the tick, giving credits, the two ways on one fundraiser, a parent's words the same) and `fundraising-use.test.ts` (using, dues at the same moment, lowering, moving, what a parent reads); `tests/unit/fundraising-rules.test.ts`; `tests/e2e/fundraising.spec.ts`, with its seed `fundraising-seed.ts`. `tests/helpers/fundraising.ts` seeds credit by hand, and `seedTwoFamilies()` gives both families a balance and a use (`credit`).
