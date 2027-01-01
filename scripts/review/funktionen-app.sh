#!/usr/bin/env bash
# Runs a packaged Orkumo for hands-on checks (contract A-164): own HOME, userData, CLAUDE_CONFIG_DIR, port,
# claude stub and module copies; no GitHub polling, no updates. Never touches the installed app, its data
# or any real session. The window is driven over the DevTools port (funktionen-tour.cjs).
# Usage: APP=<Orkumo.app> MODULES=<built modules dir> bash scripts/review/funktionen-app.sh <dir> <serverPort> <cdpPort>
#   Runs in the foreground; TERM or Ctrl+C ends the app and its server. <dir> is kept (restart checks);
#   an existing <dir> is used again with its data.
set -euo pipefail
cd "$(dirname "$0")/../.."
FX=${1:?dir} PORT=${2:?server port} CDP=${3:?cdp port}
: "${APP:?packaged app}"
[ "$PORT" != 3099 ] || { echo "3099 is the live app" >&2; exit 2; }
case "$APP" in /Applications/*) echo "not the installed app" >&2; exit 2 ;; esac
case "$FX" in /tmp/claude/* | /private/tmp/claude/*) ;; *) echo "<dir> must be below /tmp/claude" >&2; exit 2 ;; esac

if [ ! -f "$FX/agents.json" ]; then
  mkdir -p "$FX"/{home,data,bin,claude,proj/src,proj2,modules,userdata}
  FX=$(cd "$FX" && pwd -P)
  node scripts/review/ansicht-fixture.mjs "$FX"
  cp -R "$FX/data" "$FX/userdata/data"
  for p in proj proj2; do
    echo "# $p" >"$FX/$p/README.md"
    echo 'export const answer = 42;' >"$FX/$p/index.ts"
    git -C "$FX/$p" init -q -b main
    git -C "$FX/$p" add README.md index.ts
    git -C "$FX/$p" -c user.name=dev -c user.email=dev@example.org -c core.hooksPath=/dev/null commit -qm init
  done
  cat >"$FX/cockpit.json" <<'EOF'
{"version":1,"abschnitte":["Offen für dich"],"zaehler":{"warten":1,"arbeit":0,"entschieden":0,"erledigt":0,"info":0},
"eintraege":[{"id":"E-01","titel":"Beleg ansehen","abschnitt":"Offen für dich","eltern":null,"ebene":3,"status":"offen",
"zustand":"warten","antwort":"","an":null,"von":null,"optionen":[],"empfehlung":null,"felder":[],"ja_nein":true,
"pruefung":null,"erstellt":"2026-12-10T10:00:00Z","geaendert":"2026-12-11T10:00:00Z","markdown":"Bitte ansehen."}]}
EOF
  printf '#!/bin/sh\necho "$@" >>"%s/mw.log"\ncat "%s/cockpit.json"\n' "$FX" "$FX" >"$FX/bin/mw"
  chmod +x "$FX/bin/mw"
  [ -z "${MODULES:-}" ] || cp -R "$MODULES"/. "$FX/modules/"
fi
FX=$(cd "$FX" && pwd -P)

for v in ELECTRON_RUN_AS_NODE ORKUMO_PANE_ID ORKUMO_AGENT_ID ORKUMO_CLI DEVORBIT_DATA_PATH DEVORBIT_REMOTE ORKUMO_REMOTE \
  NODE_ENV NODE_OPTIONS CLAUDE_JOB_DIR CLAUDECODE CLAUDE_CODE_SESSION_ID POSTFACH_ICH POSTFACH_AUFTRAGGEBER GH_TOKEN GITHUB_TOKEN; do
  unset "$v"
done
export HOME="$FX/home" ZDOTDIR="$FX/home" CFFIXED_USER_HOME="$FX/home" PATH="$FX/bin:$PATH"
export CLAUDE_CONFIG_DIR="$FX/claude" CLAUDE_CLI_PATH="$FX/bin/claude" MW_BIN="$FX/bin/mw"
export POSTFACH_DB="$FX/postfach.db" COCKPIT_MD="$FX/cockpit.md" COCKPIT_WECKEN=0
export DEVHUB_PREMIUM_DIR="$FX/modules" SERVER_PORT="$PORT" ORKUMO_USER_DATA_DIR="$FX/userdata"
export ORKUMO_DISABLE_UPDATES=1 ORKUMO_GITHUB_POLL=0
"$APP/Contents/MacOS/Orkumo" --remote-debugging-port="$CDP" >"$FX/app.log" 2>&1 &
PID=$!
echo "$PID" >"$FX/app.pid"
trap 'kill -TERM "$PID" 2>/dev/null; wait "$PID" 2>/dev/null' EXIT INT TERM
echo "app pid $PID, server :$PORT, devtools :$CDP, data $FX"
wait "$PID"
