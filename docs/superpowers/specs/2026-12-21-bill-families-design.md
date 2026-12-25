# Billing families in QuickBooks from the portal — design

**Status:** approved by the owner on 2026-12-22 (#285). Slice B1 is built (#283); slice B2 is built (#468), and its pull
request merges only once the owner has recorded the sandbox check. B3 and B4 are not built. His answers are in section 9.
**Issue:** [#265](https://github.com/bmsimp/boosters-rocket/issues/265). Research: [#249](https://github.com/bmsimp/boosters-rocket/issues/249).
**Builds on:** the v1 spec's section 10.2 (a payment requirement is met by a QuickBooks product), and the write queue
(`docs/agents/quickbooks-writes.md`).
**Changes, once built:** which invoices count toward a payment requirement (section 4 here), and the queue's order
(section 5).
**Mock:** `design/mocks/bill-families/index.html`.

The owner, 2026-12-21: include it now, spec first.

Words used here. A **payment** is a season's payment requirement. A **bill** is the portal's own record of one invoice
it was asked to make. The **invoice** is QuickBooks' record.

## 1. What changes, in short

Staff open a payment in a season, say how much and by when, and bill every family that owes it with one confirmed
press. Each gets an ordinary QuickBooks invoice, which shows on Home, Payments and the calendar as any other does.
Today staff make those invoices one by one in QuickBooks. All of this is the QuickBooks plugin's: with it off, none of
it is there, and a payment with an amount already does the job by hand.

## 2. What staff see

**The payment's page.** Its Paid by box gains one button, **Bill families**, once a product is chosen.

**Bill families** (`/staff/bills/[requirementId]`), in two steps.

*Step 1, the bill.* Amount for each family (or each student), due date, and Count invoices from (section 4). The due
date starts as the payment's own. One button: **Check who to bill**. It reads the invoices from QuickBooks, then opens
step 2.

*Step 2, who to bill.* Everyone the payment asks, with those not billed ticked:

| State | Can be ticked |
|---|---|
| Not billed | Yes |
| Being made | No |
| Invoice 1042, $150.00 to pay | No |
| Paid | No |
| Waived | No |
| Not linked to QuickBooks, with the way to Accounting links | No |
| Couldn't be made, with the reason | Yes, once it is given up |

One button carries the count: **Bill 42 families**, or students for a payment per student. Its dialog says what happens: "42 invoices of $150.00 will be added
to QuickBooks, $6,300.00 in all. QuickBooks won't email them." with **Make 42 invoices** and **Go back**.

**Afterward** the page reads "12 of 42 made. The rest follow in the next few minutes." Staff can leave it.

**Void this bill**, on a billed row with nothing paid: "Invoice 1042 will be voided in QuickBooks." With any payment on
it, the button isn't there.

**A family's page** gains **Bill this family** (`/staff/bills/family/[familyId]`): a product, an amount, a due date, who
it is for (the family or one student) and what it is for, in words the family reads on the invoice. The same dialog.

**Staff home** shows one line when a payment already billed has families not billed, such as one that joined later:
"3 families not billed for Band camp fee". **Reconciliation** lists bills that are stuck, with **Try again** and
**Give up**, as it does buy-outs.

## 3. What parents see

Nothing new. "No invoice yet" becomes "Not paid yet ($150.00 left to pay)", and the invoice has its Pay link where
QuickBooks gives one. Reminders before the due date work as they do now.

## 4. Which invoices count

**The problem today.** A payment is met when the family's invoices for its product are paid, whatever their date
(`paymentStanding()`). The portal keeps open invoices, and those paid in the last 12 months. So a club that uses last
year's product again sees families read "Paid" before anyone is billed for this year. This is there today, with no
billing in the portal (#283).

**The change.** A payment gains a date, **Count invoices from**. An invoice dated before it doesn't count, for the
parent's words, progress and billing alike. An invoice the portal made for that payment always counts.

| Where | Date |
|---|---|
| Payments made before this change | None: every invoice counts, as now |
| A new payment, and one copied to a new season | The day it is made, which staff can change |
| Billing a payment with no date | Asked in step 1, and required |

**Never billed twice.** Three checks, in this order:

1. **Check who to bill** reads these families' invoices from QuickBooks then, several families to a request. Anyone
   with an invoice that counts, made by the portal or by hand, open or paid, isn't billed. If the read fails, nobody is.
2. The portal keeps at most one live bill for each payment and family or student, by a unique index.
3. A send that got no clear answer looks for its own invoice, by the note in it, before it sends again.

Step 2's read is good for 15 minutes. After that, **Bill** checks again first. An invoice made by hand in QuickBooks
between the check and the press can still be doubled. Staff void the portal's.

## 5. How an invoice is made

**The table**, `qbo_bill`, is the plugin's:

| Column | Holds |
|---|---|
| `requirement_id` | The payment (`restrict`), or null for a bill to one family |
| `family_id`, `student_id` | Who it is for. The student is null for the family's own |
| `customer_qbo_id`, `item_qbo_id`, `realm_id` | The customer, the product and the company |
| `amount_cents`, `due_on`, `words` | What was confirmed |
| `state` | `being_made`, `made`, `being_voided`, `voided`, `refused`, `stuck` |
| `invoice_qbo_id`, `invoice_sync_token` | The invoice, once made |
| `asked_by`, `last_code` | Who pressed, and QuickBooks' last short code |

Whether it is paid isn't kept here: the invoice says so. A change of company ends every live bill, and leaves its
invoice in the old company's books, as buy-outs do.

**The write.** Two new kinds of queued write, `bill_create` and `bill_void`, beside the buy-outs'. The invoice carries:

- the family's customer, or the student's own for a payment per student, which is what the payment rule reads;
- one line, the product at the amount confirmed;
- the due date, which the portal has never sent;
- the note "Boosters Rocket bill" with the bill's id;
- an email address, because QuickBooks gives a Pay link only with one: the customer's own in QuickBooks, else the
  sign-in address of the family's first guardian. `EmailStatus` is NotSet, so QuickBooks sends nothing.

The press writes the bills, their queued writes and their audit rows in one transaction. The family's figures are
marked to be read again once the invoice is made.

**The pace.** The queue sends 10 writes at each wake of the worker, about one a minute. A club of 400 takes about 40
minutes. Bills use only the places other writes leave, so a renamed student doesn't wait behind them.

**What it costs.** Making an invoice isn't metered by Intuit. The check in step 1 is a metered read, a handful for a
whole club, and Health's estimate counts it. The families' figures are then read again as they come due.

## 6. Rules it must meet

- **A person confirms every amount.** Nothing is billed on a schedule, or because a family joined.
- **The server decides.** The press posts ticked ids and a stamp of what was shown. The server checks each id against
  the payment again, and refuses if the amount, the product or the due date has changed.
- **Only linked, active families**, in the company the roster came from.
- **Permission.** `Finance.Invoices.ReadWrite` is new, the plugin's own. It brings `Finance.Balance.Read`, and isn't
  Admin only. Pages use `requirePluginPage`, and actions `pluginAction`.
- **Audit.** One row for each bill: `bill.asked`, `.made`, `.refused`, `.stuck`, `.void_asked`, `.voided`, `.given_up`.
  Opening Bill this family is audited as a read of that family.
- **Privacy.** Every module is staff only (`STAFF_ONLY_IMPORTS`). Parents read the invoice through the queries they
  have now, never a bill.
- **An amount** is over $0.00 and at most $10,000.00, so a slip of the finger is caught.

What it must never do: change or void an invoice staff made in QuickBooks, add a late fee, or email a family by itself.

## 7. When things go wrong

| What happens | What the portal does |
|---|---|
| QuickBooks refuses one invoice | That row says why. The others go on |
| QuickBooks is down | The bills wait and are tried again, as every queued write is |
| A family is unlinked, or a student moves, before the send | That bill isn't sent, and its row says why |
| A payment comes in just before a void | The void reads the invoice first, and stops. The row says it was paid |
| The invoice is voided in QuickBooks | The next read of the family's figures finds it, and the row reads Not billed |
| A billed family is waived | The dialog says "Invoice 1042 stays in QuickBooks until you void it" |
| The payment's product is changed | Refused while it has live bills |
| QuickBooks is turned off, or the company switched | Refused while a bill is being made or voided |

## 8. Slices

| # | Slice | Proves |
|---|---|---|
| B1 | **Count invoices from**: the column, the rule, the payment's form. | Last year's paid invoice no longer reads "Paid". A payment with no date reads as before |
| B2 | **Bill families**: the table, the write, the two steps, the permission. | Nobody already invoiced is billed. Two presses at once make one invoice. A lost answer makes one invoice |
| B3 | **Void this bill**, stuck bills on Reconciliation, the staff home line. | One with a payment is never voided |
| B4 | **Bill this family**. | It shows on that family's Payments, and on no other's |

B1 stands alone, mends #283, and is built first (answer 1).

**Sandbox first.** Before B2 merges, an Intuit sandbox shows that an invoice made with a due date keeps it, that its
Pay link comes back, and that nothing is emailed. The sandbox check (`src/plugins/quickbooks/sandbox-check/`) gains
that step, and the tests' stub follows what was seen.

`seedTwoFamilies()` gives both families a bill. Screens go through the design review at 390 and 1440.

**Not in this change:** payment plans, late fees, discounts, several products on one bill, changing an invoice made in
QuickBooks, and billing with no accounting system. None of it is in the launch set (#204).

## 9. The owner's answers (2026-12-21)

1. **Count invoices from a date:** yes, and built first. It mends #283.
2. **The email address on the invoice:** the customer's own in QuickBooks, and if it has none, the sign-in address of
   the family's first guardian.
3. **Telling families when they are billed:** no email at first. Staff can post a club message, and the reminders go
   out before the due date.
4. **Who may bill:** Admins, and any role an Admin gives it to, such as a treasurer's.
