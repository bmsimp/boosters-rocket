# Restore

Bringing the portal and Documenso back from a backup: onto the same machine (a database went wrong, an update must be
undone) or onto a new one (the machine is gone). You need the backup files, `deploy/.env` as it was, and Documenso's
signing certificate with its passphrase ([backups](backups.md)).

A restore puts back everything as it was at the backup: anything done since (a form signed, a parent's change, an audit
row) is gone from the portal. QuickBooks is not touched; the portal reads it again on its own.

A backup made by Postgres 16 (from before the installation moved to Postgres 18) restores into Postgres 18 with these
same steps. A backup made by Postgres 18 can't be restored into Postgres 16 (`scripts/restore.sh` says it `was made by
a newer version of Postgres than this server's`; the file is fine): going back to 16 is done with its old volume, not
a backup ([updates](updates.md#going-back-to-postgres-16)).

The restored database is always UTF-8, whatever the backup's was: this is how an old SQL_ASCII database is converted
([updates](updates.md#converting-an-old-database-to-utf-8)). A backup holding text that isn't valid UTF-8 doesn't load, and
the database is left as it was.

The commands run in `~/booster-rocket/deploy`; add the `-f` files and `--profile` you start the installation with.

## From the portal

For a backup on this server made by the version of the portal that is running (most of them: those made since the
last update).

1. Sign in as an Admin and open **Settings, Backups**.
2. On the backup's row press **Restore this backup**, read what is lost, tick the box and confirm.
3. The backup service first makes a backup of how things are now, then puts both databases back. The page says when
   it is done; you may need to sign in again.
4. Check, as in [After a restore](#after-a-restore) (step 4 is done for you).

To undo it, put back the backup made just before, the same way. A backup made by another version of the portal says
so on its row: bring it back with the steps below.

## Onto the same machine, by hand

1. Choose the backup: `ls -l /srv/booster-rocket/backups` (the time is in each name, in UTC). Use the
   `booster-rocket-` and `documenso-` files with the same time.
2. Take a backup of what is there now, in case you want it back: `docker compose run --rm backup --now`.
3. Stop everything that uses the databases, leaving the database running:
   ```bash
   docker compose stop app worker documenso backup
   ```
4. Restore the portal's database, replacing it:
   ```bash
   docker compose run --rm --entrypoint bash backup /opt/booster-rocket/scripts/restore.sh /backups/<booster-rocket file> booster --replace --owner booster
   ```
   It says `Restored ... into the database booster (<number> tables, owned by booster), replacing what was there.`
   If it says the database is in use, a program is still connected to it (Postgres's own autovacuum doesn't count,
   and one that has just stopped is given a moment to go): step 3 again.
5. Restore Documenso's the same way:
   ```bash
   docker compose run --rm --entrypoint bash backup /opt/booster-rocket/scripts/restore.sh /backups/<documenso file> documenso --replace --owner documenso
   ```
6. Bring the portal up to date and start everything. For a backup made by an older version of the portal than the one you
   are starting, make a new backup first:
   ```bash
   docker compose run --rm backup --now
   ```
   The restored database only knows of a backup from before it was made, usually too old for the migration step's
   [backup check](updates.md#when-the-start-stops-for-a-backup), which would stop the start. Then `docker compose up -d`:
   the migration step brings the older backup up to the version you start.
7. Check, as in [After a restore](#after-a-restore).

A restore that fails leaves the database as it was: the backup is loaded beside it first, and only takes its name when
all of it has loaded.

## Onto a new machine

1. Install Docker, git and openssl, and get the files as in [a first installation](first-install.md), steps 1 and 4
   (the same release as the backup was taken on, or a newer one).
2. Put back `deploy/.env` as it was, and the signing certificate at the path it names (with `chown 1001` and
   `chmod 400`, as in [Documenso](documenso.md#1-make-the-signing-certificate)). Don't make new secrets: the backup needs
   the old `SETTINGS_ENCRYPTION_KEY` and database passwords. Without the old key every authenticator app is
   lost too, parents' and staff's: they sign in with a backup code; without one, a parent asks the club, and a staff
   member asks an Admin to reset their sign-in. Keep the old `BETTER_AUTH_SECRET` as well: with a new one
   every backup code stops working, parents' and staff's, and everyone is signed out. Keep `APP_URL` too: at another
   address no passkey works ([letting staff back in](staff-sign-in.md#after-a-change-of-the-portals-address)).
3. Copy the two backup files into `BACKUP_DIR`.
4. Start only the database: `docker compose up -d db`, and wait until `docker compose ps` says `healthy`. It makes the
   two empty databases and their roles, with the passwords in `.env`.
5. Restore both, as in steps 4 and 5 above (with `--replace`: the empty databases are replaced).
6. Bring the portal up to date and start everything. For a backup made by an older version of the portal than the one you
   are starting, make a new backup first:
   ```bash
   docker compose run --rm backup --now
   ```
   The restored database only knows of a backup from before it was made, usually too old for the migration step's
   [backup check](updates.md#when-the-start-stops-for-a-backup), which would stop the start. Then `docker compose up -d`
   (with `--profile proxy` if you use this installation's proxy).
7. Point the two addresses at the new machine, if it has a new network address.
8. Check, as below.

## After a restore

1. Sign in as an Admin and open **Health**. Each line says when that part last worked.
2. Look at **QuickBooks**, **Outgoing mail** and **Forms (Documenso)** first: a wrong `SETTINGS_ENCRYPTION_KEY` shows there as a
   token or password that "can't be opened" or "can't be read".
3. Open `<DOCUMENSO_URL>/api/health`: `"database"` and `"certificate"` both say `ok`. A certificate problem means the
   file or its passphrase isn't the one in `.env`.
4. Unless you made one in step 6, take a backup now: **Back up now** on Settings, Backups, or
   `docker compose run --rm backup --now`. The restored database holds the backup time recorded before it was dumped, so
   until this backup is made, starting a newer version is stopped by the migrate step's backup check
   ([updates](updates.md#when-the-start-stops-for-a-backup)).
5. Staff sign-ins are as they were at the backup. Look down **Settings**, **Staff**: someone whose sign-in was turned off
   since then can sign in again, so turn it off again, and someone whose sign-in was reset has their old one back, so
   reset it again if it was lost or stolen.
6. If the club keeps students' health details: the portal deletes again those past the club's date, and those of
   students who aren't active in their family in the restored database. Any a guardian deleted since the backup was
   made come back with the rest of that day, and so do all of them if an Admin had turned health details off since.
   On Settings, **Student health details**, check that they are on or off as they should be, and that the right
   people can read them. Tell families who deleted theirs to look again.
