# What the launch shows of forms, volunteering and the store

Ticket #205. The question: a club launching with QuickBooks payments, club messages, the calendar, season steps and
Web Push, and not with forms (Documenso), volunteering or the store. What do families and staff see of those three
when they are not set up, can each be switched off today, what is the smallest change that would hide it, and does a
fresh installation need Documenso at all?

Read from `origin/main` at `488fcc27`. Every claim cites the file and line it comes from.

## The answer in short

| | Store | Forms (Documenso) | Volunteering |
| --- | --- | --- | --- |
| Off by default? | **Yes.** No store until an Admin chooses one | No switch. Always drawn | No switch. Always drawn |
| Parent tab | None | **Forms** tab, always | **Volunteer** tab, always |
| Parent page when unused | Not found | "There's nothing for <family> to sign right now." | Empty-state lines |
| Staff menu | None | **Signed forms** (Admins always) | **Volunteering**, **Volunteer credit** (Admins always) |
| Staff home | Nothing | Nothing (counts only, all zero) | Nothing (counts only, all zero) |
| Settings | **Store** item, "No store" (Admin only) | **Documenso** row on Integrations, "Not set up" (Admin only) | Nothing |
| Health (Admin only) | Nothing | "Forms (Documenso): Not set up", state off | "Volunteer reminders: Working" |
| Setup steps | None | None | None |
| Seasons | n/a | "Form" is offered as a requirement kind | "Volunteer" is offered as a requirement kind |
| Jobs | Skipped | Ask nothing | Find nothing to send |

The store is already hidden. Forms and volunteering cannot be hidden today: the parent tabs are a fixed list and the
staff menu entries follow permissions, which an Admin holds in full. Nothing breaks and nothing warns. Families just
see two tabs that lead to calm empty pages. A fresh installation does not need Documenso to *run*. The shipped
`deploy/compose.yml` does require it to *start*.

## The store: hidden already

- Where the store is lives in one setting, `store.where`. Nothing stored reads as `"none"`, and a new installation
  has no store (`src/lib/store/where.ts:24-29`, `:36-39`).
- Parent tab: the Store link is added only when the store is not `none` (`src/app/components/parent-frame.tsx:22`,
  `src/app/components/parent-nav.ts:40-49`). It is a wide-only link even then, so it never takes a phone tab.
- Parent pages: `/store` answers `notFound()` while there is no store (`src/app/(parent)/store/page.tsx:22-23`). Home's
  store card is drawn only with a store (`src/app/(parent)/page.tsx:59`, `:86`).
- Staff menu: Store orders and Store items join the Money group only with a store (`src/lib/store/menu.ts:8-14`).
- Staff home: the store line is empty with no store (`src/app/staff/(app)/store-home.ts:6-7`). A family's roster page
  draws its store card only when that family has orders (`src/app/staff/(app)/roster/[id]/family-store.tsx:18-20`).
- Health: no store line with no store (`src/lib/health/report.ts:324-326`).
- Settings: the **Store** item stays and reads "No store" (`src/app/staff/(app)/settings/sections.ts:55-56`,
  `src/app/staff/(app)/settings/statuses.ts:195-197`). It is Admin only (`Settings.Store.ReadWrite` is in `ADMIN_ONLY`,
  `src/lib/permissions/registry.ts:54`). Square's item is left out while Square is off
  (`src/plugins/index.ts:94-97`, `src/plugins/square/plugin.ts:19`). Stripe has no separate item: its settings are the
  Store item itself (`src/plugins/stripe/plugin.ts:25`).
- Jobs: the store job runs only with a store (`src/lib/jobs/runner.ts:127-131`).

**Change needed: none.** All an Admin sees is the Store item under Settings, and that is the way to open a store later.

## Forms (Documenso): visible, but nothing goes wrong

What families see:
- A **Forms** tab, always: it is in the core's fixed list (`src/app/components/parent-nav.ts:14-17`). On a phone it
  takes one of the five bottom-bar places (`tests/unit/parent-nav.test.ts:21`, `:28`).
- `/forms` with no form requirement in the season: "There's nothing for <family> to sign right now."
  (`src/app/(parent)/forms/page.tsx:69`). With a form requirement but no Documenso, the page says some forms aren't
  ready to sign yet (`:73`).
