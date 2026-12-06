#!/bin/sh
# Keep REHANVIP CODE alive: if the local server stops responding, restart it.
cd "$(dirname "$0")" || exit 1
mkdir -p data
LOG="data/keepalive.log"
LOCK="data/keepalive.pid"

if [ -f "$LOCK" ]; then
  OLD=$(cat "$LOCK" 2>/dev/null)
  if [ -n "$OLD" ] && kill -0 "$OLD" 2>/dev/null; then
    echo "keepalive already running (pid $OLD)" >&2
    exit 0
  fi
fi

echo $$ > "$LOCK"
trap 'rm -f "$LOCK"' EXIT INT TERM
echo "$(date '+%Y-%m-%d %H:%M:%S') keepalive started (pid $$)" >> "$LOG"

while true; do
  if ! curl -s --max-time 4 http://127.0.0.1:8000/health >/dev/null 2>&1; then
    echo "$(date '+%Y-%m-%d %H:%M:%S') server down — restarting" >> "$LOG"
    ./stop.sh >/dev/null 2>&1 || true
    sleep 1
    nohup ./start.sh >> data/server.log 2>&1 &
    sleep 3
  fi
  if ! pgrep -f '[t]unnel.sh' >/dev/null 2>&1; then
    echo "$(date '+%Y-%m-%d %H:%M:%S') tunnel watchdog down — restarting" >> "$LOG"
    setsid nohup ./tunnel.sh >> data/tunnel.out 2>&1 < /dev/null &
    sleep 2
  fi
  sleep 15
done
