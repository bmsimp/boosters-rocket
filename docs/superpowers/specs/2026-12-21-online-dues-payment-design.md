# Online dues payment without QuickBooks — design

**Status:** draft for the owner's review (2026-12-21). Nothing is built until he merges it. His answers are in section 9.
**Issue:** [#253](https://github.com/bmsimp/boosters-rocket/issues/253). Research: [#249](https://github.com/bmsimp/boosters-rocket/issues/249).
**Builds on:** `2026-11-28-accounting-plugin-design.md` (section 2a, payments by hand) and
`2026-11-29-store-plugin-design.md` (Stripe, Square and their way back).
**Overrides, once built:** the store spec's section 4, where one plugin of kind `store` is on at a time (section 4
here), and the accounting spec's section 2a, where a payment with no books is met only by a mark staff make.
**Mock:** `design/mocks/online-dues/index.html`.

The owner, 2026-12-21: include it now, spec first.

Words used here. **Dues** are the payment requirements of a season that carry an amount (`requirement.owed_cents`). A
**line** is one of them for one family or one student. What is **left** on a line is its amount less what was paid
online. The **payment service** is Stripe or Square.

## 1. What changes, in short

A club with no accounting system can let families pay dues by card, on Stripe's or Square's own page, all at once or a
part at a time. A line reads "Paid" once the portal has read back payments for all of it. Staff go on marking cash and
checks by hand. A club with QuickBooks on sees no change: its dues are paid through its invoices.

## 2. What parents see

**Home and Season.** While something can be paid online, the line that says "$150.00 owed" is followed by one button,
**Pay your dues**, for the family. It opens `/season/pay`. A line paid in part reads "$90.00 left of $150.00".

**Pay your dues** (`/season/pay`). Every line this family still owes that has an amount, each with a tick box, all
ticked: "Band camp fee, for Maya, $150.00 left". Each ticked line has a **Pay now** amount, which starts as all that is
left. A parent can lower it, to $10.00 at the least, or to all that is left when that is less. Then the online fee when
the club has one, the total, and one button whose words carry it: **Pay $304.00 on Stripe**.
By it: "You'll pay on Stripe's secure page, then come back here." With a fee, also: "The $4.00 fee is for paying
online. Paying the club by check or cash has no fee." A line with no amount isn't listed: the
club hasn't said what is owed. With nothing to pay it reads "You're all paid up. Thank you!"

**Coming back** (`/season/pay/[paymentId]`). One of:

| State | Words |
|---|---|
| Paid | "Thank you. Your payment of $304.00 is in." with what it was for, the fee, and what is still left |
| Open | "We're checking with Stripe." with **Check again**, **Go back to Stripe** and **Cancel this payment** |
| Clearing (a bank payment can take days) | "Your bank payment is on its way. This can take a few days." |
| Closed unpaid | "This payment wasn't finished, so nothing was charged." with **Pay your dues** |
| Refunded | "The club refunded this payment." |

Either guardian sees the family's payments. While one is open its lines read "Payment started" on Pay your dues, with a
way to it, so a second guardian doesn't pay again.

**One email** goes to the guardian who paid, once the payment is read as paid: what it was for, the amount, the fee, and
what is still left. It joins Settings, Emails, so staff can change its words.

**Reminders** before a due date gain the link to `/season/pay` while dues can be paid online, and say what is left on a
line paid in part.

## 3. What staff see

**Settings, Integrations, Payments** (shown while no accounting system is on, `Settings.Integrations.ReadWrite`, Admin
only). The two choices of today stay: Track payments by hand, or Don't track payments. With the first, one more
question: **Can families pay online?** No (the default), Stripe, or Square. Choosing a service that isn't connected
shows its Connect step under the choice; one already connected for the store is used as it is.

With a service chosen, one more field: **Online payment fee**, a flat amount added to each online payment. It starts
empty, for no fee, and is at most $10.00. Saving one needs a tick: "Families can also pay by check or cash, and we've
checked our state allows this fee."

**A requirement's progress page.** A line paid online reads "Paid $150.00 on Stripe, December 21", and one paid in part
"$60.00 of $150.00 paid". An online payment has no **Undo this payment**: money moved, so it is refunded where it was
taken. **Mark paid** and **Waive** go on working. On a line paid in part, Mark paid starts at what is left, and settles
the line whatever amount is typed, as a mark does today. If the
family has a payment open for that line, the portal closes it at the service first. When it can't be closed, the press
is refused: "This family is paying on Stripe right now. Try again in a few minutes."

