# Before the first family: the checks only a person can make

Everything the portal can check by itself is checked by its tests. What is left needs a person: a real phone, a real
QuickBooks company, a real Documenso, a lawyer, Intuit. This runbook gathers all of it in the order you would do it,
from the first push to the day the welcome emails go out. Each item is one thing to do, what you should see when it
works (**Pass**), and what to do when it doesn't (**If not**). Write the date and what you saw in the
[Results](#results) table at the end; a "no" is as useful as a "yes". A check that a test now makes keeps its number
and names the test: there is nothing to do for it.

Words in `<angle brackets>` are yours to fill in. Anything in `monospace` is typed exactly. "Settings, QuickBooks"
means: open **Settings** in the staff menu, then **Integrations** in its list on the left (on a phone, the list is the first screen), then **QuickBooks Online**. Staff, Roles, the audit log and Health are in that list too. Where a screen no longer matches
what is written here, trust the screen and note it.

The other runbooks: [a first installation](first-install.md), [Intuit](intuit.md), [outgoing mail](mail.md),
[Documenso](documenso.md), [backups](backups.md), [updates](updates.md), [restore](restore.md),
[reconnecting QuickBooks](quickbooks-reconnect.md), [Health page warnings](health-warnings.md),
[letting staff back in](staff-sign-in.md), and the record of the
proof of concept, [its own runbook](poc-linuxdev.md).

## 1. Push, and deploy to the proof-of-concept host

The portal is on GitHub, CI runs on every pull request, and the proof-of-concept host has been deployed to. The
[Results](#results) table says which of these items are done. The proof-of-concept host is the server its own runbook
describes; it runs the portal with an Intuit sandbox company and the club's Microsoft 365 mail, but no Documenso.

1. **Push the branch `parent-portal` and open a pull request into `main`.** CI runs on a pull request.
   **Pass:** every job finishes green, `test` and `image` among them, and the `checks` job's "Unit and integration
   tests" step ends with a summary that counts every test file as passed (`Test Files  <n> passed (<n>)`).
   **If not:** open the failing step and copy its last screen of output to whoever maintains the portal. A test that
   failed only with a timeout is worth one "Re-run failed jobs" before anything else. The backup test runs Postgres's
   tools inside the database service's own container (`.github/workflows/ci.yml` says why); if it can't, its message
   says what it looked for.
2. **Merge the pull request into `main`.** The proof-of-concept host deploys whatever `main` holds.
   **Pass:** `main` on GitHub shows the merge. **If not:** resolve what GitHub says blocks it, then merge.
3. **Get the host's env file ready before the deploy.** On the host, `~/booster-rocket/.env.poc` needs an `APP_URL`
   line with the portal's address (the new deploy script refuses without one), and the user who deploys must be able to write
   to `~/booster-rocket-backups` (or set `BR_BACKUP_DIR` to a folder they can).
   **Pass:** `grep APP_URL ~/booster-rocket/.env.poc` prints the line, and `ls -ld ~/booster-rocket-backups` shows the
   deploying user as owner (or the folder doesn't exist yet). **If not:** add the line; `mkdir ~/booster-rocket-backups`.
4. **Deploy** as section 8 of [the proof of concept's runbook](poc-linuxdev.md#8-deploy) says, but first bring the
   deploy script itself up to date and take one backup by hand. The copy on the host is older than the backup step and
   the `APP_URL` check, and `deploy.sh` updates itself during its own `git pull` while the old copy keeps running: run
   as it stands, it would migrate the database (every migration since the host last deployed) with no backup first.
   ```bash
   cd ~/booster-rocket
   git pull --ff-only
   scripts/backup.sh ~/booster-rocket-backups
   scripts/poc/deploy.sh
   ```
   The hand-run backup ends with a line saying it was kept; stop there if it doesn't. From this run on, the deploy
   backs up the database before it migrates.
   **Pass:** the last line is `Deployed <short commit>.`, the exit code is 0, and a new `booster-rocket-<time>.dump`
   is in `~/booster-rocket-backups`. **If not:** the exit code says why (the table in that section): 2 refused, 3
   migrations failed, 4 the app didn't become healthy, 6 `git pull` failed, 7 the build failed, 8 the backup failed
   (nothing was migrated and the running app wasn't touched).
5. **Open the Health page** (`/staff/settings/health`, Admin: **Settings** in the staff menu, then **Health**).
   **Pass:** **Version** names the commit just deployed; **Worker** says it woke within the last minute; **Last
   backup** shows the deploy's backup (it also says Documenso's database wasn't part of it: this host has none); the
   address box says the browser reached the portal at its own address.
   **If not:** [Health page warnings](health-warnings.md) has one entry for each line.
6. **Give the host a nightly backup.** As the deploying user, `crontab -e` and add:
   ```
   0 3 * * * cd "$HOME/booster-rocket" && scripts/backup.sh "$HOME/booster-rocket-backups" >> "$HOME/booster-rocket-backup.log" 2>&1
   ```
   Copy `~/booster-rocket-backups` and `.env.poc` somewhere off the server, as [backups](backups.md) says.
   **Pass:** the next morning there is a new dump and **Last backup** says "Recent". **If not:** the log file says why
   (exit 2 a setting or the folder, 3 the database didn't answer, 4 the backup failed).
7. **Restore one backup into a scratch database, once,** so a restore has been carried out on real data:
   `scripts/restore.sh ~/booster-rocket-backups/<newest booster-rocket file> booster_restore_check`, then remove it:
   `docker exec booster-rocket-db-1 psql -U booster -d booster -c "drop database booster_restore_check"`.
   **Pass:** it says `Restored ... (<number> tables ...)`. **If not:** its message and exit code (2 refused, 3 the
   server couldn't be reached, 4 the restore failed and nothing was changed).
8. **Run checks 18 to 24** of [the proof of concept's checklist](poc-linuxdev.md#9-the-test-checklist): who can sign
   in, an edit in QuickBooks that changes no sign-in, blocking and welcome emails. They need edits in the Intuit sandbox
   and a mailbox you can read. Since the portal keeps its own list of each family's guardians, a parent in QuickBooks
   is given no sign-in by it: the host's guardians are the ones it already holds and those staff add on a family's
   page (under **Families**, the **Portal sign-ins** box, **Add guardian**, as in part 6, step 3).
   **Pass:** each step does what its line says; add a row for each to that runbook's Results table.
   **If not:** note the step and what you saw; that runbook's Troubleshooting table covers the usual causes.
   **Check 25, a second sandbox company, is a switch of company and back, walked by a person on the host** (only the
   host has Intuit): make a second sandbox company on the developer site, then follow check 25 in that runbook, which
   switches to it ([reconnecting QuickBooks](quickbooks-reconnect.md#connecting-a-different-company)) and then back to
   the first sandbox company as a second switch, the one part 2 needs, with every family linked again on Accounting
   links. Take the host's backup first.
   **Pass:** after the first switch, every family is still on the portal unlinked, a test parent still signs in and
   reads that payments aren't connected, and Reconciliation lists the unpaid buy-outs ended; after the second, Roster
   lists the first sandbox company's families again, linked, and a test parent sees their balance.
9. **Export the audit log once** (**Settings**, then **Audit log**, **Export ... (CSV)**) after a parent whose name has an accent
   has signed in, and open the file in Excel or Google Sheets.
   **Pass:** the accent shows as it should, and the columns read well. **If not:** note which program and what it
   showed.
10. **Publish the first release.** Make the version in `package.json` the one you mean (it is `0.1.0`), then run CI
    on `main` by hand and wait for it to finish green: `gh workflow run ci.yml --ref main` (or on GitHub, **Actions**,
    **ci**, **Run workflow**). CI runs on pull requests, not on pushes to `main`, and the release workflow publishes only
    a commit CI has passed on. Then on GitHub, **Releases**, draft a release with the tag `v<that version>` and publish
    it. The release workflow builds, checks and pushes the image. GitHub lists two runs for a full release: one does
    the work, the other is skipped.
    `stable` always means the newest full release. A pre-release doesn't move it. Changing that pre-release to a full
    release does, without building the image again. A release with a lower version than another full release, such as
    1.0.1 after 1.1.0, is published but leaves `stable` alone, and the workflow's log says why. (`v0.1.0` was made
    before these rules: changing it to a full release does nothing. Publish a new version instead.)
    **Pass:** the workflow is green, and the repository's **Packages** shows `boosters-rocket` with three tags: the
    version, the commit's first 12 characters and, for the newest full release, `stable`. If clubs are to pull it without signing in, open the
    package's settings and make it public. **If not:** the workflow's log; a tag that doesn't match `package.json`
    stops it at once and says so.
11. **Switch on Dependabot's security updates.** The monthly version updates need nothing, but GitHub opens a pull
    request for a security fix only when the repository asks for them: on GitHub, the repository's **Settings**, **Code
    security**, switch on the **Dependency graph**, **Dependabot alerts** and **Dependabot security updates**.
    **Pass:** the page shows all three on. **If not:** note which can't be switched on (an organization's settings may
    decide it).
12. **Look at the first dependency updates** a few days after pushing (the repository's **Pull requests**).
    **Pass:** each comes as its own pull request (one package, image or action at a time) and CI passes on each.
    **If not:** close any that fail and tell whoever maintains the portal. Read [updates](updates.md) before merging
    one that moves Documenso.

## 2. Check the portal's requests in the Intuit sandbox

The portal's requests to QuickBooks were written from Intuit's documentation, and none had been sent to a real company.
One page now sends each of them to the connected company and says, request by request, whether QuickBooks answered as
the portal expects: **Check the portal's requests** (`/staff/settings/quickbooks/check`), under Settings, QuickBooks.
In a sandbox company it reads and also changes: it makes two test families, a student and a parent (and a second parent, if QuickBooks takes the name again under the other family) named "Booster
Rocket check" with the date, tries every change on them, makes and voids a $1.00 invoice, and leaves them inactive. In
the club's real books it only reads.

1. **On the proof-of-concept host** (connected to the Intuit sandbox), as an Admin, open Settings, QuickBooks, **Check
   the portal's requests**, and select **Run the check**. It takes a minute or two.
   **Run it again:** the page has gained requests since its last recorded pass on 2026-11-17 (#149, #163).
   **Pass:** **The last check** says "Every request answered as the portal expects", against "An Intuit sandbox company
   (reads and changes)"; no row under **Changing (sandbox only)** reads "Not tried"; and Health's QuickBooks line says
   when the requests were last checked. A "Noted" row is a fact the check recorded, not a failure: "Pay links on
   invoices" is noted when the check's own invoice comes back without a Pay link, and "A Pay link on a buy-out
   invoice" notes whether a bill-to email address is what gives one (see Results, 2026-11-17). A new row, "Making a
   parent with a name already used under another family", makes a parent under the second test family with the first
   test parent's name: it is always "Noted", since either answer is fine; it tells the portal which one this company's
   QuickBooks gives (a second customer of the same name, or a refusal as a name in use).
   **If not:** "Finished, but some changes weren't tried" means the check couldn't try every change: each "Not tried"
   row says why (a roster read under way: run it again in a minute; no customer type or no product or service in the
   company: add one in QuickBooks, then run it again). For any other result, each row that didn't answer as expected says what it found, what that means for the club, and (for the
   maintainer) which code holds the request. Send a picture of the whole page to whoever maintains the portal. Don't
   connect the club's real books until every row answers as expected. A check that stopped part way is made safe at the
   start of the next run.

The page replaces these checks the roadmap's checks table asked for by hand (each named by the page's own row):

| Roadmap check | The page's rows that answer it |
|---|---|
| The invoice query and its pay link (1 to 6) | Invoices for several customers in one request; Invoices for one customer; Pay links on invoices; What each invoice carries; A family's balance, read by its ID; A request for invoices that matches nothing |
| A sparse update of a phone and a billing address (1 to 6) | A parent changing a phone number; A parent changing a mailing address; Clearing a phone and an address; A phone change from an old version of the record; The longest phone number; The longest address the portal allows |
| The Item query and the item on invoice lines (1 to 3) | The products and services; The product or service on each invoice line; A student's own balance, read by its ID |
| A sparse update of the email field (1 to 6) | A parent changing their sign-in email; An email field holding two addresses; The longest email field; An email change from an old version of the record; An email field that isn't an address |
| The staff roster writes (1 to 6) | Making a family; Making a student under a family; Making a parent under a family; Renaming a family; Moving a student to another family; Making a family inactive while a customer under it is active; Making a family inactive once everyone under it is inactive; Making a customer with an open balance inactive; Making a customer with a name already in use; A rename from an old version of the record |
| Creating and voiding a buy-out invoice (1 to 5, and the void's old-version code in 6) | Making a buy-out invoice on a student; A buy-out invoice is not emailed; Finding a buy-out invoice again; A Pay link on a buy-out invoice; Voiding a buy-out invoice; Voiding an invoice from an old version of it |

The roster's own two checks (the customer query's order and inactive customer types) were made by hand on the proof of
concept on 2026-11-11 (its checks 16 and 17); the page reads the customers and their types again each run.

What the page can't do is walk the portal's own screens. Do these in the sandbox too, on the proof-of-concept host:

2. **Payments, line by line.** In the sandbox, give a family an open invoice on the family and one on a student. Sign
   in as that family's parent and open Payments (`/payments`).
   **Pass:** each invoice, its amount and the total match QuickBooks, and **Pay** opens QuickBooks' own payment page.
   **If not:** note which line differs, and how.
3. **A credit.** Leave an unapplied payment or a credit on that family in QuickBooks, and open Payments again the next
   day (or after Balances, **Read every family now**).
   **Pass:** Payments shows the credit line, and the audit log has one `money.balance_mismatch` row for the family that
   day. **If not:** note what Payments showed.
4. **A parent edits their details.** On a phone, as that parent: Family, **Update my details**, change the phone and
   the address, save.
   **Pass:** the page says "Saved.", the details box on Family and Home shows the new phone, and the audit log has a
   `parent.details.save` row with before and after that reads well. Within a minute or two (the worker's next wake),
   the parent's own record in QuickBooks shows the new phone and address, and the audit log has a
   `roster.customer.contact` row for it; Reconciliation shows nothing waiting for it. Then open the edit page in two tabs, save a change in one and then another change in
   the other: the second says the details changed while you were editing, so nothing was saved, and shows them as they
   stand. **If not:** note what was saved where.
5. **A payment requirement.** In Seasons, give a payment requirement its product (**Read the list from QuickBooks**
   first), and make an invoice for that product in QuickBooks.
   **Pass:** the parent's Season page says "Not paid yet" with the amount; pay the invoice in QuickBooks, then on
   Balances **Read every family now**, wait for the worker, and the Season page says "Paid".
   **If not:** note what the Season page and Balances said.
6. **A buy-out, start to end.** Offer a buy-out on a volunteer requirement (its page, with a price and a product).
   As a parent, on Volunteer, **Pay instead of volunteering**, then **Confirm: invoice me <amount>**.
   **Pass:** the invoice reaches Payments with a **Pay** button; pay it in QuickBooks, ask for a read on Balances, and
   the requirement goes from "Buy-out invoiced" to "Paid instead". Choose another and switch back before paying: the
   invoice is voided in QuickBooks. Note whether online payment needed more than the ACH flag the portal sets (if the
   invoice has no **Pay** button, it did). The invoice carries, as its bill-to address, the sign-in email of the
   parent who chose it (in the sandbox, QuickBooks gave a Pay link only to an invoice with an email address), and
   nothing is emailed: check that no email from QuickBooks reaches that parent.
   **If not:** Reconciliation lists a buy-out that needs a look; note what it says.
7. **An email change on a phone.** As a parent: Family, **Change my sign-in email** (unless you signed in in the last
   10 minutes, it asks for your password and the code it emails you first), a new address you can read. Open
   the emailed link on the phone while signed out.
   **Pass:** you sign in with the old address and land back on the question; confirming signs you out, and you sign in
   with the new address; after the worker's next wake (a few minutes), the parent's own record in QuickBooks shows the
   new address in its email field in place of the old, and any other address in it as it was. **If not:** note where it
   went instead, and what Reconciliation says of the change.
8. **A staff change that waits.** A test makes this check: `tests/integration/roster-queue.test.ts`.
9. **A student moved from the portal, then in QuickBooks itself.** Give a test student an unsigned form and a place on
   a shift still to come, then move the student under another test family from their family's page in the portal.
   **Pass:** QuickBooks shows the student under the new family; the new family's Forms page offers the student's form
   to sign; the old family's guardian gets "Your place has been freed" for the shift; the audit log shows "What
   follows a student who moved to another family was recorded" with the cause `roster.student.move#` and a number.
   Then move the student back in QuickBooks itself and press **Refresh** on the Roster page: the portal still has them
   in the new family (a change made in QuickBooks no longer changes the portal's families), and nobody is mailed.
   **If not:** note what each family's pages show.
10. **Closing a buy-out sends nothing.** With a refused or flagged buy-out on Reconciliation, choose **Close this
    buy-out**, give a reason and **Close it**; then open the family's **Its volunteer buy-outs** page.
    **Pass:** the page says how the buy-out ended, the family can choose again, and in QuickBooks no invoice was made,
    voided or changed. On a phone and a laptop, the confirm, the reason field and **Close it** / **Keep it** read well
    and are easy to tap. **If not:** note what changed in QuickBooks.
11. **The products and services after a daily run.** Two tests make this check: `tests/integration/money-sweep.test.ts`
    and `tests/integration/payment-requirements.test.ts`.
12. **Making a family inactive.** Give a test family a student and a parent, and an open invoice on the student. On
    the family's Roster page, open **Change the family**, choose **Make <family> inactive**, read the list, and
    confirm.
    **Pass:** the list names the student and the parent, then says the family goes last; with the invoice open,
    nobody is made inactive and the page names the student as having an open balance (with the amount only for staff
    who can see Balances), saying it must be settled in QuickBooks first. Void the invoice in QuickBooks,
    confirm again: the student and the parent, then the family, are inactive in QuickBooks, and the family's parents
    can no longer sign in. **If not:** note what the page said and what QuickBooks shows for each.
13. **A family added in the portal.** As an Admin (who may link families to accounting), on the Roster page use
    **Make a family** for a test family. Then, signed in as a staff member whose role may change families but not link
    them, make a second test family, give it a student on its page, and add a test guardian. Then, as the Admin, open
    the second family's page and press **Create in QuickBooks and link**.
    **Pass:** the first family is in QuickBooks once, and its Roster row says it is linked. The second says, when it
    is made, that nothing was sent to QuickBooks; it is listed as not linked, QuickBooks doesn't have it, and its
    guardian can sign in to it. After **Create in QuickBooks and link**, QuickBooks has the family once with the
    student under it, and both rows say linked. **If not:** note what each page said and what QuickBooks shows.
14. **The reviewed import.** In the sandbox, add a family customer with a student and two Parent customers under it,
    each with an email address you can read. With welcome emails on (Settings, Parent sign-ins), as an Admin open
    **Accounting links**, under **Customers with no family** press **Propose families from the books**, untick every
    family but that one, read the review against the books, and press **Make these families**.
    **Pass:** the review names the family, its student and both parents as the books have them, with their addresses,
    and says nothing is sent to QuickBooks; after the press the family is under **Families**, linked, with its student
    and both guardians, each guardian linked to their Parent customer on **Accounting links**; QuickBooks shows no
    change; within a few minutes each parent's mailbox has a welcome whose link sets up their sign-in. **If not:** note
    what the review and the answer said, and what QuickBooks and the mailboxes show.

## 3. Real phones

Use an iPhone (Safari, and the portal added to the home screen) and an Android phone (Chrome, and the portal installed
from Chrome), on the proof-of-concept host, signed in as a test parent. First set the club's time zone (Settings,
Club, **Configure**): until it is set the portal uses UTC, so dates and shift times turn over at the wrong hour.

1. **Install it on the iPhone:** in Safari, Share, **Add to Home Screen**.
   **Pass:** the icon is the club's short name on the club's color (or, once the club has a logo, the whole logo on
   white or on the club's color, as chosen), and the label under it is the club's name (12 characters or fewer) or its
   short name. **If not:** a picture of the home screen.
2. **The installed app's edges, on the iPhone,** in light and dark mode and turned sideways.
   **Pass:** the status bar is readable above the club bar, nothing sits under the notch, the bottom tabs sit above the
   home indicator, and the last line of Home scrolls clear of the tabs. **If not:** a screenshot.
3. **Sign in from the installed app,** leaving it in the middle: type your email and password (a new app asks for a
   code too), switch to Mail, come back. Once more, force-close the app before coming back. The portal asks for a code
   only on a device it doesn't remember yet, and the app is remembered once it has signed in (step 2 signed it in), so
   first make it a device the portal doesn't know: ask for a reset at **Set up or reset my password** on the sign-in
   page and choose a new password from the link mailed to you (a reset forgets every remembered device and signs you
   out everywhere), then sign in from the installed app. In a browser, a private window is a device it doesn't know.
   **Pass:** you are still on the code screen with the resend countdown, and the code signs you in.
   **If not:** note where you landed.
4. **Stay signed in.** Open the installed app again more than 7 days after signing in.
   **Pass:** still signed in (a parent stays signed in for 90 days, renewed by use). **If not:** note how long it was.
5. **Come back to the page asked for.** Signed out, open `/payments` (or `/display`), sign in.
   **Pass:** you land on that page, not on Home. **If not:** note the page you asked for and where you landed.
6. **Figures that refresh.** Leave the installed app for over a minute and come back.
   **Pass:** the "as of" time on Home moves on without a touch. **If not:** note the times.
7. **A link opened inside another app,** on the iPhone: open the portal's address from Gmail or another app's own
   browser, then Display.
   **Pass:** the box says to open the page in Safari first. **If not:** a screenshot.
8. **Install on Android:** Chrome offers to install; on Display, and under the sign-in form, **Install** opens the
   install prompt.
   **Pass:** both open it, and once installed the icon's letters (or the logo, corners and all) aren't clipped on round, squircle or themed icon shapes,
   and the status bar and splash screen take the club's color. **If not:** a screenshot.
9. **Offline.** In the installed app, turn on airplane mode and reload.
   **Pass:** "You're offline" with **Try again**, which brings the page back once you're online again.
   **If not:** note what showed instead.
10. **No install box inside the app.** A test makes this check: `tests/e2e/pwa.spec.ts`.
11. **A new icon.** Change the club's color or short name (Settings, Club, **Configure**), then install again. Then add
    a logo in the Logo card on the same page, choose what is behind it, save, and install again.
    **Pass:** the new icon, the browser tab's icon and the club bar show each change; a phone that already has the app
    may keep the old icon until it is added again. **If not:** note which kept the old one.
12. **The sign-in pages on a phone:** `/sign-in` and `/staff/sign-in`.
    **Pass:** the club bar shows on both; under the parent form the install box offers itself, and **Not now** keeps it
    away on that phone. **If not:** a screenshot.
13. **Home on a phone.** **Pass:** it reads in order (greeting, the money box under the family's name, students,
    details), the season ruler's step names fit or hide cleanly, the current step shows the club color, each student's
    dot is readable, and the tabs are easy to tap (and, for a parent in two families, **Switch family** on Family).
    **If not:** a screenshot.
14. **Display modes.** On Display, try dark, high contrast and the largest text size, then open Home, Volunteer, a
    shift and a form's page.
    **Pass:** the filled account circle on Display is readable against the club color; nothing scrolls sideways, the
    five tabs keep their words, and moving the focus (a keyboard or switch) never leaves it under the tab bar. With a
    keyboard (or a switch), the first Tab on Home shows **Skip to the page** at the top of the club bar with a ring,
    and Enter moves on past the bar.
    **If not:** a screenshot, with the mode.
15. **Pay from the installed app.** On Payments, **Pay**.
    **Pass:** QuickBooks' payment page opens in the app's own browser view, with a way back to the portal.
    **If not:** note whether it opened at all, and where.
16. **Sign up for a shift** on each phone.
    **Pass:** the confirmation email arrives with its calendar file attached (this host sends through Microsoft 365, so
    that is the Microsoft 365 check too), and the file adds the shift at the right local time: on the iPhone in Mail
    and Calendar, on Android in Gmail and Google Calendar. **If not:** note the time it showed, or that no file came.
17. **Check in with the shift's code.** As staff, open the event under Volunteering, **Check-in code to print**
    (`/staff/volunteer/check-in/<shiftId>`), and print it.
    **Pass:** the sheet prints on one page, and the address written on it is the portal's own. Within the check-in
    window (from half an hour before the shift until it ends):
    - **On an iPhone,** the camera offers the link when it sees the code. It opens in **Safari, not in the installed
      app**: on an iPhone only an app from the App Store can open its own links, and the portal added to the home
      screen is not one. If Safari has no session yet, the volunteer
      signs in there with their password and the emailed code once (Safari then remembers them, as the installed app does), and is brought
      back to the check-in page. They tap **Check me in**, and the page says so.
    - **On an Android phone,** the camera opens the link in Chrome, which may offer to open it in the installed app.
      Either way the volunteer lands on the check-in page, signed in or after signing in, and checks in.
    **If not:** note the phone, what the camera offered and where it went.
18. **Reminders in a real mail client.** On this host only (its families are test families), switch parent sign-ins
    and welcome emails on, and give a test family a shift tomorrow, a volunteer requirement due soon, and a form with
    a reminder schedule, and an unpaid payment requirement and an unticked checklist item both due in 14 days.
    **Pass:** the day-before reminder, the due-date nudge, the scheduled form reminder and the payment and checklist
    reminder each arrive after 9:00 in the club's time zone, and read well in Gmail or Outlook on a phone; the payment
    and checklist reminder's links open Season and Payments after signing in. Health's "Payment and checklist
    reminders" and "Volunteer reminders" lines say when they last looked. **If not:** note which didn't arrive, and the
    Health page's mail line.
19. **A screen reader on each phone:** VoiceOver on the iPhone, TalkBack on Android (or Narrator on Windows). Sign up
    for a shift, cancel it, then check in at a shift.
    **Pass:** the thank-you, "Cancel my sign-up?", the cancelled message and the check-in message are each read, once.
    **If not:** note which wasn't read, or was read twice.
20. **Staff pages on a phone,** as an Admin: from the tabs along the bottom, open the Roster (under **Families**),
    Balances (under **Money**), and Signed forms and a volunteer event (under **Season**).
    **Pass:** the tabs' names read clearly, **Families**, **Season** and **Money** each open a list of their pages, each
    of those pages has a link back to its list, each table row stacks with its labels, and no page scrolls sideways.
    **If not:** a screenshot.
21. **Staff pages with a screen reader, and Home and Display in a contrast theme,** on a computer.
    **Pass:** with NVDA or VoiceOver, in a wide window, Tab through the staff menu on the left: each page is read as a
    link, with its group's name (Families, Season or Money) on the way into the group, the page you are on is read as the
    current page, and Enter opens a page. In a Windows contrast theme (Settings, Accessibility, Contrast themes), on Home
    and Display the current step, the checked option and the focus ring are visible.
    **If not:** note the page and what was missing.
22. **The staff home for someone with one permission.** A test makes this check:
    `tests/integration/staff-home.test.ts`.

Checks 23 to 45 are the sign-in's, in this order: passkeys (23 to 34), the authenticator apps (35 to 41), the Strict
level (42 and 43), an Admin's reset of a parent's sign-in (44) and the passkey offer on Home (45). Make them with the
club at Standard, where every club starts (Settings, Parent sign-ins, step 3, **Sign-in level**), until check 42 moves
it to Strict and check 43 back; where a check says what happens at Strict too, it says so.

23. **A passkey on the iPhone, in Safari and in the installed app.** As a test parent: Family, **Sign-in settings**,
    show it's you, then under **Passkeys** type a name and **Add a passkey**; unlock with Face ID or the passcode.
    Then sign out, and on the sign-in page **Sign in with a passkey**. Do it once in Safari and once in the installed
    app.
    **Pass:** the passkey is listed with its name, "Not used yet", then a last-used time after the sign-in; the first
    passkey of a parent with no authenticator app shows ten backup codes once; signing in asks for no address and no
    password. **If not:** note the browser or app and what the phone or the page said.
24. **A passkey on Android, in Chrome and in the installed app,** the same as check 23 (fingerprint or the screen
    lock). Then add a passkey in Chrome and try to sign in with it in the installed app.
    **Pass:** each adds and signs in; note whether the installed app offered the passkey made in Chrome (whether the two
    count as one device for passkeys), and whether **Remembered devices** lists them as one device or two. **If not:**
    note what was offered.
25. **A passkey on a Windows PC with Windows Hello,** in Edge and in Chrome, and **on a Mac,** in Safari and in Chrome
    (Touch ID or the Mac's password).
    **Pass:** each browser adds a passkey and signs in with it alone. **If not:** note the browser and what it said.
26. **Bitwarden's passkey,** on a desktop browser with the Bitwarden extension and on a phone with Bitwarden as its
    password manager: **Add a passkey** with the name "Bitwarden", and choose Bitwarden when the browser asks where to
    keep it.
    **Pass:** Bitwarden keeps it under the portal's address, with the parent's sign-in email as its user name (never
    the passkey's name), and signs in with it. **If not:** note what Bitwarden showed.
27. **What a password manager shows.** In the phone's or computer's saved passkeys (iCloud Keychain, Google Password
    Manager, Windows, Bitwarden), find the passkey you added.
    **Pass:** it is under the portal's own address, named by the parent's sign-in email. **If not:** note what it shows.
28. **A synced passkey on a second device.** Add a passkey on one iPhone or Android phone signed in to iCloud Keychain
    or Google Password Manager, then on a second device signed in to the same account, **Sign in with a passkey**.
    **Pass:** the second device offers the synced passkey and signs in with it. **If not:** note the two devices.
29. **A phone's passkey on a computer, by its QR code** (open question 24). On a computer that holds no passkey of the
    parent's, **Sign in with a passkey**, choose to use a phone, and scan the QR code with the phone that holds it.
    **Pass:** the computer is signed in. **If not:** note the computer, the browser and what the phone said.
30. **A hardware security key** (a YubiKey or similar, with a PIN set): add one as a passkey, then sign in with it on
    another computer.
    **Pass:** it adds and signs in, asking for the key's PIN. **If not:** note the key and what was asked.
31. **Firefox,** on a computer and on Android: add a passkey and sign in with it.
    **Pass:** both work. **If not:** note what Firefox said.
32. **Removing a passkey the device still holds.** As a test parent with one passkey and no authenticator app, remove
    it on **Sign-in settings** (show it's you first; the page says the backup codes go with it), then on the device that
    holds it, **Sign in with a passkey**.
    **Pass:** the device still offers it, and the portal refuses it with "That passkey didn't work. Try it again, or
    sign in with your email and password."; the parent signs in with their password instead and, with no passkey or
    app left, is emailed a code on a device the portal doesn't know. **If not:** note what happened.
33. **Asking again with a passkey.** Signed in more than 10 minutes, on **Sign-in settings** press **Use your passkey**
    in the password box, then change the password.
    **Pass:** the passkey alone shows it's you, with no code emailed. **If not:** note what was asked.
34. **A change of sign-in email keeps the passkeys working, and a change of `APP_URL` stops them.** Change a test
    parent's sign-in email, then sign in with their passkey. Then, on a test host only, give two test parents with no
    authenticator app a passkey each: one who keeps the ten backup codes it came with, and one with none left (use
    each code once, in a new private window each time, until **Backup codes left** on **Sign-in settings** says 0).
    The checks before this one left passkeys with other test parents too, and the removal below counts every one on
    the host: before the change, write down how many passkeys all the test parents hold between them (each one's
    **Sign-in settings** lists theirs) as P, how many test parents hold one as G, and how many of those G have no
    authenticator app as N. Change `APP_URL` to another address, and on a phone or computer the portal doesn't know (a private window), sign
    in as each with their password.
    **Pass:** after the email change the passkey still signs in (the password manager may still show the old address
    as the user name). After the address change no passkey works (each is bound to the old address), and the portal
    still asks for the passkey after the password, never for an emailed code: the first parent's step says "If you
    don't have your passkey with you, enter one of your backup codes instead. If you have neither, ask the club for
    help." and one backup code in the **Backup code** field signs them in; the second's says "If you don't have your
    passkey with you, ask the club for help.". Then, as an Admin, the **Health** page's **Parent sign-ins** line says
    "Needs attention", with "P passkeys of G people were made at an address other than the portal's address now"
    (your numbers in place of P and G, "1 passkey" or "1 person" for one); its link opens **Settings**, **Parent
    sign-ins**, where **Passkeys from an earlier address** names the old address with "P passkeys", says "N people
    have no authenticator app and no other passkey" (with N at least 2, the two parents above), and **Remove P
    passkeys made at an earlier address** answers "Removed P passkeys made at an earlier address, from G people.".
    Every test parent's passkey is gone then, and must be added again for any later check that needs one. In a new
    private window the password of each of the two test parents above now asks for a code we email (at Standard),
    which signs them in, and **Sign-in settings** shows no passkey and no backup codes; the Health line no longer says it. After a real change of address
    that one press is the way back for everyone ([after a change of the portal's
    address](resetting-a-parents-sign-in.md#after-a-change-of-the-portals-address)); a reset (check 44) is only for a
    parent it doesn't bring back. Put `APP_URL` back afterwards. **If not:** note what happened.
35. **An authenticator app from the QR code, on another phone.** On a laptop, as a test parent with no passkey: Family,
    **Sign-in settings**, the **Authenticator app** box; show it's you if it asks; **Set up an authenticator app**. Scan
    the QR code with Google Authenticator and finish with the code it shows. Then **Turn off the authenticator app**
    (the box asks you to show it's you again first, this time with the app's code, since a proof from before the app
    was set up no longer counts) and set it up again with Microsoft Authenticator, and once more with a password
    manager's authenticator (1Password, Bitwarden, or the iPhone's Passwords app).
    **Pass:** each app names the club and the parent's address, shows a 6-digit code that changes every 30 seconds, and
    that code finishes the set-up; ten backup codes show, once, and are gone when the page is reloaded. **If not:** note
    the app and what it showed.
36. **The same phone, by the typed key.** On the iPhone, in the installed app: **Set up an authenticator app**, then
    **Copy the key**; in the authenticator app, add an account by hand ("Enter a setup key" or similar, time based) and
    paste the key, or type it from the screen with or without its spaces. The same on Android, in Chrome.
    **Pass:** the app's code finishes the set-up. **If not:** note the app, and whether the paste or the typing failed.
37. **The code field's keyboard and autofill.** At the set-up's code field, and at the sign-in page's app step on a
    device the portal doesn't know (a private window).
    **Pass:** the set-up's field opens the number keypad; the sign-in's opens a keyboard with letters too (it takes a
    backup code); where the phone's own password manager holds the code, the keyboard offers it and filling it in works.
    **If not:** note the phone, the field and the keyboard.
38. **A phone whose clock is off.** A test makes this check: `tests/integration/authenticator-signin.test.ts`.
39. **Backup codes typed on a phone keyboard.** A test makes this check:
    `tests/integration/authenticator-signin.test.ts`.
40. **The installed app beside the browser.** With the authenticator app set up from Safari (or Chrome) for a test
    parent with no passkey, sign in from the installed app as a device the portal doesn't know yet (check 3 says how),
    then turn the app off in one and reload the other.
    **Pass:** the installed app asks for the authenticator app's code, not an emailed one, and the code works there;
    after the turn-off, both say the app is off and the next new device gets an emailed code. **If not:** note which
    showed what.
41. **Away from the page for over a minute, and back.** On the iPhone in the installed app, and on Android in Chrome
    and in the installed app: **Set up an authenticator app**, then leave for the authenticator app and stay there for
    more than a minute (time it) before coming back to the portal and typing the app's code. Then, with the ten backup
    codes on the screen, leave for Notes (or a password manager), paste them, wait more than a minute and come back.
    Coming back after a minute or more makes the portal read the page again; what the set-up and the codes showed is
    kept in the open page, so it should still be there, unless the phone closed the page while it was in the background.
    **Pass:** each time, the QR code, the key and the code field are still shown when you come back, and the code
    finishes the set-up; the ten backup codes are still shown. **If not:** note the phone, browser or installed app,
    how long you were away and what the page showed instead (a page that starts over has lost the set-up: the app's
    entry from it won't work; a page that lost the codes can make new ones with **Make new backup codes**).
42. **Switching to Strict.** On a test host, with three test parents who can sign in: one with a passkey, one with an
    authenticator app, and one with neither, signed in on a phone. As an Admin, open **Settings**, **Parent sign-ins**,
    **Configure**, step 3, **Sign-in level**, read the counts, open **Switch to Strict** and press it. Then, on the phone,
    open any page. Sign in there as that parent with their password, add a passkey on **One more step** (on the iPhone
    in Safari and in the installed app, and on Android in Chrome), tick "I've saved my backup codes somewhere safe" and
    press **Continue**. Then, as the parent with the app, sign in on a computer the portal remembers for them.
    **Pass:** the counts match the three parents; no email goes to anyone; the answer says "The club is at Strict. 1
    guardian with neither a passkey nor an authenticator app was signed out."; the phone is signed out at its next
    page; the password leads to "One more step" and to no other page; adding the passkey asks only for the phone's own
    unlock and shows ten backup codes once; **Continue** lands on Home; the parent with the app is asked for its code on
    the remembered computer too. **If not:** note what happened, and where.
43. **Switching back to Standard.** Open step 3 again, open **Switch back to Standard** and press it.
    **Pass:** the answer says "The club is at Standard. Nobody was signed out."; nobody is signed out; the passkey and
    the app still sign in; a parent with neither, on a phone or computer the portal doesn't know, signs in with their
    password and an emailed code. **If not:** note what happened.
44. **An Admin resets a parent's sign-in** ([resetting a parent's sign-in](resetting-a-parents-sign-in.md)). Give a test
    parent a passkey and an authenticator app, and sign them in on two devices. As an Admin, open **Parents**, the
    parent's page, **Reset sign-in**: tick the call-back box, give a reason and press **Reset sign-in**. Then, as a
    second Admin, open the staff home.
    **Pass:** both devices are signed out at their next page; the email ("Your <club> sign-in was reset") arrives at
    the parent's address with a link, which chooses a new password and signs them in on that device; signing in with
    the password on another device the portal doesn't know asks for an emailed code; the portal no longer asks for the
    passkey (the device may still offer it, and the portal refuses it with "That passkey didn't work. Try it again, or
    sign in with your email and password."); the second Admin's home page shows "Sign-in resets this week" with who
    reset whose sign-in and when, and the first Admin's doesn't. (At Strict the password chosen from the link leads to
    "One more step" first, and the email says so.) **If not:** note what happened, and where.
45. **The passkey offer on Home.** The offer comes only right after a sign-in that asked for a second step (the
    emailed code, or the authenticator app's code), to a parent with no passkey. Under Standard a device the portal
    remembers asks for the password alone and is offered nothing, and signing out keeps the device remembered. So
    under Standard, before each sign-in below, on that phone or computer open **Sign-in settings**, press **Forget this
    device** and then sign out, or use a test parent who has never signed in there (under Strict every sign-in asks
    for the second step, and nothing need be forgotten). A private window does for a computer; it does not for the
    installed app. As a test parent with no passkey: on the iPhone in the installed app, forget the device and sign
    out, then sign in with the password and the emailed code. Home shows "Sign in with Face ID or your fingerprint next
    time?" after the greeting, with **Turn on** and **Not now**; press **Turn on** and unlock with Face ID or the
    passcode. Do the same on Android in the installed app (the fingerprint or the screen lock), and on a computer in a
    browser, where the box asks "Sign in with a passkey next time?" and names Windows Hello and a password manager.
    Then, as a second test parent with no passkey, sign in with the password and the emailed code on three different
    devices the portal doesn't know, pressing **Not now** on each, and sign in the same way on a fourth. Last, as a
    third test parent with no passkey, sign in on a computer the portal doesn't know, leave Home open for eleven
    minutes, then press **Turn on**.
    **Pass:** a phone shows the phone's words and a computer the computer's; **Turn on** asks for nothing but the
    device's own unlock, then says "Done. Next time you sign in here, use your passkey.", and for a parent with no
    authenticator app shows the ten backup codes once; Sign-in settings then lists it as "Passkey added" with its date,
    and Home never offers a passkey to that parent again; a sign-in on a remembered device (the password alone) shows no
    offer; **Not now** says "No problem. We'll leave it for now.", the third says "No problem. We won't ask again. You
    can add a passkey any time under Sign-in settings." with a link there, and the fourth device's sign-in shows no
    offer; after eleven minutes **Turn on** says "We can't turn it on from here now. You can add a passkey any time
    under Sign-in settings." with a link there, and the box stays. Under Standard, a browser the portal doesn't know
    (a private window, a cleared browser, another browser on the same phone) is offered again at its next sign-in,
    until the third **Not now**: the month is kept on a device the portal still knows. **If not:** note the phone or
    computer, the browser or installed app, and what Home showed.
46. **Staff sign-in beside the installed app,** on Android: with the portal installed and signed out of the staff side,
    sign in as staff from a Chrome tab (`/staff/sign-in`).
    **Pass:** the staff home opens, in Chrome or in the app, and opening `/staff` in the other one is signed in too.
    **If not:** note the time, the page it ended on, and whether the audit log has a sign-in at that time.
47. **The offer of notifications on Home,** on a real iPhone and a real Android phone, as a test parent with
    notifications off. If Home offers a passkey, answer that first and open Home again. On the iPhone, in Safari, Home
    asks "Want notifications on this device?" right below To do: follow its steps, open the portal from the Home Screen,
    sign in there, open Home and press **Turn on notifications**, then **Allow**. Post a club message as staff. On
    Android, in Chrome, do the same from the press on (no steps). Then, on each phone as a second test parent (sign out
    first, and on the iPhone use Safari), press **Not now**, reload, and sign out and in again.
    **Pass:** the steps match what the iPhone shows; nothing asks for permission before the press; Home then says
    "Notifications are on for this device." and the message's notice arrives; after **Not now** the offer stays away on
    that phone's browser (the iPhone's Home Screen app keeps its own answer, so it may still offer there).
    **If not:** note the phone, its version, the browser or the app, and a screenshot.
48. **A club file in the installed app,** on a real iPhone, as a test parent. As staff, add a PDF and a picture on **Files**.
    On the phone, open the portal from the Home Screen, press **See club files** on Home, then **Download** beside the PDF,
    and after it **Open** beside the picture.
    **Pass:** the PDF opens or saves, the picture opens, and after each you can get back to the portal without closing the app.
    **If not:** note the phone, its version, what the screen showed and a screenshot.
49. **A new family registers itself from a printed code,** with real mail and a real phone. As an Admin, open Settings,
    **New families**, press **Turn on registration**, then **Print a QR code** and print it. Scan it with the phone, enter
    an address the portal doesn't have, open the emailed link and send a made-up family. As staff, open **Requests** and
    press **Add this family**. Then **Turn off registration** and scan the paper again.
    **Pass:** the code prints on one page; the emailed link arrives and opens the form; the family gets its welcome email
    after the add and can sign in; and the paper now opens "This link isn't working now".
    **If not:** note the phone, the step and a screenshot. Make the made-up family inactive when you are done.

50. **Connecting a Google and a Microsoft account from the installed app, and signing in with them.** Skip it unless the
    club wants them. With the club's two apps saved and turned on (**Settings**, **Integrations**), on a real iPhone and a real Android
    phone, open the portal from the Home Screen as a test parent: Family, **Sign-in settings**, show it's you, then
    **Connect Google**, and choose an account. Do the same with **Connect Microsoft**. On Android do it again with the
    portal also open in Chrome. Then open the portal's address from inside another app's own browser (a link in a
    social app) and press **Connect Google** there. Then sign out in the installed app and press **Sign in with Google**,
    and again with Microsoft; on Android once more with the portal open in Chrome; and once inside the other app's
    browser. Then two first times, each with a test parent who has never set up: open the welcome email on the phone and
    press **Continue with Google** on the page its link opens (and with another parent, **Continue with Microsoft**); and,
    for a parent whose sign-in email is a real Gmail address, press **Sign in with Google** on the sign-in page without
    opening the welcome at all.
    **Pass:** each comes back to the app it began in, still signed in, and says the account is connected; the email about
    it arrives. Signing in comes back to the app it began in and opens Home, or asks for the test parent's passkey or
    authenticator app if they have one, and never emails a code. Inside another app's browser Google is expected to refuse: write down what the parent sees.
    Each first time opens Home with no password chosen, the email about the account arrives, and the link opened again says
    "This link can't be used"; a Cancel at Google comes back to the link's page, where the link still works.
    **If not:** note the phone, its version, where it came back to, what the screen said and a screenshot.
51. **An answer to a club message, and stopping the emails,** with real mail. As staff, turn on email in **Settings**,
    **Messages**, and post a message with **Also email families** ticked. As a test parent, in Gmail or Outlook, press
    Reply and send a few words. Then press **Stop these emails** at the end of the message, and the button on the page it
    opens. Post a second message, emailed too.
    **Pass:** the answer reaches the contact email of whoever posted, not the portal's mailbox; the page says "Done. We
    won't email you club messages anymore."; and the second message is in the portal but not in that parent's email.
    **If not:** note the mail app, how the portal sends mail (SMTP or Microsoft 365) and where the answer went.

Checks 52 to 58 are of portal sign-in for staff: a passkey, or a password and an authenticator app, that the portal keeps.
A club whose staff use only Microsoft or Google skips them all. The others do 52 to 57 on a host where portal sign-in is
on (**Settings**, **Staff sign-in**) and outgoing mail works, with test staff whose mailboxes you can open; 58 is only
for whoever tries a new installation.

52. **A staff passkey on a real iPhone and a real Android phone.** For each phone add a test staff member in **Settings**,
    **Staff** (**With a passkey or a password**, if it asks). On the phone, open the emailed link and press **Add a
    passkey**. Then press **Go to staff sign in** and **Sign in with a passkey**. Sign out and sign in with it once more.
    **Pass:** the phone asks for the face, fingerprint or PIN and nothing else; the staff home opens each time; the link
    opened again says "This link doesn't work any more."; and the row in **Settings**, **Staff** says "Signs in with a
    passkey."
    **If not:** note the phone, its version, the browser, what the screen said and a screenshot.
53. **A staff passkey on a computer.** The same as check 52, on a Windows PC with Windows Hello or on a Mac. Then, on **Your
    account**, add a second passkey from another device or a password manager, and remove the first.
    **Pass:** both sign in; after the first is removed it says "That passkey didn't work here. Try another way to sign
    in."; and the last one has no **Remove this passkey**.
    **If not:** note the computer, the browser, where the passkey was kept and what the screen said.
54. **A staff password with a real authenticator app.** Add another test staff member. Open their link on a computer, press
    **Use a password instead**, choose a password, and scan the QR code with the app on a real phone. Save the backup
    codes. Sign in with the password and the app's code, sign out, and sign in with a backup code. Then press **Reset my
    password** on the staff sign-in page and choose a new one from the email.
    **Pass:** the app shows the club's name and "Staff sign-in"; no code is ever emailed; the backup code works once and
    not twice; after the reset the old password is refused, and the new one still asks for the app's code.
    **If not:** note the app, the phone and the step.
55. **An Admin resets a staff member's sign-in** ([letting staff back in](staff-sign-in.md#resetting)), and **the three staff
    emails.** With the test staff member of check 54 signed in on a computer, press **Reset sign-in** on their row as an
    Admin, give a reason, tick the box and press **Reset sign-in**. Set them up again from the email, this time with a
    passkey. As a second Admin, open the staff home. Then find the three emails these checks sent in a real mailbox, one of
    them opened on a phone: "Set up your <club> staff sign-in", "Reset your <club> staff password" and "Your <club> staff
    sign-in was reset".
    **Pass:** the computer is signed out at its next page; the old password, app and backup codes no longer work; the
    second Admin sees "Staff sign-ins reset this week" and the first doesn't; all three emails are in the inbox, not in
    spam, name the club, and their buttons open the portal.
    **If not:** note what happened, and for an email the mail app and how the portal sends mail.
56. **Get an Admin back in,** on a test host only. Run the command in
    [when no Admin can sign in](first-install.md#when-no-admin-can-sign-in), enter the code, select **Get an Admin back
    in**, enter the Admin's email and set up a new sign-in.
    **Pass:** it works with outgoing mail switched off; the new sign-in opens the staff home; the Admin's old one is
    refused; and the setup page is closed again.
    **If not:** note the step and a screenshot. The old sign-in works until the new one is complete.
57. **A board member who is also a parent.** Give one person a parent's sign-in and a staff one, with a passkey for each on
    the same phone. Sign in at the staff sign-in page and at the parents', choosing the right passkey from the phone's
    list, then the wrong one at each.
    **Pass:** the list shows two entries, the staff one ending in "(staff)"; the right one signs in; the wrong one is
    refused in words at both pages, and nobody lands on the other side.
    **If not:** note the phone and what its list showed. A screenshot of the list helps most.
58. **A new club set up with no Microsoft or Google,** on an empty test installation. Follow [a first installation, part
    6](first-install.md#6-setup): on Step 2 select only **Next: outgoing mail**, set up mail through SMTP, and on Step 5
    select **Set up my sign-in** on a real phone or laptop.
    **Pass:** every step opens without an outside account; Step 5 ends with "Setup is finished"; the passkey, or the
    password and app, then opens the staff home; and **Health** has a **Staff sign-in** line that says "Working".
    **If not:** note the step, the device and what the screen said.

Checks 23 to 34, 42 and 45 are what Playwright's own authenticator can't show (`tests/e2e/passkey-signin.spec.ts`,
`tests/e2e/passkeys.spec.ts` and `tests/e2e/strict-enrolment.spec.ts` say so in their heads): a real authenticator, a
password manager, a synced passkey, a phone by its QR code, a security key, a real phone's passkey at **One more
step**, the installed app, Safari and Firefox. The browser's own passkey suggestions on
the email field are not checked: the portal doesn't start them. Checks 52, 53 and 57 are the same for staff
(`tests/e2e/staff-passkey.spec.ts`).

The phone checks that sign a form need Documenso, so they are in part 4.

## 4. Documenso and Entra: a full installation

The proof-of-concept host has no Documenso. Forms need a full installation from `deploy/`, with two real addresses
(the portal's and Documenso's). This part is also the first real run of [a first installation](first-install.md).

1. **Install** by [a first installation](first-install.md), on a fresh machine (or the proof-of-concept host, in a
   folder of its own) with two real names, with `--profile proxy` or a proxy of your own. On setup's Step 1, try a
   light club color (for example yellow) first.
   **Pass:** both addresses answer over https with a certificate (with this installation's own proxy, Caddy gets
   them); the preview bar's text on a light color is dark and readable; setup ends with you signed in as the Admin; the
   first backup holds both databases; the installed app's icon and title use the club's new name.
   **If not:** `docker compose logs <name>` for the part that stopped, as the first start says, then note the step and
   the message.
2. **The machine reaches its own two addresses,** the check in [the first start, item 5](first-install.md#5-the-first-start).
   **Pass:** both commands print `200`. **If not:** the "NAT loopback" fix that item gives; until both print `200`,
   forms can't be signed.
3. **The visitor's address.** With this installation's own proxy, `CLIENT_IP_HEADER` is `x-forwarded-for`. With a
   proxy of your own, it must send the visitor's bare address in `X-Forwarded-For` and in the header
   `CLIENT_IP_HEADER` names, and compress responses ([a proxy of your own](first-install.md#a-proxy-of-your-own)).
   **Pass:** sign in once from a phone on mobile data: the audit log shows the phone's public address, not the
   proxy's, and Health's parent sign-ins line doesn't warn about addresses. **If not:** find the header the proxy really
   sets, put it in `CLIENT_IP_HEADER` in `deploy/.env`, and `docker compose up -d app`.
4. **Staff sign-in for real.** Sign in once with the club's Microsoft (Entra) or Google staff sign-in.
   **Pass:** you reach the staff home. On Settings, Staff sign-in, **Configure**, a Microsoft certificate reads "Done:
   Microsoft accepted this certificate", and **Download certificate (.cer)** saves the file and then shows its
   thumbprint without a reload. The staff script (`New-BoosterRocketStaffApp.ps1`) ends by saying to finish "in the
   portal: on the setup page, or under Settings". **If not:** a screenshot of the page.
5. **The signing certificate,** by [Documenso, part 1](documenso.md#1-make-the-signing-certificate).
   **Pass:** `<DOCUMENSO_URL>/api/health` says `"certificate":{"status":"ok"}`, and the `.p12` with its passphrase is
   kept somewhere safe off the machine. If the club wants PDF readers to show the signer as trusted, a certificate from
   a certificate authority is the way (Documenso's documentation, "Signing certificate").
   **If not:** the file's owner and mode (`chown 1001`, `chmod 400`), and the passphrase in `deploy/.env`.
6. **Decide the trusted timestamp** ([Documenso, "Trusted time on signatures"](documenso.md#trusted-time-on-signatures-a-decision-for-the-club)):
   the server's own clock (`DOCUMENSO_TIMESTAMP_AUTHORITY` empty), or a timestamp service's address.
   **Pass:** the choice is written in `deploy/.env` and in the Results table. Changing it later affects only forms
   sealed afterwards.
7. **Documenso's own mail** through Microsoft 365 SMTP ([Documenso's account mail](mail.md#documensos-account-mail)).
   **Pass:** Documenso's **Forgot password** for the forms account sends the reset email. **If not:** if the tenant
   switches SMTP sign-in with a password off, use another SMTP service for Documenso, as that section says.
8. **Documenso's first account, and the connection,** by [Documenso, parts 2 and 3](documenso.md#2-the-first-documenso-account).
   **Pass:** in Settings, Forms (Documenso), the address is exactly `DOCUMENSO_URL`; **Check the connection** answers;
   after **Make the secret** and the webhook in Documenso, one signed form moves Health's forms line's **Last webhook**.
   **If not:** [Health page warnings, Forms](health-warnings.md#forms-documenso).
9. **The club's real templates** have read-only text fields labelled "Student name" (or "Family name"), "Guardian 1
   name" and "Guardian 2 name".
   **Pass:** attaching each to its form requirement is accepted. **If not:** the page says what is missing; add it in
   Documenso and attach again.
10. **The lawyer's look.** Have the club's lawyer read the consent text parents agree to before signing
    (`src/lib/forms/consent.ts`, version 2026-11-16; a form's page shows it above **I agree to sign
    electronically**), and one sealed PDF with its certificate page and the audit log (a staff member downloads them
    from Signed forms, the form's evidence page). For a form signed in the portal, which needs no Documenso, also have
    them read a sample record: sign a practice form as a parent, then show the lawyer the form's evidence page, its
    **Signing record (JSON)** and the emailed copy.
    **Pass:** the lawyer is content, in writing. **If not:** what they want changed in the words is a change to the
    portal for whoever maintains it (a new consent version).
11. **Sign a form on each phone:** the iPhone in Safari, the iPhone's installed app, Android in Chrome. Open a form,
    **I agree to sign electronically**, sign with a finger in the frame. Leave Safari's "Prevent Cross-Site Tracking"
    on (its default).
    **Pass:** the page says "Signed". On the form's certificate page in Documenso, the address is the phone's public
    address. With the phone held upright, Documenso's own **Sign** button in its signature dialog isn't hidden under the
    portal's tab bar (the walk found it can be at 390 wide; `docs/ui-backlog.md`). **If not:** note the phone and the
    step; a frame that loads and then can't be signed usually means the Forms address isn't exactly Documenso's own. A
    Sign button under the tab bar: a screenshot, with the phone.
12. **The guardian's copy.** Open the sealed PDF a guardian got by email, in Outlook or Gmail on a phone, then in Adobe
    Acrobat Reader (or `pdfsig`).
    **Pass:** the attachment opens and the signature panel says the document hasn't changed since it was signed (with
    and without a timestamp service, if you tried both). **If not:** keep the file and note what the reader said.
13. **A large copy through Microsoft 365.** With the portal's mail through Microsoft 365, sign a form whose sealed copy
    is just under 3 MB, and one over.
    **Pass:** the first arrives attached, the second as a link to the form's page. **If not:** note the size and what
    arrived.
14. **Start again in the real Documenso,** once on a declined form (Documenso deletes it) and once on a half-signed one
    (Documenso cancels it): Signed forms, the request's page, **Start again**, with a reason.
    **Pass:** each is withdrawn in Documenso and the family is asked to sign again. **If not:** note the request and
    what the page said.
15. **The signing frame by keyboard.** On a computer, open a form, agree with the keyboard.
    **Pass:** the focus lands in the signing frame, and Tab gets back out of it. **If not:** note where the focus went.
16. **VoiceOver and TalkBack in a form** (or Narrator on Windows): open a form's page, agree, and land in the signing
    frame.
    **Pass:** the page's title read on arriving is the form's own name (for example "Travel consent"), not "Form"; the
    frame is announced, and you can leave it again. **If not:** note what was read.
17. **Optional: staff sign in to Documenso with the club's Entra.** Register a single-tenant app, set the
    `DOCUMENSO_OIDC_*` lines and skip-verify ([Documenso, "Staff sign-in to Documenso"](documenso.md#staff-sign-in-to-documenso-with-the-clubs-own-sign-in-optional)).
    **Pass:** a staff member with a mailbox signs in, one without is refused, and once invited to the club's
    organisation they see its templates. **If not:** note what Entra or Documenso said.
18. **Restore both databases once** into `booster_restore_check` and `documenso_restore_check`, as
    [backups, "Checking a backup can be restored"](backups.md#checking-a-backup-can-be-restored) says. If you want it
    proven end to end, start a second Documenso against the restored database.
    **Pass:** each says `Restored ...`. **If not:** its message and exit code.
19. **Optional: Documenso's own hosted service,** in place of a Documenso the club runs. With an account there, on a
    test portal: make a team and an API token, then **Settings**, **Integrations**, **Turn on Documenso**, and enter
    the hosted service's address and the token. Attach a template and sign it as a test parent.
    **Pass:** **Check the connection** answers, the frame opens inside the portal, the form becomes "Signed", its three
    files are on the form's evidence page, and Documenso emailed the signer nothing. **If not:** note the step and what
    the page or Health said. Either way, write the answer in [Documenso](documenso.md#documensos-own-hosted-service).
20. **Settle the portal's address before parents are offered passkeys.** A passkey belongs to `APP_URL`'s host name:
    once parents have added passkeys, changing the address stops every one, and the sign-in page keeps asking for
    them until an Admin removes them all in one press on **Settings**, **Parent sign-ins** (check 34 of part 3). After
    it a parent with an authenticator app signs in with it; one with neither loses their backup codes with the
    passkeys and, at Standard, gets a code by email on a new phone or computer, while at Strict they are signed out and
    must add a passkey or an app after their password, and one who has forgotten their password then needs an Admin's
    reset ([a first installation, part 3](first-install.md#3-fill-in-the-settings); [resetting a parent's sign-in](resetting-a-parents-sign-in.md)).
    Staff passkeys stop too: **Health** says how many staff have nothing else before the change
    ([letting staff back in](staff-sign-in.md#after-a-change-of-the-portals-address)).
    **Pass:** the address in `deploy/.env` is the one the club will keep. **If not:** change it now, before any parent
    or staff member has a passkey.

The Documenso verification's own owner checks (its section 9, in `docs/superpowers/specs/2026-11-15-documenso-verification.md`)
are here: its 1 and 2 (signing on an iPhone and on Android) and 4 (the phone's address on the certificate page) are
item 11, its 3 (Entra) item 17, its 5 (Adobe Reader's signature panel) item 12, its 7 (timestamps) item 6 and its 8
(the lawyer) item 10. Its 6, about a managed database service, doesn't apply: this installation runs its own Postgres.

## 5. Intuit's production assessment

A club that connects through Boosters Rocket (the usual way) has no assessment of its own: Boosters Rocket Connect's
Intuit app is already approved for real books. Instead, register the portal:

1. **Register the portal with Boosters Rocket** by [Intuit: Connect through Boosters Rocket](intuit.md#connect-through-boosters-rocket),
   steps 1 to 3, on the installation families will use.
   **Pass:** step 1 of the QuickBooks steps says **Ready to connect**, and **Check the registration** says "Registered
   as" the club's name, allowed to connect to the club's real books. **If not:** check the id against Boosters Rocket's
   email, check that the server's clock is right, then email support@boostersrocket.com.

A club on its own Intuit app gets the Production keys, the ones that reach the club's real books, only after Intuit's
assessment, and that can take weeks. Start it as early as you like; it doesn't wait for the parts above.

1. **Walk [Intuit, part 3](intuit.md#3-the-production-assessment).** Its steps were written without seeing Intuit's
   screens.
   **Pass:** Intuit approves the app and the Production **Client ID** and **Client secret** appear. Note any screen
   that didn't match the runbook. **If not:** answer Intuit's questions by email; the runbook's "true answers" are a
   start.

## 6. Connect the club's real books

1. **Connect the real books** as the first company of the installation families will use: through Boosters Rocket by
   [Intuit: Connect through Boosters Rocket](intuit.md#connect-through-boosters-rocket), steps 4 to 6, choosing **The
   club's real books**; with the club's own app by [Intuit, part 4](intuit.md#4-connect-the-clubs-real-books). That installation had best never have read a sandbox company's customers: if it
   has, the real books come in only as a switch, which ends every family's link to the books until each is linked
   again ([reconnecting QuickBooks, a different company](quickbooks-reconnect.md#connecting-a-different-company)). The
   proof-of-concept host stays on the sandbox; the club's installation is a fresh one ([first install](first-install.md)).
   **Pass:** Health says QuickBooks is "Connected" to the club's company, with no word of a sandbox, and how it connects
   (through Boosters Rocket, with its **Boosters Rocket Connect** line saying it answered, or with the club's own Intuit
   app); Roster's counts
   line has the counts QuickBooks has. A fresh installation lists no families yet: a read of QuickBooks brings no
   customer into the portal's own families by itself. On **Accounting links**, **Customers with no family** lists the
   active family customers of the real books at the top level (under no other customer); a family that is inactive in
   QuickBooks, or sits under another customer there, isn't offered, so make it active, or move it to the top level, in
   QuickBooks first. **Propose families from the books** proposes each, with its students and guardians, up to 25 at a
   time: untick all but the pilot families, read what it proposes for them against the books, and press **Make these
   families**; or bring one in with **Create a family from this** and add its guardians on its page. Check each
   family's page shows its students and guardians. Making a family reads none of its money: on **Balances** press
   **Read every family now** (or wait for the next daily read), then check the Balances page shows each pilot family's
   money.
   **If not:** [reconnecting QuickBooks](quickbooks-reconnect.md).
2. **Check the portal's requests against the real books.** Settings, QuickBooks, **Check the portal's requests**,
   **Run the check**. Against the real books it only reads.
   **Pass:** every reading row answers as the portal expects. **If not:** as in part 2; don't switch parent sign-ins on
   until it does.
3. **Read who can sign in:** Settings, Parent sign-ins. Who can sign in is the portal's own list of each family's
   guardians, not QuickBooks' parents.
   **Pass:** the number of people and families looks right for the guardians the portal holds, and **Parents** lists
   each one with their families. **If not:** a guardian you expected and don't see is the portal's to add, not a
   QuickBooks record to fix: on the family's page under **Families**, the **Portal sign-ins** box, **Add guardian**,
   with their name and the email address they will sign in with. Nobody can sign in, whoever you add, until parent
   sign-ins are switched on (part 7). A guardian who shouldn't sign in for a family any more is removed from the same
   box (**Remove**, with a note only staff see): they are signed out of that family at once.
4. **The daily read of every family's invoices, at the club's size.** The day after connecting, open Health.
   **Pass:** **Every family's invoices** is "Working" and finished within the day. A run longer than a few minutes
   carries on at the next wake by itself. QuickBooks turning the portal away for asking too often shows as a stop with
   `http_429` in the line's note; there should be none. The **Buy-out invoices** and **Volunteer reminders** lines
   read sensibly too: when the daily check and the reminders last looked, and nothing that needs attention.
   **If not:**
   [Health page warnings, every family's invoices](health-warnings.md#every-familys-invoices), and that page's entry
   for the line.
5. **The products and services:** on a payment requirement's page, **Read the list from QuickBooks**.
   **Pass:** the club's items are listed and a requirement can name its own. **If not:** note what the page said.
6. **Read Accounting links against the real books** (`/staff/links`, Accounting links under Families; it takes the
   permission to link families to accounting). It sends nothing to the books: a family the portal has is linked there
   to its customer, left unlinked, or unlinked again, and nothing else on it changes anything.
   **Pass:** every family you brought in reads **Linked**, confirmed by you, on the day you pressed; a family you added
   on Families while QuickBooks was connected reads **Linked**, made in the books from the portal, by you; a family
   added with no customer (by someone who may not link families, or while QuickBooks was disconnected) reads
   **Suggested** only where one of its guardians signs in with an address that really is on a customer no family is
   linked to (or on a parent record under it), and otherwise **Several possible** or **No match**. For such a family,
   open its row: a Suggested one lists the students **Confirm** would link with it (a name on exactly one student on
   each side) and those it would leave, and, in books with a parent type, the guardians it would link to the Parent
   customer under it whose email field holds their sign-in address; press **Confirm** where the customer really is
   that family's, and it reads **Linked**, confirmed by you, or **Linked, with differences** while anything is left
   over: a student left is shown among its differences (an inactive student customer left is only counted on the
   row), and, in books with a parent type, so is each guardian Confirm didn't link to a Parent customer of their own,
   whom you can link in the row's opening with **Link this guardian** where a Parent customer under it is free for them
   and no change for them or that customer is waiting, stuck or kept on Reconciliation. Its money is read at its next page load. A Several possible or No match family takes **Pick a different customer**, from the customers no family
   is linked to, with the same confirm step; **Leave unlinked** keeps a family with no customer in the books yet out
   of the suggestions until you undo it. With several Suggested rows, tick them (the header box ticks every Suggested row
   shown) and press **Link N to their suggested families**: its Drawer lists each customer and its family, then says
   what happened to each, each linked as its own **Confirm** would, up to 200 at a time. A link carried over from the roster (on an installation
   that had families before) offers **Confirm this link** in its row, which records it as checked by you. A linked family's row
   offers **Unlink from the books**: unlink a test family you linked, and its row reads Suggested or No match again,
   its guardians' Home and Payments say the club hasn't connected their payments yet, and Balances counts it in one
   line; link it again with **Confirm** (a Suggested row), or, for another customer, **Leave unlinked** and then **Pick a
   different customer**, and its money is read afresh. Under **Customers with no family** on Accounting links, a
   customer the page suggests or lists for a family the portal has offers no **Create a family from this**: its row
   names that family and links to its row on the page; don't press **Create in QuickBooks and link** for a
   family whose customer is already in the books (it would make a second customer); and the
   count of customers with no family that Reconciliation's notice gives matches the list on Accounting links. A linked family whose records differ from the
   books' copy reads **Linked, with differences** instead, still saying how its link was made, and its row's opening
   lists each difference with the portal's value and the books': a family you brought in has the Parent customers
   QuickBooks holds under it counted until its guardians are linked to them; rename a student in QuickBooks, refresh
   the roster, and that family shows both names; a student moved to another family in QuickBooks shows where
   QuickBooks has them, in the words the family's page uses; a change waiting or stuck on Reconciliation is named in
   Reconciliation's words with a link there, and a rename, move or make-inactive kept in the portal of a family, member
   or student still linked is named in its own words beside its difference, with Give up beside the difference's
   presses for someone who may change families (it stays on Reconciliation too; a guardian's, one held for a balance,
   one refused as a taken name, and one with no difference whose value QuickBooks doesn't hold either show only
   there). Under the status filter, Carried over and Linked, with differences can
   count the same family. **If not:** note the family, the status it read and
   what you expected; a suggestion that names the wrong customer is the most important to report, then a difference
   that isn't one (both values the same) or one the page misses.

## 7. A pilot with a few families

1. **Choose three to five families** who will tell you what confused them. Check each has its guardians in the portal,
   with the email address each signs in with, and add any that are missing on the family's page (part 6, step 3).
   **Pass:** **Parents** lists each of their guardians, and Settings, Parent sign-ins counts them among those who could
   sign in.
2. **Switch parent sign-ins on, and leave welcome emails off:** Settings, Parent sign-ins, **Configure**,
   step 1, **Switch parent sign-ins on**.
   **Pass:** the step says "Parent sign-ins are on." No email goes to anyone: every guardian the portal holds could now
   sign in, but only those you tell will know to. Scheduled reminders stay off while welcome emails are off;
   don't press **Remind now** on Signed forms during the pilot: it emails every guardian still to sign that form.
   **If not:** the step lists what is missing first (working mail).
3. **Tell the pilot families** the portal's address and to sign in with their email and a password. With welcome
   emails off, nobody is sent the link that chooses a password by themselves: with the club at Standard, tell each
   family to start at **Set up or reset my password** on the sign-in page (`/sign-in/password`), type their email, and
   choose a password from the link mailed to them, which signs them in. (At Strict that page mails no link to choose a
   first password: use **Resend welcome email** instead.) Or send each pilot guardian their welcome from their page under
   **Parents**, **Resend welcome email**: it carries the same kind of link, working for 7 days. Ask each to, on their own phone:
   look at Home and Payments, sign a form, sign up for a shift and check in at it, update their details, and try
   Display.
   **Pass:** each finishes without help (the product's first principle). **If not:** write each place they got stuck
   in `docs/ui-backlog.md`, with the page and the date.
4. **Watch while they do:** Health, the staff home and the audit log.
   **Pass:** nothing on Health needs attention because of them, and the audit log shows their sign-ins and changes.
   **If not:** [Health page warnings](health-warnings.md).
5. **Show families a school's calendar, if the club wants one.** Settings, Integrations, **Turn on outside calendars**, then
   **Add a calendar** with the address of a real public one (the school's website or a public Google calendar). Look over
   what it found, leave out what families don't need, and **Show** it. Then sign in as a parent and open **Calendar**.
   **Pass:** its next events are in the Agenda and the Month at the times the school's own calendar gives, each marked
   with the name you gave it; one opened says when it was last read; and Home shows none of them.
   **If not:** note the event, the time it showed and the time the school's calendar gives.

## 8. Switch welcome emails on

1. **Settings, Parent sign-ins, step 2, "Welcome emails".** Read the sample email (each welcome carries a link,
   made for its person when it is sent, to choose their password; it works once, for 7 days, and a guardian who has a
   password already is sent the welcome with no link) and how many people would be emailed now, then **Switch welcome
   emails on**.
   **Pass:** they go out a few each minute; Health's mail line stays "Working". From now on, scheduled form reminders,
   volunteer due-date nudges and the payment and checklist reminders also go, from 9:00 club time. **If not:** **Switch welcome emails off** stops the rest
   at once; Health's mail line says why sending failed ([outgoing mail](mail.md)).
2. **Anyone welcomed before the portal signed parents in with a password** (an installation that welcomed its families
   while parents signed in with a code alone) has no password and is not welcomed again by themselves. Settings,
   Parent sign-ins shows **Passwords not chosen yet** while there is anyone to email: everyone who can sign in, has no
   password, passkey or connected account that works, and has no link to choose one that still works. A pilot guardian of part 7 who chose a password isn't
   counted, and nor is one whose link from part 7 still works. Read the count, then **Email a set-up link to everyone
   who can sign in and hasn't chosen a password**.
   The section shows the email it sends, beside the button.
   **Pass:** the answer says how many are queued, and they go out a few each minute: someone welcomed before gets the
   email "Choose your password for" the club, with the link; anyone never welcomed gets the welcome. The section goes
   away as soon as you press, since everyone it counted is then waiting for their email, and it shows no progress: the
   audit log's `parent.welcome.sent` rows are the emails that went. It comes back only for someone whose link ran out
   (after 7 days) unused: press again for them when you choose. **If not:** Health's mail line says why sending failed,
   and while it fails Health's parent sign-ins line says welcome emails are waiting.

## 9. The club store and online dues, if the club has either

Only for a club that wants a store, or whose families will pay their dues online, and before its families see it. For a
store, do the checks for the place it will be. For dues, do the checks for the service that takes them, which need no
store. Billing families (checks 22 and 23) is for any club whose books are in QuickBooks. Skip the others. The portal's
tests answer for Square, Stripe and QuickBooks from stand-ins, so none of this has been seen at the real ones. Use a test
host, a test family with a student, and two test guardians in two families.

The store is chosen in **Settings, Store**, by an Admin, under "Where is the club's store?". It can't be moved while an
order waits for payment. New items start hidden: families see one only after **Store items** shows it. Families open the
store from Home's **Open the store**, or from **Store** under **More**.

**Square**, in Square's sandbox. Three things work differently there than for families (read in Square's own pages on
2026-12-28):

- **Paying.** Square's sandbox page shows a preview: its card fields and pay button are off. Press **Test Payment**, which
  completes the payment once. No card can be typed, so none can be declined
  ([Square staff, 2026-10-28](https://developer.squareup.com/forums/t/unable-to-test-payment-flow-in-sandbox-for-square-hosted-checkout-page/27682)).
  If Square doesn't bring you back afterwards, open the order in the portal yourself and note it.
- **Refunding.** The Sandbox Square Dashboard shows refunds but can't make them
  ([Square Sandbox](https://developer.squareup.com/docs/devtools/sandbox/overview)). In Square's
  [API Explorer](https://developer.squareup.com/explorer/square), choose **Sandbox** and the test account, and send
  **Refund payment** with the payment's id and the amount in cents.
- **Signing in.** With the club's own Square app, first open the test account's Sandbox Square Dashboard, from Square's
  Developer Console, in the same browser. Without it Square's sign-in page doesn't work in the sandbox
  ([OAuth walkthrough](https://developer.squareup.com/docs/oauth-api/walkthrough)).

1. **Connect it.** Choose **Square** and **Use Square**. Under **Change how Square connects**, choose **Square's
   sandbox** and **Save how Square connects**, then **Connect Square** and sign in to a sandbox seller. Through Boosters
   Rocket, the portal must be registered first (**Register this portal**); with the club's own Square app, its keys must
   be saved first (the sandbox's start with `sandbox-`), and that page shows the two addresses to give the app. Set a sales tax in Square on one item.
   **Pass:** Square brings you back, and Store settings names the account and location and says "Sandbox: no money
   moves". Within 15 minutes Store items lists the location's items with their sizes, prices and stock, all hidden.
   An item whose first photo in Square is a JPEG or PNG of 5 MB or less shows it there too, the right way up.
   **If not:** note the words shown, and Health's Square line.
2. **Pay for an order.** Show the taxed item, with two sizes. As a test guardian, put both sizes in the bag, one for a
   student and one for the family, press **Pay on Square**, and pay on Square's page.
   **Pass:** Square's page shows both lines and the same total, plus the sales tax set in Square; it brings you back to
   the order, which reads **Paid** within a few minutes (15 at most) with the same tax and total as Square's page; an
   order of an untaxed item says nothing of tax; Store orders has it under **Ready to pick up**; and
   the other family's Store page doesn't show it. In Square, the order names the student by first name only, and no
   family name or email the portal sent. **If not:** press **Check again** on the order, and note what it says.
   Then ship one. Put one sales tax on every item in Square. In Settings, Store, tick **Families can have orders
   shipped** at $8.00, and in Store items mark an item **Can ship**. Buy it with **Ship it**, and pay.
   **Pass:** Square's page shows the item, Shipping $8.00 and one tax on both, once each, and asks for no address; the
   order reads **Paid** with the same total and tax, and is in **To ship**. In Square, the order holds no address.
   Then take the tax off one item in Square and ship another order. **Pass:** the shipping has no tax.
   **If not:** note what Square's page and order show for shipping and tax, and don't turn shipping on for families.
3. **Pay with a discount code.** On **Discount codes**, make one code for $5.00 off the whole bag and another for 10% off
   the taxed item alone. As a test guardian, put two of one size of the taxed item and one untaxed item in the bag, type
   the first code, press **Use this code**, note the total before tax, and pay on Square. Then do it all again with the
   second code.
   **Pass:** each time, Square's page shows the code's word and the money off, once and not once a piece, a total that
   is the bag's plus sales tax worked out on the lower price, and nowhere to type a coupon or use rewards. In Square's
   Dashboard the order has a discount named with the code's word, for the same cents. The portal's order reads **Paid**
   with the code, the tax and what Square took. **If not:** if the bag says Square isn't taking orders, Square refused
   the discount or took another amount off; families can't use codes there yet. End both codes, and note the words, the
   time and what the order shows in Square's Dashboard.
   Then ship an order with a code, with one sales tax on every item in Square, as at the end of check 2: once with the
   first code, and once with a code for 100% off the whole bag, so that only the shipping is left to pay.
   **Pass:** the code takes nothing off the shipping; the tax is worked out on the lower price and on the shipping, once
   each; and both orders read **Paid** with Square's own total and tax. **If not:** if the bag of the free items says
   Square isn't taking orders, note what Square's Dashboard shows for the order's tax; end every code for 100% off.
4. **Refund one, and leave one unpaid.** Refund the paid order with API Explorer. Make another order and don't pay it.
   **Pass:** the first reads refunded within 15 minutes; the second closes after a day, its page says nothing was
   charged, its pieces can be bought again, and its old payment page takes no payment. **If not:** note which part
   didn't happen, and Health's Store line.
   Then the public shop, which stays closed for every club until both parts of this pass:
   - **A buyer pays.** On Store items, tick an item with a price and press **Sell in the public shop**. On **Settings,
     Store**, under **Public shop**, say how to pick up and press **Open the shop**. In a private window, signed in to
     nothing, open the shop's address, **Add to bag**, give a name and an email address you can read, and press
     **Test Payment** on Square's page.
     **Pass:** Square's page shows the portal's total, a line with no name on it, and nothing you typed in the shop; it
     brings you back to **Your order**, which reads paid within a few minutes; one receipt arrives, whose link opens that
     order; and Store orders lists it under **Public shop** with the name you gave. In Square, the order's reference is
     the portal's order, and its total in cents is what you paid. **If not:** note the whole address Square brought you
     back to, except the part after `/shop/order/`, the words shown, and the order's state in Square.
   - **A buyer leaves one unpaid.** Order again, leave Square's page open without paying, and wait 45 minutes.
     **Pass:** the order reads "This order wasn't paid, so nothing was charged", its piece can be bought again, and
     Square's page, still open, takes no payment when you press **Test Payment**. In Square the order is canceled.
     **If not:** close the public shop, and note what Square's page did and whether money was taken.

**Stripe**, in test mode:

5. **Connect it.** Choose **Stripe** and **Use Stripe**, then **Use the club's own Stripe key**, paste a test key
   (`sk_test_` or `rk_test_`) and **Connect with this key**.
   **Pass:** Store settings names the account and says **Test mode**, and Store items lists its active products, each
   Price's nickname as a size. If it says Stripe can't reach this portal's address, payments show within 15 minutes
   instead of at once. **If not:** note the words shown. A restricted key may lack a permission: try a secret key.
6. **Pay for an order.** Stripe keeps no stock, so give one size a count of 2 with **Set stock for Stripe products**, and
   show the item. As a test guardian, buy one and pay with Stripe's test card, 4242 4242 4242 4242.
   **Pass:** Stripe's page shows the portal's total; it brings you back to the order, which reads **Paid**; the count is
   now 1; and the other family sees nothing of it. In Stripe, the payment carries no family name or email but what was
   typed on Stripe's page. **If not:** press **Check again**, and note what it says.
   Then ship one: tick **Families can have orders shipped** at $8.00 and mark an item **Can ship**, as in check 2, and
   buy it with **Ship it**. **Pass:** Stripe's page shows Shipping $8.00 and asks for no shipping address, and the
   order reads **Paid** at the portal's total and is in **To ship**. **If not:** when you press pay and read "Stripe's
   prices have changed", either Stripe counts shipping in its subtotal, or it refused the request. Stripe's own
   request log (Developers, Logs) says which: note it, and leave shipping off.
   Do the same with a restricted key (`rk_test_`), and note which permissions it needed for shipping.
7. **Pay with a discount code.** First **Disconnect Stripe** and connect a restricted test key, allowed to write Checkout
   Sessions, Coupons and Webhook Endpoints and to read the account, Products, Prices, PaymentIntents and Charges. Write
   down what Stripe calls each one, and any other it asks for. Show a second product. On **Discount codes**, make one
   code for $5.00 off the whole bag and another for 10% off one product alone. As a test guardian, put both products in
   the bag, type the first code, press **Use this code**, note the total, and pay. Then do it again with the second.
   **Pass:** each time, Stripe's page shows the code's word, the money off and the bag's total, with nowhere to type a
   promotion code. In Stripe's Dashboard the payment is that total, and the order's coupon is gone from Coupons within 15
   minutes. The portal's order reads **Paid** with the code. **If not:** note the words, and what the payment shows in
   Stripe's Dashboard.
   Then ship an order with a code, as at the end of check 6: once with the first code, and once with a code for 100% off
   the whole bag, so that only the shipping is left to pay.
   **Pass:** Stripe's page takes the code off the items and never off the shipping, and both orders read **Paid** at the
   portal's total. **If not:** note the words and what Stripe's page showed; end every code for 100% off.
   Then connect a restricted key that can't write Coupons, and check out with a code as the other test guardian.
   **Pass:** the bag says "This code can't be used right now. Remove it to pay, or ask the club." and keeps its code; the
   audit log's entry for the order closed says `key_cannot_make_discounts`; and with the code removed the same bag can be
   paid. **If not:** note what happened, and end the codes. Connect the first key again before going on.

Checks 8 to 11 only if the club will have Stripe add sales tax, still in test mode:

8. **Turn on Stripe Tax.** On Store settings, before touching Stripe's tax pages, Stripe's card should say its tax setup
   isn't finished. Press **Open tax setup in Stripe**, finish it there, and press **Check again**. Then **Turn on Stripe
   Tax**, and add a place where the club collects tax in Stripe's tax locations.
   **Pass:** the button opens Stripe's test-mode tax pages; the card goes from "isn't finished" to "Not added to
   orders.", then, once on, says Stripe has no place until you add one, and "Added by Stripe Tax." after.
   **If not:** note the words shown and the page Stripe opened.
9. **Pay for a taxed order.** Buy an item as in check 6, and type an address in the place you added.
   **Pass:** Stripe's page asks for the address and shows the tax before you pay; the order reads **Paid** with the same
   tax and total as Stripe's page; and Store orders shows the tax under the total. Record this one on
   [#181](https://github.com/bmsimp/boosters-rocket/issues/181). **If not:** note what each page says.
   Then ship one, as in check 6, to a parcel address in the place you added, and on Stripe's page give a card's address
   in another state. **Pass:** the tax is for the parcel's address, not the card's, and is on the shipping too where that
   state taxes it; Stripe's page asks for no shipping address; and in Stripe a customer has the parcel's name and address
   and no email but the one typed on Stripe's page. Do it once more with a code for $5.00 off: the tax is on the lower
   price. **If not:** note the address Stripe taxed (the payment's tax details say), and turn shipping off for families
   while Stripe Tax is on.
10. **Try the odd ones.** Buy one item whose price in Stripe has no tax behavior, with no default set in Stripe's tax
    settings; buy one whose price already includes tax; set a pickup place on a clothing product in Stripe and buy it
    with an address in another town; type an address Stripe can't place; and ship an order to a real street with a ZIP
    code that doesn't exist.
    **Pass:** the first goes through; the second does too, and its order says its total includes the tax; the third is
    taxed for the pickup place; the fourth is refused or put right on Stripe's own page, with nothing charged; and the
    shipped one is taxed for its town or refused on the bag, never taxed for the card's address. **If not:** note
    which one and what Stripe's page said. If the first is refused, "Stripe's prices have changed" is the wrong thing
    to tell a family: say so on [#181](https://github.com/bmsimp/boosters-rocket/issues/181) before a club uses this.
11. **Try a restricted key and an unfinished setup.** With no order waiting, press
    **Disconnect Stripe** and connect a restricted key that did checks 5 and 6 but lacks Stripe's `tax_settings_read`
    permission; then disconnect again and connect one with it. If Stripe lets you undo its tax setup (its head office
    address), do so with tax on and check out. **Pass:** the first says the key can't read the club's tax setup, and
    the second can turn tax on; the checkout is refused with "The club's store can't take payments right now", and
    Health has a Stripe line.
    With tax on and a restricted key that can't write Customers, check out an order to ship. **Pass:** the bag says Stripe
    couldn't open a payment page, nothing is charged, and the audit log's entry for the order closed says
    `key_cannot_make_customers`; an order to pick up still goes through. Write down what Stripe calls that permission.
    **If not:** note the words shown. Connecting another key turns Stripe Tax off: turn it on again after.

Then, for every club with its store in Stripe:

12. **Refund one, and leave one unpaid**, as in check 4, in Stripe. **Pass** and **If not** are the same.
    Then the public shop, as in check 4:
    - **A buyer pays**, with Stripe's test card, 4242 4242 4242 4242. **Pass** is the same, on Stripe's page; in Stripe, the
      payment's session carries the portal's order as its reference, and no name or email but what was typed on
      Stripe's page.
    - **A buyer leaves one unpaid**, with Stripe's page left open, for 45 minutes. **Pass** is the same; Stripe's own page
      says it has expired, and the session reads Expired in Stripe. **If not:** close the public shop, and note both.
    Then, with nothing waiting, **Disconnect Stripe** and connect the club's live key before families pay: test mode
    takes no money.

**QuickBooks**, connected to an Intuit sandbox company:

13. **Read the items.** Run check 1 of [part 2](#2-check-the-portals-requests-in-the-intuit-sandbox) first: its row
    "Making a store order's invoice" must be as expected. Then choose **QuickBooks Online** as the store and open Store
    items.
    **Pass:** it lists the company's products and services with a price, hidden, each with its category and whether it's
    taxable; **Read items from QuickBooks** brings in a price just changed there. **If not:** note the words shown, and
    Health's Store line.
14. **Create an item in QuickBooks.** On Store items, **Create an item in QuickBooks**: make one **Taxable** and one **Tax
    exempt**.
    **Pass:** each appears once in QuickBooks' own list, with the price, income account and tax choice you gave. The check
    in part 2 doesn't try this request, so this is the first time QuickBooks sees it. **If not:** note QuickBooks' words
    on Store items, and don't press again until you have looked for the item in QuickBooks.
    Then press **Change this item** on one of them, then **Change in QuickBooks**, change its price alone, and
    **Save to QuickBooks**.
    **Pass:** QuickBooks shows the new price, with the item's name, description, income account and sales tax as they
    were, and Store items shows it too. Open the Drawer again, change the price in QuickBooks, then save another in the
    Drawer: it says someone changed the item there, and QuickBooks keeps its own. Give one the other's name: it says the
    name is taken. Empty its description: QuickBooks' is empty too. **If not:** note the words shown, and look at the item
    in QuickBooks and at Reconciliation.
    Then tick one and press **Retire 1 item**.
    **Pass:** it is inactive in QuickBooks and gone from Store items. Choose **Retired items** under Show, tick it and
    press **Bring back 1 item**: it is active in QuickBooks again, with its price, income account and sales tax as they
    were, and hidden in the store under the name it had, with nothing added to it. Retire a product QuickBooks counts:
    with some left it is refused; at 0 it is retired, and QuickBooks' inventory reports show no adjustment made for it.
    **If not:** note the words shown, the item's name in QuickBooks, and any adjustment.
15. **Order both and pay.** Show both. As a guardian of a family linked to a customer, buy one of each and press **Pay** …
    **online**; then receive the payment in full on that invoice in QuickBooks.
    **Pass:** one invoice is on that family's customer, with a line for each and tax on the taxable one alone (if the
    company charges sales tax); the order's page gets its Pay button; and the order reads **Paid** within 15 minutes of
    the payment. QuickBooks doesn't bring a family back to the portal after it pays. **If not:** look at the invoice in
    QuickBooks and at Reconciliation, and note both.
16. **Leave one unpaid for 7 days.**
    **Pass:** the invoice is voided in QuickBooks and the order closes, its pieces back in the store. An invoice with
    part of it paid is never voided. **If not:** note the invoice's state and Health's Store line.
    Then make one more order, delete its unpaid invoice in QuickBooks, wait 15 minutes, and on Store orders press
    **Change this order** on it, then **Cancel this order**. **Pass:** that couldn't be pressed before the invoice was
    deleted; the order is cancelled, and its pieces are back in the store. **If not:** note the words shown.

17. **Use a discount code.** Run check 1 of part 2 again: its row "A discount code on a store order's invoice" must be as
    expected. In QuickBooks, Settings, Account and settings, Sales, turn on **Discount**; press **Read items from
    QuickBooks** on Store items; on **Discount codes** make one code for the whole bag and one for chosen items. As a
    guardian of a linked family, order with the first, then with the second, and receive each payment in full.
    **Pass:** each invoice has its lines at full price, one discount line, and the order's lower total; the order's page
    gets its Pay button; and each order reads **Paid** at the lower total. **If not:** note the words shown, the invoice's
    lines and total, and Reconciliation.
    Then order a taxable item with a code (if the company charges sales tax).
    **Pass:** the total before tax is the order's, and it reads **Paid** once paid. Write down the tax, and whether it is
    on the price before or after the discount. **If not:** note the invoice's total and its tax.
    Then put a code in a bag, turn **Discount** off in QuickBooks, and check out without reading the items again.
    **Pass:** the family reads that nothing was charged, its bag is back with its code, and no invoice stands unpaid.
    Write down what QuickBooks answered (the order's rows in the audit log). Read the items again: **Discount codes** says
    codes don't work, and the bag has no field for one. **If not:** note the invoice's total and the words shown.

**Shipping through QuickBooks**, still in the sandbox, for a club that will ship orders. In part 2's check, the row
"Making a shipped store order's invoice" must be as expected first; it says the total before tax and the tax.

18. **Ship an order and pay for it.** In QuickBooks, add a service named Shipping and set up sales tax for the company's
    state. On Store items press **Read items from QuickBooks**. On Store settings, under Shipping, choose it as the
    **QuickBooks product**, set 8.00 and 3.00, tick **Families can have orders shipped** and **Save shipping**. Mark a
    taxable item **Can ship**. As a guardian of a linked family, choose **Ship it**, type an address in the same state,
    and pay; then receive the payment in full on that invoice.
    **Pass:** the invoice has the item, then a last line "Shipping" at $8.00; its total before tax is the order's; its
    ship-to is the address typed, with no name; the customer's own shipping address in QuickBooks is as it was; the
    order's page got its Pay button; and the order reads **Paid** and is in **To ship** within 15 minutes. **If not:**
    if the bag came back instead, look for `quickbooks.store_invoice.wrong_total` in the audit log: it has both totals.
19. **Ship the same order to two addresses with different tax rates**, one in another city of the same state and one out
    of state.
    **Pass:** note each invoice's sales tax. If they differ as the rates do, the address is doing its work. If they are
    the same, or both $0.00 with sales tax on, **note it**: the address may not be needed, or QuickBooks may want each
    line marked taxable.
20. **Set the Shipping product taxable, then not**, in QuickBooks, and ship an order each way to the same address.
    **Pass:** the tax on the first includes the shipping, and on the second it doesn't. **If not:** note both amounts.
21. **Ship an order with a discount code**, to an address with sales tax: put the code of check 17 in the bag, then
    **Ship it**, and pay. **Pass:** one invoice, with the items at full price, "Shipping" and one discount line; its
    total before tax is the order's; and it reads **Paid** once paid. Write down the tax, and which of the three it is
    on. **If not:** note the invoice's lines, its total and its tax.

**Billing families**, for any club whose books are in QuickBooks, whether it has a store or not. Connected to an Intuit
sandbox company, before anyone is billed in the club's own books:

22. **Run the check.** Run check 1 of [part 2](#2-check-the-portals-requests-in-the-intuit-sandbox).
    **Pass:** its row "Making a bill's invoice" is as expected: the invoice came back with the customer, both dates, the
    amount and the note the portal sent, it isn't marked to be emailed, and it has a Pay link if the check's other
    invoice with an address had one. **If not:** send a picture of the row to whoever maintains the portal, and bill
    nobody. A due date that came back changed usually means the customer's own terms replaced it.
23. **Bill one family whose email you read.** In QuickBooks, open Account Settings, Sales, and look for "Automatically
    send imported invoices": while it is on, QuickBooks emails every invoice the portal makes, whatever the portal asks.
    Turn it off unless the club wants those emails. Then give a test family's customer an address you read, and on a
    payment asked of that family press **Bill families**, **Check who to bill**, tick that family alone and bill it.
    **Pass:** within a few minutes QuickBooks has one invoice on that customer, with the amount and due date you gave;
    the family's Payments shows it with **Pay**, which offers a bank payment; and by the next day no email about it has
    come. Check who to bill again: the family has its invoice and can't be ticked. **If not:** note which part, and keep
    any email that came.

**The booster table**, for the portal's own store with no accounting:

24. **Sell one by hand.** Choose **The portal's store** and **Use the portal's store**, then on Store items **Add an
    item** with a photo from a phone and a count of 2, and show it. As a test guardian, **Order now, pay at the booster
    table**, twice. On Store orders, choose **Waiting for payment** in the **Show** menu. Press **Change this order** on
    the first, then **Mark paid**, with a note for staff; and on the second, then **Cancel this order**.
    **Pass:** the photo is the right way up; the first order reads ready to pick up and the second that nothing was
    charged; the note is nowhere in the family's pages; and one is left. **If not:** note which part was wrong.
25. **Hand it out from a phone.** At the table, mark the paid order picked up from Store orders on a phone, then **Undo
    picked up**.
    **Pass:** both take a press or two, and the family's page follows. **If not:** write where it was awkward in
    `docs/ui-backlog.md`.

**Dues on Square**, in Square's sandbox, with no accounting system on and payments tracked by hand. Ask two test families
for two payments with amounts:

26. **Connect it and pay two at once.** In **Settings, Integrations**, under "Can families pay online?", choose
    **Square**. On Square settings choose **Square's sandbox**, save, and **Connect Square** through Boosters Rocket. In
    Square, add a sales tax set to apply to custom amounts too. As a test guardian, open **Pay your dues**, tick both
    lines, and press **Test Payment** on Square's page.
    **Pass:** Square's page has a line for each, with a first name and no family name; its total is the portal's, with no
    tax, tip, coupon or reward asked for; it brings you back, and the payment reads as in within 15 minutes. The other
    family's Pay your dues hasn't changed. **If not:** press **Check again**, and note the words and Health's Square line.
27. **Pay a part, and refund.** As the other family, pay part of one line, then two lines in one payment. With
    API Explorer, refund the payment of check 26 in full, exactly half of the part payment, and part of the payment of two lines.
    **Pass:** the part leaves the rest owed; within 15 minutes the full refund makes both its lines owed again, half the part
    payment is owed again and no more, and the refund on two lines is on **Dues payments** under what needs a look,
    asking what it was for, with the right two amounts.
    **If not:** note the amounts on Dues payments and in Square. Half refunded must never read as all of it.
28. **Cancel one, and leave one.** Start a payment, copy Square's page address, and press **Cancel this payment**. Start
    another and leave it. A declined card can't be tried in the sandbox: watch for one with the first families who pay.
    **Pass:** the first closes with nothing charged and its old page takes no payment; the second closes after a day. **If not:** note which stayed open, and what its Square page says.
29. **Pay with a fee.** Set an **Online payment fee**, and pay one line.
    **Pass:** Square's page and the portal both show the fee as its own line, and the line reads paid for its own amount.
    Then take the fee off, and disconnect the sandbox before families pay. **If not:** note both totals.

**Dues on Stripe**, in test mode, only for a club with no accounting system whose families will pay their dues online.
Checks 30 to 37 are needed whether or not the club has a store. In Stripe's Dashboard, stay in the same test mode all the
way. Give a test season one payment requirement for each student, of $150.00, and one for the family, of $100.00.

30. **Choose Stripe.** In **Settings, Integrations**, choose **Track payments by hand**, **Stripe** and a fee of 4.00,
    tick the box and press **Save how families pay**. Then connect a test key, as in check 5.
    **Pass:** the page says Stripe is connected and **Test mode**. With the store elsewhere, Store items gains nothing.
    **If not:** note the words shown.
31. **Pay for two things.** As a test guardian, press **Pay your dues** on Home, tick both, and pay with the card
    4242 4242 4242 4242.
    **Pass:** Stripe's page shows three lines, the third **Online payment fee**, in US dollars, with the portal's total.
    It brings you back to "Your payment of $254.00 is in." One email comes, to that guardian alone. In Stripe, no family
    name or email the portal sent is on the payment, and the product catalog has nothing new. **If not:** press **Check
    again**, and note what each page says.
32. **Look for your currency choice.** In Stripe's settings, see whether Adaptive Pricing is on, and leave it as it is.
    **Pass:** the payment of check 31 reads $254.00 USD in Stripe. **If not:** note the currency and amount.
33. **Pay from a bank.** Turn on bank debits (ACH) in Stripe's payment methods, and as the other family's guardian tick
    the $150.00 one alone and pay with Stripe's test bank that succeeds.
    **Pass:** the payment reads "on its way" and can't be cancelled, then reads that it is in. **If not:** note what
    Stripe shows for it.
34. **Have a bank payment fail.** The same guardian ticks the $100.00 one and pays with Stripe's test bank that
    fails.
    **Pass:** the payment says nothing was charged, and the same thing can be paid again. **If not:** note both.
35. **Refund a part.** In Stripe, refund $50.00 of check 31's payment.
    **Pass:** within 15 minutes, **Dues payments** lists it under **Needs a look**, asking what it was for. **If not:**
    note the payment's words there.
36. **Refund the rest.** In Stripe, refund what is left of it.
    **Pass:** its page says the club refunded it, and both amounts are owed again. **If not:** note which isn't.
37. **Cancel one.** Start another payment, keep Stripe's page open in a tab, come back and press **Cancel this payment**.
    **Pass:** the portal says nothing was charged, and Stripe's old tab takes no payment. Leave one
    more alone for a day: it closes by itself, with nothing charged. **If not:** note which.
    With a restricted key (`rk_test_`), do checks 30, 31, 35 and 37 again: note any permission Stripe says is missing.
    Then disconnect, and connect the club's live key before families pay.

## Results

Add a row for each item each time you do it.

| Date | Part and item | Pass, fail or skipped | What you saw |
|---|---|---|---|
| 2026-11-17 | 2.1 | Fail (34 of 37 rows as expected) | On the proof-of-concept host against an Intuit sandbox company. "Making a family inactive": not as expected, refused with code 800; the check's clean-up later made all five of its records inactive, students and parents first. "Making a customer with an open balance inactive": noted, refused with code 6220. "Pay links on invoices": noted, 8 of 9 invoices carried a Pay link (on developer.intuit.com, the sandbox's); the one without was the check's own, made as a buy-out invoice is made. The owner then decided: a family is made inactive in one action, everyone under it first, and nobody with a balance is made inactive. The check now expects 800 and 6220, and adds a Pay link probe; run it again. |
| 2026-11-17 | 2.1 | Pass (every request as expected) | Run again at 6:03 PM against the Intuit sandbox company: every request answered as the portal expects. "A Pay link on a buy-out invoice": made as a buy-out invoice was made then, with no email address, the invoice came back without a Pay link; made again carrying a bill-to email address, it came back with one, its email status still not set (nothing was emailed). So QuickBooks gives a Pay link only to an invoice that carries an email address. "Making a family inactive once everyone under it is inactive": making the customer under the family inactive left the family's own version as it was. The owner then decided ("go with your recommendation"): a buy-out invoice carries, as its bill-to email, the sign-in address of the guardian who chose the buy-out; nothing is emailed by the portal or by QuickBooks. |
| 2026-12-09 | 1.1 | Done | Listed as already done in [#211](https://github.com/bmsimp/boosters-rocket/issues/211), whose date this is. |
| 2026-12-09 | 1.2 | Done | Listed as already done in [#211](https://github.com/bmsimp/boosters-rocket/issues/211), whose date this is. |
| 2026-12-09 | 1.3 | Done | Listed as already done in [#211](https://github.com/bmsimp/boosters-rocket/issues/211), whose date this is. |
| 2026-12-09 | 1.4 | Done | Listed as already done in [#211](https://github.com/bmsimp/boosters-rocket/issues/211), whose date this is. |
| 2026-12-09 | 1.5 | Done | Listed as already done in [#211](https://github.com/bmsimp/boosters-rocket/issues/211), whose date this is. |
| 2026-12-09 | 1.6 | Done | Listed as already done in [#211](https://github.com/bmsimp/boosters-rocket/issues/211), whose date this is. |
| 2026-12-09 | 1.7 | Done | Listed as already done in [#211](https://github.com/bmsimp/boosters-rocket/issues/211), whose date this is. |
| 2026-12-09 | 1.8 (checks 18 to 24) | Done | Listed as already done in [#211](https://github.com/bmsimp/boosters-rocket/issues/211), whose date this is. |
| 2026-12-09 | 1.12 | Done | Listed as already done in [#211](https://github.com/bmsimp/boosters-rocket/issues/211), whose date this is. |
