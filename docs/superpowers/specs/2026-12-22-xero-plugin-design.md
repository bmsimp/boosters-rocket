# Xero as a second accounting system — design

**Status:** draft for the owner's review (2026-12-22). Nothing is built until he merges it. The choices that are his are in section 9.
**Issue:** [#336](https://github.com/bmsimp/boosters-rocket/issues/336). Research: [#314](https://github.com/bmsimp/boosters-rocket/issues/314).
**Builds on:** `2026-11-28-accounting-plugin-design.md` (the plugin frame) and
`2026-11-24-connect-through-boosters-rocket-design.md` (Boosters Rocket Connect).
**Changes, once built:** the accounting plugin spec's section 4, which expected a second package to share QuickBooks'
code (section 4 here), and who owns the Payments, Balances and Accounting links pages (section 5).
**Mock:** `design/mocks/xero/index.html`.

The owner, 2026-12-22: include it now, spec first.

Words used here. An **organization** is one club's books in Xero. A **contact** is Xero's word for a customer.
**Connect** is Boosters Rocket Connect, the relay. **The demo company** is the practice organization Xero gives
developers.

## 1. What changes, in short

A club that keeps its books in Xero turns Xero on in place of QuickBooks. Staff link each family to its Xero contact.
Each family then sees its own invoices on Home, Payments and the calendar, with the way to pay them, and a payment in
a season can be met by a Xero item. **The portal only reads Xero.** It never adds, changes or removes anything there. A
club on QuickBooks, or with no books, sees no change.

## 2. What staff see

**Choosing it.** Setup's "Your books" step gains **Xero** between QuickBooks Online and No accounting system.
Integrations, while no accounting system is on, lists both, each with its own **Turn on** button. A club on QuickBooks
turns that off first, as today.

**Settings, Xero** (`/staff/settings/xero`, Admin only). One button, **Connect Xero**. It goes to Xero, where the Admin
signs in and picks the organization. A portal not yet registered with Connect is sent to register first, as for
QuickBooks. Once connected, the page shows the organization's name, when it was last read, and:

- **Families can pay online**, a tick box: "Tick this if your Xero invoices have a way to pay online, such as Stripe."
  It decides the button parents see (section 3).
- **Disconnect Xero**, behind a dialog: "Families' figures stop updating. Links are kept."
- **Connect a different organization**, asked before anyone leaves for Xero: "The links to 214 families will be ended,
  and their figures removed." Without that press, coming back with another organization is refused.

**Accounting links** (`/staff/links`). Every active family, with its state: Linked, Suggested, Not linked. A
suggestion is made when exactly one active contact has the email address of one of the family's guardians, and that
address points to no other family. The row shows both names and the address.

- **Link 38 suggested families** links the ticked ones, after a dialog.
- **Choose a contact** opens a drawer with a search. It also links a student to a contact of their own, for a club that
  bills students separately.
- **Unlink** asks first: "The Ortiz family will stop seeing these invoices."

**Balances** (`/staff/balances`). What each linked family owes, when Xero was last read, and how many families aren't
linked. **Read Xero now** asks the worker for a fresh read, once in 10 minutes at most.

**A payment in a season.** Its Paid by box offers Xero's items by name. For a payment asked per student it also says
"12 students have no contact of their own in Xero, so this can't read Paid for them. Ask it of each family instead."

**Not there with Xero on:** Reconciliation, buy-outs, billing families, and the store in the books. The portal's own
store is paid at the booster table, and Square and Stripe work as they do now. Families, students and guardians are
added and changed by hand, as in a club with no books, and nothing is sent to Xero.

## 3. What parents see

Home, Payments and the calendar as a QuickBooks club's families have them, with Xero's name where the books are named.

| The invoice | What the family sees |
|---|---|
| Open, and the club ticked Families can pay online | **Pay**, which opens the invoice on Xero's own page |
| Open, and it didn't | **Open invoice**, the same page |
| Open, its page address not read yet | No button. The amount and due date show |
| Paid in the last 12 months | Under Paid, with no button |

Draft and voided invoices are never shown. The figures say when they were read: "From Xero, as of 3:40 PM." By them:
"A payment you just made can take 15 minutes to show." If Xero can't be read for an hour, Pay pauses, with today's note.

## 4. How it is built

**Its own plugin, `src/plugins/xero/`, with its own tables.** The accounting plugin spec expected links and money to
become shared code once a second package came. This spec shares less. QuickBooks' links and money follow its tree of
customers, customer types and version numbers, and much of it exists to send changes. Xero has a flat list of
contacts, and nothing is sent. Moving that code would risk clubs that work today, for little gain. Only two things are
shared, and move to the core: how a family's invoices are drawn, and the rule for when a payment is met.

| Table | Holds |
|---|---|
| `xero_connection` | One row: the organization's id and name, its sealed tokens, who connected it, whether families can pay online, when each read last worked |
| `xero_contact` | Id, name, email, active or archived |
| `xero_invoice` | Id, number, contact, dates, total and what is left in cents, currency, state, its items' codes, its page address |
| `xero_item` | Id, code, name |
| `xero_link` | One family or one student, the contact, the organization, who linked it, and when and how it ended |
| `xero_requirement_item` | A payment requirement and the Xero item that meets it |

A live family has one contact, a live student at most one, and a contact belongs to one record (partial unique
indexes). `family_id` and `student_id` are `restrict` keys. Every row but the connection is keyed by a Xero id, and is
cleared or ended when a different organization is connected.

**Whose invoices are a family's.** Those of its own linked contact, and of its active students' linked contacts. The
list is worked out from the links at each read, so a student who moves takes their invoices to the new family at once.

**When a payment is met.** As with QuickBooks: some invoice carries the item, and none that does is still open. A
payment asked per student looks only at the student's own contact. "Count invoices from" (#283, the billing spec's
section 4) applies to Xero's invoices too.

