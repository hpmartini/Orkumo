#!/usr/bin/env bash
# Isolated Orkumo for the topics e2e on the fixture of topics-fixture.sh: own HOME, data dir,
# ports (3672/5672), Postfach test DB and handoff dir; no Orkumo/Postfach env of the calling shell.
# Usage: topics-instance.sh start|stop [fixtureDir]
set -u
FX=${2:-/Users/Shared/orkumo-demo/thrd-topics}
for v in DEVORBIT_REMOTE DEVORBIT_DATA_PATH SERVER_PORT ELECTRON_MODE ELECTRON_RUN_AS_NODE POSTFACH_ICH POSTFACH_AUFTRAGGEBER CLAUDE_JOB_DIR CLAUDECODE CLAUDE_CODE_SESSION_ID ANTHROPIC_API_KEY; do unset $v; done
export FX THRD_SERVER_PORT=${THRD_SERVER_PORT:-3672} THRD_VITE_PORT=${THRD_VITE_PORT:-5672}
export POSTFACH_DB="$FX/postfach.db" ORKUMO_HANDOFF_DIR="$FX/handoff" CLAUDE_CLI_PATH="$FX/bin/claude" STUB_LOG="$FX/stub.log"
exec bash "$(dirname "$0")/thread-panel-instance.sh" "${1:-start}"
