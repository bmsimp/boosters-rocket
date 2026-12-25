#!/usr/bin/env bash
# Deploys (or rolls back) a Boosters Rocket server run with docker compose.
#   scripts/poc/deploy.sh             pull main, build, back up the database, migrate, recreate app, worker and the backup
#                                     service, wait healthy
#   scripts/poc/deploy.sh --rollback  return to the previous image. Refused while the database is newer than that image:
#                                     going back is then a restore of the backup made before the database moved on, and
#                                     the refusal names it and gives the steps (docs/runbooks/poc-linuxdev.md, section 8).
#                                     --rollback --even-though-the-database-is-newer goes ahead regardless.
# The backup goes to BR_BACKUP_DIR (default ~/booster-rocket-backups, outside this checkout), keeping the newest
# BR_BACKUP_KEEP (default 14): scripts/backup.sh. A deploy never migrates a database it could not back up first. The
# backup service (scripts/backup-agent.sh: the nightly backup and what Settings, Backups asks) writes to the same folder.
# Exit codes: 0 ok, 2 refused (or another deploy running, or the database must be moved to a new Postgres first, or it is
# newer than the image to go back to: docs/runbooks/poc-linuxdev.md, section 8), 3 migrations failed (app untouched), 4 app unhealthy,
# 5 nothing to roll back to, 6 git pull failed, 7 build failed (app untouched), 8 backup failed (nothing migrated,
# app untouched).
set -euo pipefail

BR_DIR="${BR_DIR:-$(cd "$(dirname "$0")/../.." && pwd)}"
BR_HEALTH_TIMEOUT="${BR_HEALTH_TIMEOUT:-120}"
BR_BACKUP_DIR="${BR_BACKUP_DIR:-$HOME/booster-rocket-backups}"
BR_BACKUP_KEEP="${BR_BACKUP_KEEP:-14}"
# docker-compose.poc.yml mounts it into the backup service.
export BR_BACKUP_DIR
SCRIPTS_DIR="$(cd "$(dirname "$0")/.." && pwd)"
APP_IMAGE="booster-rocket-app"
COMPOSE=(docker compose -f docker-compose.poc.yml --env-file .env.poc)
ANYWAY_FLAG="--even-though-the-database-is-newer"
# Which backup goes with the image kept as :previous: "<file name> <the database's last migration when it was made>".
BACKUP_RECORD="$BR_BACKUP_DIR/.before-previous-image"

cd "$BR_DIR"

say() { printf '%s\n' "$*"; }
die() { local code="$1"; shift; printf '%s\n' "$*" >&2; exit "$code"; }

ROLLBACK="" ANYWAY=""
case "$*" in
  "") ;;
  "--rollback") ROLLBACK="yes" ;;
  "--rollback $ANYWAY_FLAG") ROLLBACK="yes"; ANYWAY="yes" ;;
  *) die 2 "Usage: scripts/poc/deploy.sh [--rollback [$ANYWAY_FLAG]]. Nothing was changed." ;;
esac

if command -v flock >/dev/null 2>&1; then
  exec 9>"$BR_DIR/.deploy.lock"
  flock -n 9 || die 2 "Another deploy is running. Try again when it finishes."
fi

check_env_file() {
  [ -f .env.poc ] || die 2 ".env.poc is missing. Run scripts/poc/setup.sh first."
  if [ "$(uname -s)" = "Linux" ]; then
    local mode
    mode="$(stat -c '%a' .env.poc)"
    [ "$mode" = "600" ] || die 2 ".env.poc must be private: run chmod 600 .env.poc (it is $mode)."
  fi
  # The portal's own address is set by whoever installs it; nothing can work without it.
  grep -Eq '^APP_URL=https?://[^[:space:]]+$' .env.poc \
    || die 2 ".env.poc has no APP_URL. Add a line APP_URL=https://... with the address people use for the portal."
}

