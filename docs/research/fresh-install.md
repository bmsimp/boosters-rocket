# What a fresh installation on a new server needs

Research for issue #206 (map #204). Read from `origin/main` at `488fcc27`, 2026-12-08. Every claim cites the file and
line it comes from; anything not read in a file is marked **unverified**.

The case: the club's portal, installed fresh from `deploy/` on a new server, connected to QuickBooks through Boosters
Rocket Connect (the relay), with no Documenso (forms, volunteering and the store are not used at launch).

## The short answer

1. **The first release (#183) is not required.** The image can be built on the server from a checkout with
   `compose.build.yml` (`docs/runbooks/first-install.md:104-113`, `deploy/compose.build.yml:1-27`). The published image
   is the better way once a release exists (`first-install.md:98-103`), and the docs name it wrongly (below).
2. **Documenso can't simply be left out today.** `deploy/compose.yml` requires its settings with `${VAR:?}`
   (`deploy/compose.yml:115-139,160`), the proxy waits for it and serves its address (`compose.yml:229-231`,
   `deploy/Caddyfile:27-29`, `deploy/proxy-start.sh:23`), and `first-install.md` walks it in steps 2, 3, 5, 7 and 8.
   The portal itself needs nothing from it: the `app` service has no Documenso setting (`compose.yml:66-89`), and
   Health shows Forms as "off", not as a warning, when it isn't set up (`src/lib/health/report.ts:211`). Two ways
   through, below.
3. **Web Push needs nothing.** The portal makes its own VAPID keys when setup finishes and at every worker wake
   (`docs/agents/push.md:7`).
4. **Connect needs `APP_URL` on `https://` and one email round trip** to get the portal id
   (`docs/runbooks/intuit.md:28-40`); `QBO_RELAY_URL` stays unset (`first-install.md:174-178`,
   `deploy/.env.example:53-57`).

## In order

### 0. Before the server

- **Server.** The runbook asks for "a machine that stays on, with Docker Engine and its compose plugin, git, and
  openssl", and plans 2 cores, 3 GB of memory and 20 GB of disk, saying Documenso alone uses about 1 GB and its image
  is over 2 GB (`first-install.md:14-16`). No OS is named anywhere in `deploy/` or the runbooks: any Linux that runs
  Docker Engine with the compose plugin fits the text. Without Documenso the running set is Postgres, the app, the
  worker, the backup agent and Caddy (`compose.yml:17-231`). **Unverified:** how much memory the image build needs
  (`pnpm build` of the Next.js app, `Dockerfile:25`); no doc gives a figure. A build on the server is "ten minutes or
  more" (`first-install.md:106`). If the image is built there, size for the build, not only for running (4 GB, or swap,
  is a cautious guess, not a measured one).
- **Addresses.** The runbook wants two names pointing at the machine, the portal's and Documenso's
  (`first-install.md:17-19`). Without Documenso only the portal's is used (but see "Documenso" below for what the
  compose file still demands). Choose `APP_URL` for good: passkeys belong to it, and a change signs everyone out
  (`first-install.md:57-70`, `.env.example:28-31`).
- **Certificates.** Either a proxy or tunnel of the club's own gives the name https, or ports 80 and 443 reach the
  machine from the internet so the bundled Caddy gets certificates by itself (`first-install.md:20-21`,
  `compose.yml:204-221`, `Caddyfile:1-4`). Caddy also publishes 443/udp (`compose.yml:221`). With a proxy of the
  club's own, its four duties are at `first-install.md:226-240` (the Documenso half of that list drops out).
- **Mail.** A mailbox the portal sends from (`first-install.md:22`). Two ways, chosen in setup step 3
  (`docs/runbooks/mail.md:15-47`): Microsoft 365, which needs staff sign-in with Microsoft set up first and a Windows
  computer with PowerShell 7 and an Exchange administrator (`mail.md:17-26`), or any SMTP service on 587/STARTTLS or
  465/TLS (`mail.md:34-47`).
