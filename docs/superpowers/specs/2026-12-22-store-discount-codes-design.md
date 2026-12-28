# Discount codes in the store — design

**Status:** approved 2026-12-22 (#362). Slices C1, C2 (Stripe and Square) and C3 (QuickBooks, issue #467, not yet tried on a real company) built; C4 not. The owner's answers are in section 11.
**Issue:** [#353](https://github.com/bmsimp/boosters-rocket/issues/353). Research: [#317](https://github.com/bmsimp/boosters-rocket/issues/317), section 3c.
**Builds on:** `2026-11-29-store-plugin-design.md`, sections 2 to 4 and 9.
**Changes, once built:** the store spec's rule that an order costs the sum of its lines.
**Mock:** `design/mocks/store-discount-codes/index.html`.

The owner, 2026-12-22: include it now, spec first.

Words used here. A **code** is a word staff make up, such as HOODIE5, that takes money off an order. The **discount**
is what it takes off one order. The **chosen items** are the ones a code is tied to, when it isn't for everything.

## 1. What changes, in short

Staff make a code. A family types it in the bag and sees the new total before paying. The codes are the portal's own,
so they work the same whether the store is in QuickBooks, Square, Stripe or the portal, and at the booster table.
Stripe's and Square's own coupons stay off on their pages: money taken off there would leave the order paid short.

## 2. What parents see

**Your bag.** While the club has any code running, one field sits above the total: **Discount code**, with **Use this
code**. Once it works, the field gives way to a line with its amount, and the total under it:

> HOODIE5, on Band hoodie · −$5.00 · **Remove the code**
> **Total $71.00**

One code an order. A code that doesn't work always gets the same answer, whatever the reason: "That code doesn't work
for what's in your bag. Check it, or ask the club." The bag stays as it is.

The code stays with the bag, for both guardians, and is worked out again each time the bag changes. If it stops
working before checkout, the checkout is refused, as for any change: "Your bag changed since you opened it. The total
is now $76.00. Check it, then check out again."

**Your order** shows the same line above its total.

**A free order.** When the code covers everything, the button reads **Place your order** and the line by it "There's
nothing to pay." The order is Ready to pick up at once.

## 3. What staff see

**Discount codes** (`/staff/store/codes`, Money group, after Store orders, `Store.Codes.ReadWrite`, a new permission
an Admin can give). A table: code, what it does, on what, uses ("12 of 50"), ends, and Running or Ended. One main
button, **Make a code**, opens a Drawer:

| Field | Rule |
|---|---|
| Code | 3 to 20 letters, digits and dashes. Capitals don't matter |
| Money off | **An amount** ($0.01 to $1,000.00) or **A percentage** (1 to 100) |
| Takes it off | **The whole bag**, or **Chosen items**, with a tick list of the items families see now |
| Ends | A date, through the end of that day by the club's clock. Empty: until staff end it |
| Uses in all | A number, or empty for no limit |
| Once for each family | A tick, on to start |
| Works in the public shop | A tick, off to start. Shown only while that shop exists (#351) |

By the button, in words, what it will do: "Takes $5.00 off an order with a Band hoodie. Each family can use it once."

**Change** on a row opens the same Drawer. Once a code has been used, only its end, its limit and the public tick can
change. For anything else, staff end it and make another, so one code never means two things. **End this code** asks
first: "It stops working now. Orders already placed keep their discount." An ended code's word can be used again.

**Store orders** shows the code and the discount under Total. **Download orders** gains **Code** and **Discount** at
its end, filled on an order's first line only.

## 4. How a discount is worked out

- *A percentage* is taken of what it applies to, all together, and rounded once to the nearest cent.
- *An amount* comes off once an order, not once a piece, and never more than what it applies to costs.
- *Chosen items* are looked up by the portal's own item, so every size of one counts. With none in the bag, the code
  doesn't work.
- *What is left* is never below zero. Card payments have a least amount, so an order left with less than $0.50 is free.
- The server works it out at every read and again in the checkout's transaction. The page sends the typed word only.

**Uses** are counted from the orders, not kept as a number that could drift: every order with the code that is waiting,
at the table, paid or refunded. An order that expires or is cancelled stops counting by itself. A refund doesn't give
a use back. The checkout takes the code's row lock before it counts, so two families can't both take the last use.

## 5. What the portal keeps

| Where | New | Holds |
|---|---|---|
| `store_code` | A new table | The word as typed and in capitals, the kind and size of the discount, everything or chosen items, ends, limit, once each, public, who made it and when it ended |
| `store_code_item` | A new table | A code and one chosen item |
| `store_bag_code` | A new table, one row a family | The code in the family's bag |
| `store_order` | `code_id`, `code_words`, `discount_cents` | The code, its word as it was, and the cents off. All null, or all set |

`store_order.total_cents` stays what the family has to pay, so it is now the lines less the discount. Lines keep their
full price. Two running codes can't share a word: a unique index on the capitals of codes not ended. The new tables
are kept (`KEPT_TABLES`), but a family's bag code goes with its bag.

The bag's stamp also covers the code and the discount.

## 6. How the lower price reaches the payment

`StoreCheckoutOrder` gains `discount: { words, cents, on }`, where `on` says how much comes off each line, worked out
by the core so that every plugin agrees to the cent. Each plugin checks its answer before the family is sent on.

| Paid through | How | Checked |
|---|---|---|
| Stripe | A coupon made for this order alone (`amount_off`, one use, tied to the chosen products), then passed in the Session's `discounts`. Stripe takes one at most | The subtotal is the lines, and the amount off is ours |
| Square | A named discount on each line it applies to, in the payment link's order | Each line's price as now, and `total_discount_money` is ours |
| QuickBooks | A discount line on the invoice (`DiscountLineDetail`, an amount) | The invoice's total before tax is ours |
| The booster table | Nothing to send: Mark paid starts at the new total | |
| A free order | No payment page and no invoice. The order is made paid, with its stock taken, in one transaction | |

**Stripe's leftover coupons** are deleted once their order ends, as a tidy-up that may fail quietly. Each is named
with the code's word, so the family sees it on Stripe's page.

**QuickBooks** takes a discount line only when the club's company allows discounts on sales forms. Discount codes reads
that preference, and while it is off says "QuickBooks isn't set to allow discounts, so codes don't work. Turn on
Discount in QuickBooks, under Sales." No code is then taken in the bag. A free order with a size QuickBooks counts is
refused, as at the table: its count there would never move. "Band hoodie, Medium can't be free. Ask the club."

**Sales tax** (#349) is the service's to work out, on the price after the discount. QuickBooks has a company setting
for whether a discount comes before tax. The portal follows it and never changes it.

## 7. Rules it must meet

- **Nobody pays a total they weren't shown.** The stamp and each plugin's check both hold it.
- **Never paid for less than its total.** That check is unchanged, because the total already has the discount off.
- **One answer for every code that doesn't work**, and tries limited to 10 in 15 minutes for each person, refused ones
  counted. In the public shop the limit is for each address.
- **No list of codes reaches a parent.** The page learns only whether any is running.
- **A buyer who isn't signed in** can use only codes marked for the public shop. "Once for each family" can't be held
  there, so a code can't have both ticks.
- **Audit**, in the write's transaction: `store.code.made`, `.changed`, `.ended`, and the code and discount on
  `store.order.placed`.

## 8. When things go wrong

| What happens | What the portal does |
|---|---|
| The code ends while a family is on the payment page | They pay what they were shown |
| A chosen item leaves the store | The code goes on for its other items. With none left, its row says "None of its items are in the store" |
| The service refuses the discount | The order is cancelled, the bag comes back with its code, and the family reads the service's usual words |
| The club moves its store | A code for everything goes on working. One for chosen items has none left |
| A price changes | The discount is worked out again, and the stamp refuses an old total |

## 9. Slices

| # | Slice | Proves |
|---|---|---|
| C1 | **Codes, the bag and the table.** The tables, Discount codes, the bag, free orders, the orders and the download, for the portal's store paid at the table. | Two families can't both take the last use. An expired order gives it back. Family A never sees B's code |
| C2 | **Stripe and Square.** | A sandbox payment on each, with a code for everything and one for chosen items, reads paid at the lower total |
| C3 | **QuickBooks.** The discount line, the preference, the counted size. | A sandbox invoice has the right total and its Pay online link |
| C4 | **The public shop's tick**, after #351. | A code not marked for it gets the one answer |

Until its slice ships, a store paid another way shows no code field and no Discount codes page.

**Proof before merge.** C2 and C3 each merge only with a sandbox payment recorded for the service (#181), which the
owner makes or approves. C2 also records what a restricted Stripe key must allow, and C3 what QuickBooks answers when
discounts are off.

## 10. Not in this change

More than one code an order; codes for one family; fundraising credit (#269); sales that apply by themselves; codes on
dues or buy-outs; buy one, get one; an amount off each piece; money off shipping (#354 settles it).

## 11. The owner's answers (2026-12-22)

1. **Include it now**, spec first. The research had recommended leaving it out.
2. **What a code can take money off:** the whole bag, or chosen items. The draft had recommended the whole bag alone.

Sources, read 2026-12-22: Stripe on [Checkout Sessions](https://docs.stripe.com/api/checkout/sessions/create) and
[discounts in Checkout](https://docs.stripe.com/payments/checkout/discounts), and Square on
[discounts in an order](https://developer.squareup.com/docs/orders-api/apply-taxes-and-discounts). Square's pages don't
say that a payment link takes an order with a discount, and QuickBooks' discount line wasn't read about here. C2 and C3
try both first.
