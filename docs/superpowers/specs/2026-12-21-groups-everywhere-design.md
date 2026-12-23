# Groups for requirements and messages — design

**Status:** approved by the owner on 2026-12-21. Every slice is built: G1 (requirements, issue #309), G2 (messages,
issue #400) and G3 (a student's groups on the family's page, issue #409). His answers are in section 11.
**Mock:** `design/mocks/groups/index.html` (who a requirement is asked of, the groups list, a group's page, New
message, a parent's message, a family's page), with the real words.
**Issue:** #255. **Research:** #250.
**Changes when built:** decision 1 of `2026-11-23-club-messages-design.md` ("every family in the club"); the v1 spec's
"Who it covers" (section 10.1: a filter by grade or section becomes groups); sections 3 and 6 of
`2026-11-29-calendar-design.md`, where groups are the calendar's.

The idea in one line: the groups of students staff already keep for the calendar ("Drumline", "Class of 2030") can also
say who a requirement is asked of and who a message is for.

## 1. What the owner decided

- **Include it now** (2026-12-21), reusing the groups we have. This goes further than his answers of 2026-11-23
  ("Granularity maybe later") and 2026-12-08 (#208: no coverage by grade for the launch).
- **No grade or section field on a student.** A grade is a group. "Class of 2030" stays right every year; "Grade 9"
  has to be changed each fall.
- **Staff limited to some families is left out** (#250).

## 2. What exists

- `club_group` and `club_group_member`, kept at `/staff/calendar/groups` by `src/lib/calendar/groups.ts`. A student can be
  in many groups, and a student who moves family takes them along. A group is never deleted, only made inactive.
- An event is for everyone or for chosen groups; `src/lib/calendar/audience.ts` decides which.
- A requirement covers `everyone` or `chosen`, a list ticked by hand (`requirement_cover`).
- A message goes to every family, and has no audience.

## 3. One rule for who a group reaches

- **A per-student requirement** asks each active student in one of its groups.
- **A per-family requirement** asks each active family with an active student in one of its groups, once.
- **A message** reaches each person who is a guardian, by a row that counts at the gate (`guardianRowCounts()`), in a
  family with an active student in one of its groups.
- **It follows the group as it is now.** Add a student and they are asked; take them out and they are not. It is the
  calendar's rule, and "everyone" already works this way as students join and leave the club.

The rule moves to `src/lib/groups/`, with the groups' own module. The calendar keeps its extra rule about an event's date.

## 4. Requirements

**The screen.** On a requirement's page, **Change who it is asked of** offers three choices: **Everyone**, **Chosen
groups**, **Only the students I choose**. Chosen groups shows a tick box for each active group with its count, and under
them the number it asks: "Asks 46 students." The page then names the groups: "Brass and Woodwinds: 46 students." The
hand-picked list stays for the odd case.

**Leaving a group.** Nothing already recorded or started is undone:

- A tick, a waiver, a payment's mark and a signed form are kept. They count again if the student comes back.
- A form out for signing isn't withdrawn. The family no longer sees it, and finds it as it was if the student returns.
  A hand-picked list behaves this way today.
- **A buy-out that is under way stays on the Volunteer page** until it is paid or switched back. Today `subjectsOf()`
  (`src/plugins/quickbooks/buyouts/my-buyouts.ts`) drops it once the requirement stops asking, though its invoice is
  still open. Groups would make that common, so slice 1 fixes it for hand-picked lists too.
- **Remove from the group** says it first, when it applies: "Maya stops being asked for 2 requirements."

**Joining a group.** The student is asked at once. No email goes at that moment: the usual reminders before
the due date do that. None goes once the date has passed, so adding a student says: "2 requirements are now asked of
Maya."

**An inactive group** keeps asking for the requirements it is already on, and can't be chosen for another. Its students
can't change while it is inactive, so what was asked stays as it was. An event is different: there an inactive group
stops reaching families. The dialog says both: "Its 3 upcoming events stop going to its families. The 2 requirements it
is on still ask its students."

**Copying a season** copies a requirement's active groups. A requirement whose groups are all inactive is copied with
none. It then asks nobody, and says so in a warning on the season's page: "Asked of no one yet. Choose who it is asked
of."

**Past seasons** follow the groups as they are now, as "everyone" does. A season's progress is a working view, not a
record; the signed forms and the audit log are the record.

**The code.** Twelve files outside the two loaders call `loadCovers()` or `everyCover()`, and most pick out
`covers === "chosen"` first. One that misses the new kind would silently ask nobody. So the two loaders take the
requirements' rows, not their ids, and answer for all three kinds, and `toRequirement()` takes only what a loader gave.
`loadCovers()` stays parent code: it reads only the membership of the family's own students.

## 5. Messages

**The screen.** New message gets **Who it's for**, above Post: **Everyone** or **Chosen groups**, with the same tick
boxes as an event. The last line counts: "This goes to 41 families.", and the email box counts its addresses the same
way. The staff list gets a **For** column.

**For parents.** A message for groups says so under its title: "For Drumline". One for everyone says nothing.

**Who may read it is decided by the person, not the family on screen.** Messages are already a person's: read and new
are kept for each guardian, and email and push go to a person. A guardian of two families who is emailed for one must be
able to open the link while the other is showing. So the rule asks whether **any** family this person is a guardian of,
by a row that counts, has a student in the group. The person comes from the session (`ctx.parentId`), never from the
address. This corrects #250, which said the session's family.

**Every way to a message goes through one condition**, `seenByParent(parentId)`:

| Where | What changes |
|---|---|
| `/messages` and Home's card | Only messages this person may see are listed and counted |
| `/messages/[id]` | Anything else is Not found, and is not marked read |
| `/messages/from/[staffId]` | Only the poster's messages this person may see; with none, Not found |
| `/messages/files/[id]` | A file of a message they may not see gets the same 404 as any other |
| The email queue | Only addresses it reaches; checked again just before each email goes |
| The push queue | The same rule; checked again just before each push goes |

**Fixed once posted.** An edit changes a message's words and files, not who it is for: the email has gone. The edit page
says who it is for. If staff chose wrong, they post it again, and an Admin can delete the first.

**An inactive group** keeps the messages already posted to it, and can't be chosen for a new one.

**Push and email words don't change.** A push still says only that there is a message. An email doesn't name the group.

## 6. Groups get their own place

- Groups moves to `/staff/groups`, an entry under **Families** in the staff menu, after Parents, since three areas use
  it. The old addresses lead to the new ones, and Calendar keeps its **Keep the groups** button.
- The list gains **Used by**: "3 events, 2 requirements". A group's page lists the requirements it is on.
- **On a family's page** (slice 3) each active student's groups are shown by name, with **Choose groups**: a Drawer of
  tick boxes, for a new student who joins three groups at once. The page is drawn with QuickBooks and without, and both
  use one core component.

## 7. Tables

| Table | Holds |
|---|---|
| `requirement_cover_group` | A requirement (`cascade`) and a group (`restrict`), unique together |
| `message_group` | A message and a group, both `restrict`, unique together |
| `requirement.covers` | A third value, `groups` |
| `message.audience` | `everyone` or `groups`, `everyone` for every message there is |

Both migrations only add. Neither table is keyed by a QuickBooks id, so a change of company clears nothing here. Both join
`KEPT_TABLES`.

## 8. Permissions and audit

- `Calendar.Groups.ReadWrite` keeps its name, so saved roles keep working. Its words lose "an event can be for", and it
  moves to the Families area of the checklist.
- Choosing groups for a requirement takes `Season.Steps.ReadWrite`; for a message, `Messages.Post.ReadWrite`. Both see
  groups' names and counts only, as the event form does. Who is in a group still takes `Roster.Read`.
- `season.requirement.cover` keeps the group ids before and after. `message.post` keeps the audience and the group ids.
  The `calendar.group.*` actions keep their names, and their words lose "calendar".

## 9. What it must never do

- Tell a parent who else is in a group, or that a group exists that isn't theirs.
- Make a group, or put a student in one, from QuickBooks text.
- Take a group, a student or a person from the browser without looking it up again in the write.
- Send an email or a push to someone who could not open what it is about.

## 10. Slices

1. **G1, requirements.** The shared rule, the loaders, the three choices, leaving and joining, the buy-out fix, copying a
   season, and Groups' own place.
2. **G2, messages.** The audience, the one condition on every way in, email and push.
3. **G3, a student's groups** on the family's page.

Each is its own pull request and the owner's to merge: G1 and G2 change the database and who is asked or told, and G3
changes a screen.

**Tests that hold it**

- `seedTwoFamilies()` gets, for each family, a requirement and a message for a group only its own student is in. Their
  words are that family's markers, so `parent-isolation.test.ts` fails a page that shows the other's.
- Family A with B's message id, B's file id and B's poster gets Not found each time, and no read row is made.
- A guardian of both families can open B's message while A is showing.
- For each of the twelve callers: a requirement for a group asks its students, and nobody else.
- A student taken out between the queue and the send gets no email and no push.
- Leaving with a form out, a tick, and a buy-out open, then coming back.

## 11. The owner's answers (2026-12-21)

1. **An inactive group's requirements** keep asking the same students (section 4). The group can't be chosen for
   anything new.
2. **Who a posted message is for** can't be changed (section 5). Staff post again for the right groups, and an Admin can
   delete the first.
3. **When it goes in:** each slice as soon as it is ready, even while pilot families use the portal. The recommendation
   was to have G1 in before his review of every screen, or to wait for the pilot's end. So G1's pull request must show
   that no requirement already saved, for everyone or for a hand-picked list, asks anyone different after it.
