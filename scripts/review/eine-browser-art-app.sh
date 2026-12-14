#!/usr/bin/env bash
# One built-in browser (I-06 AC-2) in the Electron app: links from any mode, tabs, back/forward, Cmd+W;
# runs this checkout's main process unpackaged (the packaged app's fuses close the inspector Playwright
# needs) against its own Vite dev server, home (userData) and ports; the installed app is not
# touched. Screenshots and results in $OUT.
set -euo pipefail
cd "$(dirname "$0")/../.."
OUT="${OUT:-$PWD/review-eine-browser-art-app}"
TMP=$(mktemp -d)
free_port() { python3 -c 'import socket;s=socket.socket();s.bind(("",0));print(s.getsockname()[1]);s.close()'; }

[ -d node_modules ] || bun install
(cd "$TMP" && echo '{"private":true}' >package.json && bun add playwright >/dev/null)
mkdir -p "$OUT" "$TMP/home"
PAGES_PORT=$(free_port)
PORT=$(free_port)
VITE=$(free_port)
node scripts/review/split-browser-pages.cjs "$PAGES_PORT" >"$TMP/pages.log" 2>&1 &
PAGES=$!
VITE_PORT=$VITE SERVER_PORT=$PORT bunx vite --port "$VITE" --strictPort >"$TMP/vite.log" 2>&1 &
VITE_PID=$!
cleanup() {
  kill "$PAGES" "$VITE_PID" 2>/dev/null || true
  lsof -ti "tcp:$PORT" -sTCP:LISTEN | xargs kill 2>/dev/null || true # the app's server child outlives the app
  rm -rf "$TMP"
}
trap cleanup EXIT
for _ in $(seq 60); do curl -fs "http://localhost:$VITE" >/dev/null && break; sleep 1; done
APP_DIR="$PWD" VITE_DEV_SERVER_URL="http://localhost:$VITE" NODE_PATH="$TMP/node_modules" \
  node scripts/review/eine-browser-art-app-e2e.cjs \
  "$PWD/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron" "$OUT" "$TMP/home" "$PORT" \
  "http://127.0.0.1:$PAGES_PORT"
echo "Results: $OUT"
