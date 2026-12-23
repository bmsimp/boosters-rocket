# Shipping store orders to an address — design

**Status:** draft for the owner's review (2026-12-22). Nothing is built until he merges it. His answers are in section 11.
**Built:** slices H1 (issue #354) and H2 (issue #407), with no installed store that can charge for shipping, so no club sees
them yet. H3 and H4 aren't built.
**Issue:** [#354](https://github.com/bmsimp/boosters-rocket/issues/354). Research: [#317](https://github.com/bmsimp/boosters-rocket/issues/317), section 3d.
**Builds on:** `2026-11-29-store-plugin-design.md`, sections 2 to 4 and 9, and `2026-11-28-email-templates-design.md`.
**Changes, once built:** the store spec's section 7, where every order is picked up.
**Mock:** `design/mocks/store-shipping/index.html`.

The owner, 2026-12-22: include it now, spec first.

Words used here. The **flat amount** is what every shipped order pays. A **heavy** item is one staff mark as costing
more to send, and the **heavy extra** is added for each piece of one. A **buyer** is someone who isn't signed in (#351).

## 1. What changes, in short

A club can offer to ship orders, inside the US. Staff say which items can ship and which are heavy. At checkout the
family chooses pickup, as today, or shipping, gives an address, and pays the shipping with the order. Staff pack it,
press **Mark as sent**, and the family gets an email. The club buys its own postage, outside the portal. A club that
doesn't turn shipping on sees no change.

## 2. What parents see

**Your bag.** When the club ships and everything in the bag can go, one choice sits above the total: **How do you want
it?** with **Pick it up**, chosen to start, "Free, at the booster table", and **Ship it**, "$14.00". Choosing Ship it
opens the address: Name on the parcel, Address, Apartment or unit (optional), City, State, ZIP code. It starts as the
signed-in guardian's own mailing address when the portal has one. What is typed is used for this order alone, and
never changes their details.

The total then shows its parts: "Items $76.00", "Shipping $14.00", **Total $90.00**. The button carries the total.

- *One item can't ship:* the choice isn't offered, and one line says why: "Seat cushion can only be picked up. To ship
  the rest, order it on its own."
- *The order would be paid at the booster table:* the choice isn't offered. A shipped order is paid online first.
- *An address that isn't whole:* the field says what it needs, such as "A ZIP code has 5 digits."

**Your order.** The address, the shipping, and where it stands: "Paid. We'll email you when it's sent." and later
"Sent December 28 by USPS, 9400 1000 0000 0000 0000 00", its number a link to the carrier's own page.

**One email** when staff mark it sent: what was in it, the address, the carrier and number when there are any, and the
way to the order.

**The public shop** (#351) offers the same choice to a buyer, with no address filled in.

## 3. What staff see

**Store settings** (`Settings.Store.ReadWrite`, Admin only) gains a card, **Shipping**, while orders can be paid online:

| Field | Rule |
|---|---|
| Ship orders | Off to start |
| Flat amount an order | $0.00 to $100.00 |
| Heavy extra for each piece | $0.00 to $100.00 |
| Shipping's product in QuickBooks | Only with a store paid through QuickBooks: the product the shipping line is billed as. Shipping can't be turned on without it |

Under the fields: "A bag with 2 hoodies, marked heavy, pays $8.00 + 2 × $3.00 = $14.00."

**Store items** (`Store.Items.ReadWrite`) gains a column, **Shipping**: Pickup only (how every item starts), Can ship,
or Heavy. Ticked rows get one press, **Change shipping**, whose Drawer offers the three.

**Store orders** gains a view, **To ship**, beside Ready to pick up, which no longer lists orders to ship. Each row has
the parcel's name and address, and **Mark as sent**, a Drawer: Carrier (USPS, UPS, FedEx, Another, or None) and Tracking
number (optional). By its button: "This emails the family now." **Undo sent** asks first: "The email has already gone.
The order goes back to To ship." The staff home counts orders to ship beside those to hand out.

**Download addresses**, on To ship, gives a CSV with a line an order: number, name, address lines, city, state, ZIP
code. Label services take such a file. **Download orders** gains **Shipping** (the amount) and **Sent on** at its end,
on an order's first line only, and never holds an address.

## 4. What it costs, and how it is worked out

Shipping is the flat amount, plus the heavy extra for every piece of a heavy item. The server works it out from the
bag, at every read and again in the checkout's transaction. The page sends the choice and the address only. The bag's
stamp covers the choice and the amount, so nobody pays shipping they weren't shown.

A whole order ships, or a whole order is picked up. A discount code (#353) takes nothing off shipping: an order whose
items are free still pays it.

## 5. What the portal keeps

| Where | New | Holds |
|---|---|---|
| `store_item` | `ships` | `no`, `yes` or `heavy`. `no` to start |
| `store_order` | `ship_cents`, `sent_at`, `sent_by`, `carrier`, `tracking` | Null `ship_cents` is a pickup order. An order is never both sent and picked up: a check says so |
| `store_order_address` | A new table, one row a shipped order | The name and address, and nothing else |
| `setting` | `store.shipping` | On or off, the two amounts, and the QuickBooks product |

`store_order.total_cents` includes the shipping. Lines stay the items alone.

**The portal asks for the address**, not the payment service, so there is one copy, in one shape, for every kind of
store. It is **deleted 90 days** after the order is sent or refunded, and at once when the order closes unpaid.
`store_order_address` joins `CLEANED_TABLES`. The order then reads "Sent December 28" with no address.

## 6. How shipping reaches the payment

| Paid through | How | Checked |
|---|---|---|
| Stripe | One `shipping_options` rate, a fixed amount named "Shipping", with Stripe's own tax code for shipping | The items and the shipping each come back as the portal's |
| Square | A service charge on the order named "Shipping", at the order's level | The same |
| QuickBooks | One more invoice line, of the club's shipping product, at the shipping amount | The invoice's total before tax is the portal's |

**Sales tax** (#349) goes by where the parcel goes, and the service works it out:

- *Stripe* takes the address from a customer record when one is given. So, only for a shipped order and only with
  Stripe Tax on, the portal makes one there with the parcel's name and address. Without Stripe Tax, Stripe is told no
  address.
- *Square* applies the taxes set on its items wherever the parcel goes. A tax on the shipping itself must be put on
  the charge, so it carries those of the club's Square taxes that apply to every item. Store settings says: "Square
  doesn't change tax by address. Check with Square before shipping to other states."
- *QuickBooks* may work tax out from the invoice's ship-to address. Slice H4 finds out, and sends the address only if
  its tax needs it.

No screen says where a club owes tax.

## 7. Rules it must meet

- **An address is its owner's.** A family's pages read it only through the order, by the session's family. A buyer's
  shows only through their order's own link.
- **Staff see addresses in To ship alone**, with `Store.Orders.Read`. Opening that view writes an audit row, since it
  shows many families' addresses, and so does each download.
- **US addresses only**, checked by the server: a state from the list, territories and military addresses included, and
  a ZIP code of 5 or 9 digits. Whether the address exists isn't checked.
- **Text only.** Names and addresses are drawn as text, and made safe in a download.
- **A tracking number** is 8 to 40 letters, digits and spaces. Its link is built from the carrier's fixed address.
- **Audit**, in the write's transaction and never with an address in it: `store.shipping.changed`,
  `store.item.shipping_changed`, `store.order.sent`, `.sent_undone`, `store.orders.addresses_read`,
  `store.orders.addresses_downloaded`, `store.order.address_removed`.

## 8. When things go wrong

| What happens | What the portal does |
|---|---|
| Staff change an amount or an item's shipping while a bag is open | The checkout is refused with the new total. Orders already placed keep theirs |
| The family typed the wrong address | They ask the club. Before it is sent, staff can correct it on the row, **Change the address**, audited without the address. The shipping doesn't change |
| The parcel comes back | Undo sent, then send it again or refund it at the service |
| Shipping is turned off with orders to ship | They stay in To ship. No new one is taken |
| The email can't be sent | The order still reads Sent, and the row says "Email not sent" |

## 9. Slices

| # | Slice | Proves |
|---|---|---|
| H1 | **The choice and the amount.** Settings, the item column, the bag, the address, the tables and their clean-up, with a test plugin paying. | The amount is right for light, heavy and mixed bags. Family A never sees B's address. An address is gone on its day |
| H2 | **Staff.** To ship, Mark as sent and its undo, the email, both downloads. | One email a press. Every address view is audited |
| H3 | **Stripe and Square.** | A shipped sandbox order on each, with tax on, reads paid with its shipping and tax |
| H4 | **QuickBooks.** The shipping product and its line. | A sandbox invoice has the right total, and the ship-to question is answered |

**Ship orders** can be turned on only for a kind of store whose slice has shipped.

**Proof before merge.** H3 and H4 each merge only with a sandbox payment recorded for the service (#181), which the
owner makes or approves. H3 also settles whether Stripe counts shipping in its subtotal, which its pages don't say.

**Order with other work.** Sales tax (#349) comes first. The public shop's part follows #351.

## 10. Not in this change

Buying postage or printing labels; live carrier rates; following a parcel; shipping part of an order; free shipping
over an amount; addresses outside the US; refunding the shipping alone.

## 11. The owner's answers (2026-12-22)

1. **Include it now**, spec first. The research had recommended leaving it out.
2. **How it is charged:** a flat amount for the order, plus an extra on items staff mark as heavy. The draft had
   recommended the flat amount alone.

Sources, read 2026-12-22: Stripe on [charging for shipping](https://docs.stripe.com/payments/during-payment/charge-shipping)
and [which address it taxes](https://docs.stripe.com/tax/checkout/page), and Square on
[service charges](https://developer.squareup.com/docs/orders-api/service-charges). Intuit's invoice page couldn't be
read, so QuickBooks' part uses only the kind of line the portal already sends.
