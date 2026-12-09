#!/usr/bin/env bash
# Isolated Orkumo for the header redesign evidence (#kopfbereich): the thread-panel fixture copied to
# its own dir, plus the Status module (DevHub-pro dist) so "Show in Status" renders. Never touches
# the live app (:3099). Usage: kopf-instance.sh start|stop   env: FX, KOPF_SERVER_PORT, KOPF_VITE_PORT
set -u
export FX=${FX:-/Users/Shared/orkumo-demo/kopf}
export THRD_SERVER_PORT=${KOPF_SERVER_PORT:-3681} THRD_VITE_PORT=${KOPF_VITE_PORT:-5681}
export DEVHUB_PREMIUM_DIR="$FX/modules"
unset SERVER_PORT DEVORBIT_REMOTE
exec bash "$(dirname "$0")/thread-panel-instance.sh" "${1:-start}"
