# A new family registers itself — design

**Status:** approved by the owner, 2026-12-22. Every slice built (`docs/agents/app-records.md`, "A new family registers itself"). Two details differ: the ways to add hand the new record's id to a `saved` callback inside the save's own transaction, not in their answer (section 4), so a stop between the two can't lose it; and refused presses are audited as `registration.refused` (section 6).
**Issue:** #284. **Research:** #247.
**Mock:** `design/mocks/getting-families-in/index.html`, screens 8 to 13, with the real words.
**Needs first:** the Requests page of `2026-12-21-guardian-requests-design.md`.
**Changes:** section 10 of `2026-11-18-app-owned-families-design.md`, which left parents registering themselves out.

The idea in one line: the club shares a link; a new family confirms an email, enters its guardians and students, and
staff add it or decline.

## 1. The owner's decision (2026-12-21)

Include it now, with staff approving each family, with a spec first.

It is the first page where someone the club doesn't know can write names, children's included, into the portal. Most
of what follows is about that.

## 2. The club's link

A Settings item, **New families**, in People and access (`/staff/settings/new-families`), changed with
`Settings.Parents.ReadWrite`, which is Admin-only.

- **Turn on registration** asks for the last day it works, 30 days ahead unless changed.
- It can't be turned on until parent sign-ins and welcome emails are on and outgoing mail works. The page names what
  is missing. Without those, an approved family couldn't get in.
- While on: **Copy the link**, **Print a QR code** (with `qrcode`, already installed), **Make a new link** and
  **Turn off registration**. The last two confirm first: "The old link and any printed QR codes stop working." and "The
  link stops working. Families who already registered stay in Requests."
- The link holds 32 random bytes. The portal keeps its keyed hash and a sealed copy to show again, as a calendar link
  does (`src/lib/calendar/feed.ts`).
- With QuickBooks on, registration is offered only where the books have families (a layered shape). In flat books a
  member is their own family, and the page says so.

Staff with `Roster.Family.ReadWrite` can copy the link from the Requests page while it is on.

## 3. What the family does

1. **Opens the link** (`/sign-in/register/[token]`): the club's name, "New to Northside Boosters? Start with your
   email. The club checks each family before it's added.", and **Email me a link**.
2. **Reads one answer,** whatever the address: "Check your email. If your address can be used here, a link
   is on its way. It works for 24 hours." **Use a different email** goes back, for a mistyped one.
3. **Opens the emailed link** (`/sign-in/register/continue/[token]`), good for 24 hours and for one registration.
4. **Fills in one page:** their own name, the family's name, up to eight students, and another guardian's name and
   email if they like ("If the club adds your family, they'll get their own sign-in and see everything you see."). The address they confirmed is shown and can't be changed. **Send to the club.**
5. **Reads:** "Sent. The club will look at it and email you."

Someone who already has a sign-in gets a different email, "You already have a sign-in", with the way to sign in. The
screen never says so.

A club link that is off, past its day, replaced or never existed gives one page: "This link isn't working now. Ask the
club for a new one." An emailed link that is used, too old or unknown gives one of its own: "This link can't
be used. It was used already or is too old. Start again with the link the club gave you."

