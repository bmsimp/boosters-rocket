# Outside calendars — design

**Status:** approved by the owner on 2026-12-21, with his answers in section 12. Every slice is built (issues #310, #404 and #421).
**Issue:** #264. The research behind it, with sources, is #257.
**Mock:** `design/mocks/outside-calendars/index.html` (the parent's Agenda, Month and an outside event; the staff's
Integrations row, Add a calendar, its preview and the list), with the real words.
**Builds on:** `2026-11-29-calendar-design.md` (this designs its section 10, "Later, as a plugin") and
`2026-11-28-accounting-plugin-design.md` (the plugin frame).

The idea in one line: an Admin pastes the address of a public Google or school district calendar once, looks at what
it holds, and from then on families see its events beside the club's, marked with that calendar's name.

## 1. What it is, and what it isn't

- It reads **public calendar files** (iCalendar, `.ics`). Google, Outlook, Apple and most school websites publish one,
  so there is one way in for all of them: no Google account, no key, nothing for a club to register.
- It is **one way**. The portal never writes to an outside calendar.
- It is **a copy**. The server reads each calendar every 6 hours and keeps what it found. A parent's page is drawn from
  the copy and never waits for, or causes, a read.
- An outside event is **not a club event**. It has no groups, no volunteer shifts, no email, no push and no reminder,
  and staff can't edit it. A last-minute change families must know about is still a club event or a message.

## 2. The plugin

`src/plugins/outside-calendars/`, key `outside-calendars`, name "Outside calendars", kind `integration`: the first
plugin of that kind.

- **Turning it on.** `turnOnAccounting()` handles accounting plugins only and `setStoreWhere()` stores only. A new
  core pair, `turnOnIntegration(key)` and `turnOffIntegration(key)`, adds and removes an `integration` plugin's key in
  `plugins.on`, under the same row lock, audited `plugins.integration.on` and `.off`, behind
  `Settings.Integrations.ReadWrite`. Any number of `integration` plugins may be on.
- **Off** means not there, as for every plugin: its page is Not found, its job doesn't run, no request leaves the
  portal, and families see none of its events. Its rows are kept, so on again brings the calendars back.
- **Settings.** A new kind on Integrations, **Calendars**, with one row. While it is off, the row has **Turn on**.

### The slot

`calendar.sources`, in `Slots` (`src/plugins/types.ts`):

```ts
/** Events from calendars outside the portal, the same for every family. It is never told who is asking. */
"calendar.sources": {
  items(ask: { from: string; to: string }): Promise<OutsideEvent[]>;
  one(key: string): Promise<OutsideEvent | null>;
};
type OutsideEvent = {
  key: string;            // stable from one read to the next; the last part of its page's address
  calendar: string;       // the name staff gave the calendar
  title: string; place: string; details: string;   // plain text
  startsOn: string; endsOn: string; allDay: boolean; startsAt: string | null; endsAt: string | null;  // the club's clock
  cancelled: boolean; readAt: Date;
};
```

The slot takes no family id, so its code can't use one or send one anywhere. `calendar.items` stays as it is: that slot
is for a family's own dates.

The core reads it in a module of its own, `src/lib/calendar/outside.ts`, which only the Calendar page and the outside
event's page call. It is **not** part of `myCalendar()`, because the private calendar link and Home's Coming up read
that too, and outside events belong in neither (section 3).

If the slot fails, the family's own dates are still drawn, with one line above them: "Other calendars can't be shown
right now." This differs from `calendar.items` on purpose. There, a missing due date would read as nothing due.

## 3. What parents see

- **Calendar, Agenda and Month.** Outside events sit among the rest by day. In words first: the Agenda's second line
  starts "From Westfield Schools"; a Month item ends "· Westfield Schools", and wraps so the name is
  never cut off. One look repeats it (the tertiary
  container), with "Other calendars" in the Month's key. Every outside calendar shares that look.
- **An outside event's page** (`/calendar/outside/[key]`, a core page): when, where, its details, and "From Westfield
  Schools, last read December 21, 6:00 am". No link from the file is made pressable. An unknown key, one of a calendar
  not shown, one left out, or the plugin off: Not found, always the same.
- **Not on Home's Coming up**, whose three lines are for what the family has to do or go to.
- **Not in the family's private calendar link.** A parent who wants the school's calendar on their phone can add it
  from the school, and would otherwise see each event twice.
- Every family sees the same outside events. There is no "who it's for" in this version.

## 4. What staff see

All on `/staff/settings/outside-calendars`, an Integrations page.

- **The list**: each calendar's name, where it is from (the host alone, "calendar.google.com"), when it was last read,
  and its state in words: **Shown to families**, **Not shown yet**, or **Can't be read**. **Add a calendar** is the
  page's main button.
- **Add a calendar**, a Drawer (`?add=calendar`): **Name families will see**, **Address of the calendar**, and **Find
  its events**. The press reads the calendar at once, and nothing is shown to families yet.
- **A calendar's page** (`/staff/settings/outside-calendars/[id]`): its next events as families would see them, and
  **Show to families** as the main button, with "Every family will see these events." beside it. Once shown:
  **Read it again**, **Change this calendar** (a Drawer), and **Stop showing this calendar** (a ConfirmDialog). A
  calendar that isn't shown can be removed (a ConfirmDialog); its copy goes with it.
- **Leave out.** Each row of the events has **Leave out**, which hides every event of that calendar with the same
  title: one press for a year of school board meetings. **Put back** undoes it. New titles show by themselves.
- **When the address can't be used**, the Drawer stays open, keeps what was typed and says what to do:

| What happened | Words |
|---|---|
| Google's secret address | "This is the calendar's secret address. In Google Calendar, make the calendar public, then copy its public address in iCal format." |
| Not an `https` or `webcal` address | "Paste the calendar's address. It starts with https:// or webcal://." |
| Can't be reached, not a public place, an error, too slow | "We couldn't read a calendar at that address. Check that it's public, then try again." |
| Something came back, but not a calendar | "That address opens a web page, not a calendar. Look for a link named iCal, Subscribe or .ics." |
| Over the size limit | "That calendar is too big to show here." |

A volunteer often has the Google calendar's web page and not its file. A pasted Google address holding a calendar's id
(`embed?src=`) is turned into that calendar's public file address.

## 5. Fetching safely

Every other service the portal calls is a known company or the club's own server. Here an Admin types any address on the
internet and the server fetches it. The risk is server-side request forgery: an address that leads the server into its
own private network (Postgres, Documenso, a cloud host's metadata address). The rules follow
[OWASP's guidance](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html)
for an app that must reach any outside address.

One module, `src/plugins/outside-calendars/fetch.ts`, makes every request, and nothing else in the plugin may.

**What it may reach**
1. `https` on port 443 only. `webcal:` is read as `https:`. An address with a user name, a password, another port, or an
   IP address in place of a name is refused, and so is the portal's own name (`APP_URL`).
2. The name is resolved to all its addresses, IPv4 and IPv6. **If any one is not public, the whole address is refused.**
   Not public: loopback, private, link-local (with `169.254.169.254`), carrier-grade NAT, multicast, reserved,
   documentation and unspecified ranges, IPv6 unique-local, and IPv6 forms that wrap an IPv4 address (mapped, NAT64,
   6to4). For IPv6 only `2000::/3` is allowed, less those.
3. **The connection goes to an address that was just checked**, never to a second lookup, which could answer
   differently. `node:https` takes a `lookup` function, so the check happens inside the connection, with the certificate
   still checked against the name. The built-in `fetch` has no such option without a new dependency. Node's
   documentation doesn't say whether `lookup` runs for an address that is already an IP, which is why rule 1 refuses
   those first.
4. Redirects: never followed by the client. Our code follows at most 3, each from rule 1 again.

**How much, how often**

| Limit | Value |
|---|---|
| Size | 2 MB, counted as it arrives and again as it unpacks; the read stops there |
| Time | 15 seconds in all, name lookup and redirects included |
| Calendars | 10 |
| How often | Every 6 hours, by the worker |
| After a failure | 1 hour, then 6, then once a day until it works |
| Staff's own press (Find its events, Read it again) | Once a minute per calendar, 20 an hour for the club |

A live check on 2026-12-21 found Google's US holidays at 121 KB and one district's calendar at 41 KB with 148 events, so
2 MB leaves room.

**What goes out**: a plain GET with a generic client name (`calendar-reader`) and `accept: text/calendar`. No cookie, no
referrer, no club or portal name, nothing about a family, and nothing kept from one read to the next. The other side
sees the server's own IP address, as any site it calls does.

**What staff are told**: section 4's words, never what came back and never which check refused it, so the form can't be
used to look around the server's network. The reason is kept as a short code for Health. The audit log
keeps one general reason for them all (the owner's decision of 2026-12-23).

## 6. Reading the file safely

- **The parser is a new dependency** (the owner's answer 1). Repeats, exceptions, moved single events
  and time zones are too easy to get wrong by hand.

| | `node-ical` 0.27.7 | `ical.js` 2.2.1 |
|---|---|---|
| Released | 2026-11-27 | 2025-08-08 |
| License | Apache-2.0 | MPL-2.0 |
| Brings with it | `rrule-temporal` and `temporal-polyfill` (already here) | nothing |
| Repeats | Works out a range of dates, with exceptions and moved events | A parser; more of the work is ours |
| Time zones | Named zones, and Windows' names mapped | From the file |

  **Chosen: `node-ical`**, pinned exactly. It can also fetch an address by itself; a test refuses any use of that.
- **A file can be built to do harm.** node-ical's own documentation warns that a rule repeating every second can make
  millions of events. So: rules that repeat by the hour, minute or second are skipped; a file with more than 5,000
  events is refused; at most 400 dates come from one repeating event and 2,000 from one calendar, soonest first, and
  staff are told when some were left off.
- **Never on the thread that serves pages.** The worker's jobs run inside the app's own process
  (`src/app/api/internal/worker/route.ts`), so a slow file would hold up every parent. The parse runs in a separate
  thread with a memory limit, ended after 10 seconds. Slice 1 proves this works in the built image before anything else
  is built on it.
- **Only these fields are kept**: the title (200 characters), place (200), details (2,000), start, end, whether it is
  cancelled, and its id. Attendees, organizers, attachments, alarms and links are dropped unread.
- **Text only.** Tags in the details are stripped to words, control characters and direction marks removed, and the rest
  is drawn as text: never HTML, a link, CSS or a header.
- **Times** become the club's clock (`clubToday()`'s zone). A time with no zone is read as the club's own. An all-day
  event stays on its day.
- **All or nothing.** A calendar's copy is replaced in one transaction, and only by a file that was read to its end.
  Anything else leaves the last good copy in place.

## 7. The tables

Both kinds are the plugin's, in its manifest; neither holds a QuickBooks id, so a change of company clears nothing.

- `outside_calendar`: name; the address, sealed (`secretBox()`, since a school's address may carry a token) and its host
  in plain text; `shown_at`; when it was last tried and last read; failures in a row and the last one's code; events
  found and left off; who added it.
- `outside_calendar_event`: the calendar, the event's key, and the fields of section 6. The key is a hash of the
  calendar's record, the event's id in the file and, for a repeating event, that repeat's original start, so an event
  keeps its page's address when it is renamed or moved. Covers last month to 12 months ahead, as the Month does.
- `outside_calendar_left_out`: the calendar and a title.

`outside_calendar_event` is a cache, replaced at each read; the other two are kept (`KEPT_TABLES`, with why for each).

## 8. Privacy

- Nothing about a family is read, stored or sent. The slot is never given one. A page with outside events still starts
  with `requireParentPage()`, and shows nothing to a family whose record isn't active.
- A parent opening a page causes no request to the outside, so the school or Google can't tell who looked, or when.
- Whatever the calendar's owner publishes, every family sees, within about 6 hours. That is why an Admin sees the events
  before showing them, why each is marked with where it came from, and why secret addresses are refused.
- The staff modules (the addresses, the fetch, the presses) join `STAFF_ONLY_IMPORTS`; the reader of the copy is parent
  code.

## 9. Permissions, audit and Health

- `Settings.OutsideCalendars.ReadWrite`, Admin-only, the plugin's own: it sends the server to an address and puts words
  in front of every family (the owner's answer 4).
- Audited in the write's transaction: `outside_calendar.add`, `.change`, `.show`, `.stop`, `.remove`, `.leave_out`,
  `.put_back`, naming the calendar and its host, never the full address. The worker's reads are not audited; Health
  holds them.
- **Health**, one line while it is on: "Outside calendars: 2 read in the last 6 hours." It needs attention when a shown
  calendar hasn't been read for 48 hours, with the way to its page. Families keep the last good copy meanwhile.

## 10. Tests that hold it

- **The fetch**, against local servers and a stubbed name lookup: every kind of non-public address, IPv4 and IPv6 and
  wrapped; a name with one public and one private address; a name that answers differently the second time; a redirect
  to a private address; a fourth redirect; a port, a password, an IP; a body over 2 MB, plain and compressed; a slow
  drip. Each is refused, and the refused server is shown to have had no connection.
- **What goes out**: the request's headers, byte for byte.
- **The parse**: rules by the second, 5,001 events, a file cut short, a web page, a thread ended at its limit with the
  app still answering; tags, control characters and long text; moved and cancelled repeats, a clock change, a Windows
  zone name, an all-day event.
- **Privacy**: `parent-isolation.test.ts` with the plugin on and off; an outside event never in either family's
  calendar link or on Home; a calendar not shown, and a title left out, Not found by its key.
- `plugin-off.test.ts`: off, no page, no job and no request. The manifest, boundary, page-guard and cleanup lists.

## 11. Slices

1. **The reading**: the fetch, the parse in its own thread, the tables, the worker's job, the Health line and the
   manifest, with nothing on any screen. It gets a security review of its own before it merges.
2. **Staff**: turning an `integration` plugin on and off, the Integrations row, Add, the preview, Show, Leave out, Stop
   and Remove.
3. **Parents**: the slot, Agenda, Month and the outside event's page.

Each is its own pull request. All three are the owner's to merge: a plugin, tables, a dependency and new screens.

## 12. The owner's answers (2026-12-21)

He approved the spec and the mock, and said yes to each recommendation:

1. **The dependency:** `node-ical`, pinned exactly.
2. **Leave out:** staff can hide events by title, so a district's board meetings don't bury the club's events.
3. **Where they show:** Calendar only, not Home's Coming up and not the family's private calendar link.
4. **Who may add one:** Admins only, since the server goes wherever the address says.

## 13. Not in this version

Private or secret calendars, signing in to Google, choosing which families see a calendar, a color per calendar,
turning an outside event into a club event, and email or push about one.
