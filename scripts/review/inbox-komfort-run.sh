#!/bin/bash
# Fresh dev API (own data dir, empty mailbox) on 3199, then the e2e evidence through the UI on 3198.
# Vite must already run on 3198 (VITE_PORT=3198); logs go to logs/ (gitignored).
set -u
cd "$(dirname "$0")/../.."
data=${INBOX_DATA:-/tmp/inbox-dev-data}
mkdir -p logs "$data"
pid=$(lsof -tiTCP:3199 -sTCP:LISTEN 2>/dev/null); [ -n "$pid" ] && kill $pid; sleep 1
rm -f "$data/agent-mailbox.json"
# the host's remote-access setting must not reach the dev server
unset DEVORBIT_REMOTE
DEVORBIT_DATA_PATH="$data" SERVER_PORT=3199 VITE_PORT=3198 ORKUMO_GITHUB_POLL=0 \
  nohup node server/index.js > logs/inbox-server.log 2>&1 &
disown
for _ in $(seq 1 40); do curl -s -o /dev/null http://localhost:3199/api/agents/mailbox && break; sleep 0.5; done
node scripts/review/inbox-komfort-e2e.mjs "${PLAYWRIGHT:?path to playwright index.mjs}" "${INBOX_PROJECT:-inbox-dev-proj}"