# The time drizzle recorded for the last migration the database has applied; 0 when it has applied none.
database_level() {
  local container present
  container="$("${COMPOSE[@]}" ps -q db 2>/dev/null | head -n 1)" || return 1
  [ -n "$container" ] || return 1
  present="$(docker exec "$container" psql -U booster -d booster -Atqc "select to_regclass('drizzle.__drizzle_migrations') is not null" 2>/dev/null)" || return 1
  if [ "$present" = "f" ]; then printf '0'; return 0; fi
  docker exec "$container" psql -U booster -d booster -Atqc "select coalesce(max(created_at), 0) from drizzle.__drizzle_migrations" 2>/dev/null
}

# The time of the newest migration an image holds, from its own journal: the checkout's is already the new release's.
image_level() {
  local journal
  journal="$(docker run --rm --pull never --network none --entrypoint cat "$1" /app/tools/drizzle/meta/_journal.json 2>/dev/null)" || return 1
  grep -oE '"when"[[:space:]]*:[[:space:]]*[0-9]+' <<<"$journal" | grep -oE '[0-9]+$' | sort -n | tail -n 1
}

# Sets DATABASE to "ahead" when the database has migrations the previous image doesn't know, "known" when it has none,
# and "unknown" when either can't be read. PREVIOUS_LEVEL is the image's newest migration.
DATABASE="unknown" PREVIOUS_LEVEL=""
compare_database() {
  local level
  DATABASE="unknown"
  PREVIOUS_LEVEL="$(image_level "$APP_IMAGE:previous")" || return 0
  level="$(database_level)" || return 0
  [[ "$PREVIOUS_LEVEL" =~ ^[0-9]+$ && "$level" =~ ^[0-9]+$ ]] || return 0
  if [ "$level" -gt "$PREVIOUS_LEVEL" ]; then DATABASE="ahead"; else DATABASE="known"; fi
}

# The backup made before the database moved past the previous image, or nothing: only one on record, still in the
# folder, and made while that image knew everything in the database.
backup_for_previous() {
  local file level
  [ -f "$BACKUP_RECORD" ] || return 0
  read -r file level < "$BACKUP_RECORD" || return 0
  [[ "$file" =~ ^booster-rocket-[0-9]{8}T[0-9]{6}Z\.dump$ && "$level" =~ ^[0-9]+$ ]] || return 0
  [ -f "$BR_BACKUP_DIR/$file" ] && [ "$level" -le "$PREVIOUS_LEVEL" ] || return 0
  printf '%s' "$BR_BACKUP_DIR/$file"
}

# How to go back while the database is ahead: said by the refusal and by a deploy whose app didn't become healthy.
restore_steps() {
  local backup
  backup="$(backup_for_previous)"
  say "The database has changes the previous version doesn't know. On it, pages would fail, and families could see or be emailed what isn't meant for them."
  if [ -n "$backup" ]; then
    say "Going back is a restore of the backup made before those changes, then the previous version:" "  $backup"
  else
    say "Going back is a restore of the backup made before those changes, then the previous version. Which backup that is isn't on record here, or it is gone:" \
      "choose the newest booster-rocket-<time>.dump in $BR_BACKUP_DIR from before the database moved past the previous version (the times are UTC). With one that is too new, step 3 refuses again."
    backup="<that file>"
  fi
  say "Everything done in the portal since that backup is lost. From $BR_DIR:" \
    "  1. ${COMPOSE[*]} stop app worker backup" \
    "  2. scripts/restore.sh $backup booster --replace" \
    "  3. scripts/poc/deploy.sh --rollback" \
    "  4. ${COMPOSE[*]} up -d --no-deps backup" \
    "docs/runbooks/poc-linuxdev.md, section 8, step 4, says more."
}

