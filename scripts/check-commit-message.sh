#!/bin/sh
# Checks commit subjects against the repository's convention, type(scope): what is now true (AGENTS.md, Git).
#   scripts/check-commit-message.sh --file <path>     a commit message file (the commit-msg hook); its first line
#   scripts/check-commit-message.sh --range <a>..<b>  every commit in the range but merges (CI, a pull request)
#   scripts/check-commit-message.sh --subject <text>  one subject (CI, a pull request's title, for a squash merge)
# A merge commit, and the subject of GitHub's Revert button ('Revert "..."'), pass. A fixup! or squash! subject
# passes only with --file, so autosquash works locally, and is refused in a pull request.
set -eu

TYPES='feat|fix|docs|test|refactor|perf|build|ci|chore|style|revert'
PATTERN="^($TYPES)(\([a-z0-9][a-z0-9._/-]*(,[a-z0-9][a-z0-9._/-]*)*\))?!?: [^ ].*"

failed=0
check() { # $1 subject, $2 where it came from, $3 "local" to allow fixup!/squash!
  subject=$1
  case $subject in
    'Merge '*|'Revert "'*) return 0 ;;
    'fixup! '*|'squash! '*|'amend! '*) [ "${3:-}" = local ] && return 0 ;;
  esac
  if printf '%s\n' "$subject" | grep -Eq "$PATTERN"; then return 0; fi
  failed=1
  printf '%s does not follow the commit convention:\n  %s\n' "$2" "$subject" >&2
}

case ${1:-} in
  --file)
    [ $# -eq 2 ] || { echo "usage: $0 --file <path>" >&2; exit 2; }
    # The first line that isn't a comment: git strips those itself.
    subject=$(grep -v '^#' "$2" | sed -n '/[^[:space:]]/{p;q;}')
    check "$subject" "This commit's subject" local
    ;;
  --range)
    [ $# -eq 2 ] || { echo "usage: $0 --range <a>..<b>" >&2; exit 2; }
    for sha in $(git rev-list --no-merges "$2"); do
      check "$(git log -1 --format=%s "$sha")" "Commit $(git rev-parse --short "$sha")"
    done
    ;;
  --subject)
    [ $# -eq 2 ] || { echo "usage: $0 --subject <text>" >&2; exit 2; }
    check "$2" "The pull request's title"
    ;;
  *) echo "usage: $0 --file <path> | --range <a>..<b> | --subject <text>" >&2; exit 2 ;;
esac

if [ "$failed" -ne 0 ]; then
  cat >&2 <<HELP

Write it as: type(scope): what is now true
  type   one of: $(printf '%s' "$TYPES" | sed 's/|/, /g')
  scope  optional, lowercase, e.g. (quickbooks) or (agents,roadmap); a ! before the colon marks a breaking change
  e.g.   fix(calendar): a long time wraps inside its Agenda row at any width
To reword commits already made: git rebase -i <base>, and mark them "reword".
HELP
  exit 1
fi
