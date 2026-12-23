# Outside calendars

What this covers: the plugin `src/plugins/outside-calendars/` (kind `integration`), which reads a school's or another public calendar safely and keeps a copy of its events. The design is `docs/superpowers/specs/2026-12-21-outside-calendars-design.md`. Every slice is built: the reading (slice 1), the staff pages (slice 2) and what families see (slice 3, issue #421). The rules of `AGENTS.md` still apply.

## The address (`address.ts`) and the fetch (`fetch.ts`)

- An Admin types any address on the internet and the server goes there, so the danger is an address that leads the server into its own private network. `fetch.ts` makes every request, and nothing else in the plugin may (`tests/unit/outside-calendars-only-fetch.test.ts`, which also refuses node-ical's own fetching and any use of node-ical outside the thread).
- `checkAddress()` decides on the address as typed, and again on each redirect: `https` on 443 only (`webcal` is read as `https`), a whole name with a dot in it and no empty part ("127.0.0.1.." is one the parser turns into an IP address the second time), never an IP address however it is written, no user name or password, not the portal's own name (`APP_URL`), and not Google's secret address.
- `publicOnly()` is the `lookup` handed to `node:https`, so the address checked is the one connected to and there is no second lookup. One address that `isPublicAddress()` refuses refuses them all. Never move this check out of the connection, and never use the built-in `fetch` here: it has no such option.
- Redirects are followed by our own code, at most 3. The limits: 2 MB, counted as it arrives and as it unpacks, and 15 seconds in all, held by `fetchCalendar()` itself as well as by the connection, since the worker waits for its answer.
- What goes out is a GET with `user-agent: calendar-reader` and `accept: text/calendar`, and nothing else of ours: no club, portal or family.
- It answers `{ ok: false, code }`, a short code, never what came back. The staff pages say section 4's words and never which check refused (below), so the form can't be used to look around the server's network. The code is for Health.

## The parse (`parse.ts`, `parse-thread.ts`)

- It runs in a thread of its own (`node:worker_threads`), because the worker's jobs run inside the app's process. The thread has 192 MB, none of the app's environment, and is ended after 10 seconds.
- `new Worker(new URL("./parse-thread.ts", import.meta.url), …)` is the exact form Next.js finds and builds. `scripts/smoke-image.sh`, in CI's image job, wakes the real worker in the built image and shows one file read, one ended at 10 seconds while the app answers, and one ended for its memory (`scripts/smoke-outside-calendar.mjs` stands in for the internet).
- The thread also runs as plain Node in the tests, so `parse-thread.ts` imports packages and types only, no `@/` path, and uses only TypeScript that Node can strip (no parameter properties, no enums).
- Before node-ical sees a file, the thread reads its lines itself and writes it again (`trimmed()`) with only the properties kept, each checked: dates, lengths and rules in the forms it knows, nothing else. A file that isn't a calendar, is cut short, has over 5,000 events or names over 20,000 dates one by one is refused there.
- **The thread joins a series, its moved dates (`RECURRENCE-ID`), exceptions (`EXDATE`) and extra dates (`RDATE`) itself.** Each event is handed to node-ical under a name of its own, so all node-ical does is read one date, one zone name or one rule. Left to join them, it reads a moved date by its series' kind (an all-day one lands on the wrong day) and keeps one event of several that share an id. Don't give that back to it.
- Events that share an id: the latest `SEQUENCE` is the one kept, and several of the same version at different starts are kept apart. While they share it, every one's key is made from what it says too, so a rename changes it, and so does sharing starting or stopping: a saved link may stop working, but never opens another event. Of two at the same start the one changed later is kept.
- A moved date takes the words and the length it leaves out from its series.
- The copy covers the first of last month to the end of the month 12 ahead (`daysKept()`), at most 400 dates of one event and 2,000 of a calendar, soonest first. Whatever is left off, for these limits or because it couldn't be read, is counted (`events_left_off`), so staff can be told.
- Times are on the club's clock: a time with no zone, or in a zone nobody can read, is the club's own. A zone known only by the file's own rules is the zone with those offsets in the year the copy begins, the club's own first (`byRules()`). An all-day event stays on its day.
- Words are plain text by the time they are stored (`plain()`): tags out, entities read once, control characters and direction marks out, cut to 200, 200 and 2,000 characters. Text that looked like a tag once its entities were read is still only text, so it is drawn as text, never as HTML.
- An event's key is a hash of the calendar, the event's id and, for a repeat, its original start, so a rename or a move keeps it.
- Known limits: an event that repeats within a day (by the hour, minute or second, or at several) is left off whole and counted once; a second rule on one event, a rule in a form the thread doesn't know, and the later dates of a change to "this and every one after" are counted as left off.

## The tables (migration `0083_outside_calendars`)

- `outside_calendar`: the address is sealed (`secretBox()`, under `addressLabel(id)`), since a school's may carry a token; pages, Health and the audit log name the host alone. `failures` and `last_code` go together, by a check.
- `outside_calendar_event`: a cache. A timed event may have no end, and a title may be empty.
- `outside_calendar_left_out`: titles staff hide, whole titles as the copy keeps them.
- None holds a QuickBooks id, so a change of company clears nothing. All three are in `KEPT_TABLES`; removing a calendar takes the other two's rows with it.

## The worker's job (`job.ts`, `outside_calendars.read`)

- Only while the plugin is on. One calendar at each wake, the one waiting longest, so a slow site holds the other jobs up by one read at most. Every calendar added is read, shown or not.
- Due 6 hours after a good read; after a failure in 1 hour, then 6, then once a day until it works.
- `begin()` marks the row and counts the read as failed (`interrupted`) before anything is asked, so a read that took the app down with it waits longer each time, and two wakes at once make one read. Only the read that marked the row finishes it, and only for the address it read. Changing an address (`changeCalendar()`) sets `tried_at` null, `failures` 0 and `last_code` null, or the new one would wait out the old one's failure.
- A copy is replaced whole in one transaction, by a file read to its end. Any failure leaves the last good copy.
- Not audited (`NOT_AUDITED` in `tests/unit/audit-rows.test.ts`): the Health line holds the reads. What staff do to a calendar is audited, `outside_calendar.*`.

## On and off (`src/lib/settings/turn-integration.ts`)

- `turnOnIntegration()` and `turnOffIntegration()` are the core's, for any plugin of kind `integration`: they add and remove its key in `plugins.on` under that row's lock, audited `plugins.integration.on` and `.off`, with `Settings.Integrations.ReadWrite`. On is a row of Integrations' Calendars kind; off is on the plugin's own page. Off keeps every row.
- Integrations draws the manifest's `integration` (its words and its page's address). The Calendars kind is for outside calendars: a second plugin of kind `integration` that isn't a calendar needs a kind of its own there.

