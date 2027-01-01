#!/usr/bin/env bash
# Runs one click check against a packaged app started by funktionen-app.sh with a fresh data folder, then
# ends that app. Only one test app at a time.
# Usage: PW=<playwright> MODULES=<modules dir> bash scripts/review/funktionen-lauf.sh <Orkumo.app> <check.cjs> <label>
#   BUILD=1 packages this checkout (with AGENTS_UI=<checkout> as its agents-ui) to <Orkumo.app>'s folder first.
set -euo pipefail
cd "$(dirname "$0")/../.."
APP=$1 CHECK=$2 LABEL=$3 PORT=${ORK_TEST_PORT:-4392} CDP=${ORK_TEST_CDP:-9392}
FX=/tmp/claude/ork-lauf-$LABEL OUT=${OUT:-/tmp/claude/ork-bilder-$LABEL}
if [ "${BUILD:-}" = 1 ]; then
  [ -z "${AGENTS_UI:-}" ] || bash scripts/review/agents-ui-local.sh "$AGENTS_UI"
  DIR=$(dirname "$(dirname "$APP")")
  case "$DIR" in /tmp/claude/?*) ;; *) echo "build only below /tmp/claude" >&2; exit 2 ;; esac
  rm -rf "$DIR"
  NODE_ENV=production bun run build >/dev/null 2>&1
  bun run bundle:server >/dev/null 2>&1
  CSC_IDENTITY_AUTO_DISCOVERY=false npx electron-builder --mac --arm64 --dir -c.npmRebuild=false -c.mac.identity=null \
    -c.directories.output="$DIR" -c.extraMetadata.version=0.0.0-probe >/dev/null 2>&1
fi
for p in "$PORT" "$CDP"; do
  ! nc -z 127.0.0.1 "$p" 2>/dev/null || { echo "port $p is taken" >&2; exit 2; }
done
rm -rf "$FX"
APP="$APP" bash scripts/review/funktionen-app.sh "$FX" "$PORT" "$CDP" >"/tmp/claude/ork-lauf-$LABEL.start" 2>&1 &
RUN=$!
# agents outlive the app in their PTY holders: those of this test build (and only those) end with the run
BUILT=$(cd "$APP" && pwd -P)
cleanup() {
  kill -TERM "$RUN" 2>/dev/null
  wait "$RUN" 2>/dev/null
  case "$BUILT" in /private/tmp/claude/?*) pkill -TERM -f "^$BUILT/Contents/" ;; esac
  true
}
trap cleanup EXIT INT TERM
for _ in $(seq 90); do
  curl -sf "http://127.0.0.1:$CDP/json/version" >/dev/null && curl -sf "http://127.0.0.1:$PORT/api/agents" >/dev/null && break
  sleep 1
done
node "$CHECK" "$CDP" "$FX" "$OUT"
