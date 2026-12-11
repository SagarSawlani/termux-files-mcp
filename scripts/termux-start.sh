#!/data/data/com.termux/files/usr/bin/sh
# Starts the server in the background and keeps the phone from sleeping it.
# Copy to ~/.termux/boot/ (with the Termux:Boot app) to start it when the phone boots.
set -e
cd "$(dirname "$0")/.."

termux-wake-lock || true

LOG="${HOME}/.config/termux-files-mcp/server.log"
mkdir -p "$(dirname "$LOG")"

if pgrep -f "dist/index.js serve" >/dev/null 2>&1; then
  echo "termux-files-mcp is already running."
  exit 0
fi

nohup node dist/index.js serve >>"$LOG" 2>&1 &
echo "Started termux-files-mcp. Log: $LOG"
