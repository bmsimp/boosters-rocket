# Online dues

What this covers: a family pays its dues online with no accounting system on: which payment service takes them, a payment and its lines, what counts toward a requirement, the parent's two pages, the staff page Dues payments and what needs a person, Mark paid beside an open payment, and the read-back. The design is `docs/superpowers/specs/2026-12-21-online-dues-payment-design.md` (its owner's answers in section 9). Built so far: slice D1, the core; D4, the staff side; and D3, Square, against its test stand-in ("Square" below). **No screen chooses a service yet**, so for every club `/season/pay` is Not found and there is no Pay your dues button. Stripe, the question on Integrations, the online fee and the "paid" email are D2.

## Which service

- One setting, `dues.service` (`{ service }`: `"none"`, or a store plugin's key), written only by `setDuesService()` (`src/lib/dues/set-service.ts`, staff only, audited `dues.service.changed`). It refuses a plugin that doesn't fill both `dues.checkout` and `dues.payments`, and any change while a payment is open or clearing, saying how many. The slot types are in `src/plugins/types.ts`.
- `duesTakenOn()` (`service.ts`) is the one answer to "can families pay online now": only while payments are tracked by hand (`paymentTracking()` is `byHand`) and the chosen plugin is on and fills both slots. With books on, or payments not tracked, it is null: no button, `/season/pay` Not found, a start refused.
- **One service, two uses.** A plugin of kind `store` is on while the store *or* dues use it, so two may be on. The store goes by `store.where` (`storeProvider()`), dues by `dues.service` (`duesProvider()`, both in `src/plugins/index.ts`). `setStoreWhere()` leaves the dues plugin on, `setDuesService()` leaves the store's on, and a service's Disconnect is refused while an order *or* a dues payment there isn't finished (`duesUnderWay()`, `underWayWords()`, `under-way.ts`). Whatever counts payments under way to hold something back calls `holdNewDues(tx)` first: it takes the `plugins.on` row `FOR UPDATE`, which a start takes `FOR SHARE`.

## A payment

- `dues_payment` (whose, who started it, the dues, the fee, always 0 until D2, the total, the plugin, its reference and page, the state) and `dues_payment_line` (the requirement, exactly one of family and student, title and name as they were, cents, cents refunded, `underway`). At most one `underway` line for each requirement and family or student: a partial unique index. Both are in `KEPT_TABLES`; neither is keyed by a QuickBooks id, so a change of company leaves them.
- States: `open` (its page can be paid), `clearing` (a bank payment on its way), `paid`, `refunded`, `closed` (nothing was paid). `applyDues()` (`apply.ts`) is the one writer of a move: forward only, the payment locked, its audit row (`dues.payment.paid`, `.closed`, `.refunded`, `.paid_short` and so on) in the same transaction.
- **Starting** (`startDuesPayment()`, `mine.ts`): the page posts keys the server made, an amount for each, and a stamp of what it showed (`duesStamp()`). What is owed is worked out again under the family's lock, and a changed figure is refused with the new ones; what is under way is read before what is paid, and the requirements are locked by id, as the season's setup does. Credit used on the same line at the same moment waits for the records' lock this holds, or this waits for it: whichever is second is refused (`docs/agents/fundraising.md`, "The one lock order"). The payment is committed before its service is asked for a page, so no lock is held over the outside call; no page, or one that isn't https, closes it with nothing charged. The service is told a reference, titles, first names and amounts: never a family's name or an email. 10 starts an hour for one person (`dues_start_parent`).
- **Amounts** (`rules.ts`, pure, shared with the form): $10.00 at the least on a line, or all that is left when that is less; never more than is left.
- **Paid only when read back.** A notice names payments and a return address proves nothing. Less than the total is never paid: it stays open and is audited once as `dues.payment.paid_short`, as a store order's is.
- **Cancel** and the day-old clean-up close a payment only once the service's `cancel()` says it can no longer be paid. When it can't say so, the payment is read back: it may have been paid. One with no page kept yet is closed here alone, checked again under its lock (`noPage`), and one with any money taken is never closed.

## What counts

- `paidOnline()` (`standings.ts`) adds up each paid line's cents less its refunds, for each requirement and family or student. The payment rule (`src/lib/seasons/kinds.ts`, `by-hand.ts`) puts it beside marks by hand: met by a mark, or when it reaches `owed_cents`. A part paid never meets it; Home and Season read "$90.00 left of $150.00". An amount raised later leaves the difference to pay. Nothing is copied into `requirement_progress`. Fundraising credit used on a line comes off first, and what is left has one rule, `leftOn()` (`docs/agents/fundraising.md`).
- Paid lines go on counting with books on, as marks do. With payments not tracked they show nowhere, and are kept.
- A refund of part of a payment with several lines is kept on the payment alone: nobody has said whose it was, so the lines stand until staff say ("Needs a look", below). What was paid over the dues goes back first and comes off no line: `offTheDues()` (`rules.ts`), the one rule.
- A requirement, step or season with a dues payment, whatever became of it, can't be removed (`docs/agents/seasons.md`).
- **A student who moves family**: the lines are by student, so what was paid counts for the student. The payment and its page stay the family's that paid, and are never found for another. What it paid counts for the new family (the owner, 2026-12-23), whose words never say anyone paid: "Paid" in full, "$90.00 owed" for the rest of a part (never "left of $150.00"), and while it is still open "$150.00 owed", with a line on Pay your dues that can't be ticked and doesn't say why. `paidOnline()` says how much was `byOthers`, and `partStanding()` leaves it out of what a parent reads, reminders included; staff read the whole.

## The pages

- `/season/pay` and `/season/pay/[paymentId]` (`src/app/(parent)/season/pay/`). `duesToPay()` gives Home and Season their one button each. A payment is looked up within the session's family, whichever guardian started it, and stays readable when the service is off or books are on. The e2e seed chooses no service, so `/season/pay` is in `NOT_FOUND_IN_THE_SEED` (`tests/e2e/parent-routes.ts`).

- **Dues payments** (`/staff/payments`, `src/app/staff/(app)/payments/`; reads in `staff.ts`): while a service is chosen or any payment exists (`duesShown()`, `menu.ts`), Not found otherwise, with its two permissions left off the roles checklist then. `Finance.Dues.Read` sees it and downloads it, each audited `dues.payments.read` before anything is shown; `Finance.Dues.ReadWrite` settles. One season's payments at a time (`?season=`), a payment's season being its first line's; Needs a look is every season's. It never holds the service's page or reference.

## Needs a look

- `looks.ts` is the one place that says which payments need a person: the page, the staff home's count (`dues-home.ts`), the download, the worker and the check of each press ask it.
- **Paid more than was owed**: `extraOn()` (`src/lib/seasons/by-hand.ts`, beside `leftOn()`): the hand mark, credit used and what was paid online, less the amount owed, never more than was paid online. A mark with no amount covers the line. On a waived line, only what came in after the waiver. None with no amount set, or while payments aren't tracked by hand. With several payments on a line the newest holds it, an older one only what is more. **Keep the extra** writes the cents to the line (`dues_payment_line.kept_cents`); it comes back only if the extra grows past that. Nothing a family owes or reads changes.
- **Refunded in part**, for several lines: **Choose what it was for** writes `refunded_cents` on each line. They add up to what came off the dues, none over its line. It can be said again from the payment's row, and asks again if more is refunded.
- **Paid short**: `takenCents` on a payment still open. No button: staff refund it at the service, and the payment closes once that is read.
- A press (`settle.ts`) sends the stamp of what was shown, worked out again under the locks. Audited `dues.payment.settled`. No parent page says staff settled, kept or looked at anything.

## Mark paid and an open payment

- `markPaid()` (`src/lib/seasons/staff-progress.ts`) makes every check first. Only when a payment under way is all that stands in the way does it leave its transaction, ask `closeForMark()` (`close-for-mark.ts`) to close that payment at its service, and check everything again. No lock is held while the service is asked, and a press that would be refused anyway closes nobody's payment.
- The service can't close it: it is read back. In: the mark is refused, since the line changed. Not in: "This family is paying on Stripe right now. Try again in a few minutes." A bank payment on its way, and one that came in short, are refused in words of their own, with nothing asked.
- A payment for other lines too closes whole, and only when the page said so (`closes`). The close is audited as the staff member's, `why: "marked_paid"`.
- **Locks.** The payment's lock comes last in the one lock order (`docs/agents/fundraising.md`): `applyDues()` takes it alone, `settle.ts` after the records, the settings and the requirements. Mark paid takes no payment's lock: it reads what is under way before what is paid, so one that lands between is seen, and none starts while it holds the records' lock.

## Square

`src/plugins/square/dues.ts` (staff and worker only, reached through the slots) fills `dues.checkout` and `dues.payments`. No payment in Square's sandbox is recorded yet (#181): `docs/runbooks/before-the-first-family.md`, part 9, "Dues on Square", is that check.

- **The page.** One payment link: a named amount for each line, quantity 1, and the fee, when it is handed one, as "Online payment fee". `pageLines()` is the one place that says so: should the sandbox refuse several named amounts, it answers one titled "Dues". The payment's id is the `reference_id` and makes the idempotency key. Taxes and discounts, tips, coupons, rewards, shipping and bank transfers are each turned off by name, since any would change the total or, for a bank transfer, fail days later with no rule for it.
- **Checked before use.** The order Square made must be at the location, with the reference, each line's amount and the portal's own total, on a page on Square's hosts, and its link kept in `square_payment_link`; or the link is deleted and the family refused.
- **`square_payment_link` serves both uses**: `order_id` or `dues_payment_id`, exactly one (a check). Each slot answers only for its own kind, at the seller and location connected now.
- **Reading back.** Each tender's payment is asked for. Paid is what is `COMPLETED` in US dollars; a bank transfer pending is `clearing`; an order canceled with nothing paid or pending is `expired`. An answer that can't be understood (another currency, another order's payment, a status not documented) is left out, never read as unpaid, and Health's Square line says so until that payment is read (`markUnreadDues()`); so is a payment Square doesn't find or refuses to give. Any other call that fails throws. Square's guide says a part refund lowers a payment's `amount_money`, its reference doesn't, and neither says what becomes of the tender's; so once anything is refunded, its amounts count only when they come to what the portal already read as taken, or to its own total, as they stand or with the refunds added back.
- **`cancel()`** refuses while a payment is completed or unfinished. A declined or canceled one doesn't hold the family's lines (the store's rule is stricter: any tender does).
- **A refund's notice** names an order Square makes for the refund, not the payment's, so a refund may show only at the worker's next read, 15 minutes at most.
- **Words.** `serviceUse()` (`service-use.ts`) says whether a service is used for the store, dues or both. Square settings, its Connect step, Disconnect, Health and Integrations go by it.

## Reading back

- Notices keep coming to `/api/store/webhook/[key]`, which answers while the plugin is on for either use, checks the signature first, and hands the references to both readers: `readOrdersAgain()` and `readDuesAgain()` (`read-back.ts`). Each passes over what isn't its own.
- The worker's `dues.read` (`job.ts`, every 15 minutes, core's) runs with or without a store: open and clearing payments, and paid ones for 60 days, or for as long as they need a look, each from the plugin it was started on, on or not. One plugin that fails stops no other. A payment open over a day is closed at the service first.

## Privacy and tests

- Parent code: `my-dues.ts`, `mine.ts`, `apply.ts`, `standings.ts`, `service.ts`, `stored.ts`, `rules.ts`. Staff and worker only: `set-service.ts`, `under-way.ts`, `read-back.ts`, `job.ts`, `staff.ts`, `looks.ts`, `settle.ts`, `close-for-mark.ts`, `on-lines.ts`, `menu.ts`, `service-use.ts`.
- `tests/integration/square-dues.test.ts`: Square against `tests/helpers/square-stub.ts`. `tests/integration/dues.test.ts` and `dues-staff.test.ts`, with the test plugin of `tests/helpers/dues.ts` (`duesOnTestService()`, replacing `duesProvider` from outside `src/`). `seedTwoFamilies()` gives both families a payment (`dues`), and `parent-isolation.test.ts` renders every parent page with dues taken online too.
