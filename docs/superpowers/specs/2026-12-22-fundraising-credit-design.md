# Fundraising credit — design

**Status:** draft for the owner's review (2026-12-22). Nothing is built until he merges it. His answers are in section 9.
**Issue:** [#269](https://github.com/bmsimp/boosters-rocket/issues/269). Research: [#249](https://github.com/bmsimp/boosters-rocket/issues/249).
**Builds on:** `2026-12-21-online-dues-payment-design.md` (what is left on a line) and
`2026-12-21-bill-families-design.md` (billing in QuickBooks).
**Changes, once built:** what is left on a line (section 4), and what the portal writes to QuickBooks
(section 5).
**Mock:** `design/mocks/fundraising-credit/index.html`.

The owner, 2026-12-21: include it now, spec first, the tax risk settled first. On 2026-12-22: the club chooses either
way, equal shares to start with.

Words used here. A **fundraiser** is something the club ran and what it raised. A **credit** is an amount of it given
to a family. A **share** is a credit that is the same for everyone. A family's **balance** is what it was given and
hasn't used.

## 1. The tax risk

In *Capital Gymnastics Booster Club v. Commissioner* (T.C. Memo 2013-193) the Tax Court upheld the IRS taking away a
booster club's 501(c)(3) status, because [93% of what was raised went to the families who raised
it](https://www.nonprofitissues.com/node/87). The IRS relied on that case again in [a 2023
revocation](https://www.irs.gov/pub/irs-wd/202334016.pdf). Guidance for clubs is to [pool the
money](https://parentbooster.org/resources/cooperative-fundraising-ifas), so that a family that raised nothing benefits
as much as any other. A club that isn't a 501(c)(3) may stand differently.

So there are three settings, and the portal starts at the first:

| Setting | What it does |
|---|---|
| **Off** (the default) | No fundraising credit anywhere |
| **Equal shares** | What was raised is split evenly over every family or student |
| **By family** | Each family is credited with what it raised |

An Admin who chooses By family reads: "If your club is a 501(c)(3), crediting a family for what it raised can cost the
club its tax-exempt status. Ask a tax professional first." They tick "We've asked, or our club isn't a 501(c)(3)", and
the audit log keeps who ticked it and when. This is research, not legal advice, and the portal gives none.

**What to ask a tax professional.** Before By family: whether the club is a 501(c)(3), whether credits for what a
family raised are allowed for it, and whether a family must report them. **In either setting,** ask whether a balance
a family keeps from one season to the next is a problem, since it looks more like the family's own money.

## 2. What staff see

**Settings, Fundraising credit** (Admin only). The three choices, with the warning and its tick under By family. Turning
it on starts with Equal shares.

**Fundraising** (`/staff/fundraising`, Money group, while the setting isn't Off or any credit exists). Each fundraiser:
its name, date, what it raised, what was given and what stays with the club. **Add a fundraiser** takes a name, a date
and the total raised. A second table lists each family's balance, with one button: **Use credit on a payment**.

**Give shares** (Equal shares). Staff choose who counts: every family, or every student. The page does the sum:
"$4,200.00 raised, 42 students: $100.00 each." Every active family or student counts, so nobody is left out for not
taking part. A family with two students gets two shares. Staff can lower the share, never raise it past an even split.
Shares are whole cents, and the rest stays with the club. The dialog: "31 families get $4,200.00 of credit in all." with
**Give 42 shares**. A family that joins later is listed with **Give the same share**, while the fundraiser has money
left.

**Give credits** (By family). The same page, with an amount box for each family. The sum can't pass what was raised.

**Use credit on a payment.** Staff choose a payment. The page lists each family with a balance that owes on it: what it
owes, its balance, and what would come off, which is the smaller of the two. All are ticked. The dialog: "$3,950.00 of
credit will come off the Band camp fee for 38 students." with **Use this credit**. Where two students of a family owe,
the credit goes to the one due first, then by name.

**Put it back**, on a use, returns the amount to the family's balance and says what will be owed again.
**Take back this credit**, on a credit, removes what hasn't been used.

**A payment's progress page** says "$100.00 fundraising credit, $50.00 left".

## 3. What parents see

- Under a payment it came off: "Fundraising credit: $100.00 off. $50.00 left of $150.00."
- A payment covered in full: "Paid with fundraising credit".
- On Season, while the family has a balance: "Your family has $30.00 of fundraising credit. The club puts it toward
  your dues."

The words are the same in both settings, and never name another family, what anyone raised, or the club's total. No
email is sent. A credit is never called a donation, a gift, tax-deductible, or the family's money.

## 4. How it is kept

The **core** owns this (`src/lib/fundraising/`).

| Setting | Holds |
|---|---|
| `fundraising.credit` | `off`, `equal` or `family` |

| Core table | Holds |
|---|---|
| `fundraiser` | Its name, date, cents raised, which way it was given, who added it |
| `fundraising_credit` | The fundraiser and the family (`restrict`), the student a share was counted for, if any, the cents, who gave it, and what was taken back |
| `fundraising_use` | The family, the requirement (`restrict`), exactly one of family and student it came off for, the cents, the state (`waiting`, `used`, `put_back`, `stuck`), who and when |

**A family's balance** is its credits less its uses. It isn't stored, and never goes below zero: both are written under
a lock on the family. It belongs to the family, not a student, and **carries over from one season to the next** until
it is used. A family made inactive keeps its balance on record, and staff can return it to the club. It is never paid
out.

One live credit at most for each fundraiser and family or student (a partial unique index), so two presses give one.
Neither table holds a QuickBooks id. All three are kept (`KEPT_TABLES`).

**What is left** on a line is its amount, less credit used, less what was paid online. The payment rule
(`src/lib/seasons/kinds.ts`) reads uses beside marks and payments, and a line is met when nothing is left.

Changing the setting changes nothing already given. With Off, balances still show and can be used, and no new credit is
given.

## 5. With QuickBooks on

**Each use makes a credit memo**, so the books show the full price and the credit apart. The balance lives in the portal.
Nothing goes to QuickBooks when a credit is given, only when it is used.

- **A payment needs its invoice first**, made by the portal or by hand. A family with none is listed as "Not billed yet".
- **Two writes**, in order, through the write queue: the credit memo, on the invoice's own customer, then a payment of
  $0.00 that ties the memo to that invoice. That is how Intuit has a credit applied. The use reads "Being sent" until
  both are in.
- **The product on the memo** is one the club chooses on Settings, Fundraising credit. It decides where the credit lands
  in the books, so it is the bookkeeper's choice. No credit can be used until one is chosen.
- **The invoice is read just before the send.** If less is left on it than the credit, only that much is used, and the
  rest goes back to the balance.
- **Never sent twice.** Both writes carry a note with the use's id, looked for before anything is sent again.
- **"Automatically apply credits"**, a QuickBooks setting, can put a memo on the family's oldest invoice instead. While
  it is on, the portal sends no memo and tells staff to turn it off.
- **Put it back** isn't offered once the memo is in the books. The bookkeeper undoes it there, and **Check QuickBooks
  again** on that use finds it gone and returns the amount to the balance.
- **What parents read** comes from the invoice, whose balance falls as with any payment. The credit's own line is the
  portal's.

A slot, `payments.applyCredit`, takes the uses. The QuickBooks plugin fills it, and keeps the memo's and the payment's
ids in its own table, `qbo_credit_memo`, cleared at a change of company. A stuck one is on Reconciliation with **Try
again**. Turning QuickBooks off is refused while one is being sent.

## 6. Rules it must meet

- **The family is the session's.** A parent page reads credit by `ctx.familyId` alone. The staff modules, which read
  every family, join `STAFF_ONLY_IMPORTS`.
- **The server does the sums.** The press posts a stamp of what was shown. The server works out the split, the balances
  and what is left again, and refuses if any of them changed.
- **Never more than was raised**, checked under a lock on the fundraiser.
- **Not while a payment is under way.** Credit can't be used on a line a parent is paying online right now.
- **Permissions**, new: `Finance.Credit.ReadWrite` adds fundraisers, and gives and uses credit. It isn't Admin only.
  `Settings.Fundraising.ReadWrite` chooses the setting and the product, and is.
- **Audit**, in the write's transaction, a row for each family: `fundraising.setting.changed`,
  `fundraising.fundraiser.added`, `.changed`, `fundraising.credit.given`, `.taken_back`, `.used`, `.put_back`, `.sent`
  and `.stuck`.

What it must never do: pay a credit out in cash, let a family move it to another family, use it without a staff
member's press, or show a parent how families compare.

## 7. When things go wrong

| What happens | What the portal does |
|---|---|
| The total raised was typed wrong | It can be changed, never to less than was given |
| A payment's amount is lowered after credit was used | What is more than the amount goes back to the balance (with QuickBooks, the bookkeeper's to undo) |
| A student moves to another family | Credit used stays with the student's payment. The balance stays with the family it was given to |
| A payment credit was used on is waived | Staff can put the credit back |
| The memo is made and the payment tying it fails | It is tried again. After that it is stuck, and says the memo is in QuickBooks but not applied |
| QuickBooks is turned on or off | Balances are kept. Credit used before still counts |

## 8. Slices

| # | Slice | Proves |
|---|---|---|
| F1 | **Equal shares, with no books.** The tables, the setting (Off and Equal shares), Fundraising, balances, using credit, the parent's words. After D1 of online dues. | Everyone counts in the split. Two presses give one share. A balance never goes below zero. Family A never sees B's |
| F2 | **By family**, with the warning. | It can't be chosen without the tick. Credits never pass what was raised |
| F3 | **With QuickBooks.** After B2 of billing. | One use makes one memo, tied to the right invoice, after a lost answer too |

**Sandbox first.** Before F3 is built, an Intuit sandbox shows that a credit memo and a $0.00 payment can be made and
tied to one invoice, that the invoice's balance falls, and that the portal can read whether "Automatically apply
credits" is on. If it can't be read, F3 comes back to the owner.

`seedTwoFamilies()` gives both families a balance and a use. Screens go through the design review at 390 and 1440.

**Not in this change:** running the fundraiser, credits from store sales, a file of credits to load, cash, and tax
receipts.

## 9. The owner's answers (2026-12-22)

1. **Who it counts for:** the club chooses either way, equal shares to start with.
2. **Credit a family can't use:** it carries to the next season. The draft advised against this, because a balance looks
   more like the family's own money, so section 1 asks a tax professional about it.
3. **QuickBooks:** a separate credit memo.
4. **Store sales:** no. Staff type the total.
5. **Who may give credits:** Admins, and any role an Admin gives it to. Only an Admin changes the setting.

Sources for section 5, read 2026-12-22 as search summaries, some of them old forum posts, so the sandbox decides:
[Intuit on linked transactions](https://developer.intuit.com/app/developer/qbo/docs/workflows/manage-linked-transactions)
and [Intuit on applying credit
memos](https://quickbooks.intuit.com/learn-support/en-us/help-article/customer-refunds-credits/create-apply-credit-memos-delayed-credits-online/L5kne9EiI_US_en_US).
