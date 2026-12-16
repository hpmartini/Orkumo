#!/usr/bin/env bash
# Event loop lag of the real app under load (#420): this checkout's main process, server and renderer
# against a copy-on-write clone of this machine's transcripts, with its own home, userData and ports.
# The installed app and its stores are not touched; the agents' CLI is a stub (no Claude process).
# Usage: OUT=<dir> MINUTES=30 bash scripts/review/haenger-last.sh
# SESSIONS=200: that many sessions in the list (default: the 12 with a pane)
# HANG_PROBE=main|renderer: one real 7 s hang there instead of the load; ALERT: watchdog.json content
set -euo pipefail
cd "$(dirname "$0")/../.."
OUT="${OUT:?}" MINUTES="${MINUTES:-30}"
CLONE="${CLONE:?an empty directory on the home volume}"
mkdir -p "$OUT" "$CLONE"
TMP=$(mktemp -d)
free_port() { python3 -c 'import socket;s=socket.socket();s.bind(("",0));print(s.getsockname()[1]);s.close()'; }
(cd "$TMP" && echo '{"private":true}' >package.json && bun add playwright >/dev/null)
HOME_DIR="$CLONE/home"
mkdir -p "$HOME_DIR/.claude"
[ -d "$HOME_DIR/.claude/projects" ] || cp -c -R "$HOME/.claude/projects" "$HOME_DIR/.claude/projects" 2>/dev/null || true # files vanishing meanwhile
cp -c "$HOME/.claude/history.jsonl" "$HOME_DIR/.claude/history.jsonl" 2>/dev/null || true
PORT=$(free_port)
VITE=$(free_port)
CLEAN=(env -i "HOME=$HOME" "PATH=$PATH" "USER=$USER" "SHELL=/bin/zsh" "LANG=en_US.UTF-8" "TMPDIR=$TMPDIR" "TERM=xterm-256color")
# The page is the production build, as shipped: a dev page runs React's checks and every effect twice.
# Unminified only to keep function names in stacks and profiles.
VITE_ENV=("${CLEAN[@]}" VITE_PORT="$VITE" SERVER_PORT="$PORT")
"${VITE_ENV[@]}" bunx vite build --outDir "$TMP/page" --minify false >"$TMP/build.log" 2>&1
"${VITE_ENV[@]}" bunx vite preview --outDir "$TMP/page" --port "$VITE" --strictPort >"$TMP/vite.log" 2>&1 &
VITE_PID=$!
cleanup() {
  kill "$VITE_PID" 2>/dev/null || true
  lsof -ti "tcp:$PORT" -sTCP:LISTEN | xargs kill 2>/dev/null || true # the app's server child outlives the app
  # PTY holders outlive the app by design: only those of this run's own userData
  lsof -t +D "$HOME_DIR/userData/data/pty" 2>/dev/null | xargs kill 2>/dev/null || true
  cp "$HOME_DIR"/userData/data/watchdog.log* "$OUT/" 2>/dev/null || true
  rm -rf "$TMP"
}
trap cleanup EXIT
for _ in $(seq 60); do curl -fs "http://localhost:$VITE" >/dev/null && break; sleep 1; done
"${CLEAN[@]}" APP_DIR="$PWD" VITE_PORT="$VITE" VITE_DEV_SERVER_URL="http://localhost:$VITE" NODE_PATH="$TMP/node_modules" \
  ${ALERT:+ORKUMO_WATCHDOG_ALERT="$ALERT"} \
  ${HANG_PROBE:+HANG_PROBE="$HANG_PROBE"} \
  ${SESSIONS:+SESSIONS="$SESSIONS"} \
  node scripts/review/haenger-last-e2e.cjs \
  "$PWD/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron" "$OUT" "$HOME_DIR" "$PORT" "$MINUTES"
