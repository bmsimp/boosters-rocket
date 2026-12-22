# A waitlist for a full volunteer shift — design

**Status:** approved by the owner on 2026-12-21, with his answers in section 11. Built 2026-12-22 (issue #258), both slices of section 10. The mock is `design/mocks/waitlist/index.html` (open it
from a checkout).
**Asked for by:** the owner, 2026-12-21: include it now, spec first (issue #258; the research is #256).
**Overrides:** the v1 spec, section 11.2, "A full shift is full. There is no waitlist in v1."

Words used here. A **wait** is one person's place in line for one shift: a guardian, or one of their students. The
**asker** is the guardian who put them there. A shift's **turnover** is the moment 24 hours before the club's cancelling
cut-off: by default 72 hours before the shift starts.

## 1. The idea

A full shift offers **Join the waitlist**. Until the turnover, a place that opens goes to the next person in line, who
is told by email and push. After the turnover nobody is signed up without pressing a button: everyone waiting is told
a place is open, and the first to sign up gets it.

The turnover is there so that anyone given a place has at least a day to cancel it themselves. It follows the club's
cut-off (`volunteer.settings`), so there is no new setting.

## 2. Joining and leaving

- Any shift that is full and hasn't started can be joined, for the guardian or an active student of theirs. The checks
  are sign-up's own (`signUpForShift()`): the session's family, the student still in it, the rate limit, not on the
  shift already, no place on another shift at the same time.
- Someone may wait for several shifts, even at the same time. Once they hold a place, by the waitlist or by signing
  up, their waits for shifts at that time end.
- If a place opened just before the press, the shift isn't full any more: the page says so and offers Sign up.
- **Leave the waitlist** works until the shift starts. It is one press, with no question: joining again is easy, though
  at the back of the line.
- Waiting counts for nothing: not "signed up for", no credit, not in the family's calendar, and reminders about
  volunteering that is due keep coming. The page says so.

## 3. Giving a place, before the turnover

- **The worker does it**, at each wake (every minute), for every shift that has a free place, someone waiting and its
  turnover still to come. The four ways a place opens (a parent cancels, staff take someone off, staff add places, a
  student moves) need no change, and a fifth can't be forgotten.
- One shift at a time, in one transaction: the records lock shared, then the shift's row, as sign-up takes them. It
  counts the places again, then takes waits in the order they joined.
- **Who is passed over.** The wait ends if the student has moved or is inactive, or the family is. It stays in line,
  and the next person is tried, if the asker can't be reached now (blocked, or their guardian row doesn't count at the
  gate, `guardianRowCounts()`) or the person holds another shift at that time.
- The place is an ordinary `volunteer_signup` from then on: the same reminder, check-in, credit and cancelling.
- **Nobody jumps the line.** Until the worker has run, sign-up holds back as many free places as there are people who
  could be given one, and the shift still reads "Full". One place and one person waiting: a newcomer is offered the
  waitlist. Three places and one waiting: a newcomer can take one of the other two.
- **Paused.** While volunteering is "coming soon", parent sign-ins are off, or outgoing mail isn't working, no place
  is given and none is held back: nobody is signed up without being told.

## 4. After the turnover

- When a place is free, everyone waiting who could take it is emailed once. If the shift fills and a place opens again,
  they are emailed again.
- Anyone can sign up, waiting or not. The first press gets it, under the lock sign-up already takes.
- A full shift can still be joined, up to its start, to be told.
- When the shift starts, its waits end. No email: the page said they had no place unless told.

## 5. When staff change a shift

| Staff | What happens to those waiting |
| --- | --- |
| Change the date or the times | Their waits end and they are emailed the new time, with a link to join again. Nobody is signed up for a time they didn't ask for |
| Change the place, role or requirements | They keep their place in line. The email that gives a place says where it is |
| Add places | The next in line get them (before the turnover), or are told (after it) |
| Cancel the shift or the event | Their waits end and they are emailed |
| Copy the event | Nobody waits on the copy |
| Lengthen the cut-off | The turnover moves with it. Someone given a place just before may find cancelling already closed, and contacts the club, as today |

## 6. The words

**Volunteer page.** A full shift keeps "Full" and gains, under the row, **Join the waitlist**. Your sign-ups gains a
row for each wait:

> Fall Festival, Concessions
> On the waitlist · Saturday, October 9, 2027, 5:00 pm to 8:00 pm · Main gym
> You're 3rd in line. You don't have a place yet. We'll email you if you get one.
> **Leave the waitlist** (for a student: **Take Maya off the waitlist**)

For a student: "Maya is 3rd in line." After the turnover the line no longer decides, so the place in it isn't shown,
and the sentence is: "You don't have a place yet. If one opens, we'll email you, and the first to sign
up gets it."

**A full shift's page.** "This shift is full." becomes a card, **Join the waitlist**:

- Before the turnover: "This shift is full. If a place opens by Wednesday, October 6, 5:00 pm, the next person in line
  gets it, and we'll email you if that's you."
- After it: "This shift is full. If a place opens, we'll email everyone waiting, and the first to sign up gets it."
- "Who is it for?", with sign-up's own choices and what each would count toward.
- "Waiting doesn't count toward what the club asks until you get a place."
- The button: **Put me on the waitlist**, or **Put Maya on the waitlist**.
- Then: "You're on the waitlist, 3rd in line. You don't have a place yet: we'll email you if you get one." After the
  turnover it leaves out "3rd in line". Leaving: "You're off the waitlist."

**Staff, an event's page.** "5 of 5 places filled · 2 waiting · 3 hours", and under the sign-ups a table, "Waiting for
a place, first in line first": Who, Family, Joined. Nothing to press. Two sentences change:

