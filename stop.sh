#!/bin/sh
# Stop REHANVIP CODE.
pkill -f "python3 app/main.py" 2>/dev/null && echo "REHANVIP CODE stopped." || echo "REHANVIP CODE is not running."
