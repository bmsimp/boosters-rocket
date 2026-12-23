# Changing and retiring QuickBooks items from the portal — design

**Status:** approved by the owner (2026-12-22, merged as #359), his answers in section 8. Slices I1 and I2 are built. As built: when
every size kept in the store has a price of its own, "Families pay each size's own price" stands in place of section 2's
two lines about price; a change on the queue keeps the version it was last sent with (section 4); a ticked group is
refused with "This is a group of sizes. Ungroup the sizes first."; a counted item is refused at any count but 0; and an
item QuickBooks gives no price is not brought back.
**Issue:** [#346](https://github.com/bmsimp/boosters-rocket/issues/346). Research: [#317](https://github.com/bmsimp/boosters-rocket/issues/317), section 2d.
**Builds on:** `2026-11-29-store-plugin-design.md`, section 9 (the store in QuickBooks), and the write queue
(`docs/agents/quickbooks-writes.md`).
**Changes, once built:** the store spec's section 9.1, which leaves renaming, repricing and making an item inactive to
QuickBooks.
**Mock:** `design/mocks/quickbooks-item-changes/index.html`.

The owner, 2026-12-22: include it now, spec first.

Words used here. An **item** is one of the club's QuickBooks products or services, a row of Store items. To **retire**
one is to make it inactive in QuickBooks. To **hide** one takes it out of the store and leaves QuickBooks alone.

## 1. What changes, in short

While the store is in QuickBooks, staff who manage store items can fix an item's name, price, description or sales tax
from the portal, retire items the club no longer sells, and bring those back. Each change goes to QuickBooks, and the
store shows it at once. All of it is the QuickBooks plugin's: in any other store, none of it is there.

## 2. What staff see

**Change in QuickBooks**, a button on each row of Store items, opens a Drawer (`?change=<id>`): Name, Price,
Description, and Sales tax (Taxable or Tax exempt), each as last read. One button: **Save to QuickBooks**.

- *Its income account isn't there.* That stays the treasurer's, changed in QuickBooks.
- *An item also used for dues or a buy-out* says so at the top: "Also used for Band camp fee, Spring 2027. A change
  here changes it there too."
- *A price* has one line under it: "New orders use this price. Orders and invoices already made keep theirs." When the
  item has sizes with prices of their own: "2 sizes keep their own prices."
- *A description* has one line when the store has its own: "Families see the store's own description, in Change store
  details."
- *A group of sizes* is several items, so its Drawer starts with **Size**, a choice of which one to change.
- *A product QuickBooks counts* has the same fields. Its count is changed in QuickBooks.

**Retire** is an action on ticked rows, beside Show, Hide and Group as sizes: **Retire 3 items**. Its dialog: "They'll be
inactive in QuickBooks and gone from the store. Orders already placed stay as they are." When one is used for dues or a
buy-out, the dialog names it: "Band camp is used for Band camp fee, Spring 2027. No new invoice for it can be made from
the portal." The buttons are **Retire 3 items** and **Keep them**. At most 25 at once.

**Retired items** is a choice in Store items' filter, **Show: Items for sale** or **Retired items**. It lists what was
retired from the portal, and ticked rows have one action, **Bring back 2 items**. They return hidden. An item made
inactive in QuickBooks itself isn't listed there; it is brought back where it was retired.

| The answer | Words |
|---|---|
| Saved | "Saved in QuickBooks. Families see the change now." (or, for a hidden item, "Saved in QuickBooks.") |
| On its way | "Saved, and on its way to QuickBooks. The store shows it once QuickBooks has it." |
| Changed there meanwhile | "Someone changed this item in QuickBooks. Here is how it stands now. Check it, then save again." |
| The name is taken | "QuickBooks already has an item named Band hoodie. Try Band hoodie (2)." |
| Refused | "QuickBooks didn't take the change. Nothing changed. (6000)" |
| Retired | "3 items are retired. Find them under Retired items." |

A change on its way reads "Change on its way" on its row, with no second change until it is settled.

## 3. What parents see

Nothing new. A new name, price or description shows on the item. A bag with an old price is refused at checkout with
the new total, as today. A retired item in a bag reads "Not available now".

## 4. The writes

Two new kinds, named here and in each slice's brief, both in one private sender beside the item create
(`ITEM_WRITES`, `src/plugins/quickbooks/connection/client.ts`):

| Queue op | What is sent | When it is refused before sending |
|---|---|---|
| `store_item_update` | The item's id, the version just read, `sparse: true`, and only the fields staff changed | The item is inactive, or one of the changed fields no longer reads as it did when the Drawer opened |
| `store_item_active` | The id, the version just read, `sparse: true` and `Active` | It is already so (then it is done), or section 5 refuses it |

- **One read, then the write.** The portal doesn't keep an item's version, so each try reads that one item first, by
  its id, and compares. One metered read for each change, counted as `store_items`.
- **Through the queue**, as every write is: saved with its audit row in one transaction, tried at once, then by the
  worker. After a lost answer, the item is read again. When it already reads as asked, the change is done; when nothing
  has changed, it is sent again with the version just read; anything else waits for staff on Reconciliation, with
  **Try again** and **Give up**.
- **One open change for each item.** Only the roster's company, digits for ids, and every other rule of
  `docs/agents/quickbooks-writes.md`.
- **The store follows QuickBooks' answer**, never what was typed: `qbo_item`, the item's words and its size's price are
  saved from it in one transaction, under the catalog's lock. A read that began earlier can't put the old values back.
- **Sizes.** A single item's size and a group's size take the new price. Sizes kept in the portal follow it only when
  their price is blank ([#340](https://github.com/bmsimp/boosters-rocket/issues/340)).
- **Which are retired:** one additive column on `store_item`, when it was retired from the portal. It is cleared when
  the item is brought back, and when a read finds it active again.

## 5. When retiring is refused

| The item | Words |
|---|---|
| Is on an order not yet paid | "3 orders for this aren't paid yet. Retire it once they are." |
| Is a size in a group | "This is a size of T-shirt. Ungroup the sizes first." |
| Is counted in QuickBooks and has some left | "QuickBooks still counts 6 of these. Set the count to 0 there first." |

The last one is because QuickBooks may write a stock adjustment into the books when a counted item is made inactive.
In a bulk press each item has its own answer, and one refused doesn't stop the rest.

## 6. Rules it must meet

- **Permission:** `Store.Items.ReadWrite`, for every item, those used for dues too (section 8, answer 1). The actions
  are `pluginAction("quickbooks", …)`, refused while QuickBooks is off.
- **Audit**, in the write's transaction: `quickbooks.item.change.asked`, `.changed`, `.change.refused`,
  `quickbooks.item.retired`, `quickbooks.item.brought_back`. Each keeps the fields before and after, and what else used
  the item.
- **QuickBooks' text is text.** Names and descriptions are drawn as text, and checked as Create an item checks them.
- **No parent code** reaches these modules: they join `STAFF_ONLY_IMPORTS`.
- **A change of company** ends an open change unsent, as it ends an item create.

What it must never do: change an item nobody pressed a button for, blank a field staff didn't change, change an income
account or a count, or delete anything.

## 7. Slices, and what isn't in them

| # | Slice | Proves |
|---|---|---|
| I1 | **Change an item.** The sender, the queue's op, the Drawer, the store following the answer, Reconciliation's words. | A price changed here reads the same in QuickBooks and the store. One changed there meanwhile is never overwritten. A lost answer never leaves the store and QuickBooks apart |
| I2 | **Retire and bring back.** The bulk press, the refusals, Retired items. | A retired item can't be bought and its orders still name it. One brought back is the same row, hidden, with its photo and sizes |

**Proof before merge.** Creating an item has never been tried on a real QuickBooks company
([#179](https://github.com/bmsimp/boosters-rocket/issues/179)), and neither have these. I1 and I2 each merge only after
a run in an Intuit sandbox, recorded on the issue: a sparse update leaves the other fields alone; a stale version is
refused; a taken name gives code 6240; an inactive item can be made active again; what a counted item does at 0.

**Not in this change:** the income account, counts, categories and bundles; merging or deleting items; changes to many
items' prices at once; items in Square or Stripe, which are changed there.

## 8. The owner's answers (2026-12-22)

1. **Who may change items:** store staff, any product, dues included. The recommendation was to leave out products a
   season's payment or a buy-out uses. The Drawer and the retire dialog name those uses instead.
2. **What can be changed:** name, price, description and sales tax. The income account stays the treasurer's.
