#!/bin/sh
# Waits for GitHub device authorization, then creates the repo and pushes the code.
cd "$(dirname "$0")" || exit 1
mkdir -p data
LOG="data/gh-flow.log"
: > "$LOG"

DEVICE="46efa876add4d4746fbe4a1540bf76b40dbfd97e"
CID="178c6fc778ccc68e1d6a"
I=0

while [ "$I" -lt 170 ]; do
  RESP=$(curl -s --max-time 15 -X POST https://github.com/login/oauth/access_token \
    -H 'Accept: application/json' \
    -d "client_id=$CID&device_code=$DEVICE&grant_type=urn:ietf:params:oauth:grant-type:device_code")

  TOKEN=$(printf '%s' "$RESP" | sed -n 's/.*"access_token":"\([^"]*\)".*/\1/p')
  if [ -n "$TOKEN" ]; then
    umask 077
    printf '%s' "$TOKEN" > data/.gh-token
    echo "$(date '+%H:%M:%S') authorized" >> "$LOG"
    GH_TOKEN="$TOKEN" ./push-to-github.sh rehanvip-code >> "$LOG" 2>&1
    echo "$(date '+%H:%M:%S') push exit=$?" >> "$LOG"
    exit 0
  fi

  ERR=$(printf '%s' "$RESP" | sed -n 's/.*"error":"\([^"]*\)".*/\1/p')
  case "$ERR" in
    authorization_pending) : ;;
    slow_down) sleep 12 ;;
    expired_token|access_denied)
      echo "$(date '+%H:%M:%S') $ERR" >> "$LOG"
      exit 1
      ;;
    *)
      echo "$(date '+%H:%M:%S') $ERR $RESP" >> "$LOG"
      ;;
  esac

  sleep 6
  I=$((I + 1))
done

echo "$(date '+%H:%M:%S') timeout" >> "$LOG"
exit 1
