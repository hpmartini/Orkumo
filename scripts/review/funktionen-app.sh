#!/usr/bin/env bash
# Runs a packaged Orkumo for hands-on checks (contract A-164): own HOME, userData, CLAUDE_CONFIG_DIR, port,
# claude stub and module copies; no GitHub polling, no updates. Never touches the installed app, its data
# or any real session. The window is driven over the DevTools port (funktionen-tour.cjs).
# Usage: APP=<Orkumo.app> MODULES=<built modules dir> bash scripts/review/funktionen-app.sh <dir> <serverPort> <cdpPort>
#   CLI=echt MODELL_PORT=<port> HANDOFF=<skill folder handoff-reset>: the real claude and omp against modell-stub.mjs.
#   PEER=<port>: a second Orkumo server with its own data as the only other device of the mesh module.
#   GITHUB=stub: one repository with issues, board and pull requests from gh-stub.mjs, polling on.
#   Runs in the foreground; TERM or Ctrl+C ends the app and its server. <dir> is kept (restart checks);
#   an existing <dir> is used again with its data.
set -euo pipefail
cd "$(dirname "$0")/../.."
FX=${1:?dir} PORT=${2:?server port} CDP=${3:?cdp port}
: "${APP:?packaged app}"
[ "$PORT" != 3099 ] || { echo "3099 is the live app" >&2; exit 2; }
case "$APP" in /Applications/*) echo "not the installed app" >&2; exit 2 ;; esac
# the code editor opens folders below /Users only
case "$FX" in /tmp/claude/* | /private/tmp/claude/* | /Users/Shared/ork-a164/*) ;; *)
  echo "<dir> must be below /tmp/claude or /Users/Shared/ork-a164" >&2
  exit 2
  ;;
esac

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
  cat >"$FX/bin/mw" <<EOF
#!/bin/sh
echo "\$@" >>"$FX/mw.log"
case "\$*" in
  *"cockpit answer"*) cat >>"$FX/mw.log"; echo '{"eingetragen":["E-01"],"meldungen":[]}' ;;
  *) cat "$FX/cockpit.json" ;;
esac
EOF
  # the mesh module asks it for the owner's other machines: none, whatever this Mac is connected to
  printf '#!/bin/sh\necho "{}"\n' >"$FX/bin/tailscale"
  chmod +x "$FX/bin/mw" "$FX/bin/tailscale"
  if [ "${GITHUB:-}" = stub ]; then
    printf '#!/bin/sh\nGH_STUB_DIR="%s" exec "%s" "%s" "$@"\n' "$FX" "$(command -v node)" "$PWD/scripts/review/gh-stub.mjs" >"$FX/bin/gh"
    chmod +x "$FX/bin/gh"
    git -C "$FX/proj" remote add origin https://github.com/beispiel/proj.git
  fi
  # the packaged app builds its own PATH; the nvm folder of its HOME comes first there
  NVM_BIN="$FX/home/.nvm/versions/node/v22.0.0/bin"
  mkdir -p "$NVM_BIN"
  ln -s "$(command -v node)" "$NVM_BIN/node"
  ln -s "$FX/bin/tailscale" "$NVM_BIN/tailscale"
  [ ! -f "$FX/bin/gh" ] || ln -s "$FX/bin/gh" "$NVM_BIN/gh"
  # `--bg` starts a job like the CLI; the list names it LIST_DELAY seconds later (default 5), which is
  # the race of #354. Every call is logged.
  cat >"$FX/bin/claude" <<EOF
#!/usr/bin/env python3
import json, os, subprocess, sys, time
fx, args = "$FX", sys.argv[1:]
with open(fx + "/claude.log", "a") as f:
    f.write(json.dumps(args) + "\\n")
if args[:1] == ["--version"]:
    print("2.1.358 (Claude Code)")
elif args[:1] == ["agents"]:
    print(open(fx + "/agents.json").read())
elif "--bg" in args:
    sid = args[args.index("--resume") + 1] if "--resume" in args else None
    job = sid[:8] if sid else "%08x" % (time.time_ns() // 1000000 % 2**32)
    row = dict(kind="background", id=job, sessionId=sid, cwd=os.getcwd(), name="Job " + job, state="blocked",
               status="idle", startedAt=int(time.time() * 1000))
    code = '''
import json, sys, time
time.sleep(float(sys.argv[3]))
path, row = sys.argv[1] + "/agents.json", json.loads(sys.argv[2])
rows = [r for r in json.load(open(path)) if r["id"] != row["id"]] + [row]
json.dump(rows, open(path, "w"))
open(sys.argv[1] + "/claude/jobs/pins.json.tmp", "w").write(str(time.time())) # a store change the server watches
'''
    # the list is asked again at once, without the job
    open(fx + "/claude/jobs/pins.json.tmp", "w").write(str(time.time()))
    subprocess.Popen([sys.executable, "-c", code, fx, json.dumps(row), os.environ.get("LIST_DELAY", "5")],
                     stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    print("backgrounded · " + job + " (idle — send a prompt to start)")
elif args[:1] == ["attach"]:
    print("attached " + args[1])
    while os.path.isdir(fx):
        time.sleep(1)
EOF
  chmod +x "$FX/bin/claude"
  [ -z "${MODULES:-}" ] || cp -R "$MODULES"/. "$FX/modules/"
  if [ "${CLI:-}" = echt ]; then
    # the installed claude and omp, answered by modell-stub.mjs: no account, no cost, own config folders
    printf '#!/bin/sh\nexec "%s" "$@"\n' "$(command -v claude)" >"$FX/bin/claude"
    HANDOFF=${HANDOFF:?skill folder handoff-reset} node scripts/review/echte-cli.mjs "$FX" "$MODELL_PORT"
  fi
fi
FX=$(cd "$FX" && pwd -P)
if [ "${CLI:-}" = echt ]; then
  node scripts/review/modell-stub.mjs "$MODELL_PORT" "$FX/modell.jsonl" &
  STUB=$!
  export ANTHROPIC_BASE_URL="http://127.0.0.1:$MODELL_PORT" ANTHROPIC_API_KEY=stub
fi

for v in ELECTRON_RUN_AS_NODE ORKUMO_PANE_ID ORKUMO_AGENT_ID ORKUMO_CLI DEVORBIT_DATA_PATH DEVORBIT_REMOTE ORKUMO_REMOTE \
  NODE_ENV NODE_OPTIONS CLAUDE_JOB_DIR CLAUDECODE CLAUDE_CODE_SESSION_ID POSTFACH_ICH POSTFACH_AUFTRAGGEBER GH_TOKEN GITHUB_TOKEN; do
  unset "$v"
done
export HOME="$FX/home" ZDOTDIR="$FX/home" CFFIXED_USER_HOME="$FX/home" PATH="$FX/bin:$PATH"
export CLAUDE_CONFIG_DIR="$FX/claude" CLAUDE_CLI_PATH="$FX/bin/claude" MW_BIN="$FX/bin/mw"
export POSTFACH_DB="$FX/postfach.db" COCKPIT_MD="$FX/cockpit.md" COCKPIT_WECKEN=0
export DEVHUB_PREMIUM_DIR="$FX/modules" SERVER_PORT="$PORT" ORKUMO_CODE_SERVER_PORT=$((PORT + 7)) ORKUMO_USER_DATA_DIR="$FX/userdata"
export ORKUMO_DISABLE_UPDATES=1 ORKUMO_GITHUB_POLL=0
[ "${GITHUB:-}" != stub ] || unset ORKUMO_GITHUB_POLL
if [ -n "${PEER:-}" ]; then
  B="$FX/b"
  mkdir -p "$B"/{home,data,claude,bin,proj}
  [ -f "$B/agents.json" ] || echo '[]' >"$B/agents.json"
  printf '#!/bin/sh\n[ "$1" != agents ] || cat "%s/agents.json"\n' "$B" >"$B/bin/claude"
  chmod +x "$B/bin/claude"
  env -u ORKUMO_USER_DATA_DIR HOME="$B/home" CLAUDE_CONFIG_DIR="$B/claude" CLAUDE_CLI_PATH="$B/bin/claude" \
    DEVORBIT_DATA_PATH="$B/data" SERVER_PORT="$PEER" DEVHUB_PREMIUM_DIR=/nonexistent \
    node server/index.js >"$B/server.log" 2>&1 &
  PEER_PID=$!
  export DEVORBIT_MESH_PEERS="Nachbar=http://127.0.0.1:$PEER"
fi
"$APP/Contents/MacOS/Orkumo" --remote-debugging-port="$CDP" >"$FX/app.log" 2>&1 &
PID=$!
echo "$PID" >"$FX/app.pid"
trap 'kill -TERM "$PID" ${STUB:-} ${PEER_PID:-} 2>/dev/null; wait "$PID" 2>/dev/null' EXIT INT TERM
echo "app pid $PID, server :$PORT, devtools :$CDP, data $FX"
wait "$PID"
