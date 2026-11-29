# The club store

What this covers: the club store's core, slice C1 of `docs/superpowers/specs/2026-11-29-store-plugin-design.md`. The rules of `AGENTS.md` still apply.

## Where the store is

- One setting, `store.where` (`src/lib/store/where.ts`): `"none"` (a new installation), `"portal"` (the portal's own store), or a store plugin's key. A plugin's key counts only while that plugin is installed and on (`storeProvider()`, `src/plugins/index.ts`): `plugins.on` holds at most one plugin of kind `store`, as it holds one of kind `accounting`. Store settings (`/staff/settings/store`, `Settings.Store.ReadWrite`, Admin only) writes both in one transaction with `store.where.changed` (`setStoreWhere()`, `src/lib/store/staff.ts`), and refuses while an order waits for payment or to be paid at the table.
- Until slice C2 builds the portal's own catalog, Store settings offers the installed store plugins and No store; "The portal's store" is offered only while it is already the club's choice (the e2e seed sets it).
- How families pay (`payWayOf()`): on the store plugin's page; for the portal's store, through the accounting plugin that is on when it fills `store.checkout` (QuickBooks, slice P3); otherwise at the booster table (`state = 'table'`). `payWords()` gives the checkout button's words and the line by it.

## Tables (migration `0067_club_store`)

`store_item` and `store_option` hold the catalog families see, the portal's own (`source = 'portal'`) or copied from a plugin's (`source` its key, `source_id` its own id); a size's `held` is what open orders hold, and what is left is `stock - held` (`leftOf()`). An item or size the source stops selling is kept with `gone_at`, never deleted, so orders still name it. `store_bag_line` is a family's bag, kept in the portal (never the browser): one line per size and whom it is for. `store_order` and `store_order_line` are a checkout: one order with a line for each bag line, the words and prices as they were. None is keyed by a QuickBooks id. All are kept (`KEPT_TABLES`).

## The parent's pages

`/store`, `/store/[itemId]`, `/store/bag` and `/store/orders/[orderId]`, each `requireParentPage()` with its own address, Not found while there is no store or the family's record isn't active. Reached from Home's store card and, from 840px, the top nav's Store link (`withStore()`, `src/app/components/parent-nav.ts`); never a phone tab (the owner's answer 3). Their reads are `src/lib/store/my-store.ts`, each given the session's family; their presses are `src/app/(parent)/store/actions.ts`, `parentAction`s that take no family.

- Adding to the bag (`addToBag()`, `src/lib/store/bag.ts`) looks the item up among those shown now, each size within that item, and "For" among the family's active students (`studentsStillIn()`); a bag line's id is looked up in the family's own bag. Bag writes are not audited (`NOT_AUDITED`: they hold and charge nothing).
- Checkout (`checkoutBag()`) takes no id: it reads the family's bag under the family's bag lock and the sizes `FOR UPDATE` in id order, checks every line (shown, of this store, in stock), compares the total with the one the page showed (a changed price refuses the press, with the new total), then makes the order and its lines, adds to `held`, empties the bag and writes `store.order.placed`, in one transaction. Only after it commits does it ask the plugin for a payment page; a page address that isn't https is never sent. When the plugin makes none, `giveBack()` cancels the order, releases the hold and puts the lines back in the bag, audited `store.order.cancelled`.

## The way back

- A plugin's notice comes to `/api/store/webhook/[key]` (in `ROUTE_HANDLERS`): a bare 404 unless that plugin is the club's store, then the plugin's own signature check (`store.webhook`). The notice only names orders; `readOrdersAgain()` (`src/lib/store/states.ts`) asks the plugin (`store.orders`) where each stands and moves an order only forward (waiting to paid, refunded or expired; paid to refunded), one transaction each with its audit row (`store.order.paid`, `.refunded`, `.expired`). Paid takes the pieces out of `stock` and `held`; closed unpaid releases `held`.
- Check again, on the family's own waiting order, reads that one order again (`checkMyOrder()`, by the session's family).
- The worker's store job (`src/lib/store/job.ts`, `store.read`, every 15 minutes while there is a store) copies a plugin's catalog (`syncCatalog()`, `src/lib/store/sync.ts`: text tidied and cut by `sourceText()`, new items hidden, an empty answer over kept items refused) and reads back waiting orders and those paid in the last 60 days. A waiting order older than 24 hours is closed only after its plugin's `cancel()` says its page can no longer be paid. Its mark feeds the Health page's Store line.

## Staff

Store items (`/staff/store/items`, `Store.Items.ReadWrite`) shows and hides many at once (`BulkAction`, each row by `setItemShown()`) and moves shown items up and down. Store orders (`/staff/store/orders`, `Store.Orders.Read`; `Store.Orders.ReadWrite` to change) filters by `?show=`, marks paid orders picked up many at once (`markPickedUp()` per row) and undoes one behind a ConfirmDialog. Both are in the Money group while there is a store (`storeMenu()`, `src/lib/store/menu.ts`, joined to the plugins' entries by `staffEntries()`), and the staff home says how many orders are still to hand out. `src/lib/store/staff.ts`, `sync.ts` and `job.ts` are `STAFF_ONLY_IMPORTS`.

## Left for later slices

Photos (every item shows the store's mark), the portal's own catalog editor, Mark paid and Cancel for orders paid at the table, the family page's orders panel and the CSV are slice C2's; Square, Stripe and QuickBooks' checkout are P1 to P3, each a plugin that fills the `store.*` slots.
