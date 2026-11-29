# The club store, as a plugin — design

**Status:** draft for the owner, 2026-11-29. Nothing built.
**Builds on:** `2026-11-28-accounting-plugin-design.md` (the plugin frame, its slots and its rules in AGENTS.md, "Plugins").
**Mock:** `design/mocks/store/index.html` (the parent's store and an item on a phone, the hand-off to checkout and
back, staff Store settings with Connect, and the orders page).

The owner wants families to buy spirit wear, fundraiser items and event tickets from the portal, with the store kept
by an outside service, not built into the app. It comes in as a plugin, as QuickBooks does: the core stands without
it, and turned off it is not there.

## 1. The services compared

What a club of 60 to 300 families would use, with an API the portal can read and hand a family to. Figures are the
providers' published US prices as of November 2026; each club checks its own.

| | **Square** (Online free plan) | **Stripe** (Payment Links, Checkout) | **Shopify** | **Cheddar Up**, school stores |
|---|---|---|---|---|
| Cost to a small club | No monthly fee. 3.3% + 30¢ online on the free plan; 2.6% + 15¢ at a table with a Square reader | No monthly fee. 2.9% + 30¢. The nonprofit rate is for donations only, so not for merchandise | Starter ($5 a month, 5% a sale) is closed to new stores; Basic is $29 to $39 a month plus card fees | Free for the club, the payer pays a fee; school-district platforms (MySchoolBucks, RevTrak) are bought by the district |
| Items | Catalog with photos, sizes (variations), stock counts, categories | Products and prices only; no sizes or stock, a size is its own price | Full catalog with sizes and stock | Forms with items; spirit wear templates |
| API and embedding | Catalog, Orders, Checkout (payment links) and webhooks; OAuth for a club's account | Products, Checkout Sessions, webhooks; Connect OAuth | Storefront and Admin APIs, Buy Button | No public API |
| How families pay | Square's hosted checkout page: card, Apple Pay, Google Pay, Cash App | Stripe's hosted checkout page: card, Apple Pay, Google Pay, Link | Shopify's checkout | Its own page |
| Orders to the treasurer | Square Dashboard and its order emails; the same catalog sells at the booster table | Stripe Dashboard; no pickup or fulfilment view | Shopify admin | Its own reports |
| Tax | Square adds the sales tax the club sets on each item | Stripe Tax, at 0.5% a sale more, or none | Built in | Mostly none |
| To QuickBooks | Intuit's own Connect to Square app posts sales receipts and deposits | Intuit's Stripe Connector, or a paid third-party sync | Paid apps | Export by hand |

Not chosen: **Stripe**, cheaper by about 0.4% a sale, but it has no sizes, no stock and no storefront, so staff
would build every size as its own price, and it sells nothing at the table on game night. **Shopify** costs a monthly
fee a small club doesn't need, now that Starter is closed. **Cheddar Up**, which many booster clubs use, has no API,
so the portal could only link to it. Print-on-demand stores (Bonfire, SquadLocker) and ticket services (GoFan,
Eventbrite) keep their own stores; a club that uses one can post its link in a message.

## 2. The recommendation: Square

Start with **Square**. It costs a club nothing until something sells, its catalog already holds what a booster store
needs (photos, sizes, stock), the same items sell at the concession or booster table with a Square reader many clubs
already own, it adds the sales tax the treasurer sets, and Intuit's own app posts its sales to QuickBooks, so the
portal writes nothing to the books. The plugin is `src/plugins/square/`, of kind `integration`; a later provider
follows the same manifest.

Tickets: Square sells a ticket as an item (a stock count is the seat count). It has no scanning at the door; a family
shows its order on the Store page. Real ticketing is out of scope (section 9).

## 3. What parents see

**Store** (`/store`): a page of the items staff chose, in the order staff set, each a card with its photo, name, price
from the lowest size ("From $18.00"), and "Sold out" when every size is. Below them, **Your orders**: this family's
orders, newest first, each with its items, total, and "Paid", "Ready to pick up" or "Picked up".
How it is reached is open question 3; the mock draws a Home card and a desktop top link.