## The staff pages and presses (`staff.ts`; `/staff/settings/outside-calendars` and `/[id]`)

- Admin only (`Settings.OutsideCalendars.ReadWrite`). They name no family, so opening one isn't audited. The saved address is never sent to a page: the Change Drawer names its host, and a new address is typed whole.
- **A press that reads** (Find its events, Read it again) asks at once, outside any transaction, through `readAddress()` or `readCalendar()` in `job.ts`, then saves in one transaction with its audit row. `ask()` checks the address first (`googleFile()` turns a Google calendar's web page, `embed?src=`, plain or in base64, into its public file; `checkAddress()`), counts the press, then asks. An address refused as typed costs nothing and asks nothing.
- **Refusals.** An address refused as typed gets its own words (`TYPED`). Once anything was asked, every code of the fetch gets the same sentence, whichever check it was; only what the file was (not a calendar, too big, too many events) is told apart (`ASKED`). A new code falls to the common sentence. The audit log's `outside_calendar.refused` tells apart no more than the form does (`auditCode()`; the owner's decision of 2026-12-23): the host, with `not_read` for every code that gets the common sentence.
- **Limits** (`rate-limit.ts`): `outside_calendar_read`, once a minute by the calendar's id, and `outside_calendar_reads_club`, 20 an hour. A new calendar has no id yet, so Add counts against the club's alone. `CALENDARS_MAX` is 10, counted under an advisory lock. One read of staff's runs at a time in the process (`alone()`): a file and a thread each, 20 at once could take the app's memory. A press meanwhile is refused and counts nothing.
- **Off meanwhile**: Add and Change hold `plugins.on` as they save, and save nothing when the plugin was turned off while they read.
- **Change this calendar**: with no address typed, the name alone, asking nothing. A new address is read before it is saved, so families keep the old copy until it works. Nothing is saved when the address was changed meanwhile. The Drawer sends the name it opened with (`was`): a name left alone isn't written, so it never undoes another Admin's rename. The Drawer can't be closed while it reads.
- **Read it again** is the worker's own read (`readCalendar()`), so a failure counts as the worker's does and the last good copy stays. Not audited, as the worker's isn't. A calendar the worker is reading (`underWay()`) is left to it.
- **Leave out** goes by the whole title within one calendar, so it covers the events later reads bring. The page counts the others still to come with that title.
- Only a calendar that isn't shown can be removed; Stop showing keeps it, its copy and its left-out titles.
- A calendar added or removed is said on the page the press leads to (`?was=added`, `?was=removed`), in fixed words.
- The page shows the events from today on, 50 at a time (`?page=`).

