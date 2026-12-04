#!/usr/bin/env bash
# Release check: read the fuses of a packaged app and fail unless the inspector ones are off.
# Usage: scripts/check-fuses.sh <path to Orkumo.app | executable>
set -euo pipefail
app="${1:?usage: scripts/check-fuses.sh <app path>}"
out="$("$(dirname "$0")/../node_modules/.bin/electron-fuses" read --app "$app")"
echo "$out"
fail=0
echo "$out" | grep -E 'EnableNodeCliInspectArguments' | grep -q 'Disabled' || { echo "FAIL: EnableNodeCliInspectArguments is not disabled" >&2; fail=1; }
echo "$out" | grep -E 'EnableNodeOptionsEnvironmentVariable' | grep -q 'Disabled' || { echo "FAIL: EnableNodeOptionsEnvironmentVariable is not disabled" >&2; fail=1; }
echo "$out" | grep -E 'RunAsNode' | grep -q 'Enabled' || { echo "FAIL: RunAsNode must stay enabled (server fork)" >&2; fail=1; }
exit $fail
