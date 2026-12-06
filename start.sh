#!/bin/sh
# Start REHANVIP CODE locally.
set -e
cd "$(dirname "$0")/backend"
exec python3 app/main.py
