# Merge policy

A builder may merge its own pull request into `main` when every condition below holds. Anything else waits for Brian. Merging puts nothing live: the portal changes only when someone deploys, and **deploying is always Brian's word** (`.claude/skills/ship-pr/SKILL.md`, the last section).

## A builder may merge its own pull request

All of these must hold:

1. `test`, `image` and `commits` are green on the pull request's current head.
2. The branch contains the current `main`. CI doesn't run on `main` after a merge, so this is what proves the two work together. If `main` has moved, merge it in, push, and wait for CI again.
3. It adds or changes a test that fails before the change and passes after, and the body shows both runs. A change to documents alone needs no test.
4. A code review of the final diff (`mattpocock-skills:code-review`, or ship-pr's adversarial review where section 3 calls for one) left no blocking finding.
5. A change to a screen passed the design review with nothing left for Brian.
6. No words a person reads changed, and no screen is new or redesigned. Every copy change needs his approval (`owner-taste.md`, rule 10).
7. The body has a **Merge danger** section that says **two-way door** (reverting the pull request undoes all of it) and names what could break. If it can't honestly say that, the pull request is Brian's.
8. There is no open question, no `needs-owner` label, and no decision he may disagree with.
9. It touches nothing in "Brian decides".

If you're unsure whether a condition holds, it doesn't: leave the pull request open and mark it as waiting (ship-pr, "Done or waiting").

Merge exactly the commit you checked, as a command of its own:

```sh
gh pr merge <n> -R bmsimp/boosters-rocket --merge --match-head-commit <sha>
```

Then check it: `gh pr view <n> -R bmsimp/boosters-rocket --json state,mergeCommit` says `MERGED`, and the issues it fixes are closed. Say in the report that you merged, and how each condition was met.

## Brian decides

Leave the pull request open for him if it changes:

- sign-in, sessions, permissions, or who can see a family's data;
- money, the books, the store, or anything a plugin does;
- the database, or a job that deletes records;
- mail or push messages that reach families;
- a route handler, the service worker or the site's headers;
- dependencies;
- deployment, backups, CI or scripts;
- the rules agents follow, the specs or the brand;
- the tests that hold the privacy rules.

A pull request from anyone else, Dependabot included, is his too. An agent may merge one of these only when he asks for that pull request by number.

The paths, read by the hook from `main`. A line ending in `/` is a folder, `**/` matches a file name anywhere, and `!` makes an exception:

```reserved-paths
.claude/
.github/
AGENTS.md
CLAUDE.md
PRODUCT.md
TRADEMARKS.md
LICENSE
orca.yaml
brand/
docs/agents/merge-policy.md
docs/agents/owner-taste.md
docs/agents/issue-tracker.md
docs/agents/triage-labels.md
docs/superpowers/specs/
package.json
pnpm-lock.yaml
pnpm-workspace.yaml
next.config.ts
public/sw.js
src/proxy.ts
src/env.ts
Dockerfile
docker-compose.yml
docker-compose.poc.yml
docker-compose.preview.yml
docker-compose.preview-edge.yml
docker/
deploy/
ci/
scripts/
!scripts/seed-e2e.ts
drizzle/
drizzle.config.ts
src/lib/db/
src/lib/jobs/
src/lib/auth/
src/lib/parents/
src/lib/families/
src/lib/staff/
src/lib/permissions/
src/lib/crypto/
src/lib/guards.ts
src/app/sign-in/
src/app/staff/sign-in/
src/app/(parent)/family/sign-in/
src/app/api/
**/route.ts
src/plugins/
src/lib/connect/
src/lib/store/
src/lib/backups/
src/lib/mail/
src/lib/email-templates/
src/lib/push/
tests/integration/page-guards.test.ts
tests/integration/parent-isolation.test.ts
tests/integration/invariants.test.ts
```

## What enforces it

`.claude/hooks/merge-gate.mjs` runs before every `gh pr merge` an agent tries. It checks what a program can: the exact command above, green checks, the branch against `main`, the paths, the label, the author and the words "two-way door". If all of that holds the merge goes ahead; otherwise Brian gets a prompt that says why, which is also how a merge he asked for goes through. It can't judge conditions 3 to 6 or 8, so those rest on the builder. It reads command text, so it catches mistakes; it is no reason to look for a way around it.

`main` is protected on GitHub as well: a pull request with green `test`, `image` and `commits`, admins included, and no force-push.
