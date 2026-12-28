# Large volunteer events: many positions, shifts through the day — design

**Status:** draft for the owner. Nothing here is built.
**Building waits** until the launch map ([#204](https://github.com/bmsimp/boosters-rocket/issues/204)) is finished: every
family has been welcomed. No slice starts before then.
**Issue:** [#518](https://github.com/bmsimp/boosters-rocket/issues/518), which stays open for the build.
**Mock:** `design/mocks/large-volunteer-event/index.html`, with the real words.
**Changes when built:** the v1 spec's section 11 (volunteering), for large events only.
**Builds on:** `2026-12-21-volunteer-waitlist-design.md` (the waitlist and its turnover), `2026-11-29-calendar-design.md`
(the family's calendar) and `2026-11-28-email-templates-design.md` (the words of the emails).

Words used here, each with one meaning:

| Word | Meaning | Who reads it |
| --- | --- | --- |
| **Area** | A part of a large event with one lead and one check-in code: Food, Parking and gates. | Staff and parents |
| **Position** | A job in an area: Grill, Lot A. | Staff and parents |
| **Time block** | A named stretch of one day: Midday, 11:30 am to 2:00 pm. Parents read only "time". | Staff |
| **Shift** | One position in one time block. It is what a person signs up for, as today. | Staff and parents |
| **Places** | How many people a shift needs. Filled places are people. | Staff and parents |
| **Lead** | The person an area's volunteers report to. A name on the page, with no access to the portal. | Staff and parents |
| **Helper** | A person staff add who has no family in the portal. | Staff only |
| **Role** | A small event's word for what a shift does. A large event says position. | Staff and parents, small events only |

## 1. The owner's decisions

All nine were made on 2026-12-28.

1. The spec and mock now; the building after every family has been welcomed.
2. One event can run over several days: setup the evening before, cleanup the morning after. Each time block says its
   day.
3. Helpers with no family in the portal can fill places. Staff add them. They never sign in, and there is no public
   sign-up page.
4. For a helper the portal keeps a name, and a phone and email if staff enter them. Only staff see these. The phone
   and email are deleted some time after the event. The portal emails the helper nothing.
5. An event has areas, such as food and parking. Each names its lead as the person to report to. A lead gets no
   access; staff print or send them their list.
6. Staff can put a guardian or a student on a shift. The place is theirs at once; the guardian gets the usual
   confirmation and can cancel as usual.
7. A large event is hidden from parents while staff build it. Staff open sign-ups with a press, or set a day and time.
8. Each area has one check-in code. It checks a person in for their own shift in that area that is open for check-in
   then.
9. A parent who takes several shifts at once gets every one still free, and is told which they missed.

## 2. What changes, in short

Today an event is a date with up to 30 shifts, each added by its own form and listed one under another. That is right
for a car wash. A festival with 30 positions through the day is over a hundred shifts.

**A large event** puts three things above the shift: areas, positions and time blocks. Staff fill in a grid of
numbers, positions down and time blocks across, and each number makes a shift. The shift stays what a person signs up
for, so everything that hangs on a shift works as it does now.

**What stays as it is**, for both kinds:

- One person can't hold two shifts whose times overlap.
- The waitlist, its turnover, and a place that opens going to the next in line.
- Credit for hours or shifts, how it is spent, and buy-outs.
- The cancelling cut-off (48 hours unless the club changed it), and who a parent asks after it.
- The reminders 14 and 3 days before a requirement is due.
- What happens to places when a student moves, or a family is made inactive.
- **Small events.** Their form, their list, their 30 shifts, being visible as soon as they are added, and a check-in
  code for each shift. Existing events are all small, and nobody has to do anything to them.

**Two kinds.** Add an event asks "How big is it?": **A few shifts**, or **Many positions through the day**. The kind
is fixed once the event has a shift, and the form says so beside the choice. There is no switch between them: a small
event's shifts have no position to belong to, and guessing one would be wrong. Someone who picked the wrong kind adds
the event again.

## 3. What staff see

### 3.1 Setting it up

**Add an event** asks for a large event's name, first day, last day, place, description, who to contact, and what its
shifts count toward. It is made hidden.

**The event's page** (`/staff/volunteer/[id]`) says at the top whether it is hidden, open or closed. While it is
hidden its cards are in the order staff set it up: **Time blocks**, **Areas**, **Positions**, **Helpers**, **Copy**
and **Cancel the event**. Once sign-ups open, the grid comes first, **See the day's list** is the page's main button,
and the other cards follow: Areas with their check-in codes, Helpers, Time blocks, Copy and Cancel. Nothing goes away.
**Change the event** is at the top throughout. While sign-ups are closed, **Open sign-ups again** is the main button.

- **Change the event**, today's Drawer with a last day: name, days, place, description, contact and what it counts
  toward. Changing the first or last day moves no block. A day that a block is on can't be left out: the save is
  refused and names the block, which staff move or remove first. A new place emails everyone with a shift still to
  come that has no place of its own, as section 5 says of where to report. A change to what it counts toward reaches
  every shift whose position doesn't have its own choice.
- **Add a time block**, a Drawer: name, day, start, end. Its day is one of the event's days. An end at or before the
  start is the next morning, as for a shift today. Blocks may overlap: Setup and Open up can share an hour.
- **Add an area**, a Drawer: name, lead, where to report. The lead may be left empty; the page then shows the event's
  contact.
- **Add positions**, a page: choose the area, write the positions one to a line, and say how many people each needs in
  each time block. Twelve positions in one press, all with the same numbers, which are then corrected in the grid.
- **Change a position**, a Drawer: name, area, instructions, where to report if it isn't the area's, **Adults only**,
  and **Counts toward**: the same as the event, or its own choice.

**Adults only** starts off. A student can't take such a shift, wait for it, or be put on it. A helper may be put on
it: the portal doesn't know a helper's age, and staff do.

### 3.2 The grid

Positions down, grouped by area; time blocks across, grouped by day. A square with a shift is a button. Not needed and
Covered are plain words; the numbers page changes them. Each says in words:

| Square | Says | When |
| --- | --- | --- |
| Full | **4 of 4**, "Full" | Every place is filled |
| Short | **2 of 4**, "2 short" | Fewer people than places |
| Not needed | "Not needed" | There is no shift |
| Covered | "Covered" | Another shift of the position, with its own hours, spans this block |

Full and short have an icon too. Each block's column ends with its total (a shift with its own hours counts in the
block it starts in), and a count at the top says how many places are filled and how many shifts are short. **Show**
narrows it to what is short.

**On a phone** the grid is a list of one block at a time, chosen from a labelled list at the top, its positions
grouped by area, each with the same words.

**Change the numbers** is a page of its own: the grid with a number box in each square, and one **Save the numbers**.
An empty box or 0 is not needed. The save is all or nothing. If any square can't be saved the page says which and why,
and nothing changes. Each number goes with the one the page was drawn with, so when two people change the same square,
the second is told instead of silently winning. On a phone it is one block at a time in one form: what was typed in
the other blocks is kept, and the one save takes it all.

**A square's own hours.** Opening a square and choosing **Change this shift** sets a start and end of its own: First
aid from 7:00 am to 2:00 pm. The blocks it reaches past its own say Covered, unless they have a shift too. The day is
always its block's.

### 3.3 A square, opened

A Drawer, or a pane beside the grid from 1600px: the position, the time, who is on it, who is waiting, **Add
someone**, **Change this shift** and **Change Grill**, which opens the position. Each person has **Take Taylor off
this shift**, as today. The people are read only when the square is opened.

**Add someone** offers two ways:

- **A family**: type part of a name and choose the person from those it could be, each with their family's name and
  whether they are a guardian or a student. Nobody is added from typed words alone. For a student, staff also choose
  which guardian is emailed.
- **A helper**: choose one already on this event, or give a name, and a phone and email if they want.

The place is theirs at once. A guardian or student needs a guardian who can sign in (not blocked, and still in an
active family); otherwise nobody could be told or could cancel, and the page says so.

The rules staff meet are the parent's own: never past the places, never two shifts at once for one person, never a
student on an adults-only shift. There is no "add anyway". To fit one more person, staff raise the places first.

**When people are waiting, they come first.** Before the turnover a place that opens goes to the next in line, so a
full shift with a line has no Add someone, for families and helpers alike. It says instead: "To fit more people,
change how many are needed. The people waiting get those places first." The save checks this again. After the turnover
everyone waiting has been emailed and the first to act gets the place; staff can act too. Staff who need a place now
raise the places by enough for the line and the person they have in mind.

Staff can add someone until the shift ends, so a person who walks up on the day can be written down.

### 3.4 Opening sign-ups

**Open sign-ups**, on the event's page, offers two choices: **Now**, or **On a day and time**. The page says when it
will open, with **Change the opening** and **Cancel the opening**.

It is refused, with the reason, while the event has no shift still to come.

- **Nothing runs at the set time.** The event stores the time it opens, and every page and press asks whether that
  time has passed. So it can't be late, and it can't be missed if the server was off.
- **Opening emails nobody.** Staff write a club message, which can be set to post at the same time. **Write a
  message** is beside it. Two hundred emails should be somebody's decision.
- **Close sign-ups** says beside it that nobody on a waitlist gets a place while they are closed. It stops new
  sign-ups and new waits. People keep their places and can cancel until the cut-off. Nobody is given a place from the
  waitlist and nobody waiting is emailed, but they keep their place in line. Staff can still add people. **Open
  sign-ups again** undoes it.
- **Hide it from families** is offered only while no family has a place or a wait. After that the event is on a
  family's calendar, and hiding it would take away something they agreed to. Staff close it, or cancel it.

A hidden event isn't on a parent's list, and its address, its shifts' and its codes' answer Not found. There is one
exception. A family that staff put on a shift before opening sees that shift, can cancel it and can check in for it,
and sees nothing else of the event.

### 3.5 The list for the day

**The day's list** (`/staff/volunteer/[id]/day`): choose a day, an area or all of them, and a time block. It starts
with the block running now. By area, then position: who is due, each marked **Checked in**, **Not here yet** or
**Didn't come**, with empty places as "2 short". Not here yet becomes Didn't come when the shift ends.

- **Check in** is beside each helper; staff press it, since a helper has no sign-in. **Undo Morgan's check-in** takes
  it back.
- For a family's person, staff with `Volunteer.Credit.ReadWrite` have the same button, **Check in Casey**, as today.
  It gives credit. **Remove Taylor's check-in** is beside one that is done, today's dialog that asks for a reason,
  since it takes credit back.
- **Print this list** prints one area to a page, for its lead: position, time and names, with a box to tick. No phone
  number or email is on it.

### 3.6 Copying

**Copy this event** asks for the new first day. Every day and block moves by the same number of days. Areas, leads,
where to report, positions, instructions, adults only, own hours, numbers and what it counts toward are kept. If the
requirements belong to another season, the page says so. Sign-ups, waits and helpers aren't copied. Each area gets a
new code. The copy is hidden.

## 4. What a parent sees

### 4.1 Finding a shift

On Volunteer, a large event is one card: its name, its days, how many places are open, and **Find a shift**. That
opens the event's page (`/volunteer/events/[id]`), with two ways to look, **By time** and **By position**. By time
shows one time and By position one position, each chosen from a labelled list, at every width: 132 shifts in one list
help nobody.

Each shift says the position, the time, where, and how many places are filled. Adults only is said where it applies. A
position's page part has its instructions and who to report to. A full shift says Full, with **Join the waitlist** as
today. A shift with its own hours is listed once, at the time it starts, with its own hours on it.

### 4.2 Taking several at once

A parent ticks the shifts they want, then **Next: Choose who**. That page asks who does each one: themselves or one of
their active students. **Sign up for 3 shifts** takes them. Ten at most in one press.

- The choices are checked together first. If one person is on two that overlap, or a student on an adults-only shift,
  nothing is taken and the page says which.
- Then every shift still free is taken, in one transaction. One that filled meanwhile, or clashes with a shift the
  person already has, is missed and the rest stand. The answer says both: "You're signed up for 2 shifts. You missed
  1", naming it, with **Join the waitlist** beside it.
- It sends one confirmation, listing every shift taken, with one calendar file. If nothing was taken nothing is sent.
- The limit of 30 sign-ups in 15 minutes for each guardian stays, and each shift counts as one. A press that would go
  over is refused whole.

The chosen shifts travel in the page's address, so going back loses nothing. They are checked again at every step.
Nothing is held for a parent while they choose.

### 4.3 Their own shifts

**Your sign-ups**, today's card, lists each one with its day, time, position, where to report and to whom, and
**Cancel my sign-up** until the cut-off. A place staff gave reads the same, with "The club put you on this shift."

On the calendar, the Agenda, the Month view and the private feed each of the family's shifts is on its own day. The
event itself isn't added for anyone else. A shift past midnight shows as issue #510 has it: once, on its start day.

### 4.4 Checking in

Each area has one code, on a sheet with the area's name and lead, **Print this sheet** and today's **Make a new
code**. A parent scans it, signed in, and sees only their own family's places in that area that are open for check-in:
from 30 minutes before the start until the end, as today. A guardian checks in themselves and their students, never
another guardian.

| What they scan | What they read |
| --- | --- |
| One shift open | The shift, and **Check me in** or **Check in Maya** |
| Several people open | A button for each, and **Check everyone in**, as today |
| Two shifts back to back, the first open | A button for the first only. The second says "Check in from 11:00 am" |
| Two shifts of one person, both open | Both, the earlier first, each with its own button. The button for everyone takes only the earlier. |
| Nothing open yet | "Your shift here is Grill at 9:00 am. Check in from 8:30 am." Nothing is recorded. |
| A shift in another area | "Your shift is in Parking and gates. Scan the code there." |
| No shift today | "Nobody in your family has a shift here today." Nothing is recorded. |
| A code staff replaced, or a hidden event's when the family has no shift in it | Not found |

Back-to-back shifts are two check-ins. One for both would credit a shift the person might leave before.

## 5. Changing an event people have signed up for

| Staff change | People on it | People waiting | Email |
| --- | --- | --- | --- |
| A name, an area, a lead or instructions | Keep their places | Keep their line | None |
| Where to report | Keep their places | Keep their line | "Shifts changed" |
| A block's or shift's day or time | Keep their places | Waits end, as today | "Shifts changed", and Off the waitlist |
| More places | Keep their places | The line gets them, as today | As today |
| Fewer places | Keep their places. Never fewer than the people on it: refused, with the square named | Keep their line | None |
| A position moved to another area | Keep their places. The other area's code checks them in | Keep their line | "Shifts changed" if where to report changed |
| A number set to 0, or a position, block or area removed | Shifts still to come are cancelled | Waits end | "Shifts changed", and Off the waitlist |
| Adults only turned on | Refused while a student holds a place, naming them | Students' waits end | Off the waitlist, saying why |
| The event cancelled | All cancelled | Waits end | "Shifts changed", one each |

- A removal says first how many people it affects, and asks. It is never blocked by them. A shift that is over is
  never removed: it holds credit. A removed position or block then stays, with only those shifts.
- A shift nobody ever took is deleted. One that was taken is cancelled and kept, as today.
- A change of time that would put one person on two shifts at once is refused, naming them.
- Helpers are emailed nothing. The answer lists the helpers affected so staff can tell them.

**How many emails one change sends: at most one to each guardian for changed shifts, however many shifts changed.** A
press writes down which places it changed. The worker sends about five minutes later, one email for each guardian and
event, listing every changed and cancelled shift with old and new. It says until when a changed shift can be
cancelled, and whom to contact after; past the cut-off it gives only the contact. A change put back within that time
sends nothing. Someone also on a waitlist may get today's Off the waitlist email as well, one for each line they were
in. For a small event, emails go as they do today, at once and for each place.

## 6. Helpers

A helper belongs to one event. There is no list of helpers across events, so nothing gathers people who never agreed
to be on file. Next year they are typed again.

**Helpers** (`/staff/volunteer/[id]/helpers`) lists the event's helpers with their shifts. A helper's own page
(`/staff/volunteer/helpers/[id]`) shows the phone and email, and is written to the audit log when opened. Staff can
change or remove a helper there; removing one frees their places still to come and deletes their contact details at
once.

- A helper earns no credit, has no waitlist, and gets no email, push or calendar file.
- Two shifts at once are refused for a helper as for anyone.
- The phone and email are deleted **30 days after the event's last day**, or after it was cancelled if that is sooner.
  The daily clean-up (`cleanup.daily`) does it and records how many. Thirty days covers a thank-you and a lost jacket.
  The name stays, with what they did. If the clean-up misses a day, the next run catches up.
- A backup made before then still holds them until that backup is deleted. The helper's page says "We'll delete the
  phone and email on November 8, 2027."

## 7. Privacy

- A parent sees how many places are filled and their own family's. Never who else signed up, who is waiting, or that a
  helper fills a place: a helper counts as one more filled place, and no page, prop, email or file says otherwise.
- A lead's name is shown to parents because staff wrote it to be shown. The page for adding an area says so. No email
  or phone is kept for a lead.
- The family comes only from the session. Every shift id a parent's press sends is looked up among open events, and
  every student among the family's own active ones.
- An area's code finds only the signed-in guardian's own places and their family's students'. It says nothing of
  anyone else's, and the same words come back whether an area is full or empty.
- A hidden event, a removed one and one that never existed get the same answer.
- A note, a phone number or an email of a helper is never in a client component's props but on the helper's page.

New staff-only modules, for `STAFF_ONLY_IMPORTS` and AGENTS.md's list, all in `src/lib/volunteer/`: `large-setup.ts`,
`grid.ts`, `opening.ts`, `placing.ts`, `helpers.ts`, `day-list.ts` and `change-mail.ts` (the worker's). New parent
code, for `PARENT_CODE_ELSEWHERE`: `event-page.ts` and `take-several.ts`. The builder may choose other names; each
module is on one side only.

## 8. The database

New tables, all kept by the core:

| Table | Holds |
| --- | --- |
| `volunteer_area` | event, name, lead's name, where to report, order, check-in code, removed at |
| `volunteer_position` | event, area, name, instructions, where to report (empty: the area's), adults only, has its own requirements, order, removed at |
| `volunteer_block` | event, name, day, start, end, removed at |
| `volunteer_event_requirement` | what the event counts toward |
| `volunteer_position_requirement` | what a position counts toward, when it differs |
| `volunteer_helper` | event, name, phone, email, contact deleted at, added by, removed at |
| `volunteer_notice` | a place whose change is still to be emailed: the sign-up, what it was before, when tried, outcome |

Changed tables:

| Table | Change |
| --- | --- |
| `volunteer_event` | `kind` (`small` or `large`; every existing event `small`), `last_date`, `opens_at`, `closed_at` |
| `volunteer_shift` | `on_date`, filled from the event and then never null; `position_id`, `block_id`, `own_hours`, `report_to`. One live shift for a position and block. `checkin_code` may be null, and is for a large event's shifts |
| `volunteer_signup` | `filler_kind` gains `helper`, with `helper_id`. `family_id` and `signed_up_by` may be null, for a helper only. `placed_by` (the staff member who gave the place). `helper_arrived_at`, `helper_arrived_by` |
| `volunteer_waitlist` | `ended_why` and `tell` gain `adults_only` |
| `volunteer_reminder` | `kind` gains `day_before_event`, for one email about several shifts |

**The shift is the square.** No second record holds the number: a square's number is its shift's places, and no live
shift is "Not needed". A shift also keeps its position's name in `role`, so emails, credit and calendar files read
what they read today. Its requirements are written to `volunteer_shift_requirement` as now, so seasons, credit and
buy-outs don't change.

**A helper's place is a sign-up**, not a table of its own. Capacity is one count of one table under one lock; a second
table would mean every count adding two, and the one that forgot would overfill a shift. The price is that `family_id`
can be null. A check holds that a guardian's or student's place has a family and a helper's has none, and the type
makes the compiler point at every reader. A helper's check-in is on the sign-up, since credit always belongs to a
family.

**A shift has its own day.** Today every reader takes a shift's day from its event. These all move to the shift's own
`on_date`: `setup.ts`, `my-volunteer.ts`, `my-waitlist.ts`, `waitlist-line.ts`, `waitlist.ts`, `check-in.ts`,
`reminders.ts`, `inactive.ts`, `moved-student.ts`, `signed-up.ts`, `credit.ts` and `staff-credit.ts` in
`src/lib/volunteer/`, `src/lib/staff-home/today.ts` and `src/lib/calendar/my-calendar.ts`. For a small event the two
are the same day, kept so in the same write. A test reads the source and fails when a volunteer reader takes a shift's
day from the event, since a missed one would be wrong only for an event of several days.

**Locks**, always in this order: the records lock (shared), the event, the shifts by id, the people sorted, the waits
by id. Whoever gives a place holds the event shared; whoever changes the event, a block, a position or its numbers
holds it alone. So a place isn't given on a shift being removed, and two parents taking the same several shifts can't
wait on each other. Today `updateEvent()` and `cancelEvent()` lock shifts in no order, and `updateShift()` and
`cancelShift()` take the shift before the event; both change to this order.

**A company change** clears nothing new: no table here holds an id from the books.

## 9. Limits

| | Small event | Large event |
| --- | --- | --- |
| Shifts | 30, as now | 600 |
| Places on a shift | 500, as now | 500 |
| Areas | | 20 |
| Positions | | 80 |
| Time blocks | | 24 |
| Days | 1 | 7, one after another |
| Shifts taken in one press | 1 | 10 |

The example in section 13 uses 30 positions, 7 blocks and 132 shifts, so there is room for one more than four times
its size.

**Speed.** The grid and the parent's page read counts, not names, in a fixed number of queries whatever the size: the
event, areas, positions, blocks, shifts, and places filled by shift. A test holds the number of queries at the limits
above. People are read for one square, or for one day's list.

## 10. Emails, jobs and permissions

**Emails.** Two new ones, both in Settings, Emails, with words a club can change around fixed parts:

| Email | Goes to | When |
| --- | --- | --- |
| **You're signed up for 3 shifts: {Event}** | The guardian who pressed | At once, for two or more shifts in one press. One calendar file with every shift. |
| **Your shifts have changed: {Event}** | Each guardian with a place that changed | Once, about five minutes after a change to a large event. A calendar file for the changed shifts and one for the cancelled. |

Two change. The usual confirmation says "The club put you on this shift" when staff did. For a large event, the day
before, **Tomorrow: {Event}** lists all of a guardian's shifts that day in one email, where three shifts would be
three. It goes the day before each shift's own day, so setup on Friday is told on Thursday.

Every calendar entry keeps the name it has today (`volunteer-signup-<id>`), so a change or a cancel finds the right
one.

**Jobs.** One new step at each wake of the worker, `volunteer.notices`: it sends what section 5 owes, about 20 emails
a wake, tries a failed one again after 15 minutes until the shift starts, and has a line on Health. Its rows are
deleted 90 days after sending. The daily clean-up gains the helpers' contact details. Opening sign-ups needs no job.

**Permissions.** No new one. Two get new words.

| Permission | Covers | Words, now | Words, new |
| --- | --- | --- | --- |
| `Volunteer.Event.Read` | The grid, who is on a shift, the day's list. Not a helper's phone or email | See volunteer events, shifts and who signed up | No change |
| `Volunteer.Event.ReadWrite` | Setting up, opening, adding and removing people, helpers with their phone and email, checking in a helper | Make, change and cancel volunteer events and shifts | Make, change and cancel volunteer events, put people on shifts, and see helpers' phone numbers and emails |
| `Volunteer.Credit.ReadWrite` | A check-in staff add for a family's person, since it gives credit | As now | No change |

Because the second is already held by some roles, those people gain helpers' contact details, and finding any guardian
or student by name to put on a shift. The search gives a name and the family's name, nothing else.

**The audit log.** One row for each press, in its own transaction: an area, position or block added, changed or
removed; numbers saved, with each square before and after; sign-ups opened, set to open, closed, opened again or
hidden; someone put on a shift; a helper added, changed, opened, checked in, undone or removed; an area's code
replaced; helpers' contact details deleted (by the worker, a count). A parent taking several writes one row for each
shift, as `volunteer.signup.create` does now. No row holds a helper's phone or email.

## 11. Left out

- A public sign-up page, sign-in or access for a lead, and any email to a helper.
- Tickets ([#356](https://github.com/bmsimp/boosters-rocket/issues/356)).
- Turning volunteering on for launch.
- Swapping a shift with another family, and holding shifts while a parent chooses.
- Turning a small event into a large one.
- An age for a student. Adults only means not a student.
- Sending a lead their list from the portal. Staff print it, or save it as a PDF from the print window and send that.

## 12. Slices

Three pull requests, each a whole step someone can use, and none before #204 is finished.

| | What it brings | Needs first |
| --- | --- | --- |
| **V1. Build the event** | A shift's own day in every reader; the two kinds; areas, positions, blocks, the numbers and the grid; own hours; copying. A large event is hidden, and there is no button to open it | #204 |
| **V2. Families sign up** | Opening, closing and hiding; the parent's page; taking several; the new emails; one reminder a day; section 5's changes and `volunteer.notices`; area codes and checking in | V1 |
| **V3. Staff fill the gaps** | Add someone; helpers and the deletion of their contact details; the day's list and printing | V2 |

V1 touches every reader of a shift's day, so it is the one to review most closely, though it changes nothing a small
event shows. V2 can't come before V1, and V1 has no open button because without V2's page a parent would get 132
shifts in one list. After V2 a club can run a large event from start to finish with its own families.
[#510](https://github.com/bmsimp/boosters-rocket/issues/510), how an overnight shift shows on the Agenda, can come
before or after any of them.

**Documents the build changes:** `PRODUCT.md` (terms), `docs/agents/volunteering.md`, `docs/conformance.md` (section
11 rows, and new ones here), `docs/agents/email-templates.md`, `docs/agents/calendar.md`, `docs/agents/database.md`,
`docs/agents/operations.md` (clean-up and Health), `docs/agents/ui.md` (the grid, if it becomes a primitive),
`docs/runbooks/health-warnings.md`, `docs/runbooks/before-the-first-family.md` (scan an area's code with a real
phone), `docs/walkthrough.md`, and AGENTS.md's lists of specs and staff-only modules.

## 13. One event, worked through

**Harvest Festival**, Saturday, October 9, 2027, with setup the evening before. Two days, seven time blocks, three
areas, 30 positions.

| Time block | Day | Time | Shifts | Food | Parking and gates | Games and stage | Places |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Setup | Friday | 5:00 to 8:00 pm | 6 | 8 | 4 | 10 | 22 |
| Open up | Saturday | 7:00 to 9:00 am | 16 | 13 | 14 | 4 | 31 |
| Morning | Saturday | 9:00 to 11:30 am | 25 | 22 | 14 | 13 | 49 |
| Midday | Saturday | 11:30 am to 2:00 pm | 26 | 26 | 12 | 13 | 51 |
| Afternoon | Saturday | 2:00 to 4:30 pm | 26 | 24 | 12 | 14 | 50 |
| Evening | Saturday | 4:30 to 7:00 pm | 22 | 18 | 10 | 11 | 39 |
| Cleanup | Saturday | 7:00 to 9:00 pm | 11 | 13 | 9 | 10 | 32 |
| **All** | | | **132** | **124** | **75** | **75** | **274** |

| Area | Lead | Where to report | Positions |
| --- | --- | --- | --- |
| Food | Dana Lee | Food tent, north side | 12: Grill (adults only), Fryer (adults only), Drinks, Food window, Food cash box (adults only), Bake sale table, Prep table, Runners, Ice and coolers, Coffee, Dish wash, Food tent setup |
| Parking and gates | Chris Park | Parking tent, Lot B | 8: Lot A, Lot B, Overflow field, Main gate, Side gate, Ticket table, Golf cart driver (adults only), Signs and cones |
| Games and stage | Pat Nguyen | Information table | 10: Ring toss, Duck pond, Face painting, Bounce house, Raffle table, Prize table, Stage crew, Sound table (adults only), First aid, Games setup |

**Setting it up.** Seven blocks, three areas, then three presses of Add positions, one for each area, then one pass
over the grid. With First aid's hours and the five adults-only positions set, that is about 22 saves. Today it would
be six events, one for each 30 shifts and one for Friday, and 132 forms.

**A position that skips blocks.** Ring toss is needed from Morning to Evening. Setup, Open up and Cleanup say "Not
needed".

**A position with its own hours.** First aid is two shifts: 7:00 am to 2:00 pm, in Open up, and 2:00 to 9:00 pm, in
Afternoon. Morning, Midday, Evening and Cleanup say "Covered". Setup says "Not needed".

**Opening.** Staff put the two sound volunteers on first, while it is hidden. Both guardians get the usual
confirmation. Sign-ups are set to open on Monday, September 13 at 7:00 pm, with a club message set for the same time.

**A parent.** Jordan Ortiz ticks Grill in Morning, Drinks in Midday for their student Maya, and Lot A in Afternoon.
While they choose, the last Drinks place goes. Jordan gets Grill and Lot A in one email with one calendar file, is
told Drinks was missed, and joins its line for Maya. Someone cancels on Monday, October 4. The turnover for Drinks is
72 hours before 11:30 am on Saturday, so Wednesday at 11:30 am: it hasn't passed, and Maya gets the place, with
today's email.

**A change.** On Tuesday staff move Afternoon to 2:30 pm, ending 5:00 pm. That would overlap Evening, which starts at
4:30 pm. Two people are on both, so the save is refused and names them. Staff move Afternoon to 2:15 to 4:30 pm
instead. Every guardian with an Afternoon shift gets one email. The people waiting for an Afternoon shift lose their
line, as they do today when a time changes.

**A helper.** Someone's neighbor offers to grill. Staff open Grill, Afternoon, choose Add someone, A helper, and type
a name and phone number. The square goes from "1 short" to "Full". A parent sees 4 of 4.

**The day.** Jordan scans the Food code at 8:40 am and checks in for Grill. At 1:50 pm Jordan scans the Parking and
gates code and checks in for Lot A. The Food lead has a printed list. Staff see on a phone that one runner hasn't
come, and check in the helper.

**After.** Jordan has credit for two shifts. The helper has none. On November 8, 2027 the helper's phone number is
deleted.

## 14. Questions for the owner

Each has a recommendation, and the spec above is written as if it were the answer.

1. **How long to keep a helper's phone and email?** Recommended: 30 days after the event's last day.
2. **Can staff put someone on a small event's shift too?** Recommended: yes, families and helpers. It is the same
   code, and a small event has walk-ups as well.
3. **Can staff put families on before sign-ups open?** Recommended: yes. They see only their own shift until then.
4. **Who may see a helper's phone and email?** Recommended: anyone who may change volunteer events, with no new
   permission to set up.
5. **Are the new words right?** Area, position, time block, lead and helper, and those listed under "New words" at the
   end of the mock.
