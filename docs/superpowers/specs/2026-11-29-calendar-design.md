# Calendar — design

**Status:** approved by the owner on 2026-11-29, with his answers in section 12. All six slices are built (the roadmap).
**Mock:** `design/mocks/calendar/index.html` (the parent agenda on a phone, the month on a desktop, an event, Add to my
calendar, the staff Add an event Drawer and the staff calendar list), with the real words.
**Changes:** `PRODUCT.md`'s "Not v1: … a general events calendar" goes when slice C1 ships.

The idea in one line: each family gets one calendar of its own dates (what it must sign, pay and volunteer for, and
when) beside the club events staff add for it, on the portal and in the family's own phone calendar through a private
link that only ever carries that family's items.

## 1. What the portal already dates

| Dated thing | Where it lives | On the family's calendar as |
|---|---|---|
| A requirement's due date (form, payment, volunteer, checklist) | `requirement.due_on`, read through `loadMySeason(ctx)` | "Band camp permission form due for Maya", with its state in words: Done, Waived, To do |
| A step's dates | `season_step.starts_on`, `ends_on` | Not shown: they frame the ruler and add noise to a calendar |
| A volunteer event and its shifts | `volunteer_event.on_date`, `volunteer_shift.starts_at`/`ends_at` | The event, "Shifts open" while places are; the family's own places as "You're signed up: Concessions, 5:00 to 7:00 pm" |
| A form reminder, a due-date reminder | `form_reminder_*`, `requirement_reminder` | Not shown: they are mail about a due date already shown |
| A club message | `message_version` | Not shown: a post is news, not a date |
| An invoice's due date (QuickBooks, plugin) | the roster cache's invoices | Through the plugin's slot only (slice C6): "Spring trip invoice due" |

The volunteer area already writes iCalendar for one sign-up (`src/lib/volunteer/calendar.ts`, by hand). Slice C3
moves it onto the library below, with the same UIDs and SEQUENCE, so calendars that hold a sign-up keep it.

## 2. Club events (new)

Staff add what the club does: practices, games, concerts, meetings, trips. An event has:

- a **title** ("Home game vs. Central"), and a **kind**: Practice, Game, Concert, Meeting or Other (words with an icon);
- a **day** (or a first and last day, for band camp), and a **start and end time**, or **All day**; the club's
  wall-clock time, read in the club's zone as volunteer times are (`clock.ts`);
- a **place** (one line), **details for families** (a few lines of plain text) and **who it's for**: Everyone, or
  chosen **groups** (section 3);
- a **note for staff** ("Bus 14 confirmed"), never read by a parent query or the feed;
- **Repeats**: Doesn't repeat, or Every week until a date. Each repeat is an event of its own in one series, so one
  practice can move or be cancelled alone.

A changed date, time or place raises the event's `revision` (the feed's SEQUENCE). A cancelled event stays, marked
**Cancelled** in words, with the staff's words for families ("Rained out. We'll practice Thursday instead."), on
the calendar until its day has passed, then only in the staff list. Nothing is deleted.

Tables (none keyed by a QuickBooks id: a change of company clears nothing here): `club_event` (above, with
`series_id`, `revision`, `cancelled_at`, `cancelled_by`, `cancel_words`, `created_by`), `club_event_group`,
`club_group` (a name, active), `club_group_member` (a student, `restrict`), `calendar_feed` (section 5) and
`calendar_mail` (section 6).

## 3. Who sees what

- **Everyone** events: every family whose record is active.
- **Group** events: a family with an active student in one of its groups (`studentsStillIn()`). A group is a list of
  the app's students that staff keep ("Drumline", "Color guard", "Jazz band"); a student who moves takes their groups
  with them, so the new family sees them and the old one doesn't. A parent sees by name the event's groups that the
  family's own students are in, never another group the event is for, nor who else is in one (issue #471, by section 9
  of `2026-12-21-groups-everywhere-design.md`).
- **The family's own items**: its season's due dates for the students they cover (a requirement covering nobody in
  the family is dropped, title and all, as `loadMySeason()` does), its own sign-ups, never who else filled a place.
- **Never**: another family, a staff note, a waiver's reason, a payment's note, who else is in a group or a shift.

