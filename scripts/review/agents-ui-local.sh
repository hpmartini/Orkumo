#!/usr/bin/env bash
# Puts the build of a local agents-ui checkout into this worktree's node_modules (package.json and
# bun.lock keep their pin): to measure or preview the view before its commit is pinned here.
# Undo: bun install --force. Usage: bash scripts/review/agents-ui-local.sh <agents-ui checkout>
set -euo pipefail
SRC=$(cd "${1:?agents-ui checkout}" && pwd)
cd "$(dirname "$0")/../.."
DST=node_modules/@hpmartini/agents-ui
[ -d "$SRC/dist" ] && [ -d "$DST" ]
rm -rf "$DST/dist"
cp -R "$SRC/dist" "$DST/dist"
echo "agents-ui: $SRC ($(git -C "$SRC" rev-parse --short HEAD))"
