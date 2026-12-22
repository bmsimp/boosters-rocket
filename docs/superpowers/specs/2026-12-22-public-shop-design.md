# A public shop, for people who aren't signed in — design

**Status:** draft for the owner's review (2026-12-22). Nothing is built until he merges it. His answers are in section 11.
**Issue:** [#351](https://github.com/bmsimp/boosters-rocket/issues/351). Research: [#317](https://github.com/bmsimp/boosters-rocket/issues/317), section 3b.
**Builds on:** `2026-11-29-store-plugin-design.md`, sections 2 to 4, and `2026-11-28-email-templates-design.md`.
**Changes, once built:** the store spec's rule that every order is a family's.
**Mock:** `design/mocks/public-shop/index.html`.

The owner, 2026-12-22: include it now, spec first.

Words used here. A **buyer** is someone who isn't signed in. The **shop** is the public pages. The **store** is what
families use today. A **public item** is one staff chose to sell in the shop. The **service** is Square or Stripe.

## 1. What changes, in short

A grandparent, an alum or a neighbor can open the club's shop with no sign-in, buy the items staff chose for it, pay on
Square's or Stripe's own page, and pick the order up. Families keep their own store, bag and orders as they are. The
shop shows nothing of any family, and nothing typed there is ever matched to one.

It is off until an Admin opens it, and only for a store in Square or Stripe. A store in QuickBooks or the portal's own
store has none: the first would write strangers' invoices in the club's books, and the second would let anyone hold
stock without paying.

## 2. What a buyer sees

**The shop** (`/shop`). The club's name and logo, its public items as the store draws them, and one line at the top for
families: "Is your student in the club? **Sign in** to shop for them." It says that to everyone, signed in or not.

**An item** (`/shop/[itemId]`). Photo, description, price, sizes and how many, then **Add to bag**. Sold out reads as
it does in the store. At most 10 of a size.

**Your bag** (`/shop/bag`). Its lines and total, then three fields and one button:

| Field | Hint |
|---|---|
| Your name | "We'll ask for it at pickup." |
| Email | "For your receipt." |
| Picking up for you (optional) | "The name of anyone else who may collect it." |

The button is **Pay $38.00 on Stripe**. By it: "You'll pay on Stripe's secure page, then come back here." and "Your
name and email are used for this order only."

**Your order** (`/shop/order/[link]`), where the service sends them back, and where the receipt links:

| State | Words |
|---|---|
| Paid | "Thank you. Your order is paid." with its number, what was bought, and how to pick it up |
| Waiting | "We're checking with Stripe. If you've paid, this takes a few moments." with **Check again** and **Go back to the payment page** |
| Closed unpaid | "This order wasn't paid, so nothing was charged." with **Go to the shop** |
| Picked up | "Picked up December 22. Enjoy!" |
| Refunded | "This order was refunded." |

**One email**, once the order is read as paid: its number, what was bought, the total, how to pick it up, and the
link. Nothing is mailed for an order that isn't paid.

**The shop closed.** Its pages read "The shop isn't open right now." An order's own page still opens.

## 3. What staff see

**Store settings** (`Settings.Store.ReadWrite`, Admin only) gains a card, **Public shop**, while the store is in Square
or Stripe:

- Closed, the default: "Only signed-in families can buy." One field, **How to pick up**, that must be filled, such as
  "At the booster table, any home game", and **Open the shop**. That asks first: "Anyone with the address can buy the
  items you chose for it."
- Open: the shop's address with **Copy the address**, How to pick up with its own Save, and **Close the shop**.
- With no public item chosen, it says so, with **Choose items**.

**Store items** (`Store.Items.ReadWrite`) gains a column, **Public shop** (Sold there, or Not sold there), and two
presses for ticked rows: **Sell in the public shop** and **Stop selling there**. An item hidden from families is never
in the shop, whatever this says. New items start as not sold there.

**Store orders.** A buyer's order is a row like any other. Its Family cell reads "Dana Ortiz, public shop", and For
holds the pickup name when there is one. A second choice beside Show: Everyone, Families, or Public shop. Picked up and
its undo work as they do. A paid buyer's order also has **Send the receipt again** (`Store.Orders.ReadWrite`).

**Download orders** gives the buyer's name in Family and gains **Email** and **Sold in** columns at its end. Email is
filled for buyers only.

**Settings, Emails** lists "Shop receipt", so staff can change its words around the fixed parts.

A refund is made at the service, as for a family. The page then reads Refunded.

## 4. How it works

**Pages.** A new top-level folder, `src/app/shop`, outside the parent pages. It joins `NOT_PARENT_SECTIONS`, and every
page is `force-dynamic`, so sent `no-store`. The pages ask search engines not to list them: the club shares the address.

**The bag stays in the browser** (`sessionStorage`): item and size ids and quantities, nothing else. The portal writes
nothing until someone checks out, so browsing and bots leave no rows. The server prices the bag again on every read,
and an id that isn't a public item now is dropped from it, in words.

**Checkout** goes through one door, `beforeSignInAction`, in a new file, `src/app/shop/actions.ts`. *This is a named
decision:* that door is allowed in two files today. It checks every argument, prices the bag again under the same locks
as a family's checkout, refuses with the new total when the stamp differs, holds the stock, and asks the plugin for a
page. The shared part of `checkoutBag()` moves to one function that both use, so stock and price rules stay one.

**The order's link** is `<order id>.<signature>`, where the signature is a keyed hash (HMAC-SHA256, its own label) of
the id. The portal can make it again for the email, so nothing secret is stored. The compare takes constant time, and
a wrong link, an unknown one and a removed one all answer Not found. Its page is in `LINK_PAGES`: no referrer, and
nothing loaded from outside.

**What the service is told:** the lines, the order's reference and that link to come back to. Not the buyer's name or
email, which they type again there.

**Photos** come from `/shop/photos/[id]`, which sends only a public item's photo while the shop is open.

## 5. What the portal keeps

| Where | New | Holds |
|---|---|---|
| `store_item` | `public_shop` | Sold in the shop, false to start |
| `store_order` | `family_id` and `placed_by` may be null | Null together, and only for a buyer's order: a check on the table says so |
| `store_buyer` | A new table, one row an order | Name, email, pickup name, when the receipt went and when the details were removed |
| `setting` | `store.public` | Open or closed, and how to pick up |

**How long.** A buyer's name, email and pickup name are removed 12 months after the order is paid, or 7 days after it
closes unpaid. The order stays for the club's figures, its Family cell reads "Public shop", and its link answers Not
found from then. `store_buyer` joins `CLEANED_TABLES`.

**Every read of orders by family stays by family.** A family's pages ask for `family_id = <the session's>`, which null
never matches. The two staff reads that join the family today (`staff.ts`, `table.ts`) become left joins.

## 6. Limits

A public checkout holds real stock, so it is held for less time and by fewer people:

| Limit | Number |
|---|---|
| Checkouts from one address | 5 an hour. Not applied when the address isn't known |
| Buyers' orders waiting for payment at once, for the whole shop | 30. Past it: "The shop is busy. Try again in a few minutes." |
| How long an unpaid order holds stock | 30 minutes, then closed by the 15-minute job. A family's keeps its day |
| Check again | 30 in 15 minutes for each order |
| Pieces in one order | 10 of a size, 30 lines |

Stripe closes its page itself at 30 minutes, the least it allows. Square has no such time, so the job closes the link.
An order is closed only once the service says it can no longer be paid, as now.

A bot that gets past these can still hold some stock for a short while. Staff can close the shop with one press, and
families' store goes on.

## 7. Rules it must meet

- **Nothing of a family.** No shop page or action reads a family, student, guardian or session. An email that belongs
  to a parent gets the same answer as any other.
- **Never attached to a family**, then or later, even when the email matches one. Staff see it as a public order.
- **A pickup name is only words.** It is never looked up, and never answered with "we know them".
- **Paid only when read back** from the service, never by a notice or by coming back.
- **No mail for the asking.** The only email follows a real payment, to one address, once, or when staff send it again.
- **Text only.** A buyer's name is drawn as text, and made safe in the download as every cell is.
- **Audit**, in the write's transaction: `store.public.opened`, `.closed`, `.changed`, `store.item.public_changed`,
  `store.order.placed` (as the system, "public shop", with no name or email), `store.receipt.sent_again`,
  `store.buyer.removed`.
- **Not counted as a family's credit.** Nothing here touches fundraising credit (#269).

## 8. When things go wrong

| What happens | What the portal does |
|---|---|
| The email is mistyped | The order page is still open in their browser. At the table, staff find the order by name |
| The receipt can't be sent | Tried again as other mail is. Store orders says "Receipt not sent" on the row |
| The buyer pays as the time runs out | The service's word wins: paid is paid, and the stock is taken |
| The last one sells while they pay | It can't: their order holds it |
| The club moves its store | The shop closes with it. Refused, as today, while an order waits |
| Buyer and family want the last one | Whoever checks out first holds it. A buyer's hold ends in 30 minutes |

## 9. Slices

| # | Slice | Proves |
|---|---|---|
| S1 | **The shop to look at.** The setting, the item choice, the shop and item pages, photos. | With two families' data seeded, no page shows any of it. A hidden or unchosen item, and its photo, answer Not found |
| S2 | **Checkout and the order.** The bag, the shared checkout, the buyer's record, the link, the shorter hold, the limits. | A forged link opens nothing. A family's checkout is unchanged. 31 orders at once are refused. A family's email gets the same answer as a stranger's |
| S3 | **Staff and the receipt.** Store orders, the download, the email and Send again, the removal of details. | One receipt a payment. Details are gone on their day, and the figures stay |

S1 can ship with the shop closed. **Open the shop** arrives with S3, so no club sells before staff can hand out.

**Proof before merge.** The store's payment code has no recorded test payment yet (#181). S2 merges only with a
sandbox payment by a buyer recorded for each of Square and Stripe, one paid and one left to run out, which the owner
makes or approves.

New pages join `OTHER_PAGES` and `ROUTE_HANDLERS` (`page-guards.test.ts`), `PUBLIC` (`public-pages.spec.ts`), the
accessibility run, and the check against two families in `doors.test.ts`. Screens go through the design review at 390
and 1440.

**Order with other work.** Photos of Square and Stripe items (#334) should come first, or the shop has none to show.
Sales tax (#349) gives the shop its tax words. Tickets (#356), codes (#353) and shipping (#354) build on this.

## 10. Not in this change

Accounts for buyers; a link between an order and a student; donations; a QuickBooks or portal store; a buyer changing
or cancelling a paid order; a picture test against bots, which would load a script from outside.

## 11. The owner's answers (2026-12-22)

1. **Include it now**, spec first. The research had recommended waiting for a recorded test payment (#181), so that
   proof is part of slice S2.
2. **Which stores:** Square and Stripe only. Strangers never cause anything to be written in a club's books.
