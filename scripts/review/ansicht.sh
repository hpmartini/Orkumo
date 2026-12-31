#!/usr/bin/env bash
# UI view of an agent: what rebuilds its rows or makes it scroll (contract orkumo-ansicht, AC-3/4/5).
# An isolated Orkumo on spare ports: throwaway HOME, data dir and CLAUDE_CONFIG_DIR, a claude stub
# that lists two background sessions, one with a transcript of 2,000+ entries (1,000+ in the replay).
# Never touches ~/.claude, the running Orkumo (:3099) or its terminals.
# The server serves the built UI (WEB=<vite build>): Vite's dev client reloads the page by itself after
# a dropped connection, which would hide what the view does.
# Usage: WEB=<vite build> PW=<playwright package> OUT=<dir> LABEL=vorher|nachher bash scripts/review/ansicht.sh
#   KEEP=1 only starts the instance and prints its URL (stop it with Ctrl+C / TERM).
set -euo pipefail
cd "$(dirname "$0")/../.."
TMP=$(mktemp -d /tmp/ork-ansicht.XXXXXX)
TMP=$(cd "$TMP" && pwd -P)
PIDS=()
set -m # each background job gets its own process group
cleanup() {
  [ -f "$TMP/server.pid" ] && kill -TERM "$(cat "$TMP/server.pid")" 2>/dev/null || true
  for p in "${PIDS[@]:-}"; do [ -n "$p" ] && kill -TERM -- "-$p" 2>/dev/null || true; done
  rm -rf "$TMP" # the stub's loop ends with it, so its PTY holders exit too
}
trap cleanup EXIT INT TERM
free_port() { python3 -c 'import socket;s=socket.socket();s.bind(("",0));print(s.getsockname()[1]);s.close()'; }

mkdir -p "$TMP/home" "$TMP/data" "$TMP/bin" "$TMP/claude" "$TMP/proj/src" "$TMP/proj2"
node scripts/review/ansicht-fixture.mjs "$TMP"

export PLAYWRIGHT_BROWSERS_PATH="${PLAYWRIGHT_BROWSERS_PATH:-$HOME/Library/Caches/ms-playwright}"
export HOME="$TMP/home" ZDOTDIR="$TMP/home" PATH="$TMP/bin:$PATH" NODE_ENV=development
export DEVORBIT_DATA_PATH="$TMP/data" CLAUDE_CLI_PATH="$TMP/bin/claude" CLAUDE_CONFIG_DIR="$TMP/claude"
export DEVORBIT_WEB_DIST="$(cd "${WEB:-dist}" && pwd)"
export DEVHUB_PREMIUM_DIR="$TMP/no-modules" ORKUMO_GITHUB_POLL=0
unset DEVORBIT_REMOTE DEVORBIT_LISTEN_HOST DEVORBIT_REMOTE_URL DEVORBIT_TRUST_LOOPBACK ORKUMO_PANE_ID || true
SERVER_PORT=${S:-$(free_port)}
export SERVER_PORT

cat >"$TMP/server.sh" <<EOF
#!/usr/bin/env bash
# (re)starts the server of this instance; the e2e calls it for the restart trigger
[ -f "$TMP/server.pid" ] && kill -TERM "\$(cat "$TMP/server.pid")" 2>/dev/null && sleep 1
cd "$PWD"
nohup node server/index.js >>"$TMP/server.log" 2>&1 &
echo \$! >"$TMP/server.pid"
EOF
chmod +x "$TMP/server.sh"
"$TMP/server.sh"
ready=
for _ in $(seq 90); do
  curl -sf "http://127.0.0.1:$SERVER_PORT/api/agents" >/dev/null && ready=1 && break
  sleep 1
done
[ -n "$ready" ] || { echo "instance did not start"; tail -20 "$TMP/server.log"; exit 1; }
if [ -n "${KEEP:-}" ]; then
  echo "ready: http://127.0.0.1:$SERVER_PORT/agents (fixture $TMP)"
  while kill -0 "$(cat "$TMP/server.pid")" 2>/dev/null; do sleep 2; done
else
  node "${E2E:-scripts/review/ansicht-e2e.cjs}" "http://127.0.0.1:$SERVER_PORT" "$TMP" "${OUT:-./review-ansicht}" "${LABEL:-lauf}"
fi
