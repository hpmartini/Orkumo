#!/usr/bin/env bash
# AC-5 (Teil 2 zu #384): a real Claude session started as orchestrator (only they keep notes) on a dev server gets the scenario worker end,
# interim, ack (all --info), a blocker and an --info decision. Expected: a turn only for the
# blocker and the decision; the blocker carries the three notes as one list.
# Run against a dev server only (own port and data dir), never the live Orkumo:
#   ORKUMO_API_URL=http://127.0.0.1:3197/api bash scripts/review/nachrichten-overhead-ac5.sh <scratch-project> <out-dir>
set -euo pipefail
API=${ORKUMO_API_URL:?set ORKUMO_API_URL to the dev server}
case "$API" in *:3099 | *:3099/*) echo "refusing the live Orkumo (3099)" >&2; exit 2 ;; esac
PROJECT=${1:?scratch project dir}
OUT=${2:?output dir}
mkdir -p "$OUT"
CLI="node $(cd "$(dirname "$0")/../.." && pwd)/server/orchestrator/orkumo.mjs"
export ORKUMO_API_URL=$API

field() { python3 -c "import json,sys; print(json.load(sys.stdin)$1)"; }
agent() { $CLI agents --all --json | python3 -c "
import json,sys; a=[x for x in json.load(sys.stdin)['agents'] if x['id']=='$1']; print(a[0].get('$2') or '' if a else '')"; }
idle() { # until the agent's turn ended (max 240 s)
  for _ in $(seq 1 120); do [ "$(agent "$ID" state)" != working ] && return 0; sleep 2; done; echo "timeout" >&2
}
turns() { # turn_duration records in the agent's transcript
  local f; f=$(find ~/.claude/projects -maxdepth 2 -name "$(agent "$ID" sessionId).jsonl" | head -1)
  if [ -n "$f" ]; then grep -c '"subtype":"turn_duration"' "$f" || true; else echo 0; fi
}

PROMPT=$'übersprungen: einfache Aufgabe\n\nTestempfänger für Orkumo-Nachrichten (Messung). Antworte auf jede Nachricht nur mit: ok. Benutze keine Tools.'
ID=$($CLI start --json --orchestrator --project "$PROJECT" --name NOVH-Testempfaenger "$PROMPT" | field "['id']")
echo "$ID" > "$OUT/agent-id"
sleep 5; idle
echo "| # | Weg | Text | CLI | Turns vorher | Turns nachher |" > "$OUT/ac5.md"
echo "|---|---|---|---|---|---|" >> "$OUT/ac5.md"
n=0
send() { # $1 flag ("" or --info), $2 text
  n=$((n + 1))
  local before after msg
  before=$(turns)
  msg=$($CLI send ${1:+"$1"} "$ID" "$2" 2>&1 | tr '\n' ' ')
  sleep 8; idle
  after=$(turns)
  echo "| $n | send ${1:-(weckend)} | $2 | $msg | $before | $after |" >> "$OUT/ac5.md"
}
send --info "fertig: Testauftrag A erledigt, PR #1 grün"
send --info "Zwischenstand: AC-1 erledigt, AC-2 läuft"
send --info "Übernommen, danke."
send "" "BLOCKIERT: Testzugang fehlt"
send --info "Zwischenstand: AC-3 läuft"
send --info "ENTSCHEIDUNG: A oder B, antworte mit A"
$CLI inbox "$ID" --json > "$OUT/inbox.json" || true
cp "$(find ~/.claude/projects -maxdepth 2 -name "$(agent "$ID" sessionId).jsonl" | head -1)" "$OUT/transcript.jsonl"
cat "$OUT/ac5.md"
echo "Agent $ID: stop it from the dev Orkumo when done."
