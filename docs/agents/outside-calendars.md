# Outside calendars

What this covers: the plugin `src/plugins/outside-calendars/` (kind `integration`), which reads a school's or another public calendar safely and keeps a copy of its events. The design is `docs/superpowers/specs/2026-12-21-outside-calendars-design.md`. Built so far: slice 1, the reading alone. Nothing in the portal turns it on yet, nothing adds a calendar, and nothing shows on any screen but its Health line while it is on. The rules of `AGENTS.md` still apply.

## The address (`address.ts`) and the fetch (`fetch.ts`)

- An Admin types any address on the internet and the server goes there, so the danger is an address that leads the server into its own private network. `fetch.ts` makes every request, and nothing else in the plugin may (`tests/unit/outside-calendars-only-fetch.test.ts`, which also refuses node-ical's own fetching and any use of node-ical outside the thread).
- `checkAddress()` decides on the address as typed, and again on each redirect: `https` on 443 only (`webcal` is read as `https`), a whole name with a dot in it and no empty part ("127.0.0.1.." is one the parser turns into an IP address the second time), never an IP address however it is written, no user name or password, not the portal's own name (`APP_URL`), and not Google's secret address.
- `publicOnly()` is the `lookup` handed to `node:https`, so the address checked is the one connected to and there is no second lookup. One address that `isPublicAddress()` refuses refuses them all. Never move this check out of the connection, and never use the built-in `fetch` here: it has no such option.
- Redirects are followed by our own code, at most 3. The limits: 2 MB, counted as it arrives and as it unpacks, and 15 seconds in all, held by `fetchCalendar()` itself as well as by the connection, since the worker waits for its answer.
- What goes out is a GET with `user-agent: calendar-reader` and `accept: text/calendar`, and nothing else of ours: no club, portal or family.
- It answers `{ ok: false, code }`, a short code, never what came back. Slice 2's screens say section 4's words and never which check refused, so the form can't be used to look around the server's network. The code is for Health and the audit log.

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

## The tables (migration `0081_outside_calendars`)

- `outside_calendar`: the address is sealed (`secretBox()`, under `addressLabel(id)`), since a school's may carry a token; pages, Health and the audit log name the host alone. `failures` and `last_code` go together, by a check.
- `outside_calendar_event`: a cache. A timed event may have no end, and a title may be empty.
- `outside_calendar_left_out`: titles staff hide (slice 2).
- None holds a QuickBooks id, so a change of company clears nothing. All three are in `KEPT_TABLES`; removing a calendar takes the other two's rows with it.

## The worker's job (`job.ts`, `outside_calendars.read`)

- Only while the plugin is on. One calendar at each wake, the one waiting longest, so a slow site holds the other jobs up by one read at most. Every calendar added is read, shown or not.
- Due 6 hours after a good read; after a failure in 1 hour, then 6, then once a day until it works.
- `begin()` marks the row and counts the read as failed (`interrupted`) before anything is asked, so a read that took the app down with it waits longer each time, and two wakes at once make one read. Only the read that marked the row finishes it, and only for the address it read. Slice 2: changing an address must set `tried_at` null, `failures` 0 and `last_code` null, or the new one waits out the old one's failure.
- A copy is replaced whole in one transaction, by a file read to its end. Any failure leaves the last good copy.
- Not audited (`NOT_AUDITED` in `tests/unit/audit-rows.test.ts`): the Health line holds the reads. What staff do to a calendar is audited, `outside_calendar.*`, from slice 2.

## Health (`health.ts`)

- One line while the plugin is on: how many calendars were read in the last 6 hours (with a few minutes' grace for a turn), and in its notes each calendar whose last read failed, by name and host, with why in words and what to do (`WORDS`; the runbook's list is headed by the same words, so change both). It needs attention only when a calendar families see hasn't been read for 48 hours. `docs/runbooks/health-warnings.md` says what to do.

## Who may import what

- `fetch.ts`, `parse.ts`, `job.ts` and `health.ts` are staff and worker only (`STAFF_ONLY_IMPORTS`): a parent opening a page asks the outside nothing. Slice 3's reader of the copy will be parent code of its own.
- The permission is `Settings.OutsideCalendars.ReadWrite`, Admin-only and the plugin's own.
- The manifest's `settings` is null until slice 2 gives the plugin its page (`tests/unit/plugin-manifest.test.ts` allows that only for a plugin with no page).
