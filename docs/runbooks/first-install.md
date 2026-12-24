# A first installation

From an empty machine with Docker to a signed-in Admin and a first backup. Follow it at the keyboard, top to bottom.
The main path runs the portal without forms. Forms (parents signing the club's forms in Documenso) are an optional
part, the `documenso` profile: the steps marked **With forms** are only for a club that turns it on.
Anything in `monospace` is typed exactly; words in `<angle brackets>` are yours to fill in. If a screen no longer
matches what is written here, trust the screen.

The other runbooks: [Intuit](intuit.md), [outgoing mail](mail.md), [Documenso](documenso.md) (forms),
[backups](backups.md), [updates](updates.md), [restore](restore.md), [reconnecting QuickBooks](quickbooks-reconnect.md),
[Health page warnings](health-warnings.md), [letting staff back in](staff-sign-in.md), and [before the first family](before-the-first-family.md), the checks only
a person can make before families use the portal.

## What you need before you start

1. A machine that stays on, with Docker Engine and its compose plugin, version 2.20 or newer (`docker compose version`
   answers), git, and openssl. Plan for 2 processor cores, 3 GB of memory and 20 GB of disk. With forms, Documenso
   alone uses about 1 GB of memory, and its image is over 2 GB; without it less is used, but building the portal's
   image on the machine needs room too.
2. An address pointing at that machine, for the portal (for example `https://portal.example.org`). **With forms**, a
   second one for Documenso, where forms are signed (for example `https://sign.example.org`): a name of its own. Ask
   whoever looks after the club's domain to add the names.
3. Either something already in front of the machine that gives the names https (a proxy or tunnel of your own), or
   ports 80 and 443 of the machine reachable from the internet, so this installation's own proxy can get certificates.
4. A mailbox the portal can send from (the parents' password links and sign-in codes come from it): [outgoing mail](mail.md).
5. An hour. With forms, Documenso's first start alone takes a few minutes.

## 1. Get the files

1. Sign in to the machine as the person who will look after it, and choose a folder for the portal's data, outside the
   checkout. This runbook uses `/srv/booster-rocket`:
   ```bash
   sudo mkdir -p /srv/booster-rocket/backups
   sudo chown "$USER" /srv/booster-rocket /srv/booster-rocket/backups
   ```
2. Get the portal's repository (its address is on its GitHub page, under **Code**):
   ```bash
   cd ~
   git clone <the repository's address> booster-rocket
   cd booster-rocket
   ```
3. Choose what to run. Once a release has been published, use it: `git checkout <version>` (for example
   `git checkout v1.0.0`; the repository's **Releases** page lists them). Until then stay on the default branch.

## 2. Make the signing certificate

Without forms, skip to part 3. **With forms**: Documenso seals every signed form with a certificate of the club's
own. Follow
[Documenso, part 1](documenso.md#1-make-the-signing-certificate) now, and come back with the file
`/srv/booster-rocket/documenso-signing.p12` and its passphrase.

## 3. Fill in the settings

1. Copy the example and make it private:
   ```bash
   cd ~/booster-rocket/deploy
   cp .env.example .env
   chmod 600 .env
   ```
2. Open `.env` in an editor (`nano .env`). Each line says what it is. Fill in every empty line but Documenso's, which
   are for forms only and stay empty without them:
   - `APP_URL`: the portal's address, with `https://` and nothing after the name, not even a `/`
     (this installation's proxy refuses to start with one, and says which line). Choose it for good: passkeys work
     only at this address, so changing it stops every one already made. The parents' sign-in page still asks for them
     and never sends an emailed code in their place, until an Admin removes them. The portal notes which
     address each passkey was made at: after a change, the Health page's Parent sign-ins line says how many no longer
     work, and on Settings, Parent sign-ins, the box "Passkeys from an earlier address" removes them all in one press,
     keeping any a parent has already added at the new address
     ([resetting a parent's sign-in](resetting-a-parents-sign-in.md), "After a change of the portal's address"). After
     it, a parent with an authenticator app signs in with its code, or a backup code. One with no app and no other
     passkey loses their backup codes with the passkeys; at Standard they sign in with their password and, on a phone
     or computer the portal doesn't know yet, a code we email, and at Strict they are signed out and their password
     leads them to add a passkey or an authenticator app before anything else. A new address also signs every parent
     and staff member out and leaves no phone or computer remembered, since browsers keep those sign-ins for the old
     address. Staff passkeys stop too, and someone with nothing else can't sign in until an Admin resets them, so see
     that an Admin has another way in before you change it, and change the redirect address at Microsoft or Google if
     staff use them ([letting staff back in](staff-sign-in.md#after-a-change-of-the-portals-address)). Don't change the
     address lightly once anyone has a passkey.
   - `CLUB_TIME_ZONE`: for example `America/Chicago`.
   - `CLIENT_IP_HEADER`: `x-forwarded-for` if you will use this installation's own proxy (step 5). With a proxy of your
     own, see [A proxy of your own](#a-proxy-of-your-own) below.
   - Every password and secret: make each one with `openssl rand -hex 32` and paste it in. `SETTINGS_ENCRYPTION_KEY` is
     the one exception: make it with `openssl rand -base64 32`. Never reuse one value for two lines. Keep
     `SETTINGS_ENCRYPTION_KEY` safe: it also seals parents' and staff's authenticator apps, so losing it loses every
     app (they sign in with a backup code; without one, a parent asks the club and a staff member asks an Admin to reset
     their sign-in), and after changing it the old one must stay as
     `SETTINGS_ENCRYPTION_KEY_PREVIOUS` for good ([backups](backups.md)).
   - `BETTER_AUTH_SECRET`: choose it once and keep it for good. The portal has no list of old values to fall back on,
     so changing it later, on the same database, at once: signs every parent and every staff member out; stops every
     set-up and reset link already emailed (each parent asks for a new one, or staff press **Resend welcome email**; for
     a staff member an Admin presses **Email a new link**, or they use **Reset my password** again)
     and every sign-in code; makes the portal forget every remembered phone and computer, so each asks for the second
     step again; stops every backup code, parents' and staff's, so someone who has lost their passkey or app can't use
     one until they make new ones; and starts the counts of wrong passwords and of link requests again. Passwords, passkeys and
     authenticator apps keep working: the apps are sealed with `SETTINGS_ENCRYPTION_KEY`, not with this.
   - `BACKUP_DIR`: `/srv/booster-rocket/backups`.
   - **With forms**: take the `#` off the line `# COMPOSE_PROFILES=documenso` (with this installation's own proxy as
     well, make it `COMPOSE_PROFILES=documenso,proxy`, and start with plain `docker compose up -d` wherever this
     runbook says `docker compose --profile proxy`: a `--profile` typed on the command line takes the place of that
     line). Then fill in Documenso's lines: `DOCUMENSO_URL`, its address, written as `APP_URL` is;
     `DOCUMENSO_DB_PASSWORD` and the three Documenso secrets, made as the others are;
     `DOCUMENSO_SIGNING_CERTIFICATE`, `/srv/booster-rocket/documenso-signing.p12`, and `DOCUMENSO_SIGNING_PASSPHRASE`
     its passphrase; and `DOCUMENSO_SMTP_*`, Documenso's own account mail
     ([outgoing mail](mail.md#documensos-account-mail)). Documenso won't start, and says which lines, while one it
     needs is empty.
   Paths must be full paths, starting with `/`.
3. Copy `.env` somewhere safe that is not this machine (a password manager the board shares is a good place). Without
   it a backup can't be read back.

## 4. Choose how to get the portal's image

There are two ways. Both run the same portal. First type `uname -m` on the machine. If it prints `x86_64`, either way
works. The published image is for x86-64 servers only, so an ARM server (it prints `aarch64`) builds its own: use the
second way.

- **The published image.** Releases are published to the GitHub Container Registry. Use it once a release exists: it
  is built and checked by the project, and an update is a pull. In `.env`, set
  `BOOSTER_ROCKET_IMAGE=ghcr.io/<owner>/boosters-rocket:stable`, where `<owner>` is the GitHub account in the
  repository's address, in lower case. (`stable` follows each new release; put a version such as `1.0.0` instead to
  stay on one until you change it.) Left empty, a start without `compose.build.yml` stops with "invalid reference
  format" and the words `SET-BOOSTER_ROCKET_IMAGE-IN-ENV`: the image hasn't been named.
- **A build from this checkout.** Use it until a release has been published, to run a change that hasn't been
  released yet, or on an ARM server. Leave `BOOSTER_ROCKET_IMAGE` empty. Every command
  below then names two files, `-f compose.yml -f compose.build.yml`, and the first start builds the image here (ten
  minutes or more).

The commands below are written for the published image. For a build, put `-f compose.yml -f compose.build.yml` after
`docker compose` in each one, and start it the first time with:

```bash
APP_COMMIT="$(git rev-parse --short HEAD)" docker compose -f compose.yml -f compose.build.yml up -d --build
```

(`APP_COMMIT` is the commit being built, so the Health page can say which version is running.)

## 5. The first start

1. From `~/booster-rocket/deploy`, start everything. With this installation's own proxy:
   ```bash
   docker compose --profile proxy up -d
   ```
   With a proxy of your own, leave out `--profile proxy`. **With forms** and this installation's own proxy, both
   named in `COMPOSE_PROFILES` (part 3), leave it out too: `docker compose up -d`.
2. Watch it come up: `docker compose ps`. Within a few minutes `db` and `app` say `healthy`, `migrate` says
   `Exited (0)`, and `worker` and `backup` say `Up`. **With forms**, `documenso` says `healthy` too and
   `documenso-settings` says `Exited (0)`; Documenso's first start runs its own database set-up and is the slowest.
   `migrate` sets up the portal's empty database; on later starts, before it changes a database that holds data, it
   checks that a backup was made in the last 26 hours ([updates](updates.md#when-the-start-stops-for-a-backup)).
   This first start has nothing to back up, so it is never stopped.
3. If something stops, its log says why: `docker compose logs <name>` (for example `docker compose logs app`). A line
   that names a missing setting means a line of `.env` is still empty.
4. Check the portal's address from your own computer's browser: it shows the setup page. **With forms**,
   `<DOCUMENSO_URL>/api/health` shows `"status":"ok"` too.
5. **With forms**: check that this machine can reach its own two addresses, with either kind of proxy. The portal
   calls Documenso at `DOCUMENSO_URL`, and Documenso sends its webhook to `APP_URL`, both by their public names, from
   inside the machine. A browser outside reaching them doesn't prove this: behind a router that doesn't send a
   machine's own traffic back to it, these calls fail while every browser works. From `~/booster-rocket/deploy`:
   ```bash
   docker compose exec app node -e "fetch(process.argv[1] + '/api/health').then(r => console.log(r.status), e => console.log(e.cause?.code ?? e.message))" "<DOCUMENSO_URL>"
   docker compose exec documenso node -e "fetch(process.argv[1] + '/api/health').then(r => console.log(r.status), e => console.log(e.cause?.code ?? e.message))" "<APP_URL>"
   ```
   Each prints `200`. Anything else (a timeout, `ECONNREFUSED`) means the names lead somewhere this machine can't
   reach from inside. Ask whoever looks after the network to turn on "NAT loopback" (also called "hairpin NAT") on
   the router, or to make the two names lead to this machine's own address inside the network; with a proxy of your
   own, ask whoever runs it. Then run both again. Until both print `200`, forms can't be signed. Without forms, there
   is nothing to check here.

## 6. Setup

1. Get a setup code on the machine:
   ```bash
   docker compose run --rm migrate node tools/scripts/setup-code.mjs
   ```
   It prints `Setup code: XXXX-XXXX-XXXX`. Running it again replaces the code.
2. Open the portal's address in a browser. Enter the code and select **Unlock**.
3. **Step 1, the club.** Enter the club's name, its color and its time zone (the zone decides which day it is for
   everything parents read as due), **Save**, then **Next: staff sign-in**. All three can be changed later under
   **Settings**, **Club**.
4. **Step 2, staff sign-in.** Select **Next: outgoing mail**: staff sign in with a passkey, or a password and an
   authenticator app, and there is nothing to set up. If your board already uses Microsoft or Google, **Set up
   Microsoft** or **Set up Google** walks through registering the portal with them and checks what you paste; the
   redirect address it shows is built on `APP_URL`. It can also be done later, under **Settings**.
5. **Step 3, outgoing mail.** Follow [outgoing mail](mail.md), then **Save** and **Send test email**. The next step
   opens only once a test email has gone out.
6. **Step 4, your books.** Choose **QuickBooks Online** if the club keeps its books there, or **No accounting system**,
   and then whether staff track payments by hand. Then **Next: first Admin**. QuickBooks is connected after setup,
   from **Settings** (section 7). With no accounting system, it can be turned on later under **Settings**,
   **Integrations**, where the payments choice can be changed too.
7. **Step 5, first Admin.** Do this on the Admin's own device. Enter their name and email, select **Set up my
   sign-in**, and add a passkey, or choose a password and set up an authenticator app (save the backup codes it shows).
   Setup closes: sign in at **Staff sign in**. If step 2 set up Microsoft or Google, **Sign in with Microsoft** or
   **Sign in with Google** works here instead, and opens the staff home.
8. Open **Settings** in the staff menu, then **Health**. Every line should be there;
   [Health page warnings](health-warnings.md) says what each one means. QuickBooks (when step 4 chose it), Forms and
   parent sign-ins say "Not set up" or "Off" until the next steps (without forms, Forms stays "Off"); with no accounting system there is no QuickBooks
   line; the password breach check says "Not used yet" until a parent chooses a password.

## 7. The rest of the set-up

1. QuickBooks, when step 4 chose it (with no accounting system, skip to 2): [Intuit](intuit.md). The usual way is
   through Boosters Rocket: register the portal by email
   ([Connect through Boosters Rocket](intuit.md#connect-through-boosters-rocket)), which needs the portal's `APP_URL` to
   start with `https://`, and leave `QBO_RELAY_URL` unset in `deploy/.env`. A club with an Intuit app of its own uses
   parts 1 to 4 there instead.
2. **With forms**: [Documenso, parts 2 to 4](documenso.md#2-the-first-documenso-account). Without them, skip to 3.
3. Parent sign-ins: under **Settings**, **Parent sign-ins**, **Configure**, in its three steps: **1. Parent sign-ins**
   (switched on once outgoing mail works), **2. Welcome emails**, and **3. Sign-in level**. A club starts at
   Standard: a password, and on a phone or computer the portal doesn't know yet, a code emailed to the guardian, or
   their own passkey or authenticator app. Strict, which asks every guardian for a passkey or an authenticator app,
   is for later, once most guardians have one (the counts are on step 3, and on **Parents**). Do this once the
   families are in the portal.

   With no accounting system: under **Families** in the staff menu, add each family with **Add the family**, then on
   its page add its students (**Add a student**) and its guardians (**Add a guardian**). Each saves at once and sends
   nothing anywhere. With payments tracked by hand, staff mark a family paid on each payment's progress page under
   **Season**. To start keeping the books in QuickBooks later: **Settings**, **Integrations**, **Turn on QuickBooks
   Online**, then item 1 above; its families are then linked on **Accounting links**.

   With QuickBooks, do this once QuickBooks has read the roster. A guardian is
   added on their family's page, and a fresh installation has no families yet: a read of QuickBooks brings no
   customer into the portal's own families by itself. Bring the families in from **Accounting links**, under
   **Families** in the staff menu: under **Customers with no family**, **Propose families from the books** proposes a
   family for each customer listed there, up to 25 at a time, with its students and its guardians (from the Parent
   customers' email fields, or the family's own field where the books have no parent type, or a member's), for you to
   look over, untick any you don't want yet, and save with **Make these families**. It sends nothing to QuickBooks,
   changes no family or person the portal has, and links each family and student to their own customer and, where the
   books have Parent customers, each guardian to their own; each
   new guardian is mailed a welcome with a link to set up their sign-in while welcome emails are on (its step 2, above),
   or once they are switched on. It takes someone who may change families as well as link them (an Admin can). **Create a
   family from this** makes one family and its students, linked to their customers (an Admin can, and so can anyone
   given "Link families to accounting"), and its guardians are then added on its page, under **Families** (an Admin
   can, and so can anyone whose role may give or end a guardian's sign-in for a family; "Link families to accounting"
   alone can't). A family that isn't in QuickBooks yet is added under **Families** with **Make a family**: it is made in
   QuickBooks too, and linked, when the person adding it may link families to accounting; otherwise it is in the portal
   only until someone who may presses **Create in QuickBooks and link** on its page.
4. Before any family signs in: [before the first family](before-the-first-family.md), the checks only a person can
   make, from real phones to a pilot with a few families.

## 8. The first backup

1. Take one now, rather than waiting for the night:
   ```bash
   docker compose run --rm backup --now
   ```
   It prints `Backup written: /backups/booster-rocket-<time>.dump` and, **with forms**, `Documenso's database
   written: ...`. (`/backups` inside the container is `BACKUP_DIR` on this machine.)
2. Open **Health** again: **Last backup** says "Recent" and names the files.
3. Read [backups](backups.md): the nightly schedule, what else to keep, and copying the backups off this machine.

## A proxy of your own

Leave out `--profile proxy` and point your proxy or tunnel at:

- the portal: `http://127.0.0.1:3000` (`PORTAL_LOCAL_PORT` in `.env`), for the address in `APP_URL`;
- **with forms**, Documenso: `http://127.0.0.1:3001` (`DOCUMENSO_LOCAL_PORT`), for the address in `DOCUMENSO_URL`.

Those ports answer on this machine only. Your proxy must, for each:

1. Serve each address over https, under exactly the name in `.env`.
2. Replace `X-Forwarded-For` with the visitor's bare address: one address, no port, no list. With forms, Documenso
   writes the first entry of it on each signed form's certificate and counts its limits by it; an address with a port is
   recorded as unknown, and a list lets a visitor write the first entry.
3. Send the visitor's address in a header it sets itself, and put that header's name in `CLIENT_IP_HEADER`. A header
   the visitor could send instead lets them dodge the sign-in limits. The comments in `.env.example` at the top of the
   repository list the usual ones. Find out what your proxy sets rather than guessing.
4. Compress responses (gzip or better). Documenso compresses nothing, and its signing page is several megabytes.

With forms, the portal and Documenso also call each other at their public addresses, so run the check in
[the first start](#5-the-first-start), item 5, once your proxy is in place.

## Changing a password

The database passwords are set when Postgres first starts, on an empty volume. Changing one in `.env` later does not
change it in Postgres, and the portal (or Documenso) then can't connect. To change one:

1. `docker compose exec db psql -U postgres -c "alter role booster password '<the new password>'"` (or `documenso`,
   with forms).
2. Put the same password in `.env`, then `docker compose up -d`.

## When no Admin can sign in

If staff sign-in stops working for everyone (for example, the Microsoft or Google app was deleted), reopen the setup
page. Saved settings are kept, and Admins stay Admins:

```bash
docker compose run --rm migrate node tools/scripts/setup-code.mjs --reopen
```

It prints a new setup code. Open the portal's address, enter it, and fix Step 2, staff sign-in.

If the club has portal sign-in on and every Admin has lost their phone, passkey or password, do the same, then select
**Get an Admin back in** on that page. Enter the email of someone who is already an Admin, with them beside you: they add
a new passkey, or choose a password and set up an authenticator app. It works with outgoing mail, Microsoft and Google
all broken. Their old sign-in then stops working, setup is finished again and the code no longer works, so for a second
Admin use **Reset sign-in** on Settings, Staff ([letting staff back in](staff-sign-in.md)).

The command and the code let anyone who has them make a new sign-in for an Admin. So run it only for an Admin you are
with, or have called back on a number the club already has, and never read the code out to someone who called you.

## Stopping and starting

- Stop everything, keeping all data: `docker compose --profile proxy stop` (with forms and this installation's proxy,
  both named in `COMPOSE_PROFILES`: `docker compose stop`).
- Start it again: `docker compose --profile proxy up -d`. A start with no database changes to make is never stopped
  for a backup; one that has changes to make (a new version) needs a backup from the last 26 hours, and says how to
  make one if not ([updates](updates.md#when-the-start-stops-for-a-backup), where `MIGRATE_WITHOUT_RECENT_BACKUP` is
  explained too).
- Never run `docker compose down -v` on a real installation: `-v` deletes the databases.
