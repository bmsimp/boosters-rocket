# "Maya can't make it", and who came — design

**Status:** draft for the owner's review (2026-12-22). Nothing is built until he merges it. His answers go in section 11.
**Issue:** #344. **Research:** #318, section 4.
**Mock:** `design/mocks/cant-make-it/index.html` (the parent's event page; the staff event page, the event form's new part
and Mark who came), with the real words.
**Builds on:** `2026-11-29-calendar-design.md`.

The idea in one line: on an event that asks, a parent presses one button to say a student can't make it, and staff see who
is out and then mark who came.

## 1. What it is, and what it isn't

- It asks only for **no**. A student is expected unless a parent says otherwise, so most families do nothing.
- It is **off for every event** until staff turn it on for that event.
- It is the club's own list. The school's attendance is the school's, and the staff page says so.
- It isn't for volunteers, who have sign-ups and check-in, and it isn't an answer to an invitation: no yes, no maybe.

## 2. What parents see

On an event that asks (`/calendar/[id]`), a card, **Who can't make it**, with one row for each of the family's students the
event is for: each active student for an Everyone event, or those in its groups.

- The row's button: **Maya can't make it**. One press, no dialog.
- Then the row reads "The club knows Maya can't make it.", with **Maya can make it after all** under those words, at the
  row's full width.
- The page says who hears of it. When someone is named (section 4), the line under the card's title says "Press a button and
  we'll email Dana Lee.", and after the press the row adds "We're emailing Dana Lee." With no one named, the line says
  "Press a button and staff will see it on the event."

Either guardian can press either button. Both go away when the event starts, or at the end of the first day for an all-day
event. The card then says what was said. A cancelled event has no card.

An event that doesn't ask has no card and no words about it. Families never see who else is out, or how many.

## 3. When the event changes

- **A new day** clears what was said, since it was about the old day, and the guardian who said it is always emailed:
  "Rehearsal moved to Thursday, January 14. You told us Maya can't make the old day. If Maya can't make the new one, please
  tell us again." This is an answer to what they told the club, so it doesn't wait for Email the families to be ticked or for
  the club's message email to be on. The dialog says it first: "Moving the day clears what 2 families told you, and we'll
  email them to ask again." Their page shows Maya as "Expected" again, with one line: "The day changed. If Maya can't make
  the new one, please tell us again." A family whose student can come does nothing.
- **A new time or place** keeps it.
- **Turning the question off** hides the card and keeps the rows. Turning it on again shows them.
- **A new group** on the event: a student no longer in any of its groups isn't listed for staff, and is again if put back.
- **A student who moves family** takes it along: the new family sees it and can undo it.

## 4. What staff see

**The event form** gains one tick box, **Ask families to say if a student can't make it**, and under it, once ticked, **Email
this person each time** (optional): staff who can open the list. For a new weekly event, both apply to every week. Later
changes are made one event at a time, as every change to an event is today.

**The event's page** gains a card, **Can't make it**: the students by name, with their family and when it was said, and
"2 of 38 can't make it." It needs `Calendar.Attendance.Read`. Staff without it see the count alone.

**The staff home** gets a line on the day: "Rehearsal today: 2 can't make it", linking to the event.

**The email** goes to the named person each time a parent says it or takes it back, within a few minutes, from the worker's
queue: "Maya Chen can't make it: Rehearsal, Tuesday, January 12, 6:00 pm." The address is their contact email, or the one
they sign in with. The portal checks before each email that they are still active staff who may open the list. If they
aren't, it isn't sent, and the event's page says "No one is being emailed. Choose someone." A parent's page then stops
naming them.

**Mark who came** (`/staff/calendar/[id]/who-came`, `Calendar.Attendance.ReadWrite`), a button on the event's page from the
moment the event starts, or from its first day when it is all day. Every student the event is for, with a tick box, under
**Tick who is here**.
Everyone starts ticked but those who said they can't make it. Staff untick who is missing and press **Save who came**. Built
for a phone: names large, and the button stays at the foot of the screen. The answer: "Saved. 35 of 38 came."

