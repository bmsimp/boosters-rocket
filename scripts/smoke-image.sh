#!/usr/bin/env bash
# Runs the built image against a throwaway Postgres and checks what cloudflared and Docker will rely on.
#   scripts/smoke-image.sh <image>
set -euo pipefail

IMAGE="${1:?usage: scripts/smoke-image.sh <image>}"
NET="br-smoke-$$"
cleanup() { docker rm -f -v "$NET-app" "$NET-db" >/dev/null 2>&1 || true; docker network rm "$NET" >/dev/null 2>&1 || true; }
trap cleanup EXIT

fail() { printf 'FAIL: %s\n' "$*" >&2; exit 1; }

uid="$(docker run --rm "$IMAGE" node -e "process.stdout.write(String(process.getuid()))")"
[ "$uid" != "0" ] || fail "the image runs as root"
docker run --rm "$IMAGE" sh -c "test -f /app/server.js && test -f /app/tools/scripts/migrate.mjs && test -f /app/tools/drizzle/meta/_journal.json" \
  || fail "expected files missing from the image"
docker run --rm "$IMAGE" test -f tools/scripts/setup-code.mjs || fail "setup-code.mjs missing from the image"
docker run --rm "$IMAGE" test -f tools/scripts/backup-check.mjs || fail "backup-check.mjs missing from the image"
docker run --rm "$IMAGE" test -f scripts/setup/New-BoosterRocketStaffApp.ps1 || fail "setup scripts missing from the image"

docker network create "$NET" >/dev/null
docker run -d --name "$NET-db" --network "$NET" -e POSTGRES_USER=b -e POSTGRES_PASSWORD=b -e POSTGRES_DB=b postgres:18 >/dev/null
ready=0
for _ in $(seq 1 30); do docker exec "$NET-db" pg_isready -h 127.0.0.1 -U b -d b >/dev/null 2>&1 && { ready=1; break; }; sleep 1; done
[ "$ready" = 1 ] || fail "throwaway Postgres never became ready"

DB="postgres://b:b@$NET-db:5432/b"
STUB="$(cd "$(dirname "$0")" && pwd)/smoke-outside-calendar.mjs"
# As deploy/compose.yml runs it: an empty database is a first installation, which the backup check never stops.
docker run --rm --network "$NET" -e DATABASE_URL="$DB" "$IMAGE" node tools/scripts/migrate.mjs --backup-check | grep -q migrated || fail "migrations didn't run"

docker run -d --name "$NET-app" --network "$NET" -e DATABASE_URL="$DB" \
  -e APP_URL=https://portal.example.org -e BETTER_AUTH_SECRET=smoke-secret-smoke-secret-smoke-secret-1 \
  -e SETTINGS_ENCRYPTION_KEY=c21va2Uta2V5LXNtb2tlLWtleS1zbW9rZS1rZXktMTI= \
  -v "$STUB:/smoke-outside-calendar.mjs:ro" -e NODE_OPTIONS="--import /smoke-outside-calendar.mjs" "$IMAGE" >/dev/null

status=starting
for _ in $(seq 1 45); do
  status="$(docker inspect --format '{{.State.Health.Status}}' "$NET-app")"
  [ "$status" = "healthy" ] && break
  sleep 2
done
[ "$status" = "healthy" ] || { docker logs "$NET-app" >&2; fail "container health is $status (the server must listen on 0.0.0.0)"; }

local_body="$(docker exec "$NET-app" node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>r.text()).then(t=>process.stdout.write(t))" 2>/dev/null || true)"
[ "$local_body" = '{"ok":true}' ] || fail "health on 127.0.0.1 returned: $local_body"

by_name="$(docker run --rm --network "$NET" "$IMAGE" node -e "fetch('http://$NET-app:3000/api/health').then(r=>r.text()).then(t=>process.stdout.write(t))" 2>/dev/null || true)"
[ "$by_name" = '{"ok":true}' ] || fail "health by container name (what cloudflared does) returned: $by_name"

