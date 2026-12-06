#!/bin/sh
# Start REHANVIP CODE + public tunnel and keep both running (watchdog + wake-lock).
cd "$(dirname "$0")" || exit 1
mkdir -p data

# Stop Android from sleeping the CPU while the server is running.
termux-wake-lock 2>/dev/null || true

# Start the server if it is not responding yet.
if ! curl -s --max-time 3 http://127.0.0.1:8000/health >/dev/null 2>&1; then
  nohup ./start.sh >> data/server.log 2>&1 &
  sleep 2
fi

# Start the server watchdog fully detached from this terminal/session.
if ! pgrep -f '[k]eepalive.sh' >/dev/null 2>&1; then
  setsid nohup ./keepalive.sh >> data/keepalive.out 2>&1 < /dev/null &
fi

# Start the free public tunnel (and its watchdog).
if ! pgrep -f '[t]unnel.sh' >/dev/null 2>&1; then
  setsid nohup ./tunnel.sh >> data/tunnel.out 2>&1 < /dev/null &
fi

sleep 2
if curl -s --max-time 3 http://127.0.0.1:8000/health >/dev/null 2>&1; then
  echo "REHANVIP CODE online"
  echo "Local : http://127.0.0.1:8000"
  if [ -s data/public-url.txt ]; then
    echo "Public: $(cat data/public-url.txt)"
  else
    echo "Public URL ban raha hai — 10 second baad 'cat data/public-url.txt' dekho."
  fi
else
  echo "Server start nahi hua — data/server.log check karein."
  exit 1
fi