unhealthy() {
  local what="The app didn't become healthy within ${BR_HEALTH_TIMEOUT}s. Check: docker logs booster-rocket-app."
  [ -z "$ROLLBACK" ] || die 4 "$what This is the previous version."
  docker image inspect "$APP_IMAGE:previous" >/dev/null 2>&1 || die 4 "$what There is no previous image to go back to."
  compare_database
  [ "$DATABASE" != "ahead" ] || die 4 "$what
$(restore_steps)"
  die 4 "$what To go back: scripts/poc/deploy.sh --rollback"
}

wait_healthy() {
  local waited=0 status
  while [ "$waited" -lt "$BR_HEALTH_TIMEOUT" ]; do
    status="$(docker inspect --format '{{.State.Health.Status}}' booster-rocket-app 2>/dev/null || echo missing)"
    [ "$status" = "healthy" ] && return 0
    sleep 2
    waited=$((waited + 2))
  done
  unhealthy
}

recreate_app() {
  "${COMPOSE[@]}" up -d --no-deps --force-recreate app
  wait_healthy
}

# A migration can't be undone by a rollback, so the database is backed up first, and a deploy that can't back it up
# stops here. The database is started if this is the first deploy; it is then empty, and the backup is too. BACKUP_MADE
# is what BACKUP_RECORD will hold if the running image becomes :previous; empty when the backup's level can't be told.
BACKUP_MADE=""
backup_database() {
  local db_container out file level
  "${COMPOSE[@]}" up -d db >/dev/null || die 8 "The database didn't start, so it couldn't be backed up. Nothing was migrated and the running app was not touched."
  db_container="$("${COMPOSE[@]}" ps -q db 2>/dev/null | head -n 1)"
  [ -n "$db_container" ] || die 8 "The database container wasn't found, so it couldn't be backed up. Nothing was migrated and the running app was not touched."
  out="$(BR_DB_CONTAINER="$db_container" "$SCRIPTS_DIR/backup.sh" "$BR_BACKUP_DIR" --keep "$BR_BACKUP_KEEP")" \
    || die 8 "The backup failed. Nothing was migrated and the running app was not touched."
  say "$out"
  file="$(grep -oE 'booster-rocket-[0-9]{8}T[0-9]{6}Z\.dump' <<<"$out" | head -n 1)" || file=""
  level="$(database_level)" || level=""
  if [ -n "$file" ] && [[ "$level" =~ ^[0-9]+$ ]]; then BACKUP_MADE="$file $level"; fi
}

# Notes which backup goes with the image now kept as :previous: this deploy's, when that image knows everything in it,
# since it is the newest that does. A backup made with the database already ahead doesn't go with it, and the one noted
# before stays (backup_for_previous checks it again). When the levels can't be told, nothing is noted.
record_backup() {
  docker image inspect "$APP_IMAGE:previous" >/dev/null 2>&1 || return 0
  local newest
  newest="$(image_level "$APP_IMAGE:previous")" || newest=""
  if [ -n "$BACKUP_MADE" ] && [[ "$newest" =~ ^[0-9]+$ ]]; then
    [ "${BACKUP_MADE##* }" -le "$newest" ] || return 0
    if printf '%s\n' "$BACKUP_MADE" > "$BACKUP_RECORD"; then return 0; fi
  fi
  rm -f "$BACKUP_RECORD" || true
  say "Couldn't note which backup goes with the previous version; the deploy continues."
}

recreate_worker() {
  # The worker only keeps QuickBooks fresh; the site runs without it, so a worker that won't start never fails a deploy.
  if ! "${COMPOSE[@]}" up -d --no-deps --force-recreate worker; then
    say "The worker didn't start. The site is up; check: docker logs booster-rocket-worker"
  fi
}

recreate_backup_service() {
  # The backup service runs the checkout's scripts, so it is recreated to run the ones just pulled. The site runs
  # without it (Settings, Backups then says it isn't answering), so it never fails a deploy either.
  if ! "${COMPOSE[@]}" up -d --no-deps --force-recreate backup; then
    say "The backup service didn't start. The site is up; check: docker logs booster-rocket-backup"
  fi
}

