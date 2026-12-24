# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

Responsive web app. Parents mostly use phones; staff mostly use laptops. A parent can also install the
portal as an app on an iPhone or Android phone, from the browser; it is the same web app.

## Stack

Next.js (TypeScript), Postgres, Docker image per release. Self-hosted Documenso for
e-signatures. Chosen by the project owner. Full architecture in
`docs/superpowers/specs/2026-11-06-booster-rocket-v1-design.md`.

## Users

- **Parents and guardians** (primary). Non-technical, every age, often on an older phone, often
  in a hurry: in a car-pickup line, at a game, after a reminder email. They come to check what
  they owe, pay an invoice, sign this season's commitment forms for each of their students, sign
  up for a volunteer shift and check in at it, or update a phone number, address or sign-in email.
  They visit a handful of times a season.
- **Staff**: board members, roster volunteers, band directors. Usually on a laptop, sometimes for
  an hour at a time at the start of a season. They manage families and students, set up seasonal
  forms and chase unsigned ones, check balances and the reconciliation report (or mark payments
  paid by hand, with no accounting system), and manage who can do what.
- **Students** never sign in. They appear only as records on their family.

## Product Purpose

An open-source parent portal for booster clubs and other parent groups that support youth
programs. It gives each family one private place to see their students, what they owe, and what
they still need to sign, and gives volunteers one place to manage the roster and forms. The club's
books stay where they are: in QuickBooks Online, or in no accounting system at all, with payments
tracked by hand.

Success: a parent signs in, sees only their own family, pays an open invoice and signs their
forms without needing help; a volunteer can tell at a glance who still owes forms or money.

## Positioning

Free, open-source and self-hosted by each club. The portal keeps its own families and sign-ins
and stands on its own. A club that keeps its books in QuickBooks Online turns it on as a plugin:
the portal links each family to its customer there and never replaces the club's accounting. Commercial booster platforms (for example
BoosterHub, and Charms, which is being retired) are paid services that hold the club's data
themselves.

## Operating Context

- Every club runs its own copy and rebrands it with its own name, short name and color (a logo
  can't be supplied yet). The first club to use it is meant to be FZN Band Boosters, at
  `portal.fznband.org`; it isn't installed there yet.
- Money, with QuickBooks on: invoices are raised in QuickBooks. Parents pay on QuickBooks' own
  hosted payment page, reached from a "Pay" button on each invoice. With no accounting system,
  staff mark payments paid by hand, or the club doesn't track them in the portal; parents see no
  invoices and no Pay button.
- Signatures: forms are signed inside the portal through embedded Documenso signing.
- Parents sign in with their email and a password, and on a device the portal doesn't know yet it
  also emails them a one-time code. Where the club turns it on, a Google or Microsoft account takes
  the password's place, with no code, and a new parent can set up with one and never choose a password. Staff sign in with Microsoft
  or Google, or with a passkey or a password and an authenticator app the portal keeps, as the club chooses.
- The work is seasonal: a heavy burst at the start of each season (forms, new families), then
  occasional balance checks and payments.
- One volunteer maintains each club's copy, and a successor may not code.

## Capabilities and Constraints

- v1: sign-in, a family roster the portal keeps, linked to the club's customers in QuickBooks
  when the club uses it, balances and open invoices with pay links (or payments marked by hand), parent contact edits, seasonal commitment forms with
  signature tracking, admin-configured season steps holding requirements (forms, payments,
  volunteering, checklist items, questions with set choices, lent items to bring back), volunteer sign-up with shifts, self check-in and paid buy-outs,
  staff permissions, and an audit log. A full volunteer shift has a waitlist (since 2026-12-22). A
  club that turns lending on keeps a list of the uniforms and instruments it lends (since 2026-12-22).
- Not v1: medical forms, student logins.
- Since v1: **messages**. Staff post news to every family, to chosen groups of students or to one family,
  at once or at a day and time they choose, and parents read it in the portal, with an email and a notification for those who get them. Staff post,
  parents read: there are no replies in the portal, and an answer to the email goes to whoever posted. A message to
  one family is for its guardians and for the staff who may message one family. Staff can **pin** one message to the
  top and see who has **opened** each; a parent can find one by its words, and stop the emails.
- Since v1: a few **health details** a guardian writes for trips, off until a lawyer has answered the
  club's questions. A **reader** is someone an Admin named to see them; a **trip sheet** is the page a
  chaperone carries. They are not a medical record, and nothing says "HIPAA".
- Many clubs require volunteering per family or per student; requirements must be configurable,
  never hard-coded.
- One family must never see another family's data; public pages show no family data at all.
- Terminology: **family** (a household the portal keeps, linked to its customer in your books
  when the club uses one), **student** (a child the portal keeps in a family, linked to their own
  sub-customer when the books keep one), **your books** (the club's accounting system, in general;
  a screen names the one that is on, such as "QuickBooks"),
  **guardian** (a person who signs in for a family), **staff**, **season**, **form**,
  **item** (a sort of thing the club lends, "Marching jacket"), **piece** (one of them, with its
  number).
- Theming: each club supplies its name, short name and color at runtime, without a code change or
  rebuild. A logo is to follow the same way; it isn't built yet.

## Brand Commitments

- Product name: **Boosters Rocket** (two words in prose; the brand kit is `brand/BRAND.md`). Each
  club's own name, logo and color lead in the app; Boosters Rocket is credited, not featured: a
  "Powered by Boosters Rocket" badge in every page's footer and every mail, its logo on setup's
  pages and the Boosters Rocket Connect settings item, and its Launch Indigo as the color of a
  club that hasn't chosen one. The name and logos are reserved (`TRADEMARKS.md`).
- FZN has no fixed brand assets. The default theme must work for any club and must stay legible
  and accessible whatever logo and colors a club supplies.
- Voice: a warm, plain-spoken neighbor. Short sentences and everyday words. Never scolding or
  alarming about money ("You have 2 forms left for Maya", not "Action required: overdue").
- Look: on 2026-11-26 the owner chose Material Design 3 in its Expressive style (bolder type, more
  color from the club's own, rounder shapes, spring motion), replacing the calm, Linear-like look
  of 2026-11-21. Expressive never at the cost of readability (`docs/agents/owner-taste.md`).

## Evidence on Hand

No screenshots, testimonials, customer quotes or usage numbers exist yet. Do not invent any.

## Product Principles

1. **A parent never needs help.** Every parent task can be finished on a phone, alone, the first
   time.
2. **Their family, only.** The interface never hints at other families' existence to a parent.
3. **The books are the truth.** While an accounting system is on, the portal shows when figures
   were last read and never pretends to hold its own version of the books.
4. **The club, not the software.** Each club's identity leads; the product stays out of the way.
5. **Kind about money.** Balances are stated plainly and calmly, with the next step one tap away.

## Accessibility & Inclusion

WCAG 2.2 AA. A wide age range of users on older phones means tap targets, contrast and readable
text sizes matter in practice, and a club's chosen colors must never break contrast.
