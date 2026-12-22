# Event tickets, checked and sold at the door — design

**Status:** draft for the owner's review (2026-12-22). Nothing is built until he merges it. His answers are in section 11.
**Issue:** [#356](https://github.com/bmsimp/boosters-rocket/issues/356). Research: [#317](https://github.com/bmsimp/boosters-rocket/issues/317), section 4.
**Builds on:** `2026-12-22-public-shop-design.md` (#351), which comes first, `2026-11-29-store-plugin-design.md` and
`2026-11-29-calendar-design.md`.
**Keeps to:** `2026-11-29-native-apps-design.md`, answer 5: no scanner inside the app.
**Mock:** `design/mocks/event-tickets/index.html`.

The owner, 2026-12-22: include it now, spec first, built after the public shop.

Words used here. A **ticket** lets one person in, once. Its **code** is the square a phone's camera reads. The **door**
is the staff pages for letting people in. A **door sale** is a ticket paid for in cash at the door.

## 1. What changes, in short

Staff tie a store item to a club event, and it sells tickets. Each ticket in a paid order gets a code of its own. At
the door, a volunteer with a staff sign-in points the phone's own camera at it, and one press lets the person in.
Someone with no ticket can pay cash, which the volunteer records. A list by name covers a dead phone. At the end the
club has one count of people, and one of the cash.

## 2. What the person with a ticket sees

**In the store and the shop**, a ticket item shows its event's name, date, time and place. Its sizes are the kinds of
ticket, such as Adult and Student.

**Your order**, once paid, shows **Your tickets**: one card each with the event, the kind, "Ticket 1 of 4", and its
code. Above them: "Show these at the door. Take a screenshot now in case there's no signal." Four tickets can go to
four people as four screenshots. A used one reads "Used at 6:42 PM", with its code gone.

An order of tickets alone never reads "Ready to pick up", as there is nothing to hand out. In a mixed order the other
items are picked up or shipped as usual.

**One email** once the order is paid: the event, how many tickets, and a button to the order. It holds no code, since
mail is forwarded and kept. For a buyer from the shop, it is that shop's receipt with the tickets named.

**If the event moves,** the cards show the new day. **If it is cancelled,** they read "This event was cancelled. The
club will be in touch about your money."

## 3. What staff see

**Store items** (`Store.Items.ReadWrite`). An item's Drawer gains **Tickets for**: Not a ticket, or a club event to
come. The hint: "Each piece sold lets one person in." Its stock is how many tickets there are. Once one has sold, the
event can't be changed.

**The door** (`/staff/door`, Season group, `Store.Door.ReadWrite`: a new permission for volunteers, which opens
nothing else). It lists today's events with tickets. One event goes straight to its page.

**An event's door page** (`/staff/door/event/[eventId]`):

- At the top, "142 in. 38 still to come. 12 sold at the door."
- **Sold at the door**, the main button.
- **Find a name**, then one row for each order: the name, its tickets by kind, how many are in, and **Let in**, which
  asks how many when there is more than one.
- **Print the list**, for a night with no signal: names, tickets and a box to tick.

**A scanned ticket** (`/staff/door/t/[code]`) fills the phone with one answer:

| State | Words | Buttons |
|---|---|---|
| Good | "Adult ticket. Winter concert. Dana Ortiz, 1 of 4." | **Let 1 in**, and **Let all 4 in** while others of the order are unused |
| Used | "Already used at 6:42 PM." | **Find a name** |
| Refunded, stopped or not paid | "This ticket isn't good any more." | **Find a name** |
| Another day | "This is for Spring concert, May 4." | none |
| Event cancelled | "This event was cancelled." | none |
| Unknown | "This isn't one of our tickets." | **Find a name** |

After a press: "1 in. Scan the next one." with **Undo**.

**Sold at the door** is a Drawer: the kind of ticket, how many, and **Cash taken**, which starts at the price times the
number and can be changed. Its button says it all: **Let 2 in and record $20.00**.

**Door sales**, on the event's door page for staff with `Store.Orders.Read`: when, who recorded it, kind, number and
cash, with a total for each volunteer and for the event. **Download door sales** gives a CSV for the treasurer. The
portal writes none of it to QuickBooks, and the page says so: "Enter the door's cash in your books yourself."

## 4. How it works

**A ticket is made when its order is paid**, in the same transaction, one row for each piece, whether the order was
paid online, at the booster table, or was free. Before that there is no code to show.

**Its code** is 32 random bytes, as a shift's check-in code is a random one of its own, and never an order's or a
family's id. The square holds `<portal>/staff/door/t/<code>`. The phone's camera opens it. Without a staff sign-in the
visitor gets the staff sign-in page, the same for a real code as for a made-up one. Those pages are sent `no-store` and
with no referrer.

**Opening the address changes nothing.** Only the press lets someone in. It locks the ticket's row, reads it again, and
writes when and who. Of two volunteers with one ticket, the second reads "Already used". **Let all** locks the order's
tickets in id order and lets in those still unused.

**Good only on its day:** from the event's first day to its last, by the club's clock.

**A volunteer signs in first** in the phone's own browser, since that is what the camera opens, not the installed app.
The door page says so once: "Sign in here before the doors open, so scans go straight through."

**A door sale** is counted in at once and makes no ticket. Where the portal keeps the item's stock, it takes from that,
and refuses more than are left. Where Square or QuickBooks keeps it, the portal can't change their count, and the Drawer
says "This doesn't change the count in Square."

## 5. What the portal keeps

| Where | New | Holds |
|---|---|---|
| `store_item` | `ticket_event_id` | The club event, or null |
| `store_ticket` | A new table, one row a ticket | Its order line, its event, its number, its code, when it was used and who let them in, and when it was stopped and by whom |
| `store_door_sale` | A new table | The event, the kind and its name as it was, how many, the cash in cents, who recorded it and when, and when it was undone and by whom |

Whether a ticket is good is worked out from its order each time, so a refund stops its tickets with nothing to undo.
The name comes from the order: the family's record, or the buyer's name while the portal keeps it. Both tables are kept
(`KEPT_TABLES`), and neither holds a name.

## 6. Refunds and changes

- **A whole order refunded** at the service stops all its tickets once read back, within 15 minutes at the latest.
- **Part of an order refunded** isn't read by the portal today. Staff with `Store.Orders.ReadWrite` press **Stop this
  ticket** on the order's row at the door page, which can be undone.
- **An event moved** takes its tickets along. **Cancelled**, it stops them, and the item leaves the store.
- **The email staff may send** when they move or cancel an event reaches its ticket holders too, buyers from the shop
  included. The refunds are made at the service, order by order.
- **A free ticket** (#353) is a ticket like any other.

## 7. Rules it must meet

- **The door shows little:** a name, the kinds of ticket and whether they are used. No email, no address, no amount, no
  student, no link to a family's page.
- **A code opened by anyone else says nothing**, not even whether it is real.
- **One ticket, one person, once.** The lock holds it, and a test presses twice at the same time.
- **A parent sees their own family's tickets** alone, through the order, by the session's family.
- **Cash is what was typed.** It is never called paid online, and never joins the order figures.
- **Undo:** a let-in or a door sale can be undone by door staff on the event's day, and after it only with
  `Store.Orders.ReadWrite`. The row stays, marked undone.
- **Audit**, in the write's transaction: `store.ticket.used`, `.undone`, `.stopped`, `.stop_undone`,
  `store.door.sold`, `.sale_undone`, `store.door.list_read` (each opening of an event's names, and each print) and
  `store.door.sales_downloaded`. No code is ever written there.
- **Limits:** unknown codes are counted for each staff member, 60 in 15 minutes.

## 8. When things go wrong

| What happens | What the portal does |
|---|---|
| The person's phone is dead | Find a name |
| The door has no signal | The printed list. Presses need a signal, and the portal keeps none for later |
| The order was paid a minute ago and still reads waiting | Its page has **Check again**, and so does its row at the door |
| A screenshot was passed around | The first one in uses it. The next reads "Already used at 6:42 PM" |
| Two people share a name | The row shows its tickets and the last 4 of the order number, which the order page shows too |
| The volunteer takes less cash than the price | They type what they took. The Drawer doesn't stop them, and the row shows both |

## 9. Slices

| # | Slice | Proves |
|---|---|---|
| E1 | **Tickets.** Tickets for, the tickets made when an order is paid, the cards and the email. | A paid order of 4 makes 4, once, however often it is read back. Family A never sees B's |
| E2 | **The door.** The permission, the scanned page, the event's page, finding a name, the print, undo. | Two presses at once let in one. No sign-in, and a real code and a made-up one answer the same |
| E3 | **Door sales.** The Drawer, the totals, the download, undo. | The counts and the cash add up after an undo |
| E4 | **Changes.** Stop this ticket, events moved and cancelled, and the email to ticket holders. | A cancelled event lets no one in |

**Before the first event:** a trial at a real door, with an iPhone and an Android phone, joins the runbook of checks
only a person can make. Slice E1 needs the sandbox payments that #351 already asks for (#181).

## 10. Not in this change

Seat maps and numbered seats; resale or a change of name; Apple and Google Wallet passes; a scanner in the app; the door
with no signal; cards taken at the door by the portal; one ticket for many events (a season pass); the volunteer
check-in, which stays as it is.

## 11. The owner's answers (2026-12-22)

1. **Include it now**, spec first, built after the public shop.
2. **At the door:** record door sales too, with the number and the cash taken. The draft had recommended letting in only
   tickets already bought.