| Where | Old | New, only while someone is waiting before the turnover |
| --- | --- | --- |
| Taking someone off, the confirm | The place is freed, and the guardian who signed up is emailed. | The place goes to the next person waiting, and the guardian who signed up is emailed. |
| Taking someone off, the answer | Removed. The place is free again. | Removed. The next person waiting gets the place in a minute or two. |

**Emails**, three new ones in the catalog's Volunteering group, whose words staff can change around the fixed parts:

| Email | Subject | Default words |
| --- | --- | --- |
| Place from the waitlist | You have a place: {Event} | "Good news! A place opened up, and it's yours." Then Signed up's own parts: who is helping, when and where, how to cancel and until when, the contact, the calendar file |
| A place has opened | A place has opened: {Event} | "A place has opened on a shift you're on the waitlist for. The first to sign up gets it." When and where, and the link to the shift |
| Off the waitlist | You're off the waitlist: {Event} | "The club changed when this shift is, so you're no longer on its waitlist.", the new time and the link; or "The club cancelled this shift, so its waitlist is closed. There's nothing you need to do." |

For a student, the fixed sentences name them ("Maya has the place", "a shift Maya is on the waitlist for").

**Push**, for the first two emails, under the "Volunteer shifts" choice already there, whose hint becomes "The day
before a shift you signed up for, and when a waitlist place opens":

- "You have a volunteer place. Open the portal for the details."
- "A volunteer place has opened. Open the portal to see it."

## 7. Data

One table, `volunteer_waitlist`, core, kept like sign-ups (`KEPT_TABLES`, a change of company included):

- the shift, the app's family and, for a student, the app's student, each a `restrict` foreign key; the asker; who it is
  for, with sign-up's columns and check;
- `created_at`, which is the order of the line (then the id);
- `ended_at` and `ended_why`: left, given, signed up, shift changed, cancelled, moved, started; and the sign-up it
  became;
- what is still to be told, when it was last tried and how that went.

A live wait is unique per shift and person, by two partial indexes as `volunteer_signup` has. `push_send.kind` takes two
more values. The migration only adds.

**Telling.** An email is owed in the same transaction as the change that calls for it, and sent after it, a few at each
wake. Each is claimed before it is sent, so two wakes never send one twice, and a failed one is tried again after 15
minutes, as the reminders do. An email that is no longer true when its turn comes (the place given up again, the shift
filled) is dropped. The push is queued once the email has gone.

**Audit**, each in the write's own transaction, with words in `ACTION_NAMES`: `volunteer.waitlist.join`, `.leave`,
`.given` (by the system, naming the wait and the sign-up), `.ended` (with why); and `.told`, with counts.

**Health:** the worker's step gets its own line, like the reminders'.

## 8. Privacy

- The family is the session's (`ctx.familyId`). A shift, a student or a wait from the page is looked up within it, or
  refused in the words used for one that isn't there. Joining and leaving go through a parent module beside
  `my-volunteer.ts`, listed in `PARENT_CODE_ELSEWHERE`.
- A parent sees their own place in line (the owner's answer 1): one number, how many waits joined before theirs and
  still stand, plus one. Never who they are, nor how many wait behind. Like the count of places filled, it is worked
  out on the server, and only the number reaches the page. Someone not on the waitlist is given no count.
- While a place is held back, the shift reads "Full" a minute longer, which says that someone is waiting and no more.
- The staff list and the worker's step are in modules named in `STAFF_ONLY_IMPORTS` and in `AGENTS.md`'s list.
- An email or push goes to the asker alone, about their own wait, while they aren't blocked and their guardian row
  counts. A push names no person and no event.
- `seedTwoFamilies()` gives each family a wait, and the isolation test fails a parent page that shows the other's.

It must never sign anyone up after the turnover without a press, sign anyone up without telling them, or put one
person on two shifts at once.

## 9. Left out

- Staff reordering the line, adding someone to it or taking them off it. A parent leaves by themselves.
- A switch to turn waitlists off, or a limit on their length.
- An offer with time to answer ("you have 12 hours to say yes"). It needs a timer and a second round of emails for each
  place, and the day to cancel does the same job.
- Text messages, and a waitlist for anything but volunteer shifts.

## 10. Slices

1. **Join, leave, and be given a place:** the table, the parent's button and row, the staff count and list, the
   worker's step, the emails for a place and for a shift that changed or was cancelled, and the push. Until slice 2,
   the button is offered only before the turnover.
2. **After the turnover:** the "place has opened" email and push, and joining up to the start.

They can go as one pull request. It is the owner's to merge: it adds a migration, and mail that reaches families.

Tests written with it: two people and one place at the same moment; a newcomer against the line; each way a place
opens; the turnover to the second, across a change of the clocks; someone passed over for each reason; the place in line as others leave; a wake cut off
between the place and its email; paused; family A leaving family B's wait; and the journey at 390 and 1440 wide.

The slice that ships it changes `docs/agents/volunteering.md`, `docs/agents/push.md`, `docs/agents/email-templates.md`,
`docs/conformance.md` (row 11.2.5) and `PRODUCT.md`'s "Not v1" line.

## 11. The owner's answers (2026-12-21)

1. **A parent sees their place in line** ("You're 3rd in line").
2. **A family that pays instead of volunteering stays in line.** A shift may count toward something else, and they can
   leave with one press. The pay-instead page, the accounting plugin's, says "You're still on the waitlist for Fall
   Festival." with **Leave the waitlist**.
3. **The words in section 6 are approved.**
4. **Staff are told that people waiting are emailed too** (2026-12-22). Where staff cancel a shift or an event, or change
   a shift's times: "Anyone waiting is emailed too, and loses their place in line." On the event's form, where a new place alone keeps
   the line, it starts "With a new date,".

Open elsewhere: the starting cut-off of 48 hours (#184),
which the turnover follows whatever it is.
