# Online dues

What this covers: a family pays its dues online with no accounting system on: which payment service takes them, a payment and its lines, what counts toward a requirement, the two pages, and the read-back. The design is `docs/superpowers/specs/2026-12-21-online-dues-payment-design.md` (its owner's answers in section 9). Built so far: slice D1, the core. **No installed plugin fills the dues slots yet**, so for every club `/season/pay` is Not found, there is no Pay your dues button, and no screen chooses a service. Stripe, the question on Integrations, the online fee and the "paid" email are D2; Square is D3; the staff page Dues payments, its permissions, settling what needs a person and Mark paid closing an open payment are D4.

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
- A refund of part of a payment with several lines is kept on the payment alone: nobody has said whose it was, so the lines stand until staff can say (D4).
- A requirement, step or season with a dues payment, whatever became of it, can't be removed (`docs/agents/seasons.md`).
- **A student who moves family**: the lines are by student, so what was paid counts for the student. The payment and its page stay the family's that paid, and are never found for another. What it paid counts for the new family (the owner, 2026-12-23), whose words never say anyone paid: "Paid" in full, "$90.00 owed" for the rest of a part (never "left of $150.00"), and while it is still open "$150.00 owed", with a line on Pay your dues that can't be ticked and doesn't say why. `paidOnline()` says how much was `byOthers`, and `partStanding()` leaves it out of what a parent reads, reminders included; staff read the whole.

## The pages

- `/season/pay` and `/season/pay/[paymentId]` (`src/app/(parent)/season/pay/`). `duesToPay()` gives Home and Season their one button each. A payment is looked up within the session's family, whichever guardian started it, and stays readable when the service is off or books are on. The e2e seed chooses no service, so `/season/pay` is in `NOT_FOUND_IN_THE_SEED` (`tests/e2e/parent-routes.ts`).

## Reading back

- Notices keep coming to `/api/store/webhook/[key]`, which answers while the plugin is on for either use, checks the signature first, and hands the references to both readers: `readOrdersAgain()` and `readDuesAgain()` (`read-back.ts`). Each passes over what isn't its own.
- The worker's `dues.read` (`job.ts`, every 15 minutes, core's) runs with or without a store: open and clearing payments, and paid ones for 60 days, each from the plugin it was started on, on or not. One plugin that fails stops no other. A payment open over a day is closed at the service first.

## Privacy and tests

- Parent code: `my-dues.ts`, `mine.ts`, `apply.ts`, `standings.ts`, `service.ts`, `stored.ts`, `rules.ts`. Staff and worker only: `set-service.ts`, `under-way.ts`, `read-back.ts`, `job.ts`.
- `tests/integration/dues.test.ts`, with the test plugin of `tests/helpers/dues.ts` (`duesOnTestService()`, replacing `duesProvider` from outside `src/`). `seedTwoFamilies()` gives both families a payment (`dues`), and `parent-isolation.test.ts` renders every parent page with dues taken online too.