**Dues payments** (`/staff/payments`, Money group, while a service is chosen or any payment exists). Newest first:
date, family, what for, dues, fee, state. **Download payments** gives a CSV for the treasurer. At the top, only when
there are any, what needs a person:

- *Paid more than was owed*: marked by hand and then paid online, or the amount was lowered after a payment. "Refund
  the extra on Stripe, or press **Keep the extra**."
- *Refunded in part*: "Stripe says $150.00 of $300.00 was refunded. **Choose what it was for**."
- *Paid short*: the service took less than the total. Nothing is marked paid.

The staff home shows one line with their count.

## 4. The core and the plugins

**The core** (`src/lib/dues/`) owns the choice, the pages, what is owed and what was paid. **A plugin** gives a payment
page and says where a payment stands.

| Setting | Holds |
|---|---|
| `dues.service` | `none`, or an installed plugin's key that fills `dues.checkout` |
| `dues.fee_cents` | The flat online fee, 0 for none |

| Core table | Holds |
|---|---|
| `dues_payment` | `family_id` (from the session, `restrict`), who started it, the dues, the fee, the total, the plugin, its reference and page address, the state (`open`, `clearing`, `paid`, `refunded`, `closed`), when paid and closed, what staff settled and who |
| `dues_payment_line` | The payment, the requirement (`restrict`), exactly one of family and student, the title and name as they were, the cents, the cents refunded, and `underway`: true while it is open or clearing |

One `underway` line at most for each requirement and family or student (a partial unique index), so two guardians
pressing at once make one payment. A line can have any number of paid ones, one after another. Neither table is keyed
by a QuickBooks id, and both are kept (`KEPT_TABLES`).

**How a line counts.** The payment rule (`src/lib/seasons/kinds.ts`) adds up a line's paid cents, less refunds,
beside marks by hand. It is met when they reach the amount owed, or by a mark. A part paid never meets it, so its step
stays open. The fee never counts toward dues. If staff raise the amount later, the difference is left to pay. Nothing is
copied into `requirement_progress`, so a refund needs nothing undone there. Paid lines go on counting if the club turns
QuickBooks on later, as marks do. With Don't track payments they show nowhere, and are kept.

**Slots**, new in `src/plugins/types.ts`:

| Slot | What it does |
|---|---|
| `dues.checkout` | `begin(payment)`: a payment page for a reference and its lines (a title and cents each, the fee a line of its own), or a refusal in words |
| `dues.payments` | `states(refs)`: open, clearing, paid, refunded or expired, with the cents taken and refunded; `cancel(ref)`, true only when it can no longer be paid |

**One service, two uses.** Today a store plugin is on only while the club's store is there. After this, a plugin of
kind `store` is on while the store *or* dues use it, so two may be on: the store in Square, dues on Stripe. The store
goes by `store.where` alone (`storeProvider()`), and dues by `dues.service`. Changing either never disconnects a service
the other uses, and Disconnect is refused while an order or a dues payment is open.

**The way back.** Notices keep coming to `/api/store/webhook/[key]`, because Stripe's endpoint and Boosters Rocket
Connect both hold that address. The route answers while the plugin is on for either use, checks the signature first as
now, and hands the references to both readers. Each reads back only its own. The worker reads open payments every 15
minutes, and paid ones for 60 days for refunds, as it does orders.

**Stripe.** A Checkout Session with a line per dues line, its name and amount given at the time (`price_data`), so
nothing is added to the club's Stripe products. **Square.** A payment link whose order carries a name and amount for
each line. Square documents a single named amount (quick pay); several in one link is tried in its sandbox first. If it
refuses, the link carries one amount, titled "Dues", and the portal keeps the lines.

## 5. Rules it must meet

- **The family is the session's.** `/season/pay` posts which lines are ticked and how much on each, as keys the server
  made from this family's own lines, and a stamp of what was shown. The server works out again what is left and the
  fee, and refuses when either has changed, showing the new figures. A payment's id is looked up within the family,
  `notFound()` otherwise.
- **The server checks every amount.** What the parent types is held between the least allowed and what is left. The
  total they were shown is what they pay. An amount staff change later doesn't touch a payment already started.
