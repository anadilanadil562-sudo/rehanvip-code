#!/bin/sh
# Push REHANVIP CODE to GitHub (creates the repo if it does not exist).
#
#   GH_TOKEN=ghp_xxxxxxxx ./push-to-github.sh rehanvip-code
#
# Only the files needed to run on a server are pushed. `data/` (API key),
# `bin/` and `legacy/` are excluded by .gitignore / this script.
set -e
cd "$(dirname "$0")" || exit 1

REPO="${1:-rehanvip-code}"
TOKEN="${GH_TOKEN:-${GITHUB_TOKEN:-}}"
API="https://api.github.com"

if [ -z "$TOKEN" ]; then
  echo "GH_TOKEN chahiye: GitHub → Settings → Developer settings → Tokens (classic) → Generate new token (scope: repo)" >&2
  exit 1
fi

USER_JSON=$(curl -sf -H "Authorization: Bearer $TOKEN" -H "Accept: application/vnd.github+json" "$API/user") || {
  echo "Token galat ya expire hai." >&2
  exit 1
}
LOGIN=$(printf '%s' "$USER_JSON" | sed -n 's/.*"login"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -1)
if [ -z "$LOGIN" ]; then
  echo "GitHub user nahi mila." >&2
  exit 1
fi
echo "GitHub user: $LOGIN"

# Create the repo (ignore 422 = already exists).
CODE=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$API/user/repos" \
  -H "Authorization: Bearer $TOKEN" -H "Accept: application/vnd.github+json" \
  -d "{\"name\":\"$REPO\",\"private\":false,\"auto_init\":false}")
echo "Create repo HTTP $CODE"

# Commit the deployable files.
git init -q 2>/dev/null || true
git config user.name "$LOGIN" >/dev/null 2>&1 || true
git config user.email "$LOGIN@users.noreply.github.com" >/dev/null 2>&1 || true
git add -A
git commit -q -m "REHANVIP CODE v17" 2>/dev/null || echo "Commit already up to date"
git branch -M main

git push "https://x-access-token:$TOKEN@github.com/$LOGIN/$REPO.git" main:main -f

echo "Done → https://github.com/$LOGIN/$REPO"
