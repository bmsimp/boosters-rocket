# What to do when the Health page warns

**Health** under **Settings** in the staff menu (for Admins only, `/staff/settings/health`) has one line for each part of the portal, with a word for its state and
when it last worked. "Needs attention" or a red word means someone should look; "Off" or "Not set up" may be a choice.
Each entry below starts with the line's title and the words it shows.

Commands run on the server, in `~/booster-rocket/deploy`; add the `-f` files and `--profile` you start the
installation with. `docker compose ps` shows what is running, and `docker compose logs <name>` why something stopped.

## Database

- **The Health page doesn't open at all, or every page says something went wrong.** The portal can't reach its
  database. Run `docker compose ps`: `db` should say `healthy`. If it isn't running, `docker compose up -d` and
  `docker compose logs db`. A full disk stops Postgres: `df -h` shows it; remove old files you don't need (never the
  database's volume or the backups you still want).

## Worker

- **"The worker has never checked in"** or **"The worker has stopped checking in."** The worker wakes every minute to
  run the scheduled jobs; without it QuickBooks isn't refreshed, emails aren't sent and nothing is cleaned up.
  `docker compose ps` should show `worker` as `Up`. If not: `docker compose up -d worker`, then
  `docker compose logs worker`. "couldn't reach the app" there means the app is down: see the database line, and
  `docker compose logs app`.

## Daily clean-up

- **"Not yet run"** on a new installation is normal: it runs once a day.
- **"The last clean-up couldn't finish."** The worker tries again in 15 minutes. If it keeps failing, the note under the
  line has the reason; check the worker line too.
- **"The worker's sweep of expired passkey sign-in requests ... failed at its last try."** Besides the daily clean-up,
  the worker removes expired passkey sign-in requests at every wake, so that they never pile up beyond about five
  minutes' worth. Until a sweep works again they wait for the daily clean-up instead. It tries again each minute, and
  the line clears at the first sweep that works. If it stays, check the worker line and the database line, and
  `docker compose logs worker`.

## QuickBooks

- **"Not set up."** Nothing to fix until the club connects QuickBooks: [Intuit](intuit.md).
- **"Connected"** says how: "through Boosters Rocket" or "with the club's own Intuit app". Through Boosters Rocket, the
  **Boosters Rocket Connect** line below says how the relay answers.
