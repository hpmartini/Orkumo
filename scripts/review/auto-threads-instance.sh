#!/usr/bin/env bash
# Isolated Orkumo on a fixture of auto-threads-fixture.mjs: own HOME, data dir, ports and Postfach
# test DB; no Orkumo/Postfach env of the calling shell. Never the live app (:3099).
# Usage: auto-threads-instance.sh start|stop <fixtureDir> <serverPort> <vitePort> [viteHost]
set -u
FX=$2 SP=${3:-} VP=${4:-} HOST=${5:-127.0.0.1}
WT=$(cd "$(dirname "$0")/../.." && pwd)
for v in DEVORBIT_REMOTE DEVORBIT_DATA_PATH SERVER_PORT ELECTRON_MODE ELECTRON_RUN_AS_NODE POSTFACH_ICH POSTFACH_AUFTRAGGEBER CLAUDE_JOB_DIR CLAUDECODE CLAUDE_CODE_SESSION_ID ANTHROPIC_API_KEY; do unset $v; done
case "$1" in
  stop)
    for f in server vite; do [ -f "$FX/$f.pid" ] && kill "$(cat "$FX/$f.pid")" 2>/dev/null; rm -f "$FX/$f.pid"; done
    exit 0 ;;
  start)
    cd "$WT"
    HOME="$FX/home" PATH="$FX/bin:$PATH" DEVORBIT_DATA_PATH="$FX/data" SERVER_PORT=$SP POSTFACH_DB="$FX/postfach.db" \
      CLAUDE_CLI_PATH="$FX/bin/claude" nohup node server/index.js > "$FX/server.log" 2>&1 & echo $! > "$FX/server.pid"
    VITE_PORT=$VP SERVER_PORT=$SP nohup node_modules/.bin/vite --host "$HOST" --port "$VP" --strictPort > "$FX/vite.log" 2>&1 & echo $! > "$FX/vite.pid"
    for i in $(seq 1 60); do curl -sf "http://127.0.0.1:$SP/api/health" >/dev/null 2>&1 && curl -sf "http://$HOST:$VP/" >/dev/null && break; sleep 1; done
    echo "server :$SP vite $HOST:$VP (fixture $FX)" ;;
esac