**An item** (`/store/[itemId]`): the photo, name, price and Square's description, as text. A size and quantity
choice for each size the item has ("Youth M: 1", "Adult L: 2"; a size out of stock is drawn disabled with "Sold out"),
"For" (the family's students, or "The family"), and the total before tax. The one button, **Pay $54.00 on Square**,
with one sentence: "You'll pay on Square's secure page, then come back here." Tax is added there.

**The hand-off.** The press checks the item, sizes and stock again on the server, makes a Square payment link for that
order (Checkout API, with the club's location, the sizes and quantities, and the portal's order reference), records the
order as "Waiting for payment", and sends the browser to Square's page. Square brings the family back to
`/store/orders/[orderId]`: "Thank you. Your order is paid." once Square's webhook has said so, or "We're checking
with Square." with **Check again** until then. A link left unpaid expires after a day and the order is dropped.

Square holds the receipt and emails it. The portal never shows a card, an address or a phone from Square.

## 4. What staff see

**Settings, Integrations, Store** (`/staff/settings/store`, an `integration` item): `<IntegrationHead />`, and, while
not connected, two sentences and **Connect Square** (the club's Square account, through Square's sign-in). Connected:
the account and location ("FZN Band Boosters, Main location"), a status, **Choose items to show**, and **Disconnect
Square** behind a ConfirmDialog ("Families stop seeing the store. Orders already paid stay in Square and here.").

**Store items** (`/staff/store/items`): Square's catalog as a DataTable (photo, name, sizes, price, stock, Shown or
Hidden). Show and hide are the table's selection (**Show 4 items**, **Hide 2 items**); order is a Move up and Move
down on the row. Items are added and priced in Square, never here: the page says so in one sentence, with **Open
Square's item library** (a button that leaves the portal). A new item in Square is hidden until staff show it.

**Store orders** (`/staff/store/orders`, Money group): orders paid through the portal, as a DataTable (date, family,
for, items, total, state), filtered by Ready to pick up, Picked up and All. **Mark 6 orders picked up** is the
table's selection; **Undo picked up** is on the row behind a confirm. **Download orders** gives a CSV for the pickup
table. A family's page shows its orders in a panel. The staff home says "12 store orders to hand out".
Refunds are made in Square; the next read shows "Refunded".

## 5. What the portal stores, and what stays with Square

| The portal stores (tables of the plugin) | Square keeps |
|---|---|
| `store_connection`: merchant and location ids, the sealed access and refresh tokens, when connected and by whom | The club's account, payouts, bank details |
| `store_item`: for each shown item, Square's item id, shown, its place, and a copy of its name, description, sizes, prices, stock and photo, read on each sync | The catalog itself: items, prices, sizes, stock, tax rates; staff change them there |
| `store_order`: the portal's order reference, the family (`family_id`, from the session), the guardian who ordered, Square's order and payment-link ids, sizes and quantities as named, for whom, total in cents, state, paid, picked up and by whom | The payment, the card, the buyer's name, address, phone and email as typed at checkout, tax, refunds, receipts |

A photo is copied into the portal at sync and served from it, so a parent page loads nothing from Square. Square's
words are stored and shown as text only.

## 6. Privacy

- **No card data ever touches the portal.** Families pay on Square's hosted page; the portal never embeds Square's
  payment form, never sees a card number and is outside PCI scope beyond a link. Nothing from checkout comes back but
  the order's state and total.
- **The family comes from the session.** The press takes an item id and sizes, never a family: the order is made for
  `ctx.familyId`, and "For" must be one of that family's students (`studentsStillIn()`). An order id in an address is
  looked up within the family and answers `notFound()` otherwise. Parent reads take the family id and return that
  family alone; the staff orders reads are staff-only modules (`STAFF_ONLY_IMPORTS`).
- **What Square is told.** The order reference (an opaque id) and the sizes; the student's first name only as the
  "For" line on the order, so the table can hand it out. No email or family name is sent: the family types its own
  on Square's page.
- **The webhook** (`/api/store/square/webhook`) checks Square's signature first, answers 404 while the plugin is off,
  and reads the order back from Square before it changes a row. An order the portal did not make (a sale at the
  table) is never attached to a family. `no-store` on every answer; listed in `ROUTE_HANDLERS`.
