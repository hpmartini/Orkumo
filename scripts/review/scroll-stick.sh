#!/usr/bin/env bash
# Review scroll-stick (UI view keeps its place): an isolated Orkumo on spare ports with a throwaway
# data dir and CLAUDE_CONFIG_DIR, a claude stub that lists one background session, and that
# session's transcript seeded with 40 turns. scripts/review/scroll-stick-e2e.cjs drives it in
# Chromium: typing, multi-line input, resize and new output at the end; the same scrolled up.
# Never touches ~/.claude or the running Orkumo. Screenshots land in ${OUT:-./review-scroll-shots}.
# Usage: PW=<path to the playwright package> bash scripts/review/scroll-stick.sh
set -euo pipefail
cd "$(dirname "$0")/../.."
TMP=$(mktemp -d)
PIDS=()
set -m # each background job gets its own process group
cleanup() {
  for p in "${PIDS[@]:-}"; do [ -n "$p" ] && kill -TERM -- "-$p" 2>/dev/null || true; done
  rm -rf "$TMP" # the stub's loop ends with it, so its PTY holder exits too
}
trap cleanup EXIT INT TERM
free_port() { python3 -c 'import socket;s=socket.socket();s.bind(("",0));print(s.getsockname()[1]);s.close()'; }

PROJ="$TMP/proj"
HOME_C="$TMP/claude-home"
UUID=5c7a1d2e-3f40-4b5c-9d6e-7f8091a2b3c4
mkdir -p "$PROJ" "$TMP/data" "$TMP/bin" "$HOME_C/projects/$(echo "$PROJ" | sed 's/[^a-zA-Z0-9]/-/g')"
TRANSCRIPT="$HOME_C/projects/$(echo "$PROJ" | sed 's/[^a-zA-Z0-9]/-/g')/$UUID.jsonl"
echo "{\"directories\":[\"$PROJ\"]}" >"$TMP/data/config.json"
python3 - "$TRANSCRIPT" "$UUID" "$PROJ" <<'PY'
import json, sys
path, sid, cwd = sys.argv[1:]
body = ' '.join(['The log keeps its place while the reader types below it.'] * 6)
with open(path, 'w') as f:
    for i in range(40):
        ts = f'2026-12-07T10:{i:02d}:00.000Z'
        base = {'sessionId': sid, 'cwd': cwd, 'timestamp': ts, 'isSidechain': False}
        f.write(json.dumps({**base, 'type': 'user', 'uuid': f'u{i}',
                            'message': {'role': 'user', 'content': f'Question {i}'}}) + '\n')
        f.write(json.dumps({**base, 'type': 'assistant', 'uuid': f'a{i}',
                            'message': {'id': f'msg_{i}', 'role': 'assistant', 'model': 'claude-opus-5-5',
                                        'content': [{'type': 'text', 'text': f'Answer {i}. {body}'}]}}) + '\n')
PY
NOW=$(date +%s)000
cat >"$TMP/bin/claude" <<EOF
#!/bin/sh
case "\$1" in
  --version) echo '2.1.318 (Claude Code)' ;;
  agents) echo '[{"kind":"background","id":"scrl-1","sessionId":"$UUID","cwd":"$PROJ","name":"Scroll test","state":"working","startedAt":$NOW}]' ;;
  *) while [ -d "$TMP" ]; do sleep 1; done ;; # attach: an idle agent until the run ends
esac
EOF
chmod +x "$TMP/bin/claude"

S=$(free_port)
V=$(free_port)
env -u DEVORBIT_REMOTE -u DEVORBIT_LISTEN_HOST -u DEVORBIT_REMOTE_URL -u DEVORBIT_TRUST_LOOPBACK -u ORKUMO_PANE_ID PATH="$TMP/bin:$PATH" SERVER_PORT="$S" DEVORBIT_DATA_PATH="$TMP/data" CLAUDE_CLI_PATH="$TMP/bin/claude" \
  CLAUDE_CONFIG_DIR="$HOME_C" DEVHUB_PREMIUM_DIR="$TMP/no-modules" \
  node server/index.js >"$TMP/server.log" 2>&1 &
PIDS+=($!)
SERVER_PORT=$S npx vite --port "$V" --strictPort --host 127.0.0.1 >"$TMP/vite.log" 2>&1 &
PIDS+=($!)
for _ in $(seq 60); do curl -sf "http://127.0.0.1:$V/" >/dev/null && curl -sf "http://127.0.0.1:$S/api/agents" >/dev/null && break; sleep 1; done
node "${E2E:-scripts/review/scroll-stick-e2e.cjs}" "http://127.0.0.1:$V" "$TRANSCRIPT" "${OUT:-./review-scroll-shots}"