# The installable app, from inside the image. Setup is still open in this fresh database, so each of these also
# proves it is not redirected to /setup (redirect: 'manual' turns a redirect into a status that is not 200).
in_app() { docker exec "$NET-app" node -e "$1" 2>/dev/null || true; }

# An icon: a real PNG of the stated size, with the club's letters drawn by the renderer that ships inside Next.js
# (ImageResponse). If that renderer can't run in the standalone image, the app serves its plain mark with
# "cache-control: no-store" instead of "no-cache", and this fails.
icon="$(in_app "fetch('http://127.0.0.1:3000/icons/icon-192.png',{redirect:'manual'}).then(async r=>{const b=Buffer.from(await r.arrayBuffer());process.stdout.write([r.status,r.headers.get('content-type'),b.subarray(0,8).toString('hex'),b.readUInt32BE(16),b.readUInt32BE(20),r.headers.get('cache-control')].join(' '))})")"
[ "$icon" = "200 image/png 89504e470d0a1a0a 192 192 no-cache" ] \
  || { docker logs "$NET-app" >&2; fail "the 192px app icon returned: $icon (expected a 192px PNG drawn with the club's letters)"; }
if docker logs "$NET-app" 2>&1 | grep -q "\[app icon\]"; then docker logs "$NET-app" >&2; fail "the icon renderer logged a failure"; fi

worker="$(in_app "fetch('http://127.0.0.1:3000/sw.js',{redirect:'manual'}).then(async r=>{const t=await r.text();process.stdout.write([r.status,r.headers.get('content-type'),r.headers.get('cache-control'),t.includes('/offline.html')].join(' '))})")"
[ "$worker" = "200 application/javascript; charset=utf-8 no-cache, no-store, must-revalidate true" ] || fail "/sw.js returned: $worker"

offline="$(in_app "fetch('http://127.0.0.1:3000/offline.html',{redirect:'manual'}).then(async r=>{const t=await r.text();process.stdout.write([r.status,t.includes('Try again')].join(' '))})")"
[ "$offline" = "200 true" ] || fail "/offline.html returned: $offline"

manifest="$(in_app "fetch('http://127.0.0.1:3000/manifest.webmanifest',{redirect:'manual'}).then(async r=>{const m=await r.json();process.stdout.write([r.status,r.headers.get('content-type'),m.name,m.start_url,m.display,m.icons.length].join(' '))})")"
[ "$manifest" = "200 application/manifest+json Boosters Rocket / standalone 4" ] || fail "/manifest.webmanifest returned: $manifest"

# Outside calendars (docs/superpowers/specs/2026-12-21-outside-calendars-design.md, section 6): the worker's own wake reads
# three calendars, their files given by the stub in place of the internet. The built image must read one in its separate
# thread, end one that takes over 10 seconds while the app goes on answering, and end one that is out of memory.
docker exec "$NET-app" node /smoke-outside-calendar.mjs seed | docker exec -i "$NET-db" psql -q -v ON_ERROR_STOP=1 -U b -d b >/dev/null || fail "the outside calendars couldn't be seeded"
for name in good memory slow; do
  said="$(docker exec "$NET-app" node /smoke-outside-calendar.mjs wake "$name" 2>&1 || true)"
  echo "outside calendar, $name: $said"
  case "$said" in *" fine") ;; *) docker logs "$NET-app" >&2; fail "the wake that read the $name outside calendar" ;; esac
done
calendars="$(docker exec "$NET-db" psql -U b -d b -Atc "select string_agg(concat_ws(' ', c.name, coalesce(c.last_code, 'read'), (select count(*) from outside_calendar_event e where e.calendar_id = c.id)), ', ' order by c.name) from outside_calendar c")"
[ "$calendars" = "good read 3, memory parse_too_big 0, slow parse_too_slow 0" ] || { docker logs "$NET-app" >&2; fail "the outside calendars were left as: $calendars"; }

echo "ok: image runs as non-root, migrates, is healthy, answers on 127.0.0.1 and by name, and serves its app icon, service worker, offline page and manifest, and reads outside calendars in a thread it can end"