- **"Not connected."** The portal is registered with Boosters Rocket, or the club's own Intuit app's keys are saved, but
  the connection was ended. An Admin reconnects: [reconnecting QuickBooks](quickbooks-reconnect.md#the-same-company).
- **"Needs attention"**, with one of these notes:
  - "The QuickBooks connection couldn't be refreshed" or "expires within 30 days": reconnect the same company.
  - "The last roster refresh failed": the note gives Intuit's reason. After a failed roster
    read, the worker waits 15 minutes before trying again; you can press **Refresh** on the Roster page after 5 minutes.
    Changes that need a fresh roster wait for a successful read, and the wait doesn't use up any of their tries. If it
    repeats, check that the Intuit app's keys
    are still valid on the developer site, then reconnect. A refresh only stores QuickBooks' customer list: it changes
    none of the portal's own families, students or sign-ins, so while it fails the portal goes on as it was, with
    families seeing their invoices as last read. (An older run may still give a reason that is the portal's own: "The
    parent sign-ins couldn't be brought up to date" (`reconcile_failed`), "The portal's own family and student records
    couldn't be brought up to date" (`app_records_failed`) or "The forms and volunteer places of a student who moved to
    another family couldn't be brought up to date" (`follow_up_failed`). A refresh no longer does any of those, so none
    can happen again.) Press **Refresh** on the Roster page once. If a refresh that isn't Intuit's fails the same way
    again ("The roster couldn't be saved", `save_failed`), that is a fault in the portal for whoever maintains it.
  - "The roster was read from another QuickBooks company than the one connected now, and nobody chose to switch to it,
    so it wasn't read. Disconnect QuickBooks, then connect the company the roster was read from, or choose Connect a
    different company first." (`roster_company`): the connection holds a different company from the one the portal's
    families came from, and no Admin asked to switch to it: it was stored before the portal refused that, or by hand.
    The portal reads another company only after a switch asked for on the switch page, and asks QuickBooks nothing
    meanwhile; the roster and every family's records stay as they were. **Settings**, **QuickBooks**, open
    **Disconnect**, **Disconnect QuickBooks**, then **Configure** and connect the first company again ([Reconnecting
    QuickBooks: The same company](quickbooks-reconnect.md#the-same-company)), or, to move to the other company, switch
    ([Connecting a different company](quickbooks-reconnect.md#connecting-a-different-company)).
  - "QuickBooks no longer offers customer types on this company's plan, so the membership shape can't be read. ..."
    (`no_customer_types`, also on Settings, QuickBooks and the staff home, each with a link to the membership shape
    step): QuickBooks refused the customer type query while it still read the customers, or answered that the company
    has no customer types at all while the shape names some. It happens when the company moves to a plan without
    customer types (a downgrade). Both shapes, Flat and Layered, go by customer types, so the portal can't tell whose
    customers are a family's. Nothing is cleared: the roster, the shape and every family's records stay as they were
    last read, and parents see their figures as last read. Turn customer types back on in QuickBooks (or move the
    company to a plan that has them), then press **Refresh** on the Roster page; if QuickBooks gave the types new IDs,
    **Settings**, **QuickBooks**, **Configure**, step 3: choose the shape again.
  - "The roster hasn't been refreshed from QuickBooks in more than 2 days": the worker isn't running (see Worker).
  - "The membership shape names a customer type QuickBooks no longer has": someone renamed or removed a customer type in
    QuickBooks. **Settings**, **QuickBooks**, **Configure**, step 3: choose the shape again.
  - "Changes waiting for QuickBooks (staff roster changes, parents' phones and mailing addresses, and volunteer buy-out
    invoices): N waiting to reach QuickBooks": changes staff made, a guardian's new phone or mailing address (a parent's
    sent on at the worker's next wake; a staff member's tried at once, and otherwise left for the worker about a
    minute later), or buy-out invoices a guardian asked for, that QuickBooks hasn't taken yet (it was busy or
    unreachable, or the worker hasn't woken since). They are tried again on their own, after 1, 5, 15 and 60 minutes,
    then every 6 hours. Nothing to do unless they stay.
  - "... stuck and waiting for someone to try them again or give them up on the Reconciliation page": a change failed
    8 times or for 24 hours, or QuickBooks may already have it. Open **Reconciliation** (the line's link). For each,
    look at the customer in QuickBooks, then **Try again now** if it isn't there, or **Give up** if it is (or isn't
    wanted any more). A stuck buy-out invoice: look in QuickBooks for an invoice whose private note reads "Booster
    Rocket buy-out" on that family or student. A stuck bill for a payment: the note reads "Boosters Rocket bill"; after
    **Give up**, the next **Check who to bill** finds its invoice if QuickBooks made it. The **Volunteer buy-outs** list on the same page shows each buy-out
    that needs a look (an invoice QuickBooks no longer shows, one on another customer, a student who moved, one
    QuickBooks refused); the treasurer sorts those out in QuickBooks.
  - "N changes are kept in the portal that QuickBooks didn't take": a rename, or a student added to a family, was saved
    in the portal, and didn't go through to QuickBooks. Each row says who stopped it: QuickBooks refused it (the name
    is taken there, or it wouldn't take it), the portal held it back because QuickBooks has another name than the one
    the two last agreed on (someone renamed it there, or an earlier change was given up) or has the customer inactive,
    or the portal couldn't send it (QuickBooks wasn't connected, or needed an Admin to connect it again). The portal
    keeps its own value; QuickBooks keeps what it has. Open **Reconciliation** (the line's link): each change is under
    "Not in QuickBooks, kept in the portal", with why and what QuickBooks has now. Decide which is right: **Send the
    portal's value** to put the portal's in QuickBooks (it reads QuickBooks first, and sends nothing if the name there
    changed again since the page was shown), or **Give up** to leave QuickBooks as it is. Renaming the record again on
    its family's page takes the place of the kept change and is compared with the same agreed name, so after a taken
    name, or a change that couldn't be sent, that rename is sent (a taken name's row offers no **Send the portal's
    value**: rename it to a free name instead); after a name someone changed in QuickBooks it is held back again until
    someone presses **Send the portal's value**. Once a kept change is given up, a later rename is held back while the
    portal's name before it and QuickBooks' differ, and listed here with **Send the portal's value**. A row whose
    customer QuickBooks has inactive, or that isn't on the roster, offers no press: give it up.
  - That some of the portal's requests "didn't answer as the portal expects", the last time an Admin ran **Check the
    portal's requests** (the line's link; Settings, QuickBooks). QuickBooks answered one of the portal's requests in a
    way the portal wasn't written for. Open the page: each such row says what it found and what it means for the club.
    That is a change to the portal for whoever maintains it; send them a picture of the page. The check changes
    nothing in the portal by itself. The line says when the requests were last checked. "haven't been checked against
    a company yet", "didn't finish" or "some of the changes weren't tried" needs nothing urgent. On an installation
    connected to the club's real books, run the check there when convenient (Settings, QuickBooks, **Check the portal's
    requests**): against the real books it only reads. The checks that make changes are run on a separate installation
    connected to an Intuit sandbox company, such as the proof-of-concept host, never by switching this installation's
    company: a switch ends every family's link to the books, and is for moving the club to other books for good. See
    [Reconnecting QuickBooks: Connecting a different
    company](quickbooks-reconnect.md#connecting-a-different-company).
- In any state, "Parents' phones and mailing addresses haven't been copied from QuickBooks into the portal yet": since
  the update that made a guardian's phone and mailing address the portal's own, the worker copies them once from each
  parent's own record in QuickBooks ([Updates: Parents' phones and addresses](updates.md#parents-phones-and-addresses)).
  The note says what the copy waits for, and the rest of this line says why:
  - "once an Admin connects QuickBooks", "once an Admin connects QuickBooks again" or "once QuickBooks is connected to
    the company the roster was read from": mend the connection as the entries above say.
  - "once the membership shape names only customer types QuickBooks has": **Settings**, **QuickBooks**, **Configure**,
    step 3: choose the shape again. The copy waits for the roster read made under the shape saved, which saving it
    starts.
  - "after the worker's next successful read of the roster": the worker reads it at once and then once an hour until
    a read works. If it says so for more than an hour, look at the last roster refresh's note above.
  - "when it next wakes": the read is done; the copy runs within a minute, and the note goes.
  Meanwhile parents see no phone or address of theirs and can type their own on their Family page, which the copy
  never replaces. The note goes once the copy has run.

## Boosters Rocket Connect

Shown only when the portal connects through Boosters Rocket, or has chosen to from the next Connect. It says how the
portal connects and at which address (`QBO_RELAY_URL`, `https://connect.boostersrocket.app` when it is unset), when the
connection was last renewed through it, and when Boosters Rocket last answered and last failed. It is read from what the
portal noted at each of its own requests (renewals, connects, the registration's check): opening Health asks Boosters
Rocket nothing. The worker renews the connection at least once a day, so while connected it is never more than a day old.

- **"Waiting for the id."** The portal's key is made and Boosters Rocket hasn't sent its id back yet, or it hasn't been
  saved. Email the address and public key from step 1 to support@boostersrocket.com if nobody has, then paste the id in
  ([Intuit: Connect through Boosters Rocket](intuit.md#connect-through-boosters-rocket)).
- **"Not used yet."** Registered, and nothing has been asked of Boosters Rocket since its answers were first noted.
  Normal until the first Connect.
- **"Answering."** Its last answer was a success.
- **"Needs attention"**, when the last request failed and none has worked since. Its note says what to do:
  - "Boosters Rocket didn't accept the portal's last request": it refused the portal's signature. Most often the
    server's clock is more than five minutes out: check it on the server (`date -u` against the real time), and set
    the server to keep time if it doesn't. If the clock is right, the portal id or key may no longer be what Boosters
    Rocket registered (a new key made, or the portal revoked): **Settings**, **QuickBooks**, **Configure**, step 1, **Check
    the registration**, then email support@boostersrocket.com.
  - "Boosters Rocket was busy at the portal's last request": it limits how often one portal may ask. The worker tries
    again at its next renewal; nothing to do unless it stays for more than a day.
  - "Boosters Rocket couldn't be reached at the portal's last request": the server must be able to reach Boosters
    Rocket's address over HTTPS. To try it from the portal's own container:

    ```sh
    docker compose exec app node -e "fetch('https://connect.boostersrocket.app/v1/portal/check',{method:'POST'}).then(r => console.log(r.status), e => console.log(e.cause?.code ?? e.message))"
    ```

    `401` means it can (an unsigned request is refused, as it should be). Anything else names what stopped it: look at
    the server's firewall and its outgoing connections, then wait for the next renewal.
  - "Boosters Rocket's answer to the portal's last request couldn't be read": the worker tries again; if it stays,
    email support@boostersrocket.com.
  While it fails, the QuickBooks line says the connection couldn't be refreshed. The connection stands until its
  refresh token expires (about 100 days), so there is time; once Boosters Rocket answers, the next renewal clears both.

## Every family's invoices

- **"Not running"** while QuickBooks isn't connected: it waits. Fix the QuickBooks line first.
- **"The last read of every family's invoices stopped part way."** It carries on 15 minutes later. The note says why it
  stopped; if it keeps stopping, look at the QuickBooks line.
- **"... finished more than 2 days ago."** It should run daily: check the worker line.

## Buy-out invoices

The check of each volunteer buy-out's invoice that follows the daily read of every family's invoices: a paid one is
marked paid, and one QuickBooks no longer shows, or shows on another customer, or whose student QuickBooks no longer
holds under the family, is flagged for the club.

- **"Not running"** while QuickBooks isn't connected, and **"Not yet run"** before the first daily read: nothing to do.
- **"The last check of the buy-out invoices stopped with an error."** The worker tries again a minute later. If it
  keeps saying so, look at `docker compose logs worker` and the worker line.
- **"... haven't been checked against it."** A read of every family finished more than 15 minutes ago and the check
  didn't follow it: the worker isn't running, or stopped part way through its wake. See the worker line.
- **"N buy-out invoices are flagged and waiting for the club."** Open **Reconciliation** (the line's link): each
  flagged buy-out names its family, requirement and amount. The treasurer looks in QuickBooks for an invoice whose
  private note reads "Booster Rocket buy-out". For a student QuickBooks holds under another family, or inactive, put
  the student back in QuickBooks if that was a mistake, or void the invoice there and close the buy-out. The flag goes
  by itself once a later check finds the invoice where it belongs, its student back under the family.

## Calls to QuickBooks

This line never warns, and there is nothing to fix. It shows about how many times the portal read the club's real books
in a way Intuit counts, in the last 30 full days and so far this month, with what most of those reads were for. Days and
months run on UTC, so near midnight "this month" can differ from the club's. Until 30 full days have been counted, it
says how many have. If counting began this month, the month's figure starts then too. The portal can miss a few seconds
of calls when its server restarts, and it leaves out calls that got no answer, which Intuit may still have counted, so
Intuit's own count decides. Changes sent to QuickBooks and calls to a sandbox company aren't included.

## Outside calendars

Shown only while the Outside calendars plugin is on. The worker reads each calendar every 6 hours and keeps a copy, and
families see the copy. After a failure it tries again in 1 hour, then in 6, then once a day.

- **"None yet"**: it is on, with no calendar added.
- **A note about a calendar** is about its last read alone, and clears by itself at the next one that works. Nothing needs
  doing on the first day.
- **"Needs attention"**: a calendar families see hasn't been read for over two days. The line names it and says when it
  was last read; if it was ever read, families still see that copy. **Open this calendar** leads to its page, where
  **Read it again** tries at once and **Change this calendar** takes a new address. Its note says why:
  - "There is no site at its address", "Its site has no calendar to give at its address", "Its address opens something that
    isn't a calendar", "leads from place to place", "leads somewhere the portal doesn't go", "sends it in a way the portal
    can't read", "isn't open to everyone on the internet": the calendar has most likely moved. Open the school's site, find
    its iCal or Subscribe link, and use that address.
  - "Its address is a secret one": in Google Calendar, make the calendar public and use its public address in iCal format.
  - "Its address is this portal's own": use the address of the calendar itself.
  - "Its site couldn't be reached", "took too long to answer", "Only part of it arrived": if several calendars say it,
    check that this server reaches the internet. If only one does, ask whoever runs that calendar whether its site is working.
  - "It is over 2 MB", "more than 5,000 events", "more than 20,000 dates", "takes too long to read", "takes too much memory
    to read": ask whoever runs it for a smaller calendar, such as one school's in place of the whole district's.
  - "The portal can't make sense of it": ask whoever runs it to check the calendar.
  - "The portal can't open its saved address": `SETTINGS_ENCRYPTION_KEY` was changed without keeping the old one. Put the
    old key back as `SETTINGS_ENCRYPTION_KEY_PREVIOUS`, or give the calendar's address again.
  - "The last read didn't finish", "Something went wrong in the portal": wait a day. If it stays, tell whoever maintains
    the portal.

## Stripe

Shown only while the club's store is in Stripe, Stripe Tax is on and Stripe says its tax setup isn't finished. There is
no line when all is well, when Stripe doesn't answer within 3 seconds, or when the club's Stripe key can't read the tax
setup, which Stripe's card on Settings, Store says.

- **"Needs attention"**, "Stripe can't work out sales tax, so families can't check out.": press **Open Settings, Store**,
  then **Open tax setup in Stripe** on Stripe's card. Finish what Stripe asks for, often the club's address, and press
  **Check again**. To let families check out meanwhile, press **Turn off Stripe Tax**: orders then carry no sales tax,
  so ask the treasurer first.

## Outgoing mail

- **"Not set up"** or **"Not tested."** Parents can't sign in: they can't get password links or sign-in codes. **Settings**, **Outgoing mail**: save the
  settings and **Send test email** ([outgoing mail](mail.md)).
- **"Tested, but the last email failed."** Until a send works again, parents aren't sent sign-in codes, password links or welcome emails. The note has the mail service's reason. The usual ones: a changed or expired
  password (enter it again under **Outgoing mail**); for Microsoft 365, the mailbox renamed, or the app's permission removed
  (run the mail script again, [outgoing mail](mail.md#the-portal-microsoft-365)). Send a test email after the fix.
  If the line comes and goes while other emails arrive, the mail service is rejecting one email, not all of them. The
  portal sets that one aside and tries it again, and after three tries that failed while other mail went it gives up on
  it. With no other mail to go by, it waits and is tried every hour. A club message's page names the address and the reason; an event's page and Store orders say an email failed.

## Email words

Shown only while the club's own words for one or more emails have been set aside.

- **"Needs a look"**: an update of the portal changed some emails (what they can say, or the parts the portal always
  writes), so the words the club saved for them no longer fit, and those emails are sent with their default words
  until someone looks. Nothing is lost: the club's words are kept. **Open emails** goes to **Settings**, **Emails**,
  where each such email reads "Needs a look". Open it and either put the words right and press **Save the email**, or
  press **Use the default words**. The line goes once no email needs a look.

## Volunteer reminders

The emails the worker sends the day before each volunteer shift, and 14 and 3 days before a volunteer due date, from
9:00 on the club's clock.

- **"Off"**: parent sign-ins are off, so no reminder goes. **"Waiting for mail"**: outgoing mail isn't set up and
  tested yet; see the Outgoing mail line.
- A note that **the nudges before a volunteer due date wait until welcome emails are switched on**: by choice.
  **Settings**, **Parent sign-ins** switches welcome emails on when the club is ready to email families.
- **"N volunteer reminders couldn't be sent at the last try."** Each is tried again after 15 minutes while it is still
  the day for it. Look at the Outgoing mail line, which has the mail service's reason. The line keeps saying so until
  a reminder goes through.
- **"The last try to send volunteer reminders stopped with an error."** The worker tries again a minute later. If it
  keeps saying so, look at `docker compose logs worker`.

## Volunteer waitlist

The worker's look, every minute, at the full shifts people wait for: it gives a place that opens to the next in line,
and near the shift emails everyone waiting instead.

- **"Off"** or **"Waiting for mail"**: volunteering is marked coming soon, parent sign-ins are off, or outgoing mail
  isn't set up and tested. Nobody is given a place they can't be told of; a place that opens is anyone's until then.
- **"N waitlist emails couldn't be sent at the last try."** Each is tried again after 15 minutes, until the shift
  starts. Someone given a place holds it meanwhile. Look at the Outgoing mail line, which has the mail service's reason.
- **"The last look at the waitlists stopped with an error."** The worker tries again a minute later. If it keeps
  saying so, look at `docker compose logs worker`.

## Forms (Documenso)

This line is here only while Documenso is turned on, under **Settings**, **Integrations**.

- **"Not set up."** Parents can't sign a form that has a Documenso template; forms signed in the portal are not affected. [Documenso](documenso.md).
- **"Not checked."** Saved, but no call has worked yet: **Settings**, **Forms (Documenso)**, **Configure**, **Check the
  connection**.
- **"The last call to Documenso failed."** Parents can't open a form to sign. The note gives the reason in words:
  - "couldn't be reached" or "took too long": `docker compose ps` (is `documenso` `healthy`?), then
    `<DOCUMENSO_URL>/api/health` from a browser. If both look fine, the machine can't reach its own address: run the
    two checks in [the first installation, step 5, item 5](first-install.md#5-the-first-start);
  - "refused the API token": the token was deleted, or the forms account was removed or disabled in Documenso. Make a
    new token as the forms account and paste it under **Settings**, **Forms (Documenso)**.
- **"The saved API token can't be opened with this server's encryption key."** `SETTINGS_ENCRYPTION_KEY` in
  `deploy/.env` isn't the one the token was saved with (often after a restore). Put back the right key, or enter the
  token again under **Settings**, **Forms (Documenso)**.
- **"... signed forms are waiting too long to be finished"**, with the note "signed by everyone more than an hour ago
  and Documenso still hasn't finished the signed copy". Documenso seals a form after the last signature, in the
  background. Check `<DOCUMENSO_URL>/api/health`: a certificate problem shows there (the file or passphrase in `.env`
  doesn't match, or the certificate expired: [renewing it](documenso.md#renewing-it)). If a timestamp service is set
  (`DOCUMENSO_TIMESTAMP_AUTHORITY`), it may be down.
- **"Evidence waiting: N signed forms haven't had the signed copy and its record kept yet."** Normal for a few minutes
  after a form is completed: the worker fetches the sealed PDF, certificate and audit log a few at a time.
- **"... waited more than an hour for the signed copy to be kept."** The worker can't fetch them: check that Documenso
  answers (the line above) and that the worker runs.
- **"... signed forms can't be filed while QuickBooks is connected to a company other than the one the roster was read
  from"**, with the note "N signed forms can't be filed yet". Not a Documenso problem: while QuickBooks is connected to
  another company the portal can't look up which QuickBooks customers a form was signed for, so it keeps nothing and
  asks Documenso nothing for it. It shows only for a moment at a switch of company, between the new connection being
  stored and the earlier company's records being cleared, or while a connection to another company stored with no
  switch asked for (`roster_company` above) stands: if it stays, look at the QuickBooks line on this page, and either
  let the next roster refresh finish the switch or disconnect and connect the company the roster was read from. The form stays signed in Documenso. The worker tries again on its own schedule, which
  after a few failed tries is every three hours, so the line can stay for up to that long after the right company is
  connected: it counts by each form's last try. A family or student with no QuickBooks link is no warning: its signed
  form is kept like any other, with no QuickBooks number.
- **"... came back from Documenso with a different file than the one kept."** The portal keeps the first copy and
  wrote `forms.evidence.mismatch` in the audit log. Tell the board: a signed document should never change. Keep the
  backups from before that date.
- **"No webhook secret is made"**: Documenso can't tell the portal at once when a form is signed; the portal still asks
  every few minutes. Make one under **Settings**, **Forms (Documenso)** and paste it into Documenso's team webhooks
  ([Documenso, part 3](documenso.md#3-connect-documenso-to-the-portal)).
- **"N form requirements of the current season aren't written yet"**: write the form's words, or attach its Documenso
  template, on each requirement's page.

## Staff sign-in

Shown once Microsoft or Google is set up for staff, or while portal sign-in (a passkey, or a password and an
authenticator app) is on. "Working" says how staff can sign in, and when the Microsoft certificate expires.

- **"1 person has 1 staff passkey made at another web address, so it doesn't work now."**, or the same with more people or
  passkeys. A passkey works only at the address it was made at, and `APP_URL` has changed since. What follows says who needs help:
  - **"They have another way in."** or **"Each of them has another way in."** The line stays "Working". They sign in
    another way, and on **Your account** add a passkey at this address and remove the old one.
  - **"They have no other way in."**, **"None of them has another way in."**, **"1 of them has no other way in."** or
    **"... of them have no other way in."** The line says "Needs attention". **"Settings, Staff shows who"**: those
    rows start "Can't sign in now", and **Open staff settings** opens them. A row that says a backup code still works needs
    no reset if the person has one left. For the others, call each one back, then reset their sign-in
    ([after a change of the portal's address](staff-sign-in.md#after-a-change-of-the-portals-address)).
  - If the address in `APP_URL` is a mistake, put the right one back instead: the passkeys made there work again.
- **"Staff can also sign in with a passkey, or a password and an authenticator app."** Beside one of the warnings below:
  portal sign-in is on, and that warning doesn't touch it. With old passkeys as well, the line shows
  both, and its button opens the sign-in settings. The passkeys are still put right on **Settings**, **Staff**.
- **"Microsoft: the certificate expires ..."** or **"... expired ..."** It has 30 days or less left, or has expired. Once it expires, nobody can
  sign in with Microsoft, and if the portal sends email through Microsoft 365, its email stops too. **Open sign-in
  settings**, then **Replace certificate**: download the new one, add it to the app in Entra, and press **Check and
  switch**. If the line says a replacement is ready, start at the download. Every active Admin is also emailed 30 and 7
  days before.
- **"Google: the client secret expires ..."** Make a new client secret in Google's console and save it in the sign-in
  settings.
- **"... can't be read with this server's encryption key."** `SETTINGS_ENCRYPTION_KEY` in the env file isn't the one it
  was saved with, usually after a restore. Put the old key back, or replace the certificate (or enter the secret again).

## Parent sign-ins

- **"On"**, with "Parents sign in with their email and password, and on a device the portal doesn't know yet, a code
  sent to their email." Nothing to do. That sentence is the Standard level's way for a guardian with no passkey or
  authenticator app: one who has either is asked for it instead, never for an emailed code, and at Strict nobody is
  sent one. The line doesn't say the level; **Settings**, **Parent sign-ins** does, under **Sign-in level**. While the club has
  Google or Microsoft on for parents it adds that a connected account works in place of the password.
- **"Needs attention"**, with "Google for parents: ..." or "Microsoft for parents: ...". The app parents sign in with
  is about to expire, has expired, or can't be read with this server's key; a parent who uses it has to sign in another
  way. The button beside it opens its page: **Configure**, and enter a new secret or replace the certificate.
- **"Off"**. No parent can sign in, not even a guardian staff have just added: the parent door stays closed until an
  Admin switches sign-ins on. It is a choice: **Settings**, **Parent sign-ins** switches them on (once outgoing mail works: QuickBooks plays no part in who can sign in). Reconnecting the same
  QuickBooks company leaves them as they are, and so does a switch to a different company: it ends only each family's
  link to the books.
- **"Needs attention"**, with "The latest sign-ins have no address: the proxy in front of the portal doesn't send the
  header ...". `CLIENT_IP_HEADER` in `deploy/.env` names a header your proxy doesn't set. Find the one it does set
  ([a proxy of your own](first-install.md#a-proxy-of-your-own)), put it in `.env`, and `docker compose up -d app`.
  With this installation's own proxy it is `x-forwarded-for`. Until it is mended, no limit per address works: the
  portal's sign-in limits that count by address are skipped, and the caps the sign-in library keeps on each sign-in
  request (a passkey sign-in's first request among them, which any visitor may make) count every visitor together, so
  one stranger sending many requests can make every parent wait a minute to sign in. The expired passkey requests
  don't pile up: the worker deletes them at every wake, so there are never more than about five minutes' worth.
- A note, with the line still **"On"**: "Visitors' addresses aren't recorded, because CLIENT_IP_HEADER is none: the
  audit log shows no address, and sign-ins have no limit per address." It is what `CLIENT_IP_HEADER=none` in
  `deploy/.env` means, and it is meant only for an installation where no proxy says who the visitor is. Behind any
  proxy, put the header it sets in `.env` instead (as in the warning above) and `docker compose up -d app`: without
  it, one stranger trying many passwords is stopped only by the limits per address typed and per device.
- **"Needs attention"**, with "Welcome emails are waiting because mail is failing: ...". The last welcome email (or
  link to choose a password) the worker tried to send failed, so until one goes it tries one person a minute instead of
  five, and the people counted wait their turn. Mend the mail first: the [Outgoing mail](#outgoing-mail) line, and
  [outgoing mail](mail.md). The first welcome that goes clears it, and the rest go out five a minute again. Only
  people who can sign in now are counted, and the note shows only while the mail settings are tested: with settings
  saved and not tested the worker sends nothing, and the Outgoing mail line says "Not tested".
  - **A mail server that refuses to relay** (to every outside address: "Relay access denied", "Unable to relay", a
    sending account that may not send to other domains) shows this note, and the Outgoing mail line says "Needs
    attention" with the error, `EENVELOPE` and the server's code. The test email may have gone to an address the
    server delivers itself. Mend the mail settings or the account at your mail provider so it may send to any address,
    send a test email to an outside address, and the welcomes go again. While this note shows, nobody the worker
    tries is held back a day for being refused, so the welcomes start again within a few minutes of the mail working.
  - **One address the mail server refuses** (a mailbox that doesn't exist, or one that is full) is not mail failing
    and doesn't show this: the others still go, that person's `parent.welcome.failed` row in the audit log says
    `recipientRefused`, and the worker tries them again a day later, not every fifteen minutes. If two or more are
    refused in one wake and nobody is sent to, the portal takes it for the mail failing and shows this note. Check the
    address with the family; once it is right, **Resend welcome email** on their page sends at once.
- **"Needs attention"** (or a note on **"Off"**), with "N passkeys of N people were made at an address other than the
  portal's address now, so they no longer work. An Admin can remove them under Settings, Parent sign-ins." The
  portal's address (`APP_URL`) has changed since those passkeys were made, or a passkey was added and never finished
  recording. The sign-in page still asks those parents for them and never emails them a code. First make sure `APP_URL`
  is the address families use now (a mistyped one would leave every passkey behind); then open **Settings**, **Parent
  sign-ins** (the line's link) and use **Passkeys from an earlier address**: one press removes them all, and the box
  says beforehand what each parent meets next ([after a change of the portal's
  address](resetting-a-parents-sign-in.md#after-a-change-of-the-portals-address)). The note goes once none is left.

## Password breach check

When a parent chooses a password from a set-up or reset link, the portal asks Have I Been Pwned's Pwned Passwords
service whether it has appeared in a known data breach. Only the first five characters of a hash of the password leave
the server; the password itself never does.

- **"Not used yet."** No parent has chosen a password yet. Normal until the club starts sending set-up links.
- **"Needs attention"**, with "The Pwned Passwords service didn't answer the last time a parent chose a password". The
  passwords chosen since then were taken without the check: the portal never stops a parent for it, and each one's
  audit row says it wasn't checked. The note says why: no answer within 3 seconds, the service couldn't be reached, or
  its answer couldn't be read. The server must be able to reach `https://api.pwnedpasswords.com` over HTTPS. To try
  it from the portal's own container:

  ```sh
  docker compose exec app node -e "fetch('https://api.pwnedpasswords.com/range/00000').then(r => console.log(r.status), e => console.log(e.cause?.code ?? e.message))"
  ```

  `200` means it can. Anything else names what stopped it: look at the server's firewall and its outgoing connections.
  The line says **"Working"** again once a parent chooses a password and the service answers.

## Payment and checklist reminders

- **"Off."** Families are emailed 14 days and 3 days before a required payment, checklist item or question, or a lent piece, is due
  only while parent sign-ins and welcome emails are both switched on: **Settings**, **Parent sign-ins**. It is a choice, the
  Admin's sign that the club is ready to email families.
- **"Waiting for mail"**: outgoing mail isn't set up and tested, so no reminder goes; see the Outgoing mail line.
- **"It hasn't looked yet."** Normal on a new installation, or before 9:00 club time on the first day: the worker looks
  each day from then. If it stays that way, check the worker line.
- **"The last reminder email couldn't be sent."** The worker tries it again 15 minutes later, while it is still the day
  to send it. Look at the outgoing mail line: its note has the mail service's reason.
- A payment's reminder says the amount only from figures QuickBooks gave within the last few minutes, so most say
  "Not paid yet" and point to the Payments page. No reminder goes for a payment whose figures are more than 2 days old,
  or that has no invoice yet: check the "Every family's invoices" line if families say they weren't reminded.

## Notifications

Parents who turn notifications on (on the Display page) are told on their phone or computer of club messages, due
dates and shifts. The line counts the devices with notifications on, those waiting to go, and, in the last day, how
many were sent, how many tries failed and how many devices that no longer exist were removed.

- **"Not ready."** The portal's notification keys aren't made yet. Normal on a new installation until the worker's
  first wake, or until setup finishes; the worker makes them at its next wake. If it stays, check the worker line.
- **"Needs attention"**, "The portal's notification keys were sealed with a settings key it no longer has": the
  `SETTINGS_ENCRYPTION_KEY` in the env file was changed without keeping the old one. Put the old key back as
  `SETTINGS_ENCRYPTION_KEY_PREVIOUS` and restart (`docker compose up -d app worker`): at its next wake the worker seals
  the keys again under the new one. If the old key is lost, whoever maintains the portal removes the setting `push.vapid` and every row of
  `push_subscription`; the worker makes new keys at its next wake, and parents turn notifications on again.
- **"Needs attention"**, "More notifications failed in the last day than went through" (at least 5 failed tries; a
  single device failing now and then doesn't raise it): the server can't reach
  the push services (Google's, Apple's, Mozilla's, Microsoft's) on the internet, or they refuse the portal. Each is
  tried again after 1, 5, 30 and 120 minutes, then dropped; nothing else in the portal waits for it. Check that the
  server reaches the internet, and `docker compose logs app`.
- **Old devices removed** is normal: a phone was reset, the app removed, or notifications turned off
  in the phone's settings, and the push service said so. That device is sent nothing more.

## Students' health details

Here only while the club keeps them (Settings, **Student health details**), or while the worker's last look failed.

- **"Needs attention"**, "... can't be opened with this server's encryption key": the `SETTINGS_ENCRYPTION_KEY` in the
  env file was changed without keeping the old one. Put the old key back as `SETTINGS_ENCRYPTION_KEY_PREVIOUS` and
  restart (`docker compose up -d app worker`): the worker seals them again under the new one within a minute. If the old
  key is lost, those families must write theirs again: their page says so.
- **"Needs attention"**, "The last look at students' health details stopped with an error": they may not be deleted on
  the club's date. If it stays, `docker compose logs worker`. An Admin can delete them all at any time with **Turn off
  student health details**.
- **"Not run yet."** Normal for a minute after an update. If it stays, check the worker line.

## Last backup

- **"None recorded."** No backup has reached the portal. Take one now: **Back up now** on Settings, Backups, or
  `docker compose run --rm backup --now`. If the backup service line says it isn't answering, see
  [Backup service](#backup-service) ([backups](backups.md)).
- **"Needs attention"**, "The last backup is more than 2 days old." The nightly backup stopped working:
  `docker compose logs backup` has the reason (exit code 3, a database didn't answer; 2, the folder or a setting is
  wrong; 4, the backup failed and nothing was kept). If the host's own scheduler runs the backups, check its log.
- **"Documenso's database wasn't part of this backup"**: normal without Documenso
  ([backups](backups.md#what-a-backup-is-and-what-else-to-keep)). With forms signed in Documenso, it means
  `DOCUMENSO_DB_PASSWORD` is empty in `deploy/.env` and this server has no `documenso` database, or the backup ran from
  somewhere else: if Documenso keeps its database on another server, back it up there.

## Backup service

- **"Not answering"**, "hasn't answered yet": the installation runs a `backup` service older than Settings, Backups,
  or none. Update it ([updates](updates.md)); the new `deploy/compose.yml` runs `scripts/backup-agent.sh`.
- **"Not answering"**, "has stopped answering": `docker compose ps` should show `backup` as `Up`, and `docker compose
  logs backup` says why not (a database that doesn't answer, a folder that can't be written). `docker compose up -d
  backup` starts it again.
- **"Low on space"**: less than 2 GB is free where the backups are kept (`BACKUP_DIR`). Free some space on the
  machine, or keep fewer backups (Settings, Backups, **Change the schedule**).

## Off-site copies

Shown only while off-site copies are on ([backups](backups.md#off-site-copies)).

- **"None yet"**: they were just turned on; the next backup is copied.
- **"Needs attention"**, "The last copy to off-site storage failed": press **Test the connection** on Settings,
  Backups. Its answer says whether the storage refused the key, has no such bucket or couldn't be reached. A new
  key is entered with **Change off-site storage**.
- **"Needs attention"**, "No backup has been copied off-site for more than 2 days": the backups themselves stopped
  (the lines above), or the worker isn't running (its line).

## Version

- Says which version is running and the commit it was built from. After an update it should name the new version
  ([updates](updates.md)). "A development copy that was never built" means the portal isn't running from an image.
