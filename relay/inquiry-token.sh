#!/bin/bash
# The GitHub token of the inquiries (inquiry.py), put in by the owner in a terminal of their own:
#   ssh -t root@<server> bash /usr/local/lib/pangmote/inquiry-token.sh
# It is read without being shown, tried on the private repository and kept in a file only root can read. It must be a
# fine-grained token for that one repository with "Issues: read and write" and nothing else. Run again for a new one.
set -euo pipefail
REPO=${INQUIRY_REPO:-GiUKim/pangmote-inquiries}
API=${INQUIRY_API:-https://api.github.com}
DIR=${INQUIRY_ETC:-/etc/pangmote-inquiry}
SERVICE=${INQUIRY_SERVICE-pangmote-inquiry}

printf 'GitHub token for %s (nothing is shown while you paste it): ' "$REPO"
IFS= read -rs token
echo
# Only the token itself is taken: a terminal may put marks of its own around what is pasted (seen from PowerShell, 2026-12-23).
if ! [[ $token =~ (github_pat_|ghp_)[A-Za-z0-9_]{20,} ]]; then echo 'This is no GitHub token. Nothing was changed.'; exit 1; fi
token=${BASH_REMATCH[0]}

# Handed to curl on its input, never as an argument: arguments can be read by every program on the machine.
ask() { printf 'header = "Authorization: Bearer %s"\n' "$token" | curl -sS -K - -m 30 -H 'Accept: application/vnd.github+json' "$@"; }
answer=$(ask -w '\n%{http_code}' "$API/repos/$REPO") || { echo 'GitHub cannot be reached. Nothing was changed.'; exit 1; }
code=${answer##*$'\n'}
if [ "$code" != 200 ]; then echo "GitHub does not show $REPO to this token (HTTP $code): is the repository there, and chosen in the token? Nothing was changed."; exit 1; fi
if ! printf '%s' "${answer%$'\n'*}" | python3 -I -c 'import json,sys; sys.exit(0 if json.load(sys.stdin).get("private") is True else 1)'; then
  echo "$REPO is public: everybody could read the inquiries. Make it private first. Nothing was changed."; exit 1
fi
# May it write issues? An issue without a title is refused by its form (422); a token that may not write, before that (403).
code=$(ask -o /dev/null -w '%{http_code}' -X POST -d '{}' "$API/repos/$REPO/issues")
if [ "$code" != 422 ]; then echo "This token may not write issues there (HTTP $code): it needs \"Issues: Read and write\". Nothing was changed."; exit 1; fi

install -d -m 700 "$DIR"
(umask 077; printf '%s\n' "$token" > "$DIR/token.new")
mv "$DIR/token.new" "$DIR/token"
[ -z "$SERVICE" ] || systemctl restart "$SERVICE"
echo "Done: inquiries now become issues in $REPO."
