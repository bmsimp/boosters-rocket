# Sales tax on Stripe and Square store orders — design

**Status:** approved by the owner on 2026-12-22 (his answer is in section 9). T1 is built, but for its two sandbox orders. T2 is
built (issue #461), but for its taxed sandbox payment.
**Issue:** [#349](https://github.com/bmsimp/boosters-rocket/issues/349). Research: [#317](https://github.com/bmsimp/boosters-rocket/issues/317), section 3a.
**Builds on:** `2026-11-29-store-plugin-design.md`, sections 1, 2 and 4 (Square, Stripe and the way back).
**Changes, once built:** that spec's Tax row. Square's tax is asked for, not assumed, and Stripe Tax is an Admin's
choice in the portal.
**Mock:** `design/mocks/store-sales-tax/index.html`.

The owner, 2026-12-22: include it now, spec first.

Words used here. The **service** is Stripe or Square. **Added tax** is charged on top of the price. **Included tax** is
already inside it. What the service **took** is the whole amount the family paid there.

## 1. What changes, in short

A club that charges sales tax has it added on the service's own page, before the family pays. The portal reads back
how much it was, and shows it to the family and to staff. The portal never works tax out, and never says whether a
club owes any.

**Before T1 and T2:** the Stripe checkout never asks for tax, so no order carries it, even for a club with Stripe Tax on. The
Square checkout expects Square to add each item's own tax but doesn't ask it to, and Square's documentation doesn't say
what a payment link does then. The family's order page says tax was added on the payment page either way.

## 2. What parents see

**Your bag.** When the service may add tax, the total reads **Total before tax**. The button drops its amount, since
the portal can't know the final one: **Pay on Stripe**. The line by it: "You'll pay on Stripe's secure page, which adds
any sales tax before you pay. Then you'll come back here." When it can't, nothing changes.

**Your order**, once paid:

| What the service said | What the page shows |
|---|---|
| Added tax | "Sales tax $5.66", then "Total paid $81.66" |
| Included tax | "Total paid $76.00", then "Includes $5.30 sales tax." |
| No tax | "Total paid $76.00" and no word of tax |
| Not known (an order from before this, or one paid through QuickBooks) | Today's sentence, unchanged |

While an order waits, its total reads "Total before tax" if tax may be added.

## 3. What staff see

**Store settings, Stripe's card** (`Settings.Store.ReadWrite`, Admin only) gains one line, **Sales tax**, and one
button:

| State | Words | Button |
|---|---|---|
| Off, the default | "Not added to orders." | **Turn on Stripe Tax** |
| Off, and Stripe isn't ready | "Stripe's tax setup isn't finished. Finish it in Stripe, then check again." | **Open tax setup in Stripe**, **Check again** |
| On | "Added by Stripe Tax." | **Turn off Stripe Tax** |
| On, with nowhere registered in Stripe | "Stripe has no place where the club collects tax, so it adds none. Add one in Stripe." | **Open tax setup in Stripe**, **Turn off Stripe Tax** |
| The key can't read it | "This Stripe key can't read the club's tax setup. Connect a key that can." | none |

Turning it on asks first: "Stripe adds sales tax where the club is registered, and charges the club a fee on those
sales. Families see the tax before they pay." Once on, one more line: "Stripe goes by the buyer's address. For pickup,
you can set a pickup place on each product in Stripe."

**Square's card** has no switch. Its tax is set on each item in Square, so one line says: "Square adds the sales tax set
on each item there."

**Store orders.** Total shows what the service took, with "$5.66 sales tax" under it. An order with no tax known shows
its total as now.

**Download orders** gains two columns at its end: **Sales tax** and **Amount taken**. They are filled on an order's
first line only, so a treasurer can add up the column. (Order total repeats on every line today, and stays.)

## 4. The two services

**Stripe.** With the choice on, the Checkout Session is made with `automatic_tax[enabled]`. Stripe has no account
default that covers a Session, so the portal must ask each time.

- *Turning it on* reads Stripe's tax settings (their `status` must be `active`) and its active registrations. Both are
  read again when Store settings is drawn, and nothing is stored but the choice.
- *The answer is checked* as now, before the family is sent on: the subtotal must be the order's total. Also, the
  Session must say automatic tax is on. Otherwise it is closed at once.
- *A refusal is told apart.* Today every refusal reads as "Stripe's prices have changed". With tax on, the portal reads
  the tax settings again, and says so only when they are still active.
- *The address is Stripe's to ask for.* Its page collects what it needs. The portal sends none and is given none.

**Square.** The payment link's order carries `pricing_options.auto_apply_taxes: true`, so Square applies the taxes set
in its catalog. The check of each line's price stays: that price is before tax.

**Which address, for a pickup order.** Stripe goes by the billing address the buyer types. A buyer from the next town
may be charged that town's rate, or none. Stripe lets a product carry a place of its own (`performance_location`) when
its tax code allows one. General goods do. So do Stripe's clothing codes, by its
list of [tax codes](https://docs.stripe.com/tax/tax-codes) (read 2026-12-24); the owner's check tries one. The club sets it
in Stripe, on the product, and the portal only points there.

## 5. What the portal keeps

| Where | New | Holds |
|---|---|---|
| `store_order` | `taken_cents`, `tax_cents` | What the service took, and the tax in it. Both null until read back, and null when the service didn't say |
| `stripe_connection` | `sales_tax` | The choice, false to start. It belongs to the account: connecting another starts at off |

The migration only adds columns. Orders paid before it stay as they are, and none is read again.

- `StoreOrderStanding` gains `taxCents`. Stripe's is `total_details.amount_tax`, and Square's the order's
  `total_tax_money`. Anything but a whole amount in US dollars is null, never 0.
- `applyOne()` writes both with the change to paid or refunded, in its transaction, and its audit row names them.
- Tax was **added** when what was taken is the order's total and the tax together. Otherwise it was included.
- `store.checkout` gains `mayAddTax()`: Square's is true, Stripe's is the choice, QuickBooks' isn't filled. The bag asks
  it for its words alone.

## 6. Rules it must meet

- **Never paid for less than its total.** That check stays as it is. A discount (#353) is where it changes.
- **Never sold without tax by accident.** With tax on, a Session Stripe won't make is a checkout refused, never one
  tried again without tax.
- **Read back, never worked out.** No rate and no sum of ours is ever shown as tax.
- **No tax advice.** No screen says a club should, must or needn't collect.
- **Nothing new about a family.** The address and the tax's place stay at the service. The portal keeps the amount.
- **Audit:** `store.tax.changed`, with before and after, in the write's transaction.
- **A choice changed later** doesn't touch a payment page already made. It is read back as it was paid.

## 7. When things go wrong

| What happens | What the portal does |
|---|---|
| Stripe's tax setup stops being ready while tax is on | Checkout is refused: "The club's store can't take payments right now. Please check back later." The bag stays. Health shows "Stripe can't work out sales tax, so families can't check out", with the way to Store settings |
| Stripe can't be reached | As now: "Stripe couldn't open a payment page just now" |
| The buyer's address can't be placed | Stripe's page deals with it. Its documentation doesn't say how, so T2 tries it |
| The service gives a total but no tax | Paid as now. The tax is not known, and the page says today's sentence |
| A refund | The whole order reads refunded as now, and its tax stays shown as what was charged |

## 8. Slices

| # | Slice | Proves |
|---|---|---|
| T1 | **Square, and the tax shown.** Starts with two sandbox orders for a taxed item, one as the portal asks today and one with the new option. Then the option, the two order columns, the words on the bag, the order page, Store orders and the download. | A taxed order reads paid with its tax. An item with no tax shows none. Family A never sees B's |
| T2 | **Stripe**, with the choice, its states, the refusals and the Health line. | A taxed sandbox payment reads back its tax. With tax on and Stripe not ready, no page is made. With it off, the request is what it is today |

T1's first order settles whether Square's part is a bug fix or only a safeguard. The test stub adds tax by itself today,
so it can't tell. It changes to add tax only when asked.

**Proof before merge.** Each slice merges only with a taxed sandbox payment recorded for its service (#181), which the
owner makes or approves. T2 also records what a restricted key must allow, whether a clothing tax code takes a pickup
place, and what Stripe answers for a price that already includes tax. If the subtotal then isn't the order's total,
checkout refuses such a price, and Store settings says to use prices before tax.

## 9. The owner's answer (2026-12-22)

**How Stripe works tax out:** Stripe Tax. Not one rate the club sets, which would be wrong for an order shipped
elsewhere (#354), and not a choice of both.

## 10. Not in this change

QuickBooks' sales tax (#179); tax on dues; a tax-exempt buyer; tax on shipping (#354 settles it); filing or reporting
tax; a refund of the tax alone; any currency but US dollars.

Sources, read 2026-12-22: Stripe on [its tax settings](https://docs.stripe.com/api/tax/settings/object),
[tax in Checkout](https://docs.stripe.com/tax/checkout/page),
[a product's own place](https://docs.stripe.com/tax/optional-tax-location/integration-guide.md) and
[pricing](https://stripe.com/tax/pricing); Square on
[pricing options](https://developer.squareup.com/reference/square/objects/OrderPricingOptions), and a
[developer forum answer on payment links](https://developer.squareup.com/forums/t/adding-sales-tax-to-payment-forms-from-the-checkout-api/11073).