**After the club answers:** an added family gets the welcome every new guardian gets. A guardian who isn't owed one,
since they were welcomed before, gets "Your family was added" instead, with the way to sign in (issue #473). A declined one gets "About your
registration": "The club didn't add your family to the portal. Questions? Write to the club."

## 4. What staff do

Registrations wait on **Requests** with the guardian requests, marked **New family**, and count in the staff home's
line. A registration's page is audited before it is shown. It has:

- what the family sent, marking the address it confirmed and the one it didn't;
- **May already be here:** families with the same name, a guardian who holds either address, or a student of the same
  name, each linked to its page;
- the family's name in a field, so staff can correct it or take a free one ("Rivera Family (2)").

**Add this family** makes the family, then its students, then its guardians, by the ways staff use today
(`families.howToAdd` and `addGuardian()`). An address that belongs to someone is shown with their name and families,
and needs a tick before they are joined. The page says who will be emailed, and what, before the press. **Decline this request** is a `ConfirmDialog` that says who is
emailed, with an optional note only staff see.

**For a family already here,** staff add what is missing on that family's page, then press **Close this request**. It
emails nobody, so the family isn't told it was turned away, and a stranger who guessed a name learns nothing.

**With QuickBooks on** an add can't be one transaction: the family's customer may have to be made first, and that can
wait. So the registration remembers each record it has made, and **Add the students and guardians** makes only what
is missing. Pressed too soon, it says the same as before and makes nothing twice. The page says what is done and what
waits, taking the plugin's `name` and `nouns`, not "QuickBooks". For this, `families.howToAdd`'s answers must give the new record's id, which
they don't today.

## 5. The records

Three core tables, none keyed by a QuickBooks id:

| Table | Holds | Deleted by the clean-up |
|---|---|---|
| `registration_ask` | An address to confirm: its emailed link's keyed hash, when it stops working, when it was used | A day after it stops working |
| `registration` | The confirmed address, the names typed, the state, the family it made, the staff note, who answered | 30 days after it is answered |
| `registration_student` | A student's name, and the student it made | With its registration |

The link itself is one setting, `registration.link`. A waiting registration stays until someone answers it.

## 6. Privacy, limits and what it must never do

- Both pages follow AGENTS.md's rules for a page before sign-in: listed where those rules say, `no-store`,
  `Referrer-Policy: no-referrer` and in `LINK_PAGES`. Opening one changes nothing; only a press does.
- The register pages' code imports nothing staff-only and never reads a family or a student. Only the choice of which
  email to send looks at whether an address has a sign-in.
- Nothing typed becomes a family, a student or a person until staff press Add. A registration never changes a record
  the portal has.
- The second guardian's address isn't confirmed. The staff page says so, and nothing is sent to it before the add.
- **Limits:** three emails per address and 60 per IP address in 15 minutes, as for a sign-in code; 300 emails a day
  for the club's link; and 300 registrations waiting at once. At either of the last two the page says "Registration is
  full for now. The club has to answer the families already waiting. Try again in a few days.", the same for everyone, and the staff home says registration is full.
- Audited: `registration.link.on`, `.replaced`, `.off`; `registration.asked` (with no address), `registration.sent`,
  `registration.read`, `registration.added`, `registration.declined`, `registration.closed`.
- The page says why it asks: "Only the club's staff see this. They use it to set up your family."

## 7. The emails

Five in the catalog's Sign-in group, whose links are always the portal's own: Continue your registration, You already
have a sign-in, About your registration, Your family was added (issue #473), and the welcome that exists. All but the
welcome are new.

## 8. Slices

1. **The link.** The setting, the Settings page and the QR code.
2. **The family's side.** Both pages, the emails and the limits.
3. **The staff side.** Registrations on Requests, their page, Decline, and Add with no books.
4. **Add with QuickBooks on,** with finishing one that stopped part way.

Slices 1 to 3 go in one release. Until slice 4 ships, registration can't be turned on while books are on.

## 9. Tests that hold it

- The same screen and status for an unknown address, a parent's and a blocked person's.
- Opening either page writes nothing. Each refused link gives the same page.
- No page before sign-in shows any of `seedTwoFamilies()`'s markers.
- A registration that names family A's guardian changes nothing until staff tick and press.
- An add stopped at every step carries on without making anyone twice, with books on and off.
- The limits, and a burst sent at once.

## 10. Not in this change

Adding a family without staff; payments, forms or volunteering while registering; registering for a season again;
joining a registration to a family already here; a picture puzzle against robots (the limits, the random link and the
emailed step come first).

## 11. The owner's answers (2026-12-22)

He approved the spec as written, with each of these.

| # | Question | Answer |
|---|---|---|
| 1 | Who may turn registration on? | Admins only. It opens a public page, and it sits with the switches for sign-ins and welcomes. |
| 2 | Should the link turn itself off? | Yes, on a day the Admin picks, 30 days ahead unless changed. |
| 3 | Is a name for each student enough, or should the club ask for more (grade, instrument)? | A name only. The portal keeps nothing else about a student. |