if [ -n "$ROLLBACK" ]; then
  check_env_file
  docker image inspect "$APP_IMAGE:previous" >/dev/null 2>&1 || die 5 "No previous image to roll back to. Nothing was changed."
  if [ -z "$ANYWAY" ]; then
    compare_database
    case "$DATABASE" in
      ahead) die 2 "Not rolled back: the database is newer than the previous version. Nothing was changed.
$(restore_steps)
To start the previous version on the newer database all the same: scripts/poc/deploy.sh --rollback $ANYWAY_FLAG" ;;
      unknown) die 2 "Not rolled back: it couldn't be told whether the database is newer than the previous version. Nothing was changed.
Check that the database runs (${COMPOSE[*]} up -d db), then try again.
To go back without knowing: scripts/poc/deploy.sh --rollback $ANYWAY_FLAG" ;;
    esac
  fi
  say "Note: database migrations are not reversed by a rollback."
  docker image tag "$APP_IMAGE:previous" "$APP_IMAGE:current"
  recreate_app
  recreate_worker
  say "Rolled back to the previous image."
  exit 0
fi

[ -z "$(git status --porcelain)" ] || die 2 "This checkout has local changes. Commit or discard them before deploying."
check_env_file

git pull --ff-only || die 6 "git pull failed. Nothing was changed."
# A version that moves to a new major version of Postgres can't start on the old data until it has been moved: the
# database service's own check (scripts/postgres-guard.sh) says so, and what to do, before anything is built or changed.
if ! "${COMPOSE[@]}" run --rm --no-deps -T db check >/dev/null; then
  die 2 "The database can't start on this version until its data is moved (the lines above say why). Nothing was built, migrated or restarted."
fi
# compose build moves :current to the new image, and on Docker 29 (containerd image store) the old image is
# then gone, so give the running version a name of its own before building.
candidate="" migrated=""
# A deploy that stops before its migrations are in leaves the running version as :current: otherwise the next deploy
# would keep the image that never ran as the one to go back to.
forget_candidate() {
  [ -n "$migrated" ] || docker image tag "$APP_IMAGE:rollback-candidate" "$APP_IMAGE:current" >/dev/null 2>&1 || true
  docker image rm "$APP_IMAGE:rollback-candidate" >/dev/null 2>&1 || true
}
if docker image inspect "$APP_IMAGE:current" >/dev/null 2>&1   && docker image tag "$APP_IMAGE:current" "$APP_IMAGE:rollback-candidate" >/dev/null 2>&1; then
  candidate="yes"
  trap forget_candidate EXIT
fi
# The commit goes into the build so the portal's Health page can say which version is running.
APP_COMMIT="$(git rev-parse --short HEAD 2>/dev/null || true)" "${COMPOSE[@]}" build app || die 7 "The build failed. The running app was not touched."
backup_database
"${COMPOSE[@]}" run --rm migrate || die 3 "Migrations failed. The running app was not touched."
migrated="yes"
running="$(docker inspect --format '{{.Image}}' booster-rocket-app 2>/dev/null || true)"
if [ -n "$running" ]; then
  pre_health="$(docker inspect --format '{{.State.Health.Status}}' booster-rocket-app 2>/dev/null || echo missing)"
  if [ "$pre_health" = "healthy" ]; then
    if [ -z "$candidate" ] || ! docker image tag "$APP_IMAGE:rollback-candidate" "$APP_IMAGE:previous"; then
      say "Couldn't keep a rollback copy of the running version; the deploy continues."
    fi
  else
    say "The running app isn't healthy, so the previous good image was kept for rollback."
  fi
fi
record_backup
recreate_app
recreate_worker
recreate_backup_service
if ! "${COMPOSE[@]}" run --rm migrate node tools/scripts/setup-code.mjs --if-open; then
  say "Couldn't check whether setup is finished. If it isn't, run scripts/poc/setup-code.sh for a setup code."
fi
say "Deployed $(git rev-parse --short HEAD)."