- **Staff sign-in.** Microsoft, Google, or both; at least one (`src/app/setup/steps.tsx:38-47`,
  `first-install.md:157-158`). Microsoft is set up with the script `New-BoosterRocketStaffApp.ps1`
  (`steps.tsx:45`). Choosing Microsoft makes Microsoft 365 mail possible; choosing Google alone means SMTP mail.
- **Somewhere safe off the machine** for `deploy/.env` and, later, the off-site passphrase: the board's password
  manager (`first-install.md:91-92`, `docs/runbooks/backups.md:42-54`).

### 1. Get the files (`first-install.md:25-40`)

Make `/srv/booster-rocket/backups` owned by the person who looks after it (`first-install.md:30-31`); clone; stay on
the default branch until a release exists (`first-install.md:39-40`). Backups belong to that folder's owner, and a copy
run as anyone else is refused (`backups.md:103-107`).

### 2. The signing certificate (`first-install.md:42-46`)

Documenso only. Skip it, except as the Documenso section below says.

### 3. Fill in `deploy/.env` (`first-install.md:48-92`, `deploy/.env.example`)

- `APP_URL` (bare `https://name`, no slash: `proxy-start.sh:1-6,22`), `CLUB_TIME_ZONE`, `CLIENT_IP_HEADER`
  (`x-forwarded-for` with the bundled proxy: `.env.example:44-51`).
- Three database passwords, `BETTER_AUTH_SECRET` (keep for good: `first-install.md:79-85`), `SETTINGS_ENCRYPTION_KEY`
  (`openssl rand -base64 32`; seals the QuickBooks connection, the Connect key and parents' authenticator apps:
  `first-install.md:74-78`, `backups.md:45-52`).
- `BACKUP_DIR=/srv/booster-rocket/backups`; `BACKUP_AT` and `BACKUP_KEEP` defaults are fine (`.env.example:146-154`).
- `QBO_RELAY_URL` left commented: empty means Connect's own address (`compose.yml:76-77`, `.env.example:53-57`).
- Every Documenso line: see below.
- Copy `.env` off the machine (`first-install.md:91-92`).

### 4. The image (`first-install.md:94-115`)

- **Build on the server (works today).** Leave `BOOSTER_ROCKET_IMAGE` empty and name both files:
  `APP_COMMIT="$(git rev-parse --short HEAD)" docker compose -f compose.yml -f compose.build.yml up -d --build`
  (`first-install.md:108-113`). The image is tagged `booster-rocket-app:local` (`compose.build.yml:10-27`). Every later
  command names both files (`first-install.md:105-106`), and updates are a checkout and a rebuild
  (`docs/runbooks/updates.md:39-46`).
