#!/bin/sh
# Run before Documenso starts (deploy/compose.yml, the "documenso" profile, for forms). Documenso's settings can't be
# required in the compose file itself: Compose refuses a missing ${VAR:?} even in a service whose profile is off, and
# a club without forms leaves them all empty. So this checks them instead, and stops Documenso's start, naming the
# lines of deploy/.env still empty, when the profile is on and one is missing. It prints no value.
set -eu

missing=""
for name in DOCUMENSO_URL DOCUMENSO_DB_PASSWORD DOCUMENSO_NEXTAUTH_SECRET DOCUMENSO_ENCRYPTION_KEY \
  DOCUMENSO_ENCRYPTION_SECONDARY_KEY DOCUMENSO_SIGNING_CERTIFICATE DOCUMENSO_SIGNING_PASSPHRASE DOCUMENSO_SMTP_HOST \
  DOCUMENSO_SMTP_PORT DOCUMENSO_SMTP_FROM_ADDRESS DOCUMENSO_SMTP_FROM_NAME; do
  eval "value=\${$name:-}"
  # shellcheck disable=SC2154 # value is set by the eval above
  [ -n "$value" ] || missing="$missing $name"
done

if [ -n "$missing" ]; then
  printf '%s\n' "Documenso can't start: these lines of deploy/.env are empty:$missing" \
    "Fill them in (deploy/.env.example says what each is), then start again. A club that doesn't use forms takes" \
    "documenso out of COMPOSE_PROFILES in deploy/.env instead." >&2
  exit 2
fi
echo "Documenso's settings are all filled in."
