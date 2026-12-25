# Updates

Updating the portal to a new release, and Documenso or the other images when a dependency update moves them. Pick a
quiet time: the portal is away for a minute or two. The commands run in `~/booster-rocket/deploy`; add `--profile proxy`
if you use this installation's proxy, unless `COMPOSE_PROFILES` in `.env` already names it (a `--profile` typed on the
command line takes the place of that line). With forms (Documenso), the steps about Documenso apply; without, skip
them.

## 1. Before anything

1. Sign in as staff and open **Reconciliation**. Under "Changes waiting to reach QuickBooks", clear every rename of a
   family, member or student, every new student, and every move of a student, that is waiting or stuck there: press **Try again now** and wait
   for it to go through, or **Give up**, which is the way for one that can't go through. An update that changes how
   those changes are sent refuses to start while one is there (part 3 says how that reads), and changes nothing. A
   change to make someone inactive, a parent's change, a new family, a volunteer buy-out's invoice, and a change
   kept in the portal that QuickBooks didn't take can stay.
2. Read the release's notes on the repository's **Releases** page, for every release since yours. A note that says
   "change your .env" means a new line to fill in: `.env.example` has it. A release that moves Postgres to a new major
   version says so: follow [Moving to a new major version of Postgres](#moving-to-a-new-major-version-of-postgres)
   instead of part 2.
3. Back up the databases: `docker compose run --rm backup --now`. Note the time in the file names it prints: it is the
   way back. The start in part 2 checks for it: see [When the start stops for a backup](#when-the-start-stops-for-a-backup).
4. Once, if Documenso was running before Documenso became optional (`deploy/compose.yml` with `profiles: ["documenso"]`
   is that change): add `COMPOSE_PROFILES=documenso` to `.env` before you update, or `COMPOSE_PROFILES=documenso,proxy`
   with this installation's proxy (then leave `--profile proxy` off every command from now on). Without it, the update
   runs the portal without Documenso and forms can't be signed. Your Documenso lines stay as they are. Check it after
   part 2: `docker compose ps` lists `documenso`.

## 2a. With the published image

1. Get the release's files (the compose file and scripts can change too):
   ```bash
   cd ~/booster-rocket
   git fetch --tags
   git checkout <version>
   cd deploy
   ```
2. If `BOOSTER_ROCKET_IMAGE` ends in `:stable`, pulling gets the newest release; if it names a version, change it to
   the new one first.
3. Pull and restart:
   ```bash
   docker compose pull
   docker compose up -d
   ```

## 2b. With an image built from the checkout

1. Get the code you want to run: `git fetch --tags` and `git checkout <version>` (or a branch with a change not yet
   released: `git pull`).
2. Build and restart:
   ```bash
   APP_COMMIT="$(git rev-parse --short HEAD)" docker compose -f compose.yml -f compose.build.yml up -d --build
   ```

## 3. Check it

1. `docker compose ps`: `app` (and `documenso`, with forms) say `healthy`, `migrate` says `Exited (0)`. If `migrate` failed,
   `docker compose logs migrate` says why, and the app was not started on a database it couldn't bring up to date.
   One reason is the backup check, below. One is a database in an old text format ("made in an old text format
   (SQL_ASCII)"): follow [Converting an old database to UTF-8](#converting-an-old-database-to-utf-8). Another is a change the database refuses: the log shows a line starting
   "migration failed: Failed query", followed by the change itself, in which you'll find the words "Migration ...
   stopped, and changed nothing", and then a line starting "the database said:" with the reason and how many rows it
   is about. `docker compose logs db` shows the same reason as an `ERROR:` line. Every change of one update is made
   together or not at all, so when one stops, none of them is kept and the database is exactly as the version you
   were running left it. Two such changes are yours to clear: "Migration 0041 stopped, and changed nothing: ... staff
   change(s) to the roster are still waiting or stuck on the queue", and "Migration 0042 stopped, and changed nothing:
   ... staff move(s) of a student are still waiting or stuck on the queue". Run the previous version again
   ([Going back](#going-back)), clear them on **Reconciliation** as part 1 says, and update again. For any other,
   keep it as it is, report both logs' lines, and run the previous version until a fix comes.
2. Sign in as an Admin and open **Health**: **Version** names the new version, and every line reads as it did before
   ([Health page warnings](health-warnings.md) for any that doesn't).
3. Open the portal as a parent would (a test family): Home, Payments, Forms.

## The update that brings password sign-in

Up to this release, parents signed in with a code the portal emailed them. From it, they sign in with their email
address and a password they choose from a link the portal emails them, and on a phone or computer the portal doesn't
know yet, a code emailed to them too, or their own passkey or authenticator app once they have added one. The update
adds no line to `.env`, and `BETTER_AUTH_SECRET` stays exactly as it is: no update ever changes it, and a changed one
would stop every link and backup code already given out ([first install, part 3](first-install.md#3-fill-in-the-settings)).
After the update:

1. Parents who are signed in now stay signed in. Everyone else needs a password, and nobody has one yet.
2. Sign in as an Admin and open **Settings**, **Parent sign-ins**. With parent sign-ins and welcome emails both on
   (welcome emails need sign-ins on first), the section **Passwords not chosen yet** counts everyone who can sign in and
   has no password, and shows the email they will get. Press **Email a set-up link to everyone who can sign in and
   hasn't chosen a password** once.
3. Each person counted gets an email with a link to choose their password ("Choose your password for" the club). It
   works once, for 7 days. Someone never welcomed gets the welcome instead, with the same kind of link.
4. They go out five each time the worker wakes, and it wakes about once a minute: 300 people take about an hour, and
   500 about an hour and 40 minutes. While mail is failing it tries one a minute; Health's parent sign-ins line says so.
5. Meanwhile, and after a link runs out, a parent can always ask for a new link themselves at `/sign-in/password`
   ("Set up or reset my password" on the sign-in page), while the club is at Standard, where every club starts. Under
   Strict (Settings, Parent sign-ins, step 3) nothing is emailed from there to someone with no password: they ask the
   club, which sends the welcome again from their page on Parents.

## The update that brings portal sign-in for staff

From this release staff may sign in with a passkey, or a password and an authenticator app, that the portal keeps. The
update leaves it off: staff sign in with Microsoft or Google as before, and nothing changes until an Admin opens
**Settings**, **Staff sign-in** and presses **Turn on portal sign-in**. Before you go back to a release from before it,
turn it off ([going back](#going-back)).

## The first update past the release of 2026-11-21

An installation last updated on or before 2026-11-21 has every database change from 0056 to 0116 to make in one go, and
any newer ones with them. Do part 1 as always, its step 4 too if you use Documenso, and know this first:

- **All or nothing.** The changes are made together: if one fails, none is kept, and the version you had still runs
  on the database as it was (part 3, step 1).
- **Going back is a restore** of the backup from part 1, never the older version on the updated database
  ([going back](#going-back)). There the older version opens no form. Once the new version has been in use, the older
  one would also show every family a message or a file meant for one group, email parents who had turned message emails
  off, and ask families again for amounts their fundraising credit covered.
- **QuickBooks stays on.** It is a plugin from this update, turned on by itself where setup was finished. A
  connection made before keeps using the club's own Intuit app.
- **Documenso is turned on by itself** where the club had saved an address for it in Forms settings, and stays off
  otherwise.
- **New parts start off:** lending, fundraising credit, students' health details, outside calendars, the store, and
  portal sign-in for staff. Each waits for an Admin to turn it on.

Afterwards, besides part 3:

1. Open **Settings**, **Integrations**: QuickBooks Online is on and connected as before, and so is Documenso if the
   club signs its forms there.
2. Open **Health**: with Documenso on, the **Forms (Documenso)** line reads as it did before. With it off there is no
   such line.
3. Open a form as a parent would (a test family), and one already signed on **Signed forms**.

## Parents' phones and addresses

The update that makes a guardian's phone and mailing address the portal's own (rather than read from QuickBooks each
time) copies them in once, by itself:

- **What and when.** The worker copies each parent's phone and mailing address from their own record in QuickBooks
  (or, in books with no Parent customers, each family's from the family's own customer), once, after the first
  roster read the new version makes. It asks for that read itself at its first wake after the update, and again once
  an hour while a read fails. It needs QuickBooks connected to the company the roster was read from and a membership
  shape that names only customer types QuickBooks has; after a shape is saved, it waits for the read made under it.
  The Health page's **QuickBooks** line says, while the copy hasn't run, what it is waiting for
  ([Health page warnings: QuickBooks](health-warnings.md#quickbooks)).
- **Until then** parents see no phone or address on Home or Family. They can type their own on their Family page
  (**Update my details**), and the copy never replaces what a parent has typed.
- **A person whose records disagree.** A parent with records in two families that hold two different phones, or two
  different addresses (or one that holds one and one that holds none), is given none of that one: they type their own.
  Nobody is given a phone or address from a record whose email field doesn't hold the address they sign in with.
- **What was copied** is recorded once, as counts only, in the audit log: **Audit**, the row "Phones and mailing
  addresses taken into the portal from QuickBooks' records, once, with counts" from the worker (how many were given a phone, an address, whose records disagreed, who had no
  record of their own). After it, a change made in QuickBooks no longer reaches what parents see.
- **Sent on.** Each change a parent saves to their phone or address is then sent to their own record in QuickBooks
  (or the family's, in books with no Parent customers) by the worker, within a minute or two. Staff can change them
  too, on the person's page (or the family's page, in books with no Parent customers): a staff member's change is
  tried at once, and whatever doesn't go at once is left for the worker, about a minute later. Nothing is sent until
  the copy above has run, nor after the membership shape is saved until the roster has been read again: until then
  such a change waits on the **Reconciliation** page, which says so. Where QuickBooks holds
  a phone or address there that the portal didn't know of, nothing is sent over it: the change is listed on the
  **Reconciliation** page, which says which details differ but never shows them: staff who may see parents' details
  open **Compare the two** (recorded in the audit log) to see both, and from there staff who may also change families
  send the portal's details on purpose; or give it up.

## When the start stops for a backup

A new version often has changes to make to the portal's database. Before the `migrate` step makes them to a database
that already holds data, it checks that a backup of it was made in the last 26 hours: the time the last good backup
was recorded (the nightly one, or `docker compose run --rm backup --now`; the Health page's **Last backup** line shows
it). If there is none that recent, it changes nothing, the portal doesn't start, and `docker compose logs migrate`
says so and what to do:

1. Make a backup now, from `~/booster-rocket/deploy`:
   ```bash
   docker compose run --rm backup --now
   ```
   The backup runs on its own, with the portal stopped.
2. Start it again the way you started it, for example `docker compose up -d` (with `--profile proxy` if you use this
   installation's proxy). The check now passes and the update goes on.

The check never stops a first installation (an empty database has nothing to lose), and never stops a start with no
changes to make, such as a restart after the machine rebooted.

If you already have a backup of your own made since the portal last changed (a copy of the whole machine, say) and
can't make one now, let this one start go ahead without it:

```bash
MIGRATE_WITHOUT_RECENT_BACKUP=yes docker compose up -d
```

Use it only for that one start, on the command line. Never put `MIGRATE_WITHOUT_RECENT_BACKUP` in `.env`: it would
switch the check off for every update after this one.

## Converting an old database to UTF-8

Some installations' databases were made in an old text format, SQL_ASCII: those first started, or moved to Postgres 18,
between 2026-11-17 and the release that fixed it. New versions need UTF-8. On such a database the `migrate` step
changes nothing, the portal doesn't start, and `docker compose logs migrate` says it `was made in an old text format
(SQL_ASCII)`. A backup and a restore convert it, once, and keep everything. The portal and Documenso are away
meanwhile: allow half an hour, and pick a quiet time.

Do this with the new version's files checked out (part 2a or 2b, step 1): an older version's restore doesn't convert. The
commands run in `~/booster-rocket/deploy`; add the `-f` files you start the installation with.

1. See the format of each database:
   ```bash
   docker compose exec db psql -U postgres -Atc "select datname, pg_encoding_to_char(encoding) from pg_database where datname in ('booster', 'documenso')"
   ```
   `UTF8` needs nothing. Go on for each that says `SQL_ASCII`: `booster` is the portal's, and `documenso` is there only
   with forms.
2. Stop everything that uses the databases, leaving the database running, so that nothing is done after the backup and
   lost (leave out `documenso` if you don't have it):
   ```bash
   docker compose stop app worker documenso backup
   ```
3. Back up the databases, and note the file names it prints:
   ```bash
   docker compose run --rm backup --now
   ```
   This backup is the way back. The nightly backups remove old files, so copy it (without forms, only its one file) to a folder of its own and keep it
   until the club has used the converted portal for a few weeks. With the folder `BACKUP_DIR` names in `deploy/.env`:
   ```bash
   mkdir -p -m 700 ~/booster-rocket-before-utf8
   cp -p <BACKUP_DIR>/<booster-rocket file> <BACKUP_DIR>/<documenso file> ~/booster-rocket-before-utf8/
   ```
4. Restore the portal's database from that backup. The restored one is always UTF-8:
   ```bash
   docker compose run --rm --entrypoint bash backup /opt/booster-rocket/scripts/restore.sh /backups/<booster-rocket file> booster --replace --owner booster
   ```
   It says `Restored ... into the database booster (<number> tables, owned by booster), replacing what was there.`
5. If `documenso` said `SQL_ASCII`, restore it the same way:
   ```bash
   docker compose run --rm --entrypoint bash backup /opt/booster-rocket/scripts/restore.sh /backups/<documenso file> documenso --replace --owner documenso
   ```
6. Make a new backup. The restored database only knows of one from before it was made, which the
   [backup check](#when-the-start-stops-for-a-backup) would usually refuse:
   ```bash
   docker compose run --rm backup --now
   ```
7. Start the portal the way you always do, for example `docker compose up -d`. The update goes on from where it stopped.
8. Check it: the command of step 1 says `UTF8` for each, and then part 3. Look at a name with an accent, if the club has
   one: it reads as it did.

If a restore says `The backup didn't load`, that database was left as it was and nothing is lost. The lines above it say
why:

- `invalid byte sequence for encoding "UTF8"`: some text in it isn't valid UTF-8, which someone has to put right first.
- `could not create unique index`: two names that differ only in the case of an accented letter (Étui and étui) now
  count as the same. Rename one of them in the version you had, then start again from step 2.

If it was the portal's database, run the version you had ([Going back](#going-back)) and report those lines. If it was
only Documenso's, go on from step 6, since the update needs only the portal's in UTF-8, and report them.

The server itself still makes new databases in SQL_ASCII unless told otherwise. The portal's own steps always ask for
UTF-8; if you make a database by hand, do as [Documenso's runbook](documenso.md#forms-on-an-installation-that-started-without-them)
does.

## A parent's new sign-in email while the update starts

The update that drops what the retired reviews kept (migration 0046) removes a column the version before it still
names when a parent asks for a new sign-in email, or opens or confirms its link. In the seconds between `migrate`
finishing and the new `app` taking over, such a parent sees an error page. Nothing is lost: once **Health** names the
new version, they ask again or open the link again, and it works.

## Unlinking a family, or a parent's sign-in, while the update starts

The update that drops each guardian row's old copies of its QuickBooks customers (migration 0049) removes two
columns the version before it still names in one place: Unlink from the books, on **Accounting links**. In the seconds
between `migrate` finishing and the new `app` taking over, that press shows an error and changes nothing; once
**Health** names the new version, press it again. A version from before stage 3's slice 12b1 names the columns on
every read of a guardian row, so updating from one, every sign-in and every guardian page fails in those seconds the
same way, and works again once the new version is up. Nothing is lost.

If `migrate` itself stops with "Migration 0049 stopped" (`docker compose logs migrate`), nothing was changed: send
those words to the portal's maintainers, and run the version you had until they answer (Going back, below).

## Signing a form while the update starts

The update that lets another signing service take Documenso's place (migration 0102) removes columns the version before
it still names on every read of a form. In the seconds between `migrate` finishing and the new `app` and `worker` taking
over, opening or signing a form shows an error, and so do the staff pages about forms. Update when nobody is signing.
Once **Health** names the new version, open the form again. A signature already finished in Documenso isn't lost: the
new version asks Documenso and takes it up by itself.

## Going back

After a `migrate` that failed, nothing was changed, so no restore is needed: put back the previous version's files and
image (step 1 below) and start it the way you started it, for example `docker compose up -d`. Its `migrate` finds
nothing to do, and the portal runs as it did before the update.

Otherwise the databases move forward with an update and can't be moved back on their own, so going back is a restore
of the backup from part 1:

1. Put back the previous version's files and image: `git checkout <previous version>` and, for the published image, the
   previous version in `BOOSTER_ROCKET_IMAGE` (not `stable`), then `docker compose pull`.
2. Follow [restore, onto the same machine](restore.md#onto-the-same-machine-by-hand), steps 3 to 7, with the backup from part 1.

**Going back to a version from before the UTF-8 fix (issue #502).** On an installation that was
[converted to UTF-8](#converting-an-old-database-to-utf-8), that version's restore makes the database in SQL_ASCII again.
Nothing is lost, but coming forward needs the conversion once more.

**Going back to a version from before password sign-in.** The restore puts back the databases as they were before
the update, so every password, passkey, authenticator app, backup code and remembered phone or computer made since is
gone, and parents sign in with a code the portal emails them again, as they did. The restored databases know no
sign-in level either, so the club comes forward at Standard. Coming forward again is this update once more: parents
need a password again, so press **Email a set-up link to everyone who can sign in and hasn't chosen a password** as in
[the update that brings password sign-in](#the-update-that-brings-password-sign-in), and if the club was at Strict,
open **Settings**, **Parent sign-ins**, **Configure**, step 3, **Sign-in level**, and switch to Strict again.

**Going back to a version from before portal sign-in for staff.** If it is on, turn it off first, while the newer version
is still running: **Settings**, **Staff sign-in**, **Turn off portal sign-in**. The older version doesn't know it, and the
restore removes every sign-in staff made with it, so they need a Microsoft or Google account with the same email. The
portal refuses to turn it off while no Admin has signed in with Microsoft or Google. Then don't go back yet. Set
up Microsoft or Google first, and have an Admin sign in with it. An Admin who signs in with a passkey or a password can't
simply switch: another Admin resets their sign-in, and they leave the emailed link and sign in with the Microsoft or
Google account of the same email. A club with one Admin adds a second, who signs in with Microsoft or Google.

## Documenso and the other images

A dependency update (a pull request that changes `deploy/compose.yml`) may move Documenso, Postgres or the proxy to a new
version. Merge it like any change, then update as above. Documenso is the one to be careful with:

1. Read Documenso's release notes for every version between the old and the new, and look for changes to signing,
   the API, webhooks or embedded signing: the portal was checked against the version the compose file names.
2. After updating, sign a test form end to end, open the signed PDF, and check the Health page's forms line.
3. A dependency update never moves Postgres to a new major version: `.github/dependabot.yml` is told not to offer one
   (the build's lead chose this, so that a move is always a release of its own with the section below). It may move
   Postgres within its version (18.7 to 18.8, say): that is an ordinary update.
4. `better-auth` and `@better-auth/passkey` are updated together, to the same version: the passkey package asks for
   the `better-auth` of its own version. Dependabot offers them in separate pull requests, so merge neither alone:
   put both on one branch at the same version and merge that.

## Moving to a new major version of Postgres

Postgres keeps its data in a form that changes between major versions (16, 17, 18): a new major version can't start on
the old data. The data is moved instead: backed up by the old version, loaded into the new one, and checked. Booster
Rocket moved from Postgres 16 to Postgres 18 in this way; the release that does it says so in its notes.

Until the move is done, the database refuses to start on the new release, and nothing else starts either.
`docker compose up -d` stops with `dependency failed to start: container ... db-1 is unhealthy`, and
`docker compose logs db` says `Boosters Rocket: Postgres was NOT started, and no data was changed or deleted.`, why, and
the name of this section. Nothing is lost: the club's data is still in Postgres 16's own volume, exactly as it was. The
move only reads it, through a read-only mount, to copy it: it is never written to, deleted or set up again, and the
portal never starts on an empty database instead.

The move takes a few minutes for a club's data. The portal and Documenso are away while it runs: pick a quiet time.
Never go back to the previous version, or start it from another window, while a move is running.

### Before the move

Do these with the version you have now, before you get the new release's files.

1. Back up both databases, as in part 1: `docker compose run --rm backup --now`. Once the new files are checked out,
   this command waits for a database that won't start until the move is done.
2. Check there is room. The move makes a copy of the data to work from, one more backup of both databases, and a
   second copy of the data in Postgres 18's own volume. See how big the data is, then that the disk has at least four
   times that free:
   ```bash
   docker compose exec db psql -U postgres -Atc "select pg_size_pretty(sum(pg_database_size(datname))) from pg_database"
   df -h ~ /var/lib/docker
   ```
3. The move carries the portal's database and Documenso's, with the roles a first installation makes, and nothing
   else. If you made another database or role on this server yourself, back it up now with `pg_dump`: the move names
   any it finds before it changes anything. A `booster_restore_check` or `documenso_restore_check` left from a
   [restore check](backups.md#checking-a-backup-can-be-restored) isn't needed.

### The move

1. Get the release's files and images, as in part 2a, steps 1 and 2 (or 2b, step 1), then, for the published image:
   ```bash
   cd ~/booster-rocket/deploy
   docker compose pull
   ```
2. Move the data, from the top of the checkout:
   ```bash
   cd ~/booster-rocket
   scripts/move-postgres.sh deploy ~/booster-rocket-moving-to-postgres-18
   ```
   It stops the portal, its worker, Documenso and the backup service; copies Postgres 16's data into a volume of its
   own and starts Postgres 16 on that copy, read only; counts the rows of every table in both databases and backs both
   up with Postgres 16's own tools into `~/booster-rocket-moving-to-postgres-18` (a folder of its own: the nightly
   backups never remove these files); starts Postgres 18 on a volume of its own, where it makes the two databases and
   their roles from `deploy/.env` as on a first installation; loads both backups; counts every table again; and records
   the move only when every count is the same. Last, it makes the first backup with Postgres 18 into `BACKUP_DIR`.
   **Success** is the lines `booster: <n> tables, every one with the same number of rows as before.` and
   `documenso: <n> tables, ...`, then `The move is done: Postgres 18 holds the data. ...`, the command to start the
   portal, and exit code 0 (`echo $?`).

   If it stops at the start with `The Postgres 16 server also holds what the move doesn't carry`, and names a database
   or a role, nothing was changed. A `booster_restore_check` or `documenso_restore_check` can be left behind: run the
   same command with `--leave-others` at the end. For anything else, back it up first (Before the move, step 3), then
   do the same.
3. Start the portal as you always do, from `~/booster-rocket/deploy`: `docker compose up -d` (with `--profile proxy` if
   you use this installation's proxy; for an image built from the checkout, the command of part 2b, step 2).
4. Check it, as in part 3. The Health page's **Last backup** line shows the backup the move made.

If the move stops with a message, or is cut off (a closed window, a power cut), nothing is lost and nothing is half
done where the portal could see it: until a move has finished, a start is refused with a message that says so. Read
the message, put right what it names, and run step 2 again: it starts again from the Postgres 16 data. Run it once
more after it has finished and it says the data was already moved, and changes nothing.

The databases on Postgres 18 are made in UTF-8, so a move made with this version needs no conversion afterwards.

The database roles' passwords on Postgres 18 are the ones in `deploy/.env` when the move runs. If you ever changed one
in Postgres ([first install](first-install.md)), the same password must be in `deploy/.env`, as that section says.

### Backups from before and after the move

- Every backup made before the move, and the move's own two files, were made by Postgres 16. They load into Postgres
  18 with [restore](restore.md) as any backup does.
- A backup made by Postgres 18 (every one from the move on) can't be loaded into Postgres 16. `scripts/restore.sh`
  says so: `... was made by a newer version of Postgres than this server's (16...), so it can't be loaded here. The
  file itself is not damaged`. The file is fine, and Postgres 18 loads it. To go back to 16, use the old volume,
  below, not a backup. After going back, the previous version's `scripts/restore.sh` is the one on disk, and it says
  such a file `isn't a backup made by scripts/backup.sh, or it is damaged`: for a backup made after the move, that
  means only that Postgres 18 made it.

### Going back to Postgres 16

While Postgres 16's volume is still there, the previous version starts on it again, with the data as it was when the
move began. Anything done in the portal or Documenso since the move is not in it: it stays in Postgres 18's volume
and in the Postgres 18 backups in `BACKUP_DIR`.

1. Stop everything, from `~/booster-rocket/deploy`: `docker compose stop`
2. Always run this, from `~/booster-rocket`, even if no move was cut off. It stops whatever a move left behind and
   changes nothing else (it says `Nothing of a move was left here.` when there is nothing):
   `scripts/move-postgres.sh deploy --stop`
3. Copy the Postgres 18 backups to a folder of their own: Postgres 16's nightly backups go in the same folder and keep
   only the newest 14, so within two weeks they would remove them. With the folder `BACKUP_DIR` names in
   `deploy/.env`:
   ```bash
   mkdir -p ~/booster-rocket-postgres-18-backups
   cp -p <BACKUP_DIR>/*.dump ~/booster-rocket-postgres-18-backups/
   ```
4. Put back the previous version's files and image, as in [Going back](#going-back), step 1.
5. Start it: `docker compose up -d`. The Health page's **Version** names the previous version.

To come forward again later, update as above. The start is then refused again (Postgres 16 has been used since the
move), and `scripts/move-postgres.sh` says to run it with `--again` at the end. With `--again`, it first backs up what
Postgres 18 holds into `~/booster-rocket-moving-to-postgres-18/postgres-18-before-again`, and prints the files'
names. If Postgres 18 holds work done after the move (anything the portal recorded once it ran on Postgres 18), it
stops there, changes nothing else, and shows when the move was made and the newest record in each copy. The club
keeps one of the two:

- **The Postgres 16 data** (what was done since going back): run the move again with `--again --discard-18` at the
  end. The work done on Postgres 18 is then only in that backup: keep the folder.
- **The Postgres 18 data** (what was done before going back): do the same, then, before starting the portal, load the
  two files that backup printed over what was moved, from `~/booster-rocket/deploy`:
  ```bash
  docker compose up -d db
  docker compose run --rm --entrypoint bash -v ~/booster-rocket-moving-to-postgres-18:/moving:ro backup /opt/booster-rocket/scripts/restore.sh /moving/postgres-18-before-again/<booster-rocket file> booster --replace --owner booster
  docker compose run --rm --entrypoint bash -v ~/booster-rocket-moving-to-postgres-18:/moving:ro backup /opt/booster-rocket/scripts/restore.sh /moving/postgres-18-before-again/<documenso file> documenso --replace --owner documenso
  docker compose up -d
  ```
  What was done on Postgres 16 since going back is then only in Postgres 16's volume.

### Removing the old data

Leave Postgres 16's volume and `~/booster-rocket-moving-to-postgres-18` in place until the club has used the portal on
Postgres 18 for a few weeks and a [restore check](backups.md#checking-a-backup-can-be-restored) of a Postgres 18 backup
has passed. Removing them is the only step that deletes the old data, and going back to Postgres 16 is no longer
possible after it.

1. From `~/booster-rocket/deploy`, remove the containers but keep every volume (never add `-v` here: that would delete
   Postgres 18's data too):
   ```bash
   docker compose down
   ```
2. Remove Postgres 16's volume, and only that one: `docker volume rm booster-rocket-club_db-data`. Postgres 18's is
   `booster-rocket-club_postgres-data`; `docker volume ls` lists both before you start.
3. Start again: `docker compose up -d`. Docker makes a new, empty `db-data` volume, a few bytes that the database's
   start check reads as "nothing to move".
4. Delete the move's folder, which holds every family's records: `rm -r ~/booster-rocket-moving-to-postgres-18`.
