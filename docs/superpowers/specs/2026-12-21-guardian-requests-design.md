# A parent asks for another guardian — design

**Status:** approved by the owner, 2026-12-22. Built 2026-12-22, both slices (issue #275).
**Issue:** #275. **Research:** #247.
**Mock:** `design/mocks/getting-families-in/index.html`, screens 4 to 7, with the real words.
**Changes, once built:** section 6 of `2026-11-18-app-owned-families-design.md`, "Only staff add guardians. A parent
cannot invite a second guardian." Only staff still give access; a parent may now ask.

The idea in one line: a parent gives a name and an email on their Family page, and staff add that person or decline.

## 1. The owner's decision (2026-12-21)

Include it now, with staff approving each request, with a spec first.

Approval is what makes it safe. A guardian sees everything the family sees, and separated parents don't always agree
about who should.

## 2. What the parent sees

On Family, a card **Add another guardian**: "Another parent or guardian can have their own sign-in. The club checks
each request first." Its button, **Ask the club to add someone**, opens a Drawer (`?ask=guardian`) with their name and
their email, and **Send to the club**.

Their own requests are listed on the card:

| Standing | Words |
|---|---|
| Waiting | "You asked on December 21. The club hasn't answered yet." with **Take back my request** |
| Added | "The club added Sam Rivera." |
| Declined | "The club didn't add Sam Rivera. Questions? Write to the club." |

- A parent sees only the requests they made. The card never names the family's other guardians, which the portal
  doesn't show today.
- An answered request stays on the card for 30 days.
- The answer to a send is the same whoever the address belongs to: "Sent. The club will look at it."
- Four refusals, and none tells them anything they didn't know, since each counts only what this parent did:
  "That's your own email. Use theirs."; "You've already asked for this person."; "You have two requests waiting. Take one
  back, or wait for the club to answer."; and "You've asked five times today. Try again tomorrow."

**The email back.** One new email, "Your request was answered", with the same words as the card and a link to Family.
The person added gets the welcome every new guardian gets, while welcome emails are on.

## 3. What staff see

**Requests**, a new page under Families (`/staff/roster/requests`, `Roster.Family.ReadWrite`), lists what waits,
oldest first: who asked, for which family, for whom and when. The staff home says "2 requests from families are
waiting" with **Open Requests**. Staff get no email.

**Look at this request** opens the request's page (`/staff/roster/requests/[id]`), audited before it is shown:

- the family, linked to its page, with its guardians now;
- who asked and when;
- the name and email asked for, and what the portal knows of that address: nobody has it; it belongs to someone, with
  their name and families; they are already a guardian of this family; or they are blocked.

Two presses:
- **Add Sam Rivera** goes through `addGuardian()` unchanged: its checks, its audit rows, and what it sends to
  QuickBooks today. When the address belongs to someone, the button names that person and says they get this family
  too ("Add Samuel Rivera to this family too"), so nobody is joined unseen. The page says the person will be emailed. A refusal is shown in that function's own words, and the request stays waiting.
- **Decline this request**, a `ConfirmDialog` that says who is emailed, with an optional note: "Only staff see this note."

The registrations of new families use this same page (`2026-12-21-family-registration-design.md`).

## 4. The record

A core table, `guardian_request`: the family and the person who asked (each `restrict`), the name and email typed, the
state (`waiting`, `added`, `declined`, `taken_back`), the staff note, who answered and when.

- At most two waiting per person in a family, and five requests a day per person (a new rate limit). Never counted for
  the family as a whole: that would tell one guardian that another had asked.
- The clean-up deletes an answered request after 90 days; the audit log keeps what happened. A waiting one stays until
  someone answers.
- `addGuardian()` commits on its own, before the request is marked added. If the portal stops in between, the next
  press finds the person already a guardian of the family and marks the request added.
- Nothing is keyed by a QuickBooks id, so a change of company clears nothing here.

## 5. Privacy and audit

- The parent's side is parent code. The family is `ctx.familyId` and the person `ctx.parentId`. Taking a request back
  finds its id among that person's own requests in that family, or answers as if it weren't there.
- The staff side reads every family, so it joins `STAFF_ONLY_IMPORTS` and AGENTS.md's list.
- The staff note is never sent to a parent. `seedTwoFamilies()` gives each family a request with a note, and
  `parent-isolation.test.ts` fails a parent page that shows one.
- A parent is never told that an address was known, whose it is, or why a request was declined.
- Audited in the same transaction: `parent.guardian.asked`, `parent.guardian.taken_back`,
  `roster.guardian_request.read`, `roster.guardian_request.added`, `roster.guardian_request.declined`.
- A request from someone no longer a guardian of the family can't be added, only declined; the page says so.

## 6. Slices

1. **Asking.** The table, the Family card, the Drawer, taking one back.
2. **Answering.** The Requests page, the request's page, the staff home's line, the email.

Both go in one release, so no parent asks where nobody can answer.

## 7. Tests that hold it

- As family A, with family B's request id in every field: nothing of B comes back or changes.
- The same answer, word for word, for an unknown address, a known one, a blocked one and this family's own guardian.
- Each refusal of `addGuardian()` leaves the request waiting. Two staff pressing at once add one guardian.
- A portal stopped between the add and the mark settles at the next press.

## 8. Not in this change

A guardian added without staff; a parent removing a guardian; showing guardians to each other; telling the family's
other guardians about a request; more than a name and an email.

## 9. The owner's answers (2026-12-22)

He approved the spec as written, with each of these.

| # | Question | Answer |
|---|---|---|
| 1 | When someone asks, should staff see which guardians the family has now, on the request? | Yes. It is what tells them whether to call the family first. |
| 2 | Should the family's other guardians be told that someone was asked for? | Not by the portal. Staff decide whom to call; an automatic note could start a dispute. |