- Home's to-do list and the calendar come from the season's requirements, so with no form requirement nothing about
  forms appears (`src/app/(parent)/page.tsx:53`, `:60`, `:85`).

What staff see:
- **Signed forms** in the Season group for anyone with `Forms.Signature.Read`
  (`src/app/staff/(app)/staff-menu.ts:27`). An Admin holds every permission
  (`src/lib/permissions/effective.ts:15`), so every Admin sees it. A custom role can leave it out. The phone's Season
  hub lists it with its one line (`src/app/staff/(app)/hub-page.tsx:14`).
- Staff home: only counts of forms to chase, all zero with no forms (`src/app/staff/(app)/today.tsx:17-28`,
  `src/lib/staff-home/today.ts:32-40`).
- Settings, Integrations: a **Documenso** row reading "Not set up" in neutral, not as a warning
  (`src/app/staff/(app)/settings/sections.ts:59-60`, `src/app/staff/(app)/settings/statuses.ts:74-82`). Admin only
  (`Settings.Forms.ReadWrite`, `src/lib/permissions/registry.ts:54`).
- Health: a "Forms (Documenso)" line in state `off`, "Not set up. Parents read that forms aren't ready to sign yet;
  nothing else changes for them." (`src/lib/health/report.ts:210-211`). It is not a warning. The backup line adds
  "Documenso's database wasn't part of this backup." only when the backup left it out (`:298-302`).
- Seasons: "Form" is offered as a requirement kind whether Documenso is set up or not
  (`src/app/staff/(app)/seasons/[id]/page.tsx:41-42`, `src/lib/seasons/kinds.ts:149`).
- Setup: no Documenso step. Setup's only mention is the books step's hint, "Families, students, forms and volunteering
  work on their own." (`src/app/setup/books-form.tsx:14`).

Jobs: `checkOpenForms` returns at once with no Documenso settings (`src/lib/forms/job.ts:31`), and is recorded only
when it asked something (`src/lib/jobs/runner.ts:68-69`). The evidence job has nothing owed (`:75`).

**Can it be switched off today?** No. There is no setting for it. Forms are core, not a plugin
(`src/plugins/index.ts:16`: `INSTALLED` is QuickBooks, Square and Stripe). Staff entries can be cut back with custom
roles, but not for Admins.

## Volunteering: visible, but nothing goes wrong

What families see:
- A **Volunteer** tab, always (`src/app/components/parent-nav.ts:18`).
- `/volunteer` with nothing set up: the lede "Shifts the club needs help with, for <family>…"
  (`src/app/(parent)/volunteer/page.tsx:51`), "Nobody in your family is signed up for a shift yet." (`:83`) and "There
  are no volunteer shifts coming up right now. Check back soon." (`:120`). "What the club asks" and "Pay instead of
  volunteering" are drawn only when the season has volunteer requirements (`:53`, `:67`).
- Display, notifications: a "Volunteer shifts" checkbox among the Web Push choices
  (`src/app/(parent)/display/notification-settings.tsx:96`, kinds in `src/lib/push/rules.ts:43-44`). It sends only for
  a shift the family signed up for (`:67`), so it never fires.

What staff see:
- **Volunteering** and **Volunteer credit** in the Season group (`src/app/staff/(app)/staff-menu.ts:29-30`), for every
  Admin, as above. Each has its line on the Season hub (`src/app/staff/(app)/hub-page.tsx:16-17`).
- Staff home: a count of places to fill on shifts in the next seven days, empty with no shifts
  (`src/app/staff/(app)/today.tsx:29`).
- Health: a "Volunteer reminders" line that says **Working** once the worker has run, with sign-ins and mail on
  (`src/lib/health/report.ts:196`, `src/lib/health/job-lines.ts:11-38`). That is true, but it describes a feature the
  club doesn't use.
- Seasons: "Volunteer" is offered as a requirement kind (`src/app/staff/(app)/seasons/[id]/page.tsx:41-42`).
- No Settings item. The cancelling cut-off is on the staff Volunteering pages (`docs/agents/volunteering.md`, first
  point).

Jobs: the reminder job runs every wake and finds nothing to send (`src/lib/jobs/runner.ts:79`).

**Can it be switched off today?** No, for the same reasons as forms.

## The smallest change that would hide forms and volunteering

The hard part is the two parent tabs. Everything else on the staff side is empty, neutral, or Admin only.

