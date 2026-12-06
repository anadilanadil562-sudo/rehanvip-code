#!/bin/sh
# Free public tunnel for REHANVIP CODE (localhost.run, no account needed).
# Restarts automatically and writes the current public URL to data/public-url.txt.
cd "$(dirname "$0")" || exit 1
mkdir -p data
LOG="data/tunnel.log"
URLFILE="data/public-url.txt"
LOCK="data/tunnel.pid"

if [ -f "$LOCK" ]; then
  OLD=$(cat "$LOCK" 2>/dev/null)
  if [ -n "$OLD" ] && kill -0 "$OLD" 2>/dev/null; then
    echo "tunnel already running (pid $OLD)" >&2
    exit 0
  fi
fi
echo $$ > "$LOCK"
trap 'rm -f "$LOCK"' EXIT INT TERM
echo "$(date '+%Y-%m-%d %H:%M:%S') tunnel watchdog started (pid $$)" >> data/keepalive.log

while true; do
  : > "$LOG"
  ssh -o StrictHostKeyChecking=no \
      -o UserKnownHostsFile=/dev/null \
      -o BatchMode=yes \
      -o ServerAliveInterval=30 \
      -o ServerAliveCountMax=3 \
      -o ExitOnForwardFailure=yes \
      -R 80:127.0.0.1:8000 nokey@localhost.run >> "$LOG" 2>&1 &
  SSHPID=$!

  URL=""
  i=0
  while [ $i -lt 30 ]; do
    URL=$(sed -r 's/\x1B\[[0-9;]*[mK]//g' "$LOG" 2>/dev/null | grep -aoE 'https://[a-z0-9]+\.app\.lhr\.life' | head -1)
    [ -n "$URL" ] && break
    kill -0 "$SSHPID" 2>/dev/null || break
    sleep 1
    i=$((i + 1))
  done

  if [ -n "$URL" ]; then
    echo "$URL" > "$URLFILE"
    echo "$(date '+%Y-%m-%d %H:%M:%S') public url: $URL" >> data/keepalive.log
  else
    echo "$(date '+%Y-%m-%d %H:%M:%S') tunnel URL nahi mila — retry" >> data/keepalive.log
  fi

  wait "$SSHPID" 2>/dev/null
  echo "$(date '+%Y-%m-%d %H:%M:%S') tunnel down — restarting" >> data/keepalive.log
  sleep 5
done
