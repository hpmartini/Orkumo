#!/bin/bash
# AC-9, packaged path: `ELECTRON_RUN_AS_NODE=1 open -n -a <Orkumo.app>` (as from an agent shell) still runs after
# 10 s, has a window and its server fork answers. Isolated: own HOME, userData, server port; opened by full path,
# never the installed app. Exit 0 = alive with a window and a server.
# Usage: run-as-node-open.sh <path to Orkumo.app> [seconds]
APP=$(cd "${1:?Orkumo.app}" && pwd -P)
WAIT=${2:-10}
PORT=3696
ISO=$(mktemp -d /tmp/orkumo-open.XXXXXX)
mkdir -p "$ISO/home" "$ISO/user-data"
cleanup() {
  pkill -TERM -f "$APP/Contents/MacOS/" 2>/dev/null
  lsof -tiTCP:$PORT -sTCP:LISTEN 2>/dev/null | xargs kill 2>/dev/null
  sleep 2
  pkill -KILL -f "$APP/Contents/MacOS/" 2>/dev/null
  rm -rf "$ISO"
}
trap cleanup EXIT
echo "executable: $(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$APP/Contents/Info.plist"); MacOS/: $(ls "$APP/Contents/MacOS" | tr '\n' ' ')"
ELECTRON_RUN_AS_NODE=1 HOME="$ISO/home" ORKUMO_USER_DATA_DIR="$ISO/user-data" SERVER_PORT=$PORT \
  open -n -a "$APP"
sleep "$WAIT"
PIDS=$(pgrep -f "^$APP/Contents/MacOS/" | tr '\n' ' ')
WINDOWS=0
[ -n "$PIDS" ] && WINDOWS=$(swift "$(dirname "$0")/windows-of.swift" $PIDS 2>/dev/null || echo 0)
HEALTH=$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORT/api/health")
echo "after ${WAIT} s: app processes: ${PIDS:-none} windows: $WINDOWS server :$PORT health: $HEALTH"
[ -n "$PIDS" ] && ps -o pid,command -p ${PIDS// /,} | cut -c1-160
[ -n "$PIDS" ] && [ "$WINDOWS" -ge 1 ] && [ "$HEALTH" = 200 ]