**Reading.** Only the worker reads Xero. A parent's page never does, so no number of parents can use up the day's
calls. Xero allows an organization 1,000 calls a day on the shared app's free tier, 5,000 on the next, and 60 a minute.

| Read | How often | Calls a day |
|---|---|---|
| Invoices changed since the last read, 100 to a page | Every 10 minutes | About 150 |
| Contacts changed since the last read, and items | Every hour | About 50 |
| Everything again, in case a change was missed | Nightly | 20 to 40 |
| An open invoice's page address, once each | As invoices appear | One each, at most 500 |

A club that sends 400 invoices in a day stays under 1,000. Past 900, page addresses wait for the next day, and the
invoice reads go on.

**What is kept.** Only sales invoices. Of a contact: its name, email and whether it is active. No phone, address, tax
number or bank detail is stored. Drafts are skipped.

**Connecting through Connect.** The portal's one registration is used, with four signed calls like Square's: start,
redeem, refresh, revoke. Xero gives a 30-minute token, and a refresh token that is replaced at each use and lapses
after 60 unused days. The new one is stored before the token is used. The relay's half is built in its own repository
first. The permissions asked of Xero are read-only: invoices, contacts and settings.

## 5. The core made ready

Xero can't be turned on safely until these are mended. None changes anything for a QuickBooks club.

1. **The books that answer are the books that are on.** `recordLinks()` and `recordSends()` take the first installed
   plugin with the slot. They will take the accounting plugin that is on, and nothing when it has no such slot. With
   none on, they take the one that was last on, so a club that turned QuickBooks off keeps its links as now.
2. **By hand when the books don't say how.** Adding, renaming and moving a family by hand works only with no
   accounting system on (`lockByHand()`, `byHand()`). It will also work while the one that is on fills none of those
   slots.
3. **Whose contact details.** A person's or the whole family's is read from QuickBooks' shape. A club that moves to
   Xero keeps what it had.
4. **Three pages at one address.** Payments, Balances and Accounting links are QuickBooks' files. Each becomes a thin
   page that asks the plugin that is on to draw it (new slots `parent.payments`, `staff.balances`, `staff.links`), with
   a guard that answers Not found when no plugin that is on names the page.
5. **Two permissions shared.** `Finance.Balance.Read` and `Accounting.Link.ReadWrite` become both accounting plugins'
   own. The manifest test allows that for this kind alone.
6. **Choosing.** Setup, Integrations and Settings list the installed accounting plugins, each with its own logo and
   words, in place of the one written in.
7. **Words.** The Parents pages, a season's page and the "read from another company" notice use the plugin's name, and
   leave out what only a plugin that writes needs. "Paid in QuickBooks" becomes "Paid in" and the name of the books.

## 6. Rules it must meet

- **The family is the session's.** Parent slots take `ctx.familyId` and return that family's invoices alone. No invoice
  or contact id is taken from a page.
- **A person confirms every link.** An email match is only a suggestion. The server checks each posted pair again.
- **A page address is checked** when it is stored and when it is drawn: https, on Xero's invoice host, or no button.
- **Xero's text is text**: names, numbers and item names never go into HTML, a URL or CSS.
- **Tokens** are sealed, never logged, shown or sent to the browser. The modules that open them, read every family or
  link are staff only (`STAFF_ONLY_IMPORTS`). The module behind Payments is parent code, and imports none of them.