- **The fee keeps to the card networks' rules** for a convenience fee: flat, the same for every card, shown as its own
  line before the parent pays, and only where families can pay another way. It isn't a percentage, because Stripe's
  surcharge for payment pages is a private preview, and Square isn't known to support one on a payment link. State law
  is the club's to check, and the portal gives no legal advice.
- **No card data reaches the portal.** The service is told a reference, titles, first names and amounts: no family
  name, no email. The parent types their own there.
- **Paid only when read back.** Nothing in a notice or a return address is believed. Less than the total is never
  paid.
- **Audit**, in the write's transaction: `dues.service.changed`, `dues.fee.changed`, `dues.payment.started`, `.paid`,
  `.closed`, `.refunded`, `.paid_short`, `.settled`, and `dues.payments.read` for the staff page and its download.
- **Permissions.** `Finance.Dues.Read` sees Dues payments, and `Finance.Dues.ReadWrite` settles what needs a person.
  Neither is Admin only. The words "Paid online" on a progress page need no more than it needs today.
- **Limits.** Starting a payment is limited per person, 10 an hour, as a store checkout is.

What it must never do: call a part paid "Paid", save a card, charge a family by itself, add a late fee, or tell a
parent another family's state.

## 6. When things go wrong

| What happens | What the portal does |
|---|---|
| The parent leaves the service's page | The payment stays open. It closes after a day, or when they cancel it |
| The notice is lost | The 15-minute read finds it, or **Check again** does |
| The student moves to another family, or a requirement no longer asks them | A payment made still counts for that student and requirement. An open one is left to finish |
| QuickBooks is turned on with a payment open | No new one starts. The open one is read to its end and counts |
| The club changes service | Refused while a payment is open or clearing, in words saying how many |
| The payment is disputed at the bank | Not shown. The club hears from the service, and marks it there |

## 7. Slices

| # | Slice | Proves |
|---|---|---|
| D1 | **The core.** Tables, parts of a line, `dues.service`, the slots, the rule reading paid lines, Pay your dues and its return page, the widened route and read-back, a plugin on for either use. A test plugin fills the slots. | Family A can't start, see or finish B's payment. Two guardians at once make one. Two parts make a line paid, and one doesn't. A forged notice changes nothing. The store works as before |
| D2 | **Stripe**, with the Settings question, the online fee and the paid email. | A sandbox payment for two lines and a fee reads paid, and one abandoned closes |
| D3 | **Square**. | The same in Square's sandbox, through Boosters Rocket Connect |
| D4 | **Dues payments** for staff: the list, the download, refunds, paid more than was owed, the staff home line, the documents. | A refund makes the line owed again. Mark paid closes an open payment first |

**Proof before merge.** The store's payment code has no recorded test payment yet (#181). D2 and D3 each merge only
with a sandbox payment recorded for that service, which the owner makes or approves.

New parent pages join `parent-isolation.test.ts` and `parent-params.ts`, and `seedTwoFamilies()` gives both families a
payment. Screens go through the design review at 390 and 1440.

## 8. Not in this change

Payment plans with set dates, autopay and saved cards; a percentage card fee; paying QuickBooks invoices through
Stripe or Square; refunds made from the portal; fundraising credit (#269); donations; any currency but US dollars.

## 9. The owner's answers (2026-12-21)

1. **Several dues at once:** yes, one payment for everything ticked.
2. **Part payments:** yes, any amount, with the portal tracking what is left. (Against the draft's recommendation. The
   $10.00 least amount is the draft's own, since a card payment has a fixed cost: strike it if any amount means any.)
3. **The card fee:** the family pays it, as a flat fee the club sets. Asked again after the card rules were read
   (section 5), because a percentage isn't available on the pages this uses.
4. **An email when a payment is in:** yes, one, to the guardian who paid.

Sources for answer 3, read 2026-12-21: [Stripe on convenience fees](https://stripe.com/resources/more/convenience-fees),
[Stripe's automatic surcharge](https://docs.stripe.com/payments/checkout/surcharge/automatic-surcharge),
[Square on card surcharges](https://squareup.com/help/us/en/article/8596-set-up-and-manage-card-surcharges), and
[a Square developer forum post on online surcharges](https://developer.squareup.com/forums/t/us-credit-only-surcharge-with-web-payments-sdk-and-payments-api-supported-approach/27976).
