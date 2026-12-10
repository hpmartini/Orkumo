#!/bin/bash
# AC-9: Orkumo started with ELECTRON_RUN_AS_NODE=1 (as from an agent shell) still runs after 10 s and has a
# window. Starts `electron .` from the given worktree, isolated: own HOME, userData (ORKUMO_USER_DATA_DIR,
# own single-instance lock) and ports; never the installed app or its data. Exit 0 = alive with a window.
# Usage: run-as-node-start.sh <worktree> [seconds]
WT=$(cd "${1:?worktree}" && pwd)
WAIT=${2:-10}
BIN="$WT/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron"
ISO=$(mktemp -d /tmp/orkumo-run-as-node.XXXXXX)
mkdir -p "$ISO/home" "$ISO/user-data"
cleanup() {
  pkill -TERM -f "$BIN" 2>/dev/null
  # the server fork of this instance (its own port)
  lsof -tiTCP:3696 -sTCP:LISTEN 2>/dev/null | xargs kill 2>/dev/null
  sleep 2
  pkill -KILL -f "$BIN" 2>/dev/null
  rm -rf "$ISO"
}
trap cleanup EXIT
cd "$WT"
ELECTRON_RUN_AS_NODE=1 HOME="$ISO/home" ORKUMO_USER_DATA_DIR="$ISO/user-data" \
  SERVER_PORT=3696 VITE_PORT=5696 NODE_ENV=development \
  node_modules/.bin/electron . >"$ISO/out.log" 2>&1 &
sleep "$WAIT"
PIDS=$(pgrep -f "^$BIN" | tr '\n' ' ')
WINDOWS=0
[ -n "$PIDS" ] && WINDOWS=$(swift "$(dirname "$0")/windows-of.swift" $PIDS 2>/dev/null || echo 0)
echo "after ${WAIT} s: app processes: ${PIDS:-none} windows: $WINDOWS"
if [ -z "$PIDS" ] || [ "$WINDOWS" -lt 1 ]; then
  echo "--- output"
  head -c 1500 "$ISO/out.log"
  exit 1
fi
exit 0
