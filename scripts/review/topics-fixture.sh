#!/usr/bin/env bash
# Fresh isolated fixture for the topics e2e (synthetic names only): one demo orchestrator whose
# pane runs topics-fake-agent.mjs, a stub `claude` (agents list, attach, `-p` = topic stub), a
# test Postfach DB and a handoff dir. Never touches the live app or ~/.local/state.
# Usage: topics-fixture.sh [fixtureDir] (default /Users/Shared/orkumo-demo/thrd-topics); recreates it.
set -eu
FX=${1:-/Users/Shared/orkumo-demo/thrd-topics}
WT=$(cd "$(dirname "$0")/../.." && pwd)
case "$FX" in /Users/Shared/orkumo-demo/*) ;; *) echo "fixture dir must be under /Users/Shared/orkumo-demo" >&2; exit 1 ;; esac
rm -rf "$FX"
SID=7e0c1a5e-0d3a-4b6c-9d1e-2f4a6b8c0d12
ENC=$(printf '%s' "$FX/data/orchestrator" | tr '/' '-')
TR="$FX/home/.claude/projects/$ENC/$SID.jsonl"
mkdir -p "$FX/bin" "$FX/data/orchestrator" "$FX/projects/demo-site" "$FX/handoff" "$(dirname "$TR")"
NODE=$(command -v node)
cat > "$FX/bin/claude" <<SH
#!/usr/bin/env bash
case "\${1:-}" in
  agents) cat "$FX/agents.json"; exit 0 ;;
  attach) exec "$NODE" "$WT/scripts/review/topics-fake-agent.mjs" "$TR" ;;
  --version|-v) echo '2.1.322 (Claude Code)'; exit 0 ;;
esac
for a in "\$@"; do [ "\$a" = -p ] && exec "$NODE" "$WT/test/fixtures/topic-claude-stub.mjs" "\$@"; done
echo "fixture claude: \$*" >&2
SH
chmod +x "$FX/bin/claude"
# gh: an empty demo board, no network
cat > "$FX/bin/gh" <<'PY'
#!/usr/bin/env python3
import json, sys
args = sys.argv[1:]
q = next((a.split('=', 1)[1] for a in args if a.startswith('query=')), '')
if args[:2] == ['api', 'graphql']:
    if 'items(' in q:
        print(json.dumps(dict(data=dict(rateLimit=dict(cost=1, remaining=4999), repositoryOwner=dict(projectV2=dict(id='PVT_demo', title='Demo board', updatedAt='2026-12-02T10:00:00Z',
              field=dict(id='PVTSSF_status', options=[dict(id='o1', name='Todo', color='GRAY')]), items=dict(pageInfo=dict(hasNextPage=False, endCursor=None), nodes=[])))))))
    else:
        print(json.dumps(dict(data=dict(repositoryOwner=dict(projectV2=dict(updatedAt='2026-12-02T10:00:00Z'))))))
elif args[:1] == ['api']:
    sys.stdout.write('HTTP/2.0 200 OK\r\ncontent-type: application/json\r\n\r\n[]')
else:
    print('[]')
PY
chmod +x "$FX/bin/gh"
cat > "$FX/agents.json" <<JSON
[{"id":"d0c0ffee","kind":"background","sessionId":"$SID","cwd":"$FX/data/orchestrator","name":"Demo orchestrator","startedAt":1796352242100,"state":"working","status":"idle"}]
JSON
cat > "$FX/data/config.json" <<JSON
{"directories":["$FX/projects"],"scanDepth":2,"excludePatterns":["node_modules",".git"]}
JSON
cat > "$FX/data/settings.json" <<JSON
{"remoteAccess":false,"autoUpdate":false,"agentView":{"orchestrators":["d0c0ffee"]},"version":1}
JSON
cat > "$TR" <<JSON
{"type":"user","uuid":"0b9e1c3a-1111-4a5b-8c7d-000000000001","timestamp":"2026-12-09T08:00:00.000Z","message":{"role":"user","content":"Good morning, what is on the list today?"}}
{"type":"assistant","uuid":"0b9e1c3a-1111-4a5b-8c7d-000000000002","timestamp":"2026-12-09T08:00:05.000Z","message":{"id":"msg_demo0001","role":"assistant","content":[{"type":"text","text":"Good morning. Nothing urgent yet (demo data)."}]}}
JSON
echo "# Release notes 2027 (demo handoff)" > "$FX/handoff/release-notes-2027.md"
echo "$FX ready (orchestrator d0c0ffee, transcript $TR)"
