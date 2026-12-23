# The club store: a core with provider plugins — design

**Status:** approved by the owner on 2026-11-29, with his answers in section 8 (a bag now, changed from the
recommendation). Being built in the slices of section 6; the roadmap says which have shipped.
**Builds on:** `2026-11-28-accounting-plugin-design.md` (the plugin frame, its slots and its rules in AGENTS.md, "Plugins").
**Mock:** `design/mocks/store/index.html`.
**Changed by section 9** (the owner's redesign, approved by him on 2026-11-29 with his answers in 9.6): with QuickBooks on, the store's
items are QuickBooks' own products and services, imported, not portal items tied to a QuickBooks product. Where
section 9 and sections 1 to 6 disagree about the QuickBooks store, section 9 wins.

The owner, 2026-11-29: "My vision is that we're not picking where the store is. It's an integration to where the club
already has their store. So Square, or Stripe, or if possible it could even be the accounting platform for payment and
Boosters Rocket holding the inventory data."

So the portal has one store that families see, and the club says where its store really is: in **Square**, in
**Stripe**, or in **the portal itself**, with payment through the accounting plugin that is on (or at the booster
table, with none). The store's screens are core; each provider is a plugin, as QuickBooks is for the books.

## 1. The places a club's store can be

Published US prices as of November 2026; each club checks its own.

| | **Square** | **Stripe** | **The portal's store** |
|---|---|---|---|
| Items, sizes, stock | Square's catalog: items, variations (sizes), stock counts, photos | Products with Prices: one Price per size, named by its nickname ("Youth M"). Stripe keeps no stock: counts are the portal's | The portal's: staff add items, sizes, prices, stock and a photo |
| How families pay | Square's hosted checkout (card, Apple Pay, Google Pay, Cash App), from a payment link made per order | Stripe's hosted Checkout (card, Apple Pay, Google Pay, Link), from a Checkout Session made per order | QuickBooks: an invoice per order with QuickBooks' own Pay online page. No accounting: at the booster table |
| Paid known by | Square's webhook, and a read-back every 15 minutes | Stripe's webhook, and a read-back every 15 minutes | QuickBooks: the invoice's balance, read every 15 minutes while it is open (as buy-outs are). By hand: staff mark it paid |
| Tax (since 2026-12-22: `2026-12-22-store-sales-tax-design.md`) | Square is asked to add what the club sets on each item | Stripe Tax if the club has turned it on (0.5% a sale more), or none | QuickBooks' sales tax on the invoice, if the item is taxable there. By hand: prices include it |
| Cost | No monthly fee; 3.3% + 30¢ online on the free plan | No monthly fee; 2.9% + 30¢ (the nonprofit rate is for donations only) | QuickBooks Payments' own rates on the invoice; nothing by hand |
| To QuickBooks | Intuit's Connect to Square app | Intuit's Stripe Connector, or a paid sync | Already there: the invoice is in the books |

Not offered: Shopify (Starter is closed to new stores; Basic is $29 to $39 a month) and Cheddar Up (no public API).
A later provider is one more plugin of kind `store`.

**What QuickBooks Online can do here**, from its API as the portal already uses it for buy-outs
(`docs/agents/buyouts.md`, `src/plugins/quickbooks/connection/client.ts`): create an invoice on the family's customer
with one line per size (each store item names the QuickBooks product its sales go to), online payment on and the
ordering guardian's sign-in address as `BillEmail`; read it back with `include=invoiceLink`, which gives the Pay online
link only when online payment is on and the invoice has a `BillEmail` (seen in the sandbox on 2026-11-17; QuickBooks
Payments must be on in the club's company). A sales receipt records money already received, so it can't be paid
online: an order is an invoice. QuickBooks has webhooks, but they go to one address per Intuit app, which for clubs on
Boosters Rocket Connect is the relay; the portal reads instead, as it does for buy-outs: an open store invoice every 15
minutes, and at once when the family presses Check again. An order left unpaid for 7 days is voided through the
queue (only with nothing paid, read live first, as a buy-out's void is) and its stock returned.

## 2. What parents see (the same whichever store)

**Store** (`/store`): the items staff chose, in their order, each a card with photo, name, price ("From $18.00") and
"Sold out" when every size is. Below, **Your orders**: this family's orders, newest first, with items, total and
"Waiting for payment", "Pay at the booster table", "Ready to pick up" or "Picked up". Reached from a Store card on
Home and a top link on desktop (the owner's answer 3).

**An item** (`/store/[itemId]`): photo, name, price and description as text; a quantity for each size ("Sold out"
sizes disabled); "For" (the family's students, or "The family"); the total; one button, **Add to bag**. Its answer
says what was added, with **Go to your bag**.

**The bag** (`/store/bag`; the owner's answer 4: several items, sizes and quantities, one checkout). The Store page's
head has **Bag (3)**, with a bag icon and the count of pieces in it. The bag is the family's, kept in the portal
(never in the browser), so both guardians see the same one; nothing in it is held. Each line: item, size, for, a
quantity to change, **Remove**, and its amount; then the total. A line whose item is hidden, sold out or short of
stock since it was added reads "Not available now" or "Only 2 left", is left out of the total, and must be removed or
lowered before checkout. One button for the whole bag, whose words alone change with the store: **Pay $58.00 on
Square**, **Pay $58.00 on Stripe**, **Pay $58.00 online** (a QuickBooks invoice), or **Order now, pay at the booster
table** (no accounting). One sentence by it says where they'll pay.

**The hand-off.** The press checks every line's item, size, price and stock again on the server, holds the stock,
records one order with a line for each, empties the bag ("Waiting for payment"), asks the store's plugin for a payment
page for the whole order (`store.checkout`), and sends the browser there. A price changed since the line was added
refuses the press in words, with the new total shown.
Square and Stripe bring the family back to `/store/orders/[orderId]`; QuickBooks' Pay page doesn't, so the order page
says "Come back here when you've paid." The order page reads "Thank you. Your order is paid." once it is, or "We're
checking with Square." (or Stripe, or QuickBooks) with **Check again**. Pay at the booster table goes straight to the
order page: "Your order is saved. Pay at the booster table when you pick it up." An unpaid Square or Stripe order
expires after a day and its stock is returned.

## 3. What staff see

**Settings, Integrations, Store** (`/staff/settings/store`, an `integration` item, `Settings.Store.ReadWrite`, Admin
only): first the question **Where is the club's store?**, a ChoiceGroup: Square, Stripe, The portal's store, or No
store (the default). Choosing one decides before anything leaves the portal (owner-taste rule 5), then shows its
step: **Connect Square** (its own sign-in, and back here) or, for Stripe, **Use the club's own Stripe key** (since
issue #236, see section 8, answer 2), or, for the portal's store, how
families pay: "Through QuickBooks Online: each order becomes an invoice with a Pay online button" while QuickBooks is
on, else "At the booster table: staff mark orders paid". Changing the choice later is refused while an order waits for
payment, in words saying how many.

**Store items** (`/staff/store/items`): every item as a DataTable (photo, name, sizes, price, stock, Shown or Hidden),
shown and hidden in bulk with the selection, moved up and down on the row. With Square or Stripe, items and prices
are changed there (**Open Square's item library**), and a new one starts hidden; with Stripe, a size's stock count is
set here (blank: not counted). With the portal's store, **Add an item** and **Change this item** open a Drawer: name,
description, photo, sizes with price and stock, and, with QuickBooks on, the QuickBooks product its sales go to.

**Store orders** (`/staff/store/orders`, Money group): a DataTable (paid, family, for, items, total, state), filtered
by Waiting for payment, Ready to pick up, Picked up and All. **Mark 6 orders picked up** in bulk, **Undo picked up**
behind a confirm. Pay at the table adds **Mark paid** (a Drawer: amount, date, a note for staff, as payments by hand
are) and **Cancel this order** (returns its stock). **Download orders** gives a CSV for the pickup table. A family's
page shows its orders; the staff home says "12 store orders to hand out". Refunds are made where the money was taken.

## 4. The core and the plugins

**The core** (`src/lib/store/`, pages under `src/app`) owns: the setting `store.where` (`"none"`, `"portal"` or a
store plugin's key), the parent pages, Store items, Store orders, the Store settings page and its choice, the
portal's own catalog, pay at the table and its marks, stock holds, and these tables:

| Core table | Holds |
|---|---|
| `store_item` | Name, description, photo (a copy in the portal), shown, place, `source` (`portal` or a plugin key) and the source's id; a QuickBooks product for the portal's store |
| `store_option` | Each size: name, price in cents, stock (null: not counted), held, the source's id |
| `store_order` | The portal's reference, `family_id` (from the session, `restrict`), the guardian, for whom, total, state, the source and its ids (link, session, invoice), paid, picked up and by whom, a staff note |
| `store_order_line` | Size, quantity, for whom and price as named at the time |
| `store_bag_line` | The family's bag: `family_id`, the size, for whom (a student or the family), quantity, who added it and when; one line per size and whom |

A provider's catalog is copied into `store_item` and `store_option` by its sync, so every parent page reads core
tables only and no parent page loads anything from a provider. Provider text is stored and drawn as text only.

**Slots** (new in `Slots`, `src/plugins/types.ts`; the kind `store` joins `PluginKind`, one on at a time):

| Slot | Who fills it | What it does |
|---|---|---|
| `store.catalog` | Square, Stripe | `read()`: items with sizes, prices, stock and photo, by the source's ids; `manageUrl` |
| `store.checkout` | Square, Stripe; QuickBooks for the portal's store | `begin(order)`: a payment page's address for the whole order, or a refusal in words. Handed the order's reference, its many lines (each with the source's ids or the QuickBooks product, quantity, price and the first name for "For") and the total; never a family id from the page |
| `store.orders` | Square, Stripe, QuickBooks | `states(refs)`: paid, refunded, expired or open for orders of its own; and `cancel(ref)` for an unpaid one |
| `store.webhook` | Square, Stripe | Checks the provider's signature, then answers which of its orders to read again. Served by one core route, `/api/store/webhook/[key]`, 404 while that plugin is off |
| `store.connect` | Square, Stripe | The Connect step on Store settings: start, finish (its callback route), disconnect, and the account's name |

The portal's store with no accounting fills none: the core's own way is pay at the table. `staff.menu`,
`staff.homeLines`, `staff.familyPages` and `parent.homeCards` are filled by the core's store itself, not by a
plugin, so the store's screens look the same whichever provider is on.

**Square** (`src/plugins/square/`, kind `store`): Connect by Square's OAuth; `store.catalog` from the Catalog API
(items, variations, images) and Inventory counts; `store.checkout` by the Checkout API's payment link with the order
(the location, variations and quantities, the portal's reference, the redirect back); `store.orders` and
`store.webhook` from `payment.updated`, then the order read back. Tables: `square_connection` (sealed tokens,
merchant and location).

**Stripe** (`src/plugins/stripe/`, kind `store`): Connect with a secret or restricted key from the club's own Stripe
account, the only way (issue #236: Stripe Connect's OAuth through the relay was removed, section 8, answer 2); `store.catalog` from active Products and their active Prices (a Price's nickname is the size; one Price, "One
size"); stock is the portal's; `store.checkout` by a Checkout Session per order (`client_reference_id` the portal's
reference, line items by Price, success and cancel back to the order page). Payment Links the club made by hand are
not read: they can't carry the portal's order. `store.orders` and `store.webhook` from `checkout.session.completed`,
`.expired` and `charge.refunded`. Tables: `stripe_connection`.

**QuickBooks** fills `store.checkout` and `store.orders` while it is on and the store is the portal's: the invoice and
its void go through its write queue (new ops beside buy-outs', `store_invoice_create`, `store_invoice_void`), and
the read every 15 minutes is its job `quickbooks.storeInvoices`. A family with no link gets no QuickBooks checkout:
its button reads **Order now, pay at the booster table**, and staff see the order as such.

## 5. Privacy

- **No card data ever touches the portal.** Families pay on Square's, Stripe's or QuickBooks' own page; the portal
  embeds no payment form and receives only an order's state and total.
- **A family sees its own orders and bag only.** Adding takes an item id, sizes, quantities and "For", never a
  family: the line is the bag of `ctx.familyId`, and "For" must be one of its students (`studentsStillIn()`); a
  bag line's id from the form is looked up within that family's bag. Checkout takes no ids at all: it reads the
  session's family's bag. An order id in an address
  is looked up within the family, `notFound()` otherwise. Parent reads take the family id and return that family
  alone; the staff reads of every order are `STAFF_ONLY_IMPORTS`. The staff note on an order is a staff note:
  seeded in `seedTwoFamilies()`, and the isolation test fails a parent page that shows it.
- **What a provider is told.** The portal's reference and the lines; the student's first name as "For". Square and
  Stripe get no email or family name: the family types its own there. QuickBooks' invoice goes on the family's own
  customer, with the ordering guardian's sign-in address as `BillEmail`, as a buy-out's does.
- **Provider text is text**: names, descriptions and sizes never go into HTML, a URL or CSS; photos are copied and
  served by the portal. A webhook checks its signature first, reads the order back before changing a row, and never
  attaches an order the portal didn't make (a sale at the table) to a family. Tokens are sealed; provider env is
  server-only, read inside the plugin. Every route answers `no-store` and is in `ROUTE_HANDLERS`.
- **Audit:** `store.where.changed`, `store.connected`, `store.disconnected`, `store.item.shown` and
  `store.item.hidden` (one row each, as bulk presses do every row by its own press), `store.item.saved`,
  `store.order.paidByHand`, `store.order.cancelled`, `store.order.picked_up`, `store.order.pickup_undone`,
  `store.orders.family.read` (names as built in C1, `docs/agents/store.md`).
- **Permissions:** `Store.Items.ReadWrite`, `Store.Orders.Read`, `Store.Orders.ReadWrite`, and
  `Settings.Store.ReadWrite` (Admin only).

## 6. Slices

The core first, proved with a test plugin from `tests/` (the store kind's slots filled by a fake, replaced from outside
as the suite does); then the providers, each in its own folder and pull request, built **in parallel**.

| # | Slice | Proves |
|---|---|---|
| C1 | **The store core.** The kind `store` and its slots; `store.where`; the core tables; Store settings with the choice; Store items (show, hide, order); the parent's Store, item, Bag and order pages, Your orders, the Home card and the desktop top link; the bag and checking it out through `store.checkout`; Store orders with picked up in bulk; the webhook route; permissions, audit words, Health lines. | With the test plugin: family A's press never adds to or checks out B's bag, nor makes an order for B; a forged webhook changes nothing; with No store, nothing is drawn; isolation runs with the store on and off; 390 and 1440. |
| C2 | **The portal's store, pay at the table.** Add and change an item in the Drawer, photos, stock holds; pay at the table with Mark paid, Cancel and their audit. | A new club with no accounting sells a T-shirt and marks it paid by hand; a parent never sees the staff note. |
| P1 | **Square** (after C1). Connect, catalog sync, payment links, webhook and read-back. | Against Square's sandbox: an order paid there reads paid for the right family only. |
| P2 | **Stripe** (after C1). Connect, Products and Prices, the portal's stock counts, Checkout Sessions, webhook and read-back. | Against Stripe's test mode, the same. |
| P3 | **QuickBooks checkout** (after C2). The store invoice and its void on the queue, the Pay online link, the 15-minute read, the product per item (replaced by Q1). | Against the Intuit sandbox: an invoice with a Pay link on the family's customer; paid there, the order reads paid; unpaid for 7 days, voided and its stock back. |
| Q1 | **The QuickBooks-native store** (after P3; section 9; replaces P3's product per item). QuickBooks fills `store.catalog`; Items from QuickBooks with its picker, store details and sizes; Create an item in QuickBooks through the queue; the move of items set up the P3 way. | Against the Intuit sandbox: an item made from the portal appears in QuickBooks with its account and Taxable flag, and the store shows it after the next read; a bag of a taxable and an exempt item makes one invoice that taxes only the first; a P3 item keeps its orders, sizes, photo and stock. |
| D | **The documents.** AGENTS.md's lists, `docs/agents/store.md`, `docs/conformance.md`, the roadmap, the runbook's checks per provider. | A builder can add a fourth provider from AGENTS.md alone. |

C1 then C2 in order; P1, P2 and P3 in three worktrees at once; Q1 after P3; D last.

## 7. Not in this change

Shipping (pickup only; `2026-12-22-store-shipping-design.md` changes this, slice by slice); tickets with scanning at the door;
discount codes beyond what a provider's checkout offers; selling to anyone not signed in; more than one store at once;
the portal posting Square or Stripe sales to QuickBooks (Intuit's own apps do that).

## 8. The owner's answers (2026-11-29)

1. The portal's store with QuickBooks checkout is built first; Square and Stripe follow in parallel. **Yes, as recommended.**
2. Square and Stripe connect through shared Boosters Rocket apps, with the club's own app as the other way. **Yes, as recommended.**
   **Changed for Stripe on 2026-12-17** ([#236](https://github.com/bmsimp/boosters-rocket/issues/236)): Stripe connects
   only with the club's own key. Stripe marks the OAuth `access_token` the relay way kept "(Deprecated)", and its
   replacement (the platform's key with the `Stripe-Account` header) would put Boosters Rocket Connect in the path of
   every Stripe call, holding one key that opens every club's account. A club's own key needs no developer account.
   Square still connects through Boosters Rocket.
3. Parents find the store from a Store card on Home and a top link on desktop, with no phone tab. **Yes, as recommended.**
4. A bag now: a family puts several items, sizes and quantities in one bag and checks out once (section 2). **Changed from the recommendation**, which was one item per checkout.

He then approved the spec and the mock (2026-11-29).

## 9. QuickBooks-native store (owner's redesign of 2026-11-29)

**Status:** approved by the owner on 2026-11-29, with his answers in 9.6, all as recommended. **Mock:** screens 4, 6b, 6c and 6d of `design/mocks/store/index.html`.

The owner, 2026-11-29: "when the store is set to use the QuickBooks backing that all items get imported natively
instead of creating a new product and tying it to QB. This redesign should also give someone with permissions to
manage store items the ability to create new items in QB that includes marking if the item should be tax exempt."

So QuickBooks becomes a **catalog provider**, as Square is: the store's items are the club's QuickBooks products and
services, read in, and staff pick which ones families see. Checkout stays as P3 built it, one invoice per bag on the
family's customer. Staff who manage store items can make a new QuickBooks item from the portal.

### 9.1 What QuickBooks Online's API can and can't do here

From Intuit's Item, Account, Preferences and sales tax documentation (read 2026-11-29), and what the portal already
reads (`ITEM_QUERY`, `src/plugins/quickbooks/connection/client.ts`; `qbo_item`, `src/plugins/quickbooks/money/items.ts`).
Each point marked *sandbox* is tried there in Q1 before the code relies on it.

| Need | What QuickBooks has | So the portal |
|---|---|---|
| **Item kinds** | `Type` is `Service`, `NonInventory`, `Inventory`, `Category` or `Group` (a bundle). A Service or NonInventory item needs `Name` and `IncomeAccountRef` on create. An Inventory item also needs `TrackQtyOnHand: true`, `QtyOnHand`, `InvStartDate`, `AssetAccountRef` (an Other Current Asset account) and `ExpenseAccountRef` (a Cost of Goods Sold account), and only a company on Plus or Advanced with quantity tracking on can have one (`Preferences.ProductAndServicesPrefs.QuantityOnHand`). | Imports Service, NonInventory and Inventory items. Never offers a Category (never on an invoice line) or a Group (QuickBooks expands a bundle into its parts on the invoice, which the portal's lines and prices wouldn't match). Creates Service and NonInventory items; Inventory only when the company tracks quantity (9.4). |
| **Price** | `UnitPrice`, a default an invoice line may override. | Uses it as the item's price; a size kept in the portal may have its own (9.3), sent as the line's `UnitPrice`. |
| **Taxable** | US companies: the item's `Taxable` (true or false). On an invoice line, `SalesItemLineDetail.TaxCodeRef` is the pseudo code `TAX` or `NON`; a line with none is treated as `TAX` and then taxed by the item's own taxability. Companies created since November 2017 use automated sales tax, which works out the rate from the addresses; sales tax is turned on only in QuickBooks, never through the API. `SalesTaxCodeRef` on the item is for companies outside the US. | Sends `Taxable` on create. Sends no `TaxCodeRef` on invoice lines (as P3 does), so QuickBooks taxes each line by the item's flag as it stands at the invoice, not as last read. Reads `Preferences.TaxPrefs.UsingSalesTax`: when sales tax is off the create Drawer says "Sales tax isn't turned on in QuickBooks, so nothing is taxed yet." and still saves the flag. US companies only, as the portal already is. *Sandbox:* the tax on a pickup order whose customer has no shipping address (automated sales tax then uses the company's own address). |
| **Sizes** | No variants. An item can be a sub-item (`SubItem`, `ParentRef`) of a Category, up to 5 levels (`FullyQualifiedName` "Spirit wear:T-shirt Youth M"). | Sizes are the portal's, either way of 9.3. |
| **Photos** | The Item entity has no photo field; an image added on QuickBooks' own product screen isn't returned with the item. | Keeps one photo per item, uploaded on Store items as C2's are (`store_photo`). |
| **Stock** | `QtyOnHand` on Inventory items only. An invoice takes the quantity out when it is made, and its void puts it back. | Uses QuickBooks' count only for a size that is its own Inventory item; the portal counts every other size (9.3). |
| **Categories** | `Type: Category` items (minor version 4 or later), the parents of other items. | Shows each item's category on Store items and filters by it. The parent's store has no categories (section 7). |
| **Inactive** | Items are never deleted, only made inactive (`Active: false`). Names are unique among items (6240 for a duplicate), at most 100 characters, no colon. | An item made inactive in QuickBooks is hidden in the store and kept with `gone_at`, as a Square item gone is. Making an item inactive is done in QuickBooks; the portal reads it at the next read. Renaming it or changing its price, description or sales tax is done there or from the portal (`2026-12-22-quickbooks-item-changes-design.md`, slice I1). |
| **Accounts** | `select * from Account where AccountType = 'Income'` (and `Cost of Goods Sold`, `Other Current Asset` for Inventory). | Reads them for the create Drawer, active ones only, the names drawn as text. |

### 9.2 Where the store is

Store settings' choice gains **QuickBooks Online** while QuickBooks is on: "Your products and services are in
QuickBooks. Families pay an invoice online." `store.where` takes the value `quickbooks`, which counts only while the
QuickBooks plugin is on (it stays of kind `accounting`, and fills the store slots beside its books). **The portal's
store** stays for a club with no accounting, paid at the booster table; with QuickBooks on it isn't offered, so no
item is sold that the books don't know. (Since the owner's decision of 2026-11-30, 9.5: a club that already had the
portal's store keeps it, with QuickBooks on, until staff confirm its move, however long that is.)
A family with no link still pays at the booster table, as in P3. Turning
QuickBooks off is refused while an order waits to be paid through it (as P3 refuses now); once none waits, it moves
the store to No store, said in words on the turn-off page before the press (owner-taste rule 5).

### 9.3 Items from QuickBooks (Store items, with the store in QuickBooks)

- **The read.** QuickBooks fills `store.catalog`: its `read()` reads the items (the store job, as often as
  9.8 says, and **Read items from QuickBooks** on the page) into `qbo_item`, which gains `description`,
  `unit_price_cents`, `taxable`, `qty_on_hand`, `parent_name` and `sync_token`; the core's `syncCatalog()` copies them
  into `store_item` and `store_option` (`source = 'quickbooks'`, `source_id` the item's id), in the roster's company
  only. New items start hidden; the rules of `syncCatalog()` stand (an empty answer over kept items refused, a read
  cut short marking nothing gone).
- **The picker.** Store items lists every item read: photo, name, category, price, Taxable or Tax exempt, in stock,
  Shown or Hidden, with a search box and a category filter. Show and hide in bulk, and move shown ones up and down, as
  C1 built. The page's main button is **Create an item in QuickBooks** (9.4); **Read items from QuickBooks** is
  secondary.
- **The store's own additions**, per item, in a Drawer from the row (**Change store details**, `?details=<id>`): the
  photo; a description for families (blank: QuickBooks'); and sizes, one of two ways:
  - **Sizes here** (the default): one QuickBooks item with sizes the portal keeps ("Youth M", "Adult L"), each with a
    price (blank: the item's QuickBooks price) and a stock count (blank: not counted). Each size's invoice line is the
    QuickBooks item at the size's price, with the size in the line's description.
  - **Sizes are QuickBooks items**, for a club that already has "T-shirt Youth M" and "T-shirt Youth L" in
    QuickBooks: select them on the table and press **Group 4 items as sizes**; a Drawer names the item ("T-shirt") and
    each size (prefilled from what follows the names' common start). Each size's line is its own QuickBooks item at
    its own price. **Ungroup these sizes** gives each its own row again (refused while an order waits on one).
- **Stock.** A size that is its own QuickBooks Inventory item shows QuickBooks' count, which can't be typed here; what
  is left is `QtyOnHand` as last read less what orders hold whose invoice isn't made yet (QuickBooks takes out the
  rest itself, at the invoice). Every other size uses the portal's count, as C2's do.
- **Tables.** `store_item` and `store_option` as they are; `store_option.source_id` names the QuickBooks item a size
  sells (the item's own, or the grouped size's). P3's `qbo_store_item` is dropped in Q1 after the move of 9.5. The
  change-of-company clear now also hides every `quickbooks` item and clears its sizes' `source_id`.

### 9.4 Create an item in QuickBooks

A Drawer from Store items (`?create=item`), for staff with `Store.Items.ReadWrite` (the owner's words: whoever
manages store items), while the store is in QuickBooks and QuickBooks can take a write.

- **Fields:** Name (1 to 100 characters, no colon; checked against the items last read, a taken one answered with
  "Name (2)" offered, as roster names are); Price; Description; **Income account** (the active Income accounts; the
  default is 9.6's question 4); **Sales tax**, a ChoiceGroup with no default: **Taxable** or **Tax exempt**; **What
  is it?**: Product or Service (`NonInventory` or `Service`), and, only when the company tracks quantity, **Product
  counted in QuickBooks** (`Inventory`), which adds How many on hand, with QuickBooks' own Inventory Asset and Cost of
  Goods Sold accounts and today as its start date. Then the store's additions (photo, sizes). One line by the button:
  "This adds the item to your QuickBooks products and services."
- **The write**, a sixth kind, named here and in Q1's brief: `qboCreateItem()` (`ITEM_WRITES`), a POST to the item
  endpoint with `Name`, `Type`, `UnitPrice`, `Description`, `IncomeAccountRef` and `Taxable` (for Inventory also
  `TrackQtyOnHand`, `QtyOnHand`, `InvStartDate`, `AssetAccountRef`, `ExpenseAccountRef`). It goes through the write
  queue as `store_item_create` (`docs/agents/quickbooks-writes.md`): queued in the transaction that saves the store's
  additions and the audit row, tried at once after the commit, marked `sent` before it goes and, before any second
  try, looked for by its name (unique among items) so it is never made twice. What QuickBooks refuses (a duplicate
  name 6240, an account gone) is told to the staff member in words and not queued; a refusal the portal made (not
  connected, another company) is tried again. Every write's rules stand: ids are digits, only the roster's company,
  a 401 retried once. `tests/unit/quickbooks-writes.test.ts` gains the write and its one caller.
- **The answer**, in place (`ActionOutcome`): "T-shirt is in QuickBooks. It's hidden in the store until you show
  it." Its row appears at once from QuickBooks' answer (its id, name, price and Taxable), hidden; or "Saved. It goes
  to QuickBooks in a moment." while the try waits.
- **Audit:** `quickbooks.item.create.asked`, `quickbooks.item.created`, `quickbooks.item.create.refused` (name, type,
  price, the account's name, taxable). `store.item.saved` keeps the store's additions; `store.items.grouped` and
  `store.items.ungrouped` for 9.3.
- The check of the portal's requests creates one item ("Boosters Rocket check <date>", Service, $1.00, Tax exempt)
  and makes it inactive with a sparse update, its own and nobody else's, as it does its customers.

### 9.5 Items set up the P3 way

**Changed by the owner on 2026-11-30:** the portal's store moves to QuickBooks **only when staff confirm it**, for
every club, one with every item matched or with no items included. As first approved on 2026-11-29, the first catalog
read after Q1 moved it by itself. Which items move, are hidden or are listed is as approved. A club where nobody
confirms stays on the portal's store, with its checkout as it is.

A club may have portal items each tied to a QuickBooks product (`qbo_store_item`). Q1's migration leaves them as they
are. With the store `portal` and QuickBooks on, staff review what would become of each item on Store items and confirm
it; the read that press makes then moves the store to `quickbooks` in one transaction, audited `store.where.changed`
(`why: qbo_native`). No other read does:

- Each portal item tied to a product becomes that QuickBooks item's row: `source` `quickbooks`, `source_id` the
  product, its sizes kept as **Sizes here** with their prices, stock and holds, and its photo, description, place and
  Shown kept. Its orders still name it: it is the same row.
- When two or more portal items were tied to one product (both shirts to "Spirit wear sales"), the first in the
  store's order becomes it; the others are hidden, keep their rows for their orders, and are listed at the top of
  Store items: "2 items need their own QuickBooks item", each with **Create it in QuickBooks** (9.4's Drawer,
  prefilled from its name, price, sizes and photo; the save moves the old row onto the new item).
- Portal items with no product are hidden and listed the same way.
- Orders waiting on an invoice are untouched: their `qbo_store_invoice` rows, the 15-minute read and the 7-day void
  go on as P3 built them.

### 9.6 The owner's answers (2026-11-29)

1. **Sizes:** should sizes be kept in the portal on one QuickBooks item by default, with **Group as sizes** for clubs
   that already keep one QuickBooks item per size? **Yes, as recommended.**
2. **Stock:** should the portal count stock for every size, except a size that is its own QuickBooks Inventory item,
   which uses QuickBooks' count? **Yes, as recommended.**
3. **Photos:** should the portal keep one photo per item, uploaded on Store items, since QuickBooks' API gives none?
   **Yes, as recommended.**
4. **Income account:** should the create Drawer start on the Income account last used for a store item, and on
   QuickBooks' own "Sales of Product Income" the first time? **Yes, as recommended.**

He then approved section 9 and its mock screens (2026-11-29).

### 9.7 As built in slice Q1

Where the build is simpler than 9.3 and 9.4 said: turning QuickBooks off leaves no store (the store reads as none), rather than moving the setting; and the check
of the portal's requests doesn't make an item yet.

Built after Q1 (issue #343, the owner's decision of 2026-12-22): Create an item in QuickBooks takes the photo and sizes
too, as 9.4 says. Both are optional and are saved with the item once QuickBooks has it, however long that takes; they
are never sent to QuickBooks. A product QuickBooks counts takes a photo but no sizes.

Built after Q1 (issue #340, the owner's decision of 2026-12-22): a size kept here whose price is left blank follows
QuickBooks', as 9.3 says. Families see a new price after the next read; a QuickBooks price of 0 or none changes nothing.
A typed price stays as typed, and every size there was before the upgrade counts as typed.

The move of 9.5 is built as the owner changed it on 2026-11-30: the upgrade (`0076_store_qbo_native`, columns only)
leaves every item as it is, no background read and no press of **Read items from QuickBooks** moves anything, and only
**Move this store to QuickBooks** (or **Move this store and hide 2 items**) does, at the foot of the review, a page of its own that
Store items leads to (**Review moving this store**). Deploying never moves a club's store.
Until staff confirm, the store and its checkout are P3's, unchanged, its QuickBooks invoices included. Where 9.5 left a
choice, or the lead decided on 2026-11-30:

- **Staff confirm just what they were shown.** The review lists each item: those that move, with their product and new
  name (and QuickBooks' description, where the item has none), those that would be hidden and why, and the hidden ones
  left behind and why; that families pay for what moves as they do now; and that it can't be undone. The press sends
  back a digest of all of that. The server works the list out again from the press's own new read, under the locks, and
  moves nothing unless it is the same: staff are then told to check the new list. Staff tick that they have
  checked everything the move will change before the press is there: every list needs its own tick, the first one
  too, and it goes with any change of the list, with every answer, and when the page is loaded again or gone back to.
  The press takes the same permission and the same limits as Read items. The review was first a Drawer, which a refresh of the page could hold
  open (2026-11-30). The press is one
  request to its own guarded route, never a Next.js server action, which could be sent late. Pressing is when staff
  commit: leaving the page is no way to stop it, and the page says so.

- **The one exception, for the owner to see before the merge:** an item whose product that read shows can't be sold
  (inactive, missing, of a kind the store doesn't sell, or **with no price above 0**, as a generic "Spirit wear sales"
  may be) isn't moved. It is kept, hidden and listed, like an item with no product. 9.5 says every tied item moves.
- **`qbo_store_item` is kept** after the move, though 9.3 says Q1 drops it. Dropping it needs the owner's approval in a
  later change. A change of company still clears it.
- **9.5 names what a moved item keeps, and its name isn't there:** its name becomes QuickBooks', as 9.3 has it. A
  description kept is the store's own (9.3's description for families, blank for QuickBooks').
- **A confirmed press is refused** when the read lists nothing to sell, when families see items now and would see
  none, or when there are items, hidden ones included, and none would move. A store with no items can be moved. The
  review then has no press, and it and Store items say why.
- **It is offered whenever the store is the portal's own and QuickBooks is on**, whatever the club did before (the
  owner's decisions of 2026-11-30 and 2026-12-17, issue #185): it turned QuickBooks on after the upgrade, or off and on;
  it changed its store's place; or its store moved once and is the portal's again. Staff still confirm every move, every
  check stays, and with QuickBooks off it isn't offered. As first built, a club that had made such a choice wasn't
  offered it. A new item tied to a product already in the store from QuickBooks refuses the move: an Admin may choose
  QuickBooks in Store settings instead, which brings none of the items along.
- **The page while a press runs, and after it** (issue #185): loaded again meanwhile, it says the store may be moving,
  with no box or press; a new press hides the last answer at once; and the answer of a move that worked stays, though
  QuickBooks is turned off just then or a double click's second click lands on a link.
- **What can't be put right after the move:** a moved item's name is QuickBooks' and can only be changed there. An item left behind can't be tied to a product. It can only be created in
  QuickBooks as a new one, under a name not used there, and the review says so. A step to use a product QuickBooks
  already has isn't built: it would be a later slice.

### 9.8 How often QuickBooks is read (2026-11-30)

Every club on Boosters Rocket Connect shares one Intuit app, and Intuit meters its reads (500,000 free a month for all
of them together; creates and updates aren't metered). The lead asked for fewer reads after the read-cost review of
2026-11-29. What the store reads:

| What | When |
|---|---|
| Items (one request a 1,000) | By the worker, at most once an hour while an item is shown to families, and once a day while none is. At once when staff press **Read items from QuickBooks** or confirm the move, and at the store job's next run for another company or once QuickBooks can be read again. |
| Accounts and preferences | With an item read, at most once a day, whether the last try worked or not. At once for another company, and when staff press **Read items from QuickBooks** or confirm the move. |
| A failed item read | Tried again after 1, 2, 4, then every 6 hours (a day, while nothing is shown). The worker's try isn't repeated when QuickBooks is busy. It changes nothing in the store. Health says the items' read failed until one works, apart from the orders' check; before the portal's store has moved, Store items says it instead. |
| Create an item in QuickBooks | One read, of the accounts it names alone, just before each send: one no longer active, of another kind or of another name refuses it, with nothing sent. When an earlier try may have reached QuickBooks, one read looks for the item first (below). The sales tax is what staff chose. The made item is kept from QuickBooks' answer, with no read after it. |
| A checkout with a size QuickBooks counts | One read, of those items alone, just before the order is taken. No item read for any other bag. After any QuickBooks checkout, as before, one read of the family's invoices fetches the Pay link when the create's answer has none, which is what QuickBooks does. |
| Orders waiting for payment | Every 15 minutes, as before, ahead of the items and apart from them. |
| The portal's store, until staff confirm its move (9.5) | The first read as soon as the store job next runs, then once a day, and when staff press **Read items from QuickBooks** or confirm the move. After one that failed: after 1, 2, 4, then every 6 hours. These keep the review up to date. Only the confirmed press moves the store. |
| Beside the store | The money run reads the whole item list too, about once a day, and staff can on a payment requirement, as before. Neither is in the store's own counts. |

Each is one request when nothing goes wrong. A 401 renews the sign-in and asks once more, a staff press asks again when
QuickBooks is busy, and 1,000 items or more take another request each 1,000. Staff's press (Read items, or the move's) isn't taken while any
read of the items is under way, nor within 60 seconds of the start of staff's last, however it ended; it then makes no
request and says that QuickBooks is being read already, or in how many seconds it can be pressed. Show's own read
shares the first rule and starts no 60 seconds.

- **Counted stock.** QuickBooks takes an invoice for more than it has, so a count an hour old could sell what the
  club had already sold elsewhere. Checkout asks for the counts itself, and what the family reads before then may be
  up to an hour old (longer while reads fail). If QuickBooks can't be asked, nothing is ordered or held, and the bag
  stays as it was. An item QuickBooks no longer counts or sells can't be ordered.
- **The store's own orders.** What is left to sell is QuickBooks' count less every piece promised that QuickBooks may
  not have taken out yet, on whichever of the item's size rows it was ordered. An order's pieces count as taken out
  only when its invoice was kept here before QuickBooks was asked, and still stands (`src/plugins/quickbooks/store/counts.ts`).
  An order paid for another way, such as at the booster table, is always taken off while it is open. A new order's
  invoice may be in the count or not for a moment: the lower number then decides the checkout, and is never kept for a
  size that has one. A checkout short only on such a number is told to try again, never that the size is sold out.
- **What this doesn't promise.** The number families see can be wrong, either way, until the next read, after an
  invoice is changed, voided or made by hand in QuickBooks. A bag that asks for more than that number can't be checked
  out until it is read again; any other asks QuickBooks at checkout and goes by the answer.
  - **Too low:** while an invoice the portal voids is under way or stuck. And for as long as its order stays open, when
    a create that may have reached QuickBooks was given up: its pieces may be taken off twice. Nothing in the portal
    closes such an order or links its invoice yet. It never oversells.
  - **Too low, too:** while an open order's invoice is missing from QuickBooks at the last check (deleted, or moved to
    another customer): its pieces are taken off until it is found or the order closes, and nothing in the portal closes
    it. A restock still shows.
  - **Too high:** an order paid at the booster table, placed before its size became one QuickBooks counts. Its pieces
    are taken off only until it is marked paid: then staff have to take them out of QuickBooks' count, or they are sold
    again. The portal doesn't say so yet.
  - An order invoiced while its item wasn't counted, still open once it is, is taken as in the count. Whether QuickBooks
    does that hasn't been tried.
  - Something sold in QuickBooks after it answers and before the portal's invoice is made is a sale the portal can't
    see, as in any store with two tills.
  - It takes as given that no checkout's transaction lasts 10 minutes, which nothing enforces.
- **Answers out of order.** Each answer is dated by when it was asked for. An older one doesn't
  take the place of a newer one's. What can still slip through, until the next read, with no effect on checkout's
  count: two store reads whose lists were asked for in the other order from their looks at the orders, or a money run
  between a store read's two saves, can leave older words, prices or removals in the store. Nothing is kept of an
  answer from a company no longer connected, unless it was switched away and back during one read. A later accounts
  read that fails drops an earlier one still under way.
- **The first item shown after a gap.** With nothing shown the prices can be a day old, so pressing Show first reads the
  items when the last try is more than an hour old (longer after failures). If that fails, the item is still shown.
- **Trying a create again** reads that one item, by its id when QuickBooks gave one and by its exact name otherwise,
  never the whole list. If that read fails, nothing is sent. An item found by name is taken only when it is the one
  such item, active, in no category, and its kind, price, sales tax and accounts are what was asked for; any other, the same item
  changed since among them, waits for staff, who say which it is, and nothing more is sent. Neither
  query, nor the by-id reads above, has been tried against a real QuickBooks company.
- **The stock accounts** are only the ones named Inventory Asset and Cost of Goods Sold, never another of the same
  kind. With either missing, renamed, or with two by one name, a product QuickBooks counts can't be made. Both names are checked again before
  each send, as the income account's is.
- **Preferences that can't be read** keep what that company last said. With nothing kept, a product QuickBooks counts
  can't be made, and staff read that QuickBooks hasn't said, not that it doesn't count stock.
- **An item made during a read** may be missing from that read's answer. It is kept, in the store and in QuickBooks'
  stored list.
- Square's and Stripe's stores, and a portal's store that can't be moved, are read as before: the timing is `store.catalog`'s `pace`,
  which only QuickBooks' fills.
