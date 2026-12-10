#!/usr/bin/env bash
# Isolated Orkumo for the view-switch evidence: fake HOME, stub claude/gh, own data dir and ports.
# Never touches the live app (:3099) or its userData. Usage: view-wechsel-instance.sh start|stop
# env: FX (fixture dir, default /Users/Shared/orkumo-demo/view-wechsel), VW_SERVER_PORT (3681), VW_VITE_PORT (5681); SERVER_PORT of the shell is ignored
set -u
FX=${FX:-/Users/Shared/orkumo-demo/view-wechsel}
SP=${VW_SERVER_PORT:-3681}
VP=${VW_VITE_PORT:-5681}
WT=$(cd "$(dirname "$0")/../.." && pwd)
case "${1:-start}" in
  stop)
    for f in server vite; do [ -f "$FX/$f.pid" ] && kill "$(cat "$FX/$f.pid")" 2>/dev/null; rm -f "$FX/$f.pid"; done
    exit 0 ;;
  start)
    cd "$WT"
    HOME="$FX/home" PATH="$FX/bin:$PATH" DEVORBIT_DATA_PATH="$FX/data" DEVHUB_PREMIUM_DIR="$FX/modules" SERVER_PORT=$SP \
      nohup node server/index.js > "$FX/server.log" 2>&1 & echo $! > "$FX/server.pid"
    VITE_PORT=$VP SERVER_PORT=$SP nohup node_modules/.bin/vite --port $VP --strictPort --force > "$FX/vite.log" 2>&1 & echo $! > "$FX/vite.pid"
    for i in $(seq 1 60); do curl -sf "http://127.0.0.1:$SP/api/health" >/dev/null 2>&1 && curl -sf "http://127.0.0.1:$VP/" >/dev/null && break; sleep 1; done
    echo "server :$SP vite :$VP (fixture $FX)" ;;
esac