- **The published image (needs #183).** `release.yml` runs only on a published release (`.github/workflows/release.yml:16-18`),
  only after CI has passed on that exact commit, and CI does not run on pushes to `main`, so it has to be dispatched
  there by hand first (`release.yml:6-8,13-14,28-44`). The tag must equal `package.json`'s version, now `0.1.0`
  (`release.yml:71-82`, `package.json:3`). No release has been published (`gh release list` is empty).
- **A mismatch to fix before anyone uses the published image.** `release.yml` pushes to
  `ghcr.io/<owner>/<repository>` in lower case (`release.yml:83`), which for this repository is
  `ghcr.io/<owner>/boosters-rocket`. The docs tell the installer to write `ghcr.io/<owner>/booster-rocket:stable`
  (`first-install.md:100`, `.env.example:16-19`), a name nothing publishes. **Unverified:** whether a first package
  pushed to GHCR by `GITHUB_TOKEN` is public by default; a private one would need `docker login` on the server, which
  no runbook mentions.

### 5. First start (`first-install.md:117-144`)

`docker compose --profile proxy up -d` (with both `-f` files for a build). Expect `db` and `app` healthy, `migrate`
`Exited (0)`, `worker` and `backup` Up (`first-install.md:124-128`). The first start is never stopped for a backup
(`first-install.md:127-128`, `compose.yml:48-52`). Item 5, the NAT-loopback check (`first-install.md:133-144`), is
only about the portal and Documenso calling each other; with no Documenso it is not needed. The worker reaches the app
inside Docker (`compose.yml:98`), and the portal only calls out to Connect.

### 6. Setup (`first-install.md:146-170`)

Setup code from the `migrate` service (`first-install.md:148-152`), then: club (name, color, zone); staff sign-in
(Microsoft or Google, redirect built on `APP_URL`); outgoing mail, which opens the next step only after a test email
goes out (`first-install.md:159-160`); your books: **QuickBooks Online** (`first-install.md:161-164`); first Admin.
Push keys are made when setup finishes (`push.md:7`). Health then shows QuickBooks, Forms and parent sign-ins as "Not
set up" or "Off" (`first-install.md:167-170`); Forms stays "off", which is a state for "not set up or switched off,
which may be by choice" (`report.ts:43,211`).

### 7. Connect and QuickBooks (`first-install.md:174-178`, `intuit.md:22-57`)

Settings, QuickBooks, Configure: keep **Connect through Boosters Rocket**, **Make this portal's key**, send the
address and public key by email, paste back the `brp_` portal id, then **Connect to QuickBooks** to the club's real
books, choose the membership shape, and check Health's QuickBooks and Boosters Rocket Connect lines
(`intuit.md:28-47`). Disconnecting through Connect can disconnect other portals on the same company, so a trial portal
connected to the real books is a hazard (`intuit.md:54-57`). Families then come in from Accounting links, **Propose
families from the books** (`first-install.md:193-209`). Skip `first-install.md:179` (Documenso parts 2 to 4).
Parent sign-ins are switched on last, once families are in (`first-install.md:180-185`).

### 8. Backups

- **Nightly.** The `backup` service runs at `BACKUP_AT` club time until an Admin saves a schedule on Settings, Backups
  (`compose.yml:172-202`, `backups.md:56-65`). Take one at once: `docker compose run --rm backup --now`
  (`first-install.md:215-221`). The compose file always asks for Documenso's database too
  (`compose.yml:194`), and `initdb` always creates it (`deploy/initdb/10-databases.sql:15-17`), so with Documenso never
  started the backup dumps an empty `documenso` database beside the portal's. Harmless; `first-install.md:219` says to
  expect both lines.
- **Off-site.** Optional, off until an Admin turns it on: S3-compatible storage, a key that may write but not delete,
  a lifecycle rule at the bucket, a passphrase shown once (`backups.md:79-92`). Or copy `BACKUP_DIR` by hand with
  cron (`backups.md:101-112`). Without one of the two, backups live only on the machine they protect
  (`backups.md:54`).
- **Restore check** once a term (`backups.md:114-127`).

### 9. Updates (`updates.md`)

Before each: clear stuck QuickBooks roster changes on Reconciliation, read the release notes, back up
(`updates.md:7-20`). Then pull (published image, `updates.md:22-37`) or check out and rebuild (`updates.md:39-46`).
Check `docker compose ps` and Health's Version (`updates.md:48-64`); `updates.md:50` expects `documenso` healthy, which
won't apply. Dependency updates move the pinned images (`compose.yml:13`, `updates.md:189-202`). A Postgres major move
has its own section (`updates.md:204+`).

## Documenso: what blocks an install without it

The portal runs without Documenso, but `deploy/` does not yet let it be left out:

1. **Required settings.** `DOCUMENSO_URL`, `DOCUMENSO_NEXTAUTH_SECRET`, both encryption keys, the SMTP host, port, from
   address and name, the signing passphrase and the certificate path are `${VAR:?}` (`compose.yml:115-135,139,160`),
   and `DOCUMENSO_DB_PASSWORD` is required by `db` (`compose.yml:33`). Docker Compose interpolates the whole file
   before starting anything, so an empty one stops every `docker compose` command, not only Documenso's
   (Compose's behavior, **unverified here**: no command was run).
2. **The proxy.** `proxy` depends on `documenso` (`compose.yml:229-231`), so `--profile proxy up` starts Documenso;
   `proxy-start.sh` refuses to start unless `DOCUMENSO_URL` is a bare address (`proxy-start.sh:22-23`); the Caddyfile
   serves a site for it (`Caddyfile:27-29`), and for an `https://` name Caddy tries to get a certificate for it.
3. **The certificate mount.** Documenso mounts the `.p12` file (`compose.yml:160`); started without a real file,
   Docker makes a directory in its place and Documenso has no certificate.

Two ways through, for the decision:

- **A. Run Documenso unused (no code change).** Make a throwaway certificate (`documenso.md` part 1), fill the
  Documenso lines with real-looking values, give `DOCUMENSO_URL` a second name pointed at the server (so Caddy's
  certificate request succeeds), and never set up Forms in the portal. Costs about 1 GB of memory and a 2 GB image
  (`first-install.md:15-16`), one more name, and one more thing to update (`updates.md:189-202`).
- **B. Make Documenso optional in `deploy/` (a small slice).** For example a `forms` profile on the `documenso`
  service, its settings optional when off, the proxy no longer depending on it, and the Caddyfile site and
  `proxy-start.sh` check only when `DOCUMENSO_URL` is set; `first-install.md` and `updates.md` then say "skip with no
  forms". Not designed or tested here.

## Steps of `first-install.md` that assume Documenso or the proof-of-concept host

| Where | What it assumes |
| --- | --- |
| `:7` | Lists the Documenso runbook among the others. |
| `:15-16` | Server size justified by Documenso's memory and image. |
| `:17-19` | Two addresses, one for Documenso. |
| `:23` | "Documenso's first start alone takes a few minutes." |
| `:42-46` (step 2) | The signing certificate. |
| `:57` | `DOCUMENSO_URL` to fill in. |
| `:86-88` | `DOCUMENSO_SIGNING_*`, `DOCUMENSO_SMTP_*`. |
| `:124-126` | `documenso` expected healthy; "Documenso's first start ... is the slowest". |
| `:131-132` | Check `<DOCUMENSO_URL>/api/health`. |
| `:133-144` | The NAT-loopback check is between the portal and Documenso only. |
| `:168` | Health's Forms line "Not set up" until the next steps. |
| `:179` | Forms: Documenso parts 2 to 4. |
| `:219` | The first backup prints "Documenso's database written". |
| `:226-243` | A proxy of your own serves Documenso too; compression justified by Documenso's page. |
| `:250` | Password change mentions the `documenso` role. |

Outside it: `updates.md:50` (Documenso healthy after an update), `backups.md:42-54` (the `.p12` as one of three things
to keep), `mail.md:8-10,49-69` (Documenso's account mail), `.env.example:34-37,69-70,91-140`.

`first-install.md` itself never names the proof-of-concept host. Its neighbors do: `intuit.md:42` and `:81` advise
trying a sandbox there, and `intuit.md:139` points to it; `compose.build.yml:6-7` mentions the proof of concept's
deploy script. With Connect, a sandbox trial is on whichever installation is not the club's; note that a Connect
disconnect can reach other portals on the same company (`intuit.md:54-57`), so a trial should use a sandbox company,
never the real books.

## Other things noticed

- **Parents still see Forms and Volunteer tabs.** They are core tabs with no switch (`src/app/components/parent-nav.ts:14-20`);
  Forms reads "forms aren't ready to sign yet" (`report.ts:211`). The store's link shows only while the club has a
  store (`parent-nav.ts:36-48`). For a launch without forms or volunteering, hiding them would be a slice of its own;
  that is for the launch-set question, not this one.
- **Two names for the published image** (step 4 above): fix the docs, or name the package `booster-rocket`, before
  #183 is closed.
- **No OS or provider is named** anywhere in `deploy/` (`compose.yml:14`); #210 owns that choice.

## What was not done

No command was run against Docker, no test was run, and no build was tried, as the brief said. The build's memory, the
GHCR package's default visibility, and Compose's interpolation of services that aren't started are marked unverified.