One reader, `myCalendar(familyId, from, to)` in `src/lib/calendar/my-calendar.ts` (parent code,
`PARENT_CODE_ELSEWHERE`), takes the family from the session (`ctx.familyId`) on a page and from the feed's own row in
the feed: nothing in an address or a form names a family. An event's page (`/calendar/[id]`) finds the id among the
events this family may see, else those another family of the same guardian may see, since an email's link goes to the
person and may be opened while the other family is showing (issue #471, as messages do), else `notFound()`, the same
answer for an event that doesn't exist.

## 4. The parent's screens

- **Calendar** (`/calendar`, `requireParentPage("/calendar")`): **Agenda** (the default; the next eight weeks,
  by day, "Today" first) and **Month**, switched by a connected button group whose two choices are links
  (`?view=month`), so Back works. **Add to my calendar** is the page's main button.
- **The library draws both views** (section 7). We give it the items as plain data, title and words only, drawn as
  text; our stylesheet maps its theme onto our tokens.
- **An item** opens its own page: a club event at `/calendar/[id]` (what, when, where, who it's for, details,
  Cancelled with the club's words, **Download this event** for one `.ics`); a due date opens what it is due for
  (the form, the season, Volunteer); a sign-up opens Volunteer.
- **Home** gets a short **Coming up** card: the next three items and the way to Calendar (slice C2).
- **Add to my calendar** is a Drawer (`?add=calendar`): **Add to Google Calendar**, **Add to Apple Calendar**,
  **Add to Outlook**, the link itself with **Copy the link**, one sentence: "Anyone with this link can see your
  family's calendar, so keep it to yourselves.", then **Make a new link** and **Turn off this link**, each behind a
  ConfirmDialog ("Your old link stops working. Calendars using it stop updating.").

## 5. The feed: a private link per guardian, per family

The feed is privacy-critical. It is the one place family data leaves the portal without a sign-in.

- **The token.** 32 random bytes, base64url, in the address: `/api/calendar/<token>.ics`. Stored as a keyed hash for
  the lookup (`token_hash`, HMAC with the portal's secret, as `hashAskedAddress()` keys) and sealed for showing again
  to its own guardian (`token_sealed`, as the relay key is sealed), never in plain text, never in an audit row or a
  log line. One live row per guardian and family (`calendar_feed`: `family_id`, `parent_id`, unique), so one guardian
  making a new link never stops the other's (the owner's answer 3).
- **What it answers.** `myCalendar()` for that family, from 30 days back to a year ahead: club events it may see, its
  own sign-ups, its due dates. No staff note, no amount owed ("Payment due: Spring trip deposit"), no other family, no
  place counts, no names but the family's own students as its pages show them (the owner's answer 4). A cancelled event is
  `STATUS:CANCELLED` until its day has passed.
- **When it answers.** Only while the row stands, the club's switch is on (below), the family's record is active, the
  guardian's row counts at the gate (`guardianRowCounts()`) and the person isn't blocked. Each is read again at every
  fetch. An Admin's sign-in reset of the person, a closed guardian row, or a new link ends it.
- **One answer for every refusal.** Unknown, replaced, turned off, blocked, switch off: the same 404 with the same
  body. Calendar services fetch from a few shared addresses, so the limit is per token (counted under its hash: 60
  fetches an hour) and, for misses only, per IP address, so guessing is slow and Google's fetcher is never shut out.
- **Headers.** `text/calendar; charset=utf-8`, `cache-control: no-store`, `Referrer-Policy: no-referrer`,
  `X-Robots-Tag: noindex`, `X-Content-Type-Options: nosniff`, a fixed file name `calendar.ics`. No family name,
  no student name and no staff text in a header. The route is in `ROUTE_HANDLERS`; the service worker never sees it.
- **The club's switch.** Settings, Club, **Calendar links** (`calendar.feeds_allowed`, on by default once built):
  off stops every link at once, and on again brings the same links back. "Only an Admin can change this."
- **Writing it.** `ical-generator` (section 7), with a `UID` per item (`club-event-<id>`, the sign-up's as today,
  `due-<requirement>-<subject>`) and `SEQUENCE` the revision. Staff text goes in through the library's escaping.
- **The Add buttons.** Google's and Outlook's subscribe addresses and Apple's `webcal:` carry the token to that
  service. That is what subscribing is; the sentence by the buttons says so.

## 6. The staff's screens

- **Calendar** (`/staff/calendar`, `requireStaffPage("Calendar.Event.Read")`, in the Season group): a `DataTable` of
  the club's events (When, Event, For, Place, State), a `Toolbar` of Upcoming, Past and Cancelled, and **Add an event**
  as the page's main button. One sentence under the title: "Families also see their due dates and volunteer shifts
  here; change those on Seasons and Volunteering."
- **Add an event** and **Change this event**: a Drawer (`?add=event`, `?edit=<id>`) with the fields of section 2.
- **An event's page** (`/staff/calendar/[id]`): its facts (`KeyValue`), the staff note, who it reaches ("Goes to 48
  families"), **Change this event**, and **Cancel this event**: a ConfirmDialog with the words for families and, while
  the club's email switch is on (`messagesEmailAllowed()`), **Email the families**, ticked, with "Goes to 61
  addresses." For a series: **Cancel this one** or **Cancel this and the later ones**. A change of date, time or place
  offers the same box. A past event can't be changed or cancelled.
- **Groups** (`/staff/calendar/groups`): each group, its students, **Add a group** (Drawer) and **Add students** from
  the roster with `BulkSelect`, found by name; removing a student is a row press. Reads every family's students: staff
  only. A group is never deleted: **Make this group inactive** (a ConfirmDialog saying what happens to its upcoming
  events) takes it out of new events' "who it's for" and off its events still to come, while its past events keep it;
  **Make this group active again** puts it back (the brief of 2026-11-29).
- **The mail** goes to the sign-in address of each guardian who counts at the gate in the families the event is for,
  each address once, queued in the cancel's transaction (`calendar_mail`, as `message_mail`: the switch read again,
  sent by the worker, the club's switch read at each wake), with a cancelled `.ics` attached. Its words are a new
  email template, `calendar_event_cancelled` (and `calendar_event_changed`), in the catalog of
  `docs/agents/email-templates.md`, so staff can change them around the fixed parts.

## 7. The libraries (the owner's question of 2026-11-29: "Is there not an OSS calendar we can plug in?")

| | FullCalendar 7 (MIT core) | Schedule-X 4 (MIT) | react-big-calendar 1 (MIT) |
|---|---|---|---|
| React 19, Next 16 | `@fullcalendar/react` 7.1.5, peer React 17 to 19; a client component | `@schedule-x/react` 4.1.0, peer up to 19; Preact inside React | peer up to 19 |
| Agenda and month | `list` and `daygrid`, built into the React package in v7 | month agenda (phones only), month grid (wide only), list | `agenda` (a table) and `month` |
| Phone at 390px | list view fits; month grid squeezes, so the agenda is the phone's default | switches view at 700px by itself | month crowds; agenda is a wide table |
| Keyboard, screen reader | documented: ARIA labels, every control tabbable, events tabbable with `eventInteractive` | not documented | not documented; known gaps |
| Styled by our tokens, kept as shipped | stock theme **Monarch** (Material-like) with its palette as CSS custom properties (`--fc-monarch-*`) set from our tokens in our own sheet; no fork | its theme's CSS variables; a second renderer to keep in step | plain CSS to override by hand |
| Weight (unpacked) | 1.4 MB, plus `temporal-polyfill` (under 20 kB) and core types; only the views used are imported | 1.1 MB, plus Preact and its signals | 1.8 MB, plus moment, lodash, globalize, luxon and more |
| Maintenance | 7.1.5 on 2026-11-12, monthly releases, one long-time maintainer | the calendar 2026-11-25; the React wrapper 2026-01-21 | 1.20.0 on 2026-06-01 |

**Recommended: FullCalendar 7, MIT packages only** (`@fullcalendar/react` and what it brings; never
`react-scheduler`, `scrollgrid`, `resource` or `timeline`, which are under its premium licence), its Monarch theme
as shipped and a thin `calendar.scss` mapping its variables onto ours, as Tiptap is kept (owner-taste rule 9). A test
fails a premium package in `package.json`. For the feed, **ical-generator** (MIT, no dependencies of its own, monthly
releases). Pinned with no range: `@fullcalendar/react` 7.1.5, `@fullcalendar/core` 7.1.5, `temporal-polyfill` 1.0.9,
`ical-generator` 11.1.3 (11.1.4 is under two weeks old today; take it if it is by the build). The owner's answer 1.

What the library must not do here: drag, resize or select (no `interaction`), load events by itself from an address
(the page hands it the family's items, drawn on the server first), or draw HTML from our text. Staff screens stay on
our `DataTable` and Drawer; only the parent's views are FullCalendar's.

## 8. Permissions and audit

- `Calendar.Event.Read` (see the club's events, their staff notes and who they reach) and `Calendar.Event.ReadWrite`
  (add, change and cancel them, and email families about a cancel), which a custom role may hold (a band director).
  `Calendar.Groups.ReadWrite` (keep groups; its read twin is `Roster.Read`, since it lists every family's students).
  `Settings.Calendar.ReadWrite`, Admin-only, for the Calendar links switch. Words in `PERMISSION_WORDS`, area Calendar.
- Audited in the write's transaction: `calendar.event.create`, `.update` (before and after), `.cancel` (with whether
  it emailed and how many addresses), `calendar.group.create`, `.rename`, `.member.add`, `.member.remove`,
  `calendar.mail.sent` (counts), `settings.calendar.change`; a parent's own `calendar.feed.create`, `.replace`,
  `.remove`, naming the family and the person, never the token or its hash. A fetch of the feed is not audited (it is
  a calendar service, every few hours); a refused one over its limit is, once per window, with no person.
- A staff read of the event list is not audited (no one family's data). The Groups page for one group lists
  students of many families, like the roster: not audited.

## 9. Tests that hold it

- `seedTwoFamilies()`: an Everyone event and a group event for B's student only, each with a staff note in
  `season.staffOnly`; a feed for each family's guardian. `parent-isolation.test.ts` renders `/calendar`, its month and
  `/calendar/[id]` (A cannot open B's group event: Not found) with B's markers absent.
- `tests/integration/calendar-feed.test.ts`: A's token gives nothing of B; a staff note never appears; a replaced,
  turned-off, blocked, reset or switched-off link gets the same 404 byte for byte; the headers above; the limit.
- The page-guard lists, `PARAMS`, `PARENT_NAV` and its tests, the e2e journeys at 390 and 1440 (a parent adds the
  link; staff add, change and cancel with mail), axe on every page, and the client bundle check: the calendar's
  client props carry titles and words only, never an id of another family or a staff note.

## 10. Later, as a plugin

Reading an outside calendar in (a Google Calendar, the school district's) is a plugin through a slot such as
`calendar.sources`, as accounting is. Not designed here: its own spec is
`2026-12-21-outside-calendars-design.md` (issue #264). Slice C6 adds the slot `calendar.items` that QuickBooks
fills with the family's own invoice due dates, without amounts in the feed.

## 11. Slices

1. **C1, club events for everyone:** the tables, staff list, Add, Change and Cancel (no mail), the parent's Agenda
   (FullCalendar's list) with club events, sign-ups and due dates, and the event's page. The dependencies come in here.
2. **C2, Month and Coming up:** the month view, Home's card.
3. **C3, Add to my calendar:** the feed, its tokens, the Drawer, the Settings switch, the volunteer `.ics` moved onto
   ical-generator.
4. **C4, groups:** the Groups pages and "who it's for".
5. **C5, mail:** cancel and change emails, the queue and worker, the two templates.
6. **C6, the plugin slot** and QuickBooks' invoice due dates.

C1 and C2 can go as one pull request, C3 alone (it is the risky one), C4 to C6 as one.

## 12. The owner's answers (2026-11-29)

He approved the spec and the mock, and answered yes to each question:

1. **Dependencies:** add FullCalendar 7's MIT packages and ical-generator, pinned exactly (section 7), in slice C1
   (ical-generator may wait for C3).
2. **The parent tab:** Calendar gets a tab after Home; on a phone, Family moves to the initials' page, so the bar holds
   five with Payments on. `PARENT_NAV`, `parent-tabs.tsx` and their tests change in C1.
3. **Feed links:** one per guardian per family.
4. **The feed's words:** no amounts, only "Payment due"; the family's own students are named.
5. **Who it's for:** groups of students that staff keep (slice C4), with Everyone only until it ships.