It can be opened and changed again until 14 days after the event. When two people save, only the rows each one changed are
written. **Download this list** (#341) gives the names with "Came", "Didn't come" or "Said they can't make it".

Under the page's title: "This is the club's own list, not the school's attendance."

## 5. Tables

| Table | Holds |
| --- | --- |
| `club_event` | `asks_absence` (off for every event there is) and `absence_told_to` (a `staff_user`, or null) |
| `event_absence` | An event and a student, unique together; `said_by` (a parent) and `said_at`. Taking it back deletes the row. `day_moved_at`: set when the day moved after it was said, and then it no longer counts as out |
| `event_attendance` | An event and a student, unique together; `came`, `marked_by`, `marked_at` |
| `absence_mail` | The queue: the event, the student, who it goes to, said, taken back or day moved, and how the sending went |

Nothing is keyed by a QuickBooks id. `event_absence` and `event_attendance` are cleaned a year after their event (question 3),
and `absence_mail` after 90 days, as the calendar's other mail is.

## 6. Permissions, privacy and audit

- Two new permissions, both of which a custom role may hold: `Calendar.Attendance.Read` and `Calendar.Attendance.ReadWrite`.
  A band director's role can have them without the rest of the roster.
- The parent's action takes an event's id and a student's id. Both are looked up again in the write: the event through
  `seenBy(ctx.familyId)`, asking and not started, and the student among the family's own whom the event is for. Anything
  else is refused with the usual words.
- `calendar.absence.say` and `calendar.absence.undo` are written with the parent's change; `calendar.attendance.save` with
  staff's, holding how many came and which rows changed.
- The list of who is out covers many families, holds no reason, and isn't audited, like a group's page. A download is.
- It is never in a push, in the family's private calendar link or in an email to families, but for the one
  to the guardian who said it when the day moves (section 3).
- The staff reads join `STAFF_ONLY_IMPORTS`. The parent's read is part of the event's one reader.

**No reason is asked** (question 1). Most reasons are about health, and those details belong in one sealed place
(`2026-12-21-health-details-design.md`). A parent who wants to explain writes to the director as they do today.

## 7. What it must never do

- Let a parent think someone was told when no one was. The words on the page say exactly who hears of it.
- Show a parent who else is out, or that a student was marked as not there.
- Stand in for the school's attendance, or count toward a requirement.
- Ask on an event where staff didn't turn it on.

## 8. Slices

1. **A1, say it.** The tick box, the parent's card, the staff card, the staff home line, and a moved day with its email and
   the queue.
2. **A2, tell someone.** The named person, their email and the words that name them.
3. **A3, who came.** The page, the download and the clean-up.

Each is the owner's to merge: each adds a table or words, and A1 and A2 send mail.

## 9. Tests that hold it

- `seedTwoFamilies()` gives each family an event for a group only its own student is in, that asks, with an absence.
  `parent-isolation.test.ts` fails a page that shows the other family's.
- The action, called as family A with B's event and B's student, together and one at a time, changes nothing.
- Refused: an event that doesn't ask, one that has started by the club's clock, a cancelled one, and a student of the family
  who isn't in the event's groups.
- The named person loses the permission between the queue and the send: no email goes, and the parent's page stops naming
  them.
- Moving the day clears the absences and queues the email to each guardian who said one, in the same transaction, with Email
  the families unticked and the club's message email off. Moving the time does neither.
- Two staff saving who came at once each keep their own changes.

## 10. The risk it answers to

It works only if directors run their events in the portal, and no club has yet. So it is off until staff turn it on, the
first slice stands alone, and slices 2 and 3 can wait if the first one isn't used.

## 11. Questions for the owner

| # | Question | Recommended |
| --- | --- | --- |
| 1 | Should a parent be able to add a reason? | **No.** Most reasons are about health, which is kept in one sealed place |
| 2 | Do parents see whether staff marked their student as there? | **No.** A wrong tick would worry a family, and the list is for staff |
| 3 | How long is who came kept? | **A year after the event**, then it is deleted. A season's records are used by then |
