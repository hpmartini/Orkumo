#!/usr/bin/env bash
# Isolated Orkumo for the Cockpit module (contract Cockpit S-01): own HOME, data dir, ports, Postfach DB copy and
# cockpit.md; optional premium dir (DevHub-pro dist). Never the live app (:3099), never the real Postfach DB.
# Usage: cockpit-instance.sh start|stop <dir> <serverPort> <vitePort> [viteHost] [premiumDir|-]
#   <dir>/postfach.db and <dir>/cockpit.md must exist (prepared by the caller); COCKPIT_WECKEN=0: answers only file the
#   Postfach message, the recipient's `mw postfach wait` wakes it (no `claude attach`/resume of real jobs).
set -u
FX=$2 SP=${3:-} VP=${4:-} HOST=${5:-127.0.0.1} PREMIUM=${6:--}
WT=$(cd "$(dirname "$0")/../.." && pwd)
for v in DEVORBIT_REMOTE DEVORBIT_DATA_PATH SERVER_PORT ELECTRON_MODE ELECTRON_RUN_AS_NODE POSTFACH_ICH \
  POSTFACH_AUFTRAGGEBER CLAUDE_JOB_DIR CLAUDECODE CLAUDE_CODE_SESSION_ID ANTHROPIC_API_KEY DEVHUB_PREMIUM_DIR; do unset "$v"; done
case "$1" in
  stop)
    for f in server vite; do [ -f "$FX/$f.pid" ] && kill "$(cat "$FX/$f.pid")" 2>/dev/null; rm -f "$FX/$f.pid"; done
    exit 0 ;;
  start)
    case "$FX" in "$HOME/.local/state"*|"$HOME/"[A-Z]*) echo "refusing a live path: $FX" >&2; exit 2 ;; esac
    [ -f "$FX/postfach.db" ] || { echo "missing $FX/postfach.db" >&2; exit 2; }
    mkdir -p "$FX/home" "$FX/data"
    cd "$WT" || exit 2
    premium=()
    [ "$PREMIUM" != "-" ] && premium=(DEVHUB_PREMIUM_DIR="$PREMIUM")
    env HOME="$FX/home" DEVORBIT_DATA_PATH="$FX/data" SERVER_PORT="$SP" POSTFACH_DB="$FX/postfach.db" \
      COCKPIT_MD="$FX/cockpit.md" COCKPIT_WECKEN=0 MW_BIN="${MW_BIN:-mw}" CORS_ORIGINS="http://$HOST:$VP" ${premium[@]+"${premium[@]}"} \
      nohup node server/index.js > "$FX/server.log" 2>&1 & echo $! > "$FX/server.pid"
    VITE_PORT=$VP SERVER_PORT=$SP nohup node_modules/.bin/vite --host "$HOST" --port "$VP" --strictPort > "$FX/vite.log" 2>&1 & echo $! > "$FX/vite.pid"
    for _ in $(seq 1 60); do curl -sf "http://127.0.0.1:$SP/api/health" >/dev/null 2>&1 && curl -sf "http://$HOST:$VP/" >/dev/null && break; sleep 1; done
    echo "server :$SP vite $HOST:$VP (dir $FX, premium $PREMIUM)" ;;
esac
