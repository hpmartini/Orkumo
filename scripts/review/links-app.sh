#!/usr/bin/env bash
# Links in the packaged app (contract orkumo-ansicht, AC-1/AC-2), see links-app-e2e.cjs.
# Packages this checkout into a throwaway folder (no install, unsigned), or takes APP=<Orkumo.app>, and
# starts that copy with its own HOME, data, port and claude stub. Never touches the installed Orkumo.
# The copy's inspector fuse is switched on: without it Playwright cannot reach the main process.
# Usage: PW=<playwright package> COCKPIT=<built cockpit module> OUT=<dir> [APP=<Orkumo.app>] bash scripts/review/links-app.sh
set -euo pipefail
cd "$(dirname "$0")/../.."
OUT=${OUT:-./review-links}
TMP=$(mktemp -d /tmp/ork-links.XXXXXX)
TMP=$(cd "$TMP" && pwd -P)
trap 'rm -rf "$TMP"' EXIT INT TERM

if [ -z "${APP:-}" ]; then
  NODE_ENV=production bun run build >/dev/null
  bun run bundle:server >/dev/null
  CSC_IDENTITY_AUTO_DISCOVERY=false npx electron-builder --mac --arm64 --dir -c.npmRebuild=false \
    -c.mac.identity=null -c.directories.output="$TMP/app" -c.extraMetadata.version=0.0.0-probe >/dev/null
  APP="$TMP/app/mac-arm64/Orkumo.app"
fi
# a copy: the fuse and the new signature must not reach the given app
[ "$APP" = "$TMP/app/mac-arm64/Orkumo.app" ] || { cp -cR "$APP" "$TMP/Orkumo.app"; APP="$TMP/Orkumo.app"; }
npx electron-fuses write --app "$APP" EnableNodeCliInspectArguments=on >/dev/null
codesign --force --deep --sign - "$APP" 2>/dev/null

mkdir -p "$TMP/home" "$TMP/data" "$TMP/bin" "$TMP/claude" "$TMP/proj/src" "$TMP/proj2" "$TMP/modules"
node scripts/review/ansicht-fixture.mjs "$TMP"
mkdir -p "$TMP/userdata" && cp -R "$TMP/data" "$TMP/userdata/data" # where the app keeps its data
mkdir -p "$TMP/proj/.git" "$TMP/proj/docs/bilder" "$TMP/proj/belege/alt" \
  "$TMP/home/Mein Büro/Ablage" "$TMP/home/notizen/ablage"
for f in proj/src/app.ts proj/src/start.ts proj/docs/plan.md proj/belege/ac-1.png proj/deploy.sh \
  "home/Mein Büro/Übersicht März.pdf" home/notizen/plan.md home/notizen/beleg.png; do
  echo x >"$TMP/$f"
done
[ -n "${COCKPIT:-}" ] && cp -R "$COCKPIT" "$TMP/modules/cockpit"

# recorders instead of the programs: one JSON line per call
SHIM="$TMP/nvm/versions/node/v0/bin"
CODE="$TMP/Visual Studio Code.app/Contents/Resources/app/bin"
mkdir -p "$SHIM" "$CODE"
for target in "$SHIM/open" "$SHIM/osascript" "$CODE/code"; do
  cat >"$target" <<EOF
#!/usr/bin/env python3
import json, os, sys
name = os.path.basename(sys.argv[0])
with open("$TMP/calls.log", "a") as f:
    f.write(json.dumps([name] + sys.argv[1:]) + "\n")
# the question for the default program: VS Code for source files, Preview for the rest
if name == "osascript":
    print("$TMP/Visual Studio Code.app" if sys.argv[-1].endswith(".ts") else "/System/Applications/Preview.app")
EOF
  chmod +x "$target"
done
: >"$TMP/calls.log"

python3 - "$TMP" <<'EOF'
import glob, json, sys
tmp = sys.argv[1]
file = [f for f in glob.glob(f'{tmp}/claude/projects/*/*.jsonl') if '5c7a1d2e' in f][0]
base = dict(sessionId=file.split('/')[-1][:-6], cwd=f'{tmp}/proj', timestamp='2026-12-02T08:00:00.000Z', isSidechain=False)
say = lambda i, content: dict(base, type='assistant', uuid=f'l-{i}', message=dict(
    id=f'msg_l_{i}', role='assistant', model='claude-opus-5-5', stop_reason=None, content=content))
rows = [
    dict(base, type='user', uuid='l-0', message=dict(role='user', content='Zeig mir alle Fundorte.')),
    say(1, [dict(type='tool_use', id='toolu_l', name='Bash', input=dict(command='liste-belege'))]),
    dict(base, type='user', uuid='l-2', message=dict(role='user', content=[dict(type='tool_result', tool_use_id='toolu_l',
        content=f'siehe https://example.org/tool\nbelege/ac-1.png\n{tmp}/proj/belege/alt\nsrc/app.ts:77: error')])),
    say(3, [dict(type='text', text=f'''Die Seite https://example.org/chat?a=1 ist fertig.

Das PDF liegt unter ~/Mein Büro/Übersicht März.pdf und der Ordner ist ~/Mein Büro/Ablage hier.

Der Fehler steckt in src/app.ts:12 nach src/start.ts und das Skript heißt ./deploy.sh im Projekt.

Bilder in docs/bilder, Freigabe unter smb://server/share erreichbar.

Fragen an mailto:team@example.org bitte. Weg ist {tmp}/gibt/es/nicht.md leider.

Die [Einstellungen](x-apple.systempreferences:com.apple.preference) öffnet kein Link, auch nicht x-apple.systempreferences:com.apple.x als Text.

```
curl https://example.org/code
cat {tmp}/proj/docs/plan.md
ls {tmp}/proj/docs/bilder
src/app.ts:30:5 error
```''')]),
]
with open(file, 'a') as f:
    f.writelines(json.dumps(r, ensure_ascii=False) + '\n' for r in rows)

entry = dict(titel='Titel', abschnitt='Offen für dich', eltern=None, ebene=3, status='offen', zustand='warten', antwort='',
    an=None, von=None, optionen=[], empfehlung=None, felder=[], ja_nein=True, pruefung=None,
    erstellt='2026-12-10T10:00:00Z', geaendert='2026-12-11T10:00:00Z', id='E-01')
entry.update(titel='Beleg ansehen', markdown=f'''Bild ~/notizen/beleg.png und Ordner ~/notizen/ablage liegen bereit.

Plan: ~/notizen/plan.md:4 und die Seite https://example.org/cockpit dazu.

Außerhalb liegt /etc/hosts als Datei.''')
json.dump(dict(version=1, abschnitte=['Offen für dich'], zaehler=dict(warten=1, arbeit=0, entschieden=0, erledigt=0, info=0),
    eintraege=[entry]), open(f'{tmp}/cockpit.json', 'w'))
EOF
printf '#!/bin/sh\ncat "%s/cockpit.json"\n' "$TMP" >"$TMP/bin/mw"
chmod +x "$TMP/bin/mw"

PORT=$(python3 -c 'import socket;s=socket.socket();s.bind(("",0));print(s.getsockname()[1]);s.close()')
node scripts/review/links-app-e2e.cjs "$APP/Contents/MacOS/Orkumo" "$TMP" "$OUT" "$PORT"