**Smallest: one core setting that hides the two tabs and their staff menu entries.** For example, a setting
`club.parts.off` holding `["forms", "volunteering"]`, saved by an Admin on Settings, Club:

1. Parent: filter `PARENT_NAV` by it where the frame builds the tabs (`src/app/components/parent-frame.tsx:22`), as
   `withStore` already does for the store. With Payments on, the phone bar drops from five tabs to three.
2. Staff: filter the Season group's Signed forms, Volunteering and Volunteer credit entries
   (`src/app/staff/(app)/staff-menu.ts:27-30`). `staffMenu()` is pure, so the setting is passed in as the plugin
   entries are.
3. Leave the pages answering as they do today: empty and harmless. Making them answer `notFound()`, leaving out the
   Health lines, the Documenso row, the requirement kinds and the push checkbox, and skipping the jobs is the larger
   version. It brings the page-guard, isolation and e2e tests with it (`tests/unit/parent-nav.test.ts:16-28`,
   `tests/integration/staff-menu.test.ts:55`, `tests/e2e/public-pages.spec.ts`).

**The larger alternative:** make forms and volunteering plugins of their own, so the existing machinery ("off means not
there": `requirePluginPage()`, `settingsOff()`, the `parent.tabs` and `staff.menu` slots) hides everything. This is a
big change against the core definition in AGENTS.md ("The core … families, students, guardians, sign-ins, seasons,
forms, volunteering, …"). Volunteering also feeds QuickBooks' buy-outs through `volunteer.creditSources`. That is a
product decision, not a launch fix.

**Without code:** staff entries can be trimmed for non-Admins by giving them custom roles without
`Forms.Signature.Read`, `Volunteer.Event.Read` or `Volunteer.Credit.ReadWrite`. Parents' tabs cannot be hidden.

## Does a fresh installation need Documenso?

**The portal: no.** Documenso's address, token and webhook secret are database settings an Admin saves on Settings,
Forms (`docs/agents/forms.md`, first point). With none saved, forms show as not set up and no job calls out (above).
The app service does not depend on the Documenso service (`deploy/compose.yml:85-86`). The proof-of-concept host runs
with no Documenso (`docs/runbooks/before-the-first-family.md:22`, `:522`; `docker-compose.poc.yml:74`).

**The shipped deployment: yes, as written.** `deploy/compose.yml` declares the `documenso` service and marks its
settings required with `${VAR:?…}`: `DOCUMENSO_DB_PASSWORD` (`:33`), `DOCUMENSO_URL` (`:115`), its three secrets
(`:119-121`), its SMTP host, port and sender (`:129-135`), the signing passphrase (`:139`) and the signing certificate's
path (`:160`). Compose refuses to start with any of them empty. A plain `docker compose up -d` also starts Documenso.
The bundled proxy needs `DOCUMENSO_URL` (`deploy/Caddyfile:27-28`, `deploy/proxy-start.sh:23`). `docs/runbooks/first-install.md`
treats Documenso as part of every install (`:15-18`, `:44-46`, `:124-144`).

The rest of the stack doesn't mind. `initdb` makes Documenso's database whether or not Documenso runs
(`deploy/initdb/10-databases.sql:9-15`). The `db` healthcheck checks only that database (`deploy/compose.yml:43`), and the
backup then dumps the empty database (`scripts/backup.sh:101-108`).

**Smallest change for a forms-free install:** put the `documenso` service behind a Compose profile (as `proxy` is,
`deploy/compose.yml:209`), turn its `:?` settings into `:-` defaults, and have the bundled proxy serve the Documenso
site only when `DOCUMENSO_URL` is set. Then mark the Documenso steps of `first-install.md` as "only if the club signs
forms". Until then, the workaround is placeholder values in `deploy/.env` (any certificate path that exists) and
starting the other services by name: `docker compose up -d db migrate app worker backup`. Placeholder values in a
club's env file are fragile, so the profile change is the better fix.

## Not checked

- Whether Compose's `:?` check also fires for a service held back by an unused profile. It was not run here (no
  Docker). If it does, the profile change needs the defaults change too, as proposed.
- The staff Seasons, Progress and Calendar pages were not read for form or volunteer columns that show while unused.
  They are driven by the season's requirements, so with none of those kinds they should hold nothing of either.