- **Permissions.** `Settings.Xero.ReadWrite` is new, and Admin only.
- **Audit.** `xero.connected`, `.disconnected`, `.organization.changed`, `.pay_online.changed`, `.link.made`,
  `.link.ended`, `.item.chosen`. Opening Balances or Accounting links is audited, as now.
- **Nothing of Xero's** is stored by the service worker or put in a push, and the calendar carries no amount.

What it must never do: write to Xero, link by itself, show an invoice of a contact nobody linked, or run beside
QuickBooks.

## 7. When things go wrong

| What happens | What the portal does |
|---|---|
| Xero is down | The last figures show with their time. After an hour, Pay pauses |
| The connection lapses, or is ended in Xero | Health and the staff home say so, with **Connect Xero again**. Links are kept |
| The day's calls run out | Reading stops until Xero allows it, and Health says when |
| A linked contact is archived | Its invoices still show. Accounting links marks the row |
| Two contacts are merged in Xero | The link follows Xero's own record of the merge when nobody else is linked to the one kept, and is audited. Otherwise the row asks a person |
| A payment's item is deleted | The payment reads "No invoice yet" for new families, and its page asks for another item |
| Xero is turned off | As for QuickBooks: links and figures are kept, and with payments by hand, families that had paid are marked paid |
| A club moves from QuickBooks to Xero | QuickBooks is turned off first, which carries what was paid. Staff link families again, and choose an item for each payment |

## 8. Slices

| # | Slice | Proves |
|---|---|---|
| X1 | **The core made ready** (section 5), with a test plugin that fills only the reading slots. | Every QuickBooks test passes unchanged. With the test plugin on, families are managed by hand and no answer comes from QuickBooks |
| X2 | **Connect Xero**: the manifest, the settings page, Health, choosing it in setup and Integrations. | A lost answer never loses the connection. A different organization is refused unless asked for |
| X3 | **Contacts and Accounting links.** | An address two families share is never suggested. A contact can't belong to two families |
| X4 | **Invoices**: the reads, Home, Payments, the calendar, Balances. | Family A never sees B's invoice, by any id. A voided invoice goes at the next read. The day's calls stay under 1,000 for 400 families |
| X5 | **A payment met by a Xero item**, turning Xero off, the documents. | A season reads Paid when Xero says so. Turning off marks paid families paid |

X1 stands alone and can be built first. X2 needs the relay's half, and Xero's answer (below).

`seedTwoFamilies()` gives both families a Xero contact and an invoice. Every parent page is rendered with QuickBooks on,
Xero on and neither. Screens go through the design review at 390 and 1440.

**Before X2 merges, Xero answers in writing** that:

1. one app may serve many clubs, each running its own open-source copy of the portal;
2. the tokens may pass through Connect, which doesn't keep them.

**Before X4 merges, the demo company shows:** that a parent can open an invoice's page without signing in, what the page
offers when no payment service is set up, whether the address ever changes, that a voided or deleted invoice comes back
in a read of what changed, and which permission lists items. Xero's own pages didn't settle these.

**Not in this change:** sending anything to Xero, buy-outs, billing families (#265), making families from Xero's
contacts, Xero's news of changes by webhook, a club's own Xero app, and Wave. None of it is in the launch set (#204).

**Risks.** Xero's app has a developer of record, and that is Boosters Rocket: its terms ask for terms of use and a
privacy policy, written security measures, and a report within 24 hours of any break-in. Xero changed its developer
prices in March 2026 and may again. Past 50 clubs, the app must pass Xero's certification.

## 9. The owner's choices

Each starts with the recommendation this draft is written to.

1. **How a club connects.** Through Boosters Rocket Connect, with one shared app. It costs clubs nothing, and costs
   Boosters Rocket nothing for the first 5 clubs, then AUD 35 a month for up to 50. The other way is each club making
   its own app: Xero's FAQ says the simple kind needs a paid plan, which starts at AUD 25 a month, and its terms forbid
   many versions of the same app.
2. **Clubs that bill each student.** A student may be linked to a contact of their own, beside the family's. The other
   way is one contact for each family, and no payments asked per student.
3. **Families from Xero's contacts.** Not in the first version: a new club adds its families by hand or from a
   spreadsheet (#259), then links them by email. The other way adds a slice that makes families from contacts.