- **Secrets.** The tokens are sealed as QuickBooks' are; `SQUARE_*` env is server-only, read inside the plugin.
- Audit rows: `store.connected`, `store.disconnected`, `store.items.shown`, `store.items.hidden`,
  `store.order.pickedUp`, `store.order.pickupUndone`, and `store.orders.family.read` for a family's panel. A parent
  buying is not audited as a staff action; the order row is its record.

## 7. The manifest

`src/plugins/square/plugin.ts`, `satisfies Plugin`: key `square`, kind `integration`, name "Square".

- **Permissions:** `Store.Items.ReadWrite` (choose items), `Store.Orders.Read`, `Store.Orders.ReadWrite` (mark picked
  up), `Settings.Store.ReadWrite` (connect and disconnect, Admin only). Words and areas in `PERMISSION_WORDS`.
- **Tables:** `store_connection`, `store_item`, `store_order` (`family_id` points at the core's family, `restrict`).
- **Pages:** `/store`, `/store/[itemId]`, `/store/orders/[orderId]` (parent); `/staff/store/items`,
  `/staff/store/orders`, `/staff/settings/store` (staff, through `requirePluginPage("square", …)`).
- **Jobs:** `square.catalog` (shown items' names, prices, stock and photos, every 15 minutes) and `square.orders`
  (a backstop for a missed webhook, every 15 minutes: waiting orders read back from Square, expired ones dropped).
- **Health:** "Square isn't connected", "Square's sign-in has expired: connect again", "The store couldn't read
  Square's catalog".
- **Slots it fills:** `parent.tabs` (Store, if open question 3 says so), `parent.homeCards` (the store card),
  `staff.menu` (Store items, Store orders), `staff.homeLines` (orders to hand out; Square needs attention),
  `staff.familyPages` (a family's orders), `settings.status`.
- **No new slot** is needed. Turning it off is the core's turn-off with no carry-over: its pages answer `notFound()`,
  its jobs stop, the webhook answers 404, and its tables are kept.

Turning it on is Settings, Integrations, then Connect. It doesn't take the accounting place: QuickBooks and Square can
be on together.

## 8. Slices

| # | Slice | Proves |
|---|---|---|
| S1 | **The frame and Connect.** Manifest, tables, permissions, audit words; the Store settings page; Connect and Disconnect with Square's OAuth (open question 2); Health lines. | Off: nothing drawn, no request leaves the portal. On: an Admin connects a Square sandbox account and sees its location. |
| S2 | **Items.** The catalog sync job, photo copies, Store items with show, hide and order in bulk. | Only shown items are copied; a deleted Square item leaves the store at the next sync. |
| S3 | **The parent's store.** Store, an item, the hand-off and the return page, the Home card. | Family A's press never makes an order for B; "For" refuses another family's student; isolation runs with the plugin on and off; 390 and 1440. |
| S4 | **Orders.** The webhook, the backstop job, Your orders, Store orders with picked up in bulk and its undo, the family panel, the home line, the CSV. | A paid order reaches the right family only; a table sale reaches none; a forged webhook changes nothing. |
| S5 | **The documents.** AGENTS.md's privacy lists, an area document `docs/agents/store.md`, `docs/conformance.md`, the roadmap, the first-install runbook's Square check. | A builder can add a second store provider from AGENTS.md alone. |

S1 and S2 may go as one pull request, S3 and S4 as another.

## 9. Not in this change

A store built into the portal; a bag of several items in one checkout (open question 4); shipping (pickup only);
tickets with scanning at the door; discounts and codes beyond what Square's checkout offers; selling to anyone who
isn't a signed-in family; a second store provider; the portal posting store sales to QuickBooks (open question 5).

## 10. Questions for Brian

1. Start with Square as the store's provider? **Recommended: yes**, for no monthly fee, sizes and stock, and sales at the table.
2. Connect through a shared Boosters Rocket Square app, as with QuickBooks, so a club never makes a developer account? **Recommended: yes**, with a club's own Square app as the other way.
3. Where do parents find the store, given the phone bar already holds five tabs? **Recommended: a Store card on Home and a top link on desktop, not a phone tab.**
4. Is one item per checkout (with several sizes and quantities) enough to start? **Recommended: yes**, with a bag later if clubs ask for it.
5. Should store sales reach QuickBooks through Intuit's own Connect to Square app, with the portal writing nothing? **Recommended: yes.**