## Health (`health.ts`)

- One line while the plugin is on: how many calendars were read in the last 6 hours (with a few minutes' grace for a turn), and in its notes each calendar whose last read failed, by name and host, with why in words and what to do (`WORDS`; the runbook's list is headed by the same words, so change both). It needs attention only when a calendar families see hasn't been read for 48 hours (`isLate()`, which is also the staff pages' "Can't be read": one rule, never two), and then leads to that calendar's page, or to the list when there are several. `docs/runbooks/health-warnings.md` says what to do.

## What families see (`shown.ts`, the slot `calendar.sources`)

- The slot (`src/plugins/types.ts`, `OutsideEvent`): `items({ from, to })` gives the events that touch those days, `one(key)` one event or null. It takes no family, parent or session, so a plugin can't keep or send one. The manifest fills it from `shown.ts`, which reads the stored copy alone, in one query with one condition (`shown()`): the calendar is shown (`shown_at`) and has been read, and staff haven't left the title out of it. It never reads the sealed address. `tests/unit/outside-calendars-shown.test.ts` holds its imports to the four it has.
- The core reads the slot in `src/lib/calendar/outside.ts` alone, through `calendarSources()` (`src/plugins/index.ts`: the plugins that are on), and only the Calendar page and the event's page import that (the same test). It is no part of `myCalendar()`, so nothing outside can reach Home's Coming up or a private calendar link. The family is used there only to answer nothing while its record isn't active.
- `outsideEvents()` catches each source's failure by itself: the others' events and the family's own dates are drawn, with "Other calendars can't be shown right now." above the calendar in both views. The log names the plugin and the kind of error, never its message, which could quote an event. `outsideEvent()` asks each source until one knows the key, and answers "failed" only when none knew it and one failed: the page then says the same line in place of Not found.
- A cancelled event stays until its last day has passed, then is gone from both views and its page, as a club event is. One with no title reads "No title".
- In the Agenda its second line starts "From [the calendar's name]"; in the Month its name comes last. How each is drawn is in `docs/agents/calendar.md`, "Events from outside calendars".
- **The event's page**, `/calendar/outside/[key]`, is the core's (not in the manifest's `pages`). Not found, the same way each time, for a key that is no event's, a calendar that isn't shown, a title left out, the plugin off and an inactive family. Its words are someone else's, so they are drawn as text alone: never make an address in them a link.
- No limit on how many events are drawn but the reading's own (2,000 dates a calendar); `tests/e2e/calendar.spec.ts` prints the size and time of one that large.

## Who may import what

- `fetch.ts`, `parse.ts`, `job.ts`, `health.ts` and `staff.ts` are staff and worker only (`STAFF_ONLY_IMPORTS`): a parent opening a page asks the outside nothing. `shown.ts` and `src/lib/calendar/outside.ts` are parent code (`PARENT_CODE_ELSEWHERE`), and `shown.ts` imports none of the five.
- The permission is `Settings.OutsideCalendars.ReadWrite`, Admin-only and the plugin's own.
- `limits.ts` is pure, so the client forms may import it.
