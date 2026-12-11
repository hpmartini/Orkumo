#!/usr/bin/env node
// Fixture for the auto-threads e2e: one orchestrator whose pane runs fake-orchestrator.mjs, a stub
// `claude` (agents list, attach; a `-p` model call is logged to stub.log and answers like the
// removed topic model, so a server that still asks shows up), a test Postfach DB, settings.
// Synthetic (default): a thread file shaped like the one that lost two answers on 11.12.2026 (a
// prompt the topic model moved into a thread it opened, both answers of that turn routed after it,
// a message tagged into that thread). Copy mode: `--threads <file> --transcript <jsonl> --owner
// <id> --session <uuid>` copies a real thread file and transcript into the fixture (read only).
// Never touches the live app. Usage: node auto-threads-fixture.mjs <fixtureDir> [copy options]
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const [FX, ...rest] = process.argv.slice(2);
if (!FX || !/^\/Users\/Shared\/orkumo-demo\/[\w-]+$/.test(FX))
  throw new Error('fixture dir must be /Users/Shared/orkumo-demo/<name>');
const opt = (name) => {
  const i = rest.indexOf(`--${name}`);
  return i === -1 ? null : rest[i + 1];
};
const WT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const owner = opt('owner') ?? 'd0c0ffee';
const session = opt('session') ?? '7e0c1a5e-0d3a-4b6c-9d1e-2f4a6b8c0d12';
const cwd = path.join(FX, 'workspace');
const transcript = path.join(
  FX,
  'home/.claude/projects',
  cwd.replace(/[^a-zA-Z0-9]/g, '-'),
  `${session}.jsonl`
);
const threadFile = path.join(FX, 'data/orchestrator-reports/threads', `${owner}.json`);

fs.rmSync(FX, { recursive: true, force: true });
for (const d of ['bin', 'data', cwd, path.dirname(transcript), path.dirname(threadFile)])
  fs.mkdirSync(path.isAbsolute(d) ? d : path.join(FX, d), { recursive: true });

const node = process.execPath;
fs.writeFileSync(
  path.join(FX, 'bin/claude'),
  `#!/usr/bin/env bash
case "\${1:-}" in
  agents) cat "${FX}/agents.json"; exit 0 ;;
  attach) exec "${node}" "${WT}/scripts/review/fake-orchestrator.mjs" "${transcript}" ;;
  --version|-v) echo '2.1.322 (Claude Code)'; exit 0 ;;
esac
for a in "$@"; do [ "$a" = -p ] && exec env STUB_LOG="${FX}/stub.log" "${node}" "${WT}/test/fixtures/claude-model-stub.mjs" "$@"; done
echo "fixture claude: $*" >&2
`,
  { mode: 0o755 }
);
fs.writeFileSync(
  path.join(FX, 'bin/gh'),
  '#!/usr/bin/env bash\necho "[]"\n',
  { mode: 0o755 }
);
fs.writeFileSync(
  path.join(FX, 'agents.json'),
  JSON.stringify([
    {
      id: owner,
      kind: 'background',
      sessionId: session,
      cwd,
      name: 'Demo orchestrator',
      startedAt: Date.now() - 3_600_000,
      state: 'working',
      status: 'idle',
    },
  ])
);
fs.writeFileSync(
  path.join(FX, 'data/config.json'),
  JSON.stringify({ directories: [cwd], scanDepth: 2, excludePatterns: ['node_modules', '.git'] })
);
fs.writeFileSync(
  path.join(FX, 'data/settings.json'),
  JSON.stringify({
    remoteAccess: false,
    autoUpdate: false,
    agentView: { orchestrators: [owner] },
    version: 1,
  })
);
const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
const db = new DatabaseSync(path.join(FX, 'postfach.db'));
db.exec(`CREATE TABLE nachricht(id INTEGER PRIMARY KEY, ts TEXT NOT NULL, von TEXT NOT NULL,
  an TEXT NOT NULL, typ TEXT NOT NULL, thema TEXT NOT NULL DEFAULT '', text TEXT NOT NULL,
  zugestellt TEXT, quittiert TEXT)`);
db.close();

if (opt('threads')) {
  fs.copyFileSync(opt('threads'), threadFile);
  fs.copyFileSync(opt('transcript'), transcript);
} else {
  const T0 = Date.parse('2026-12-11T10:00:00.000Z');
  const iso = (at) => new Date(at).toISOString();
  const user = (uuid, text, at) => ({
    type: 'user',
    uuid,
    timestamp: iso(at),
    message: { role: 'user', content: text },
  });
  const assistant = (id, text, at) => ({
    type: 'assistant',
    uuid: `${id}-u`,
    timestamp: iso(at),
    message: { id, role: 'assistant', content: [{ type: 'text', text }] },
  });
  const turnEnd = (at) => ({ type: 'system', subtype: 'turn_duration', timestamp: iso(at) });
  const TOPIC = '3e1ec6b0-0278-4777-9bbe-d78207d6cb7e';
  const tag = '[Thread: dribbble-demo · dribbble-demo]';
  const PROMPT = '0c6423f7-0000-4000-8000-000000000001';
  fs.writeFileSync(
    transcript,
    [
      user('0b000000-0000-4000-8000-000000000001', 'Good morning, the plan for today?', T0),
      assistant('msg_demo_morning', 'Good morning. Three jobs are open (demo data).', T0 + 5_000),
      turnEnd(T0 + 6_000),
      user(PROMPT, 'Demo client to WO, letter page round 2, counter fix and the collector import', T0 + 60_000),
      assistant('msg_demo_answer_1208', 'The cockpit is ready: open questions, jobs in progress (demo answer 12:08).', T0 + 300_000),
      turnEnd(T0 + 301_000),
      user('0b000000-0000-4000-8000-000000000003', '<task-notification>\n<task-id>b4</task-id>', T0 + 500_000),
      assistant('msg_demo_answer_1212', 'The collector import is blocked (demo answer 12:12).', T0 + 540_000),
      turnEnd(T0 + 541_000),
      user('0f243cce-0000-4000-8000-000000000002', `${tag}\nPlease check the demo shots`, T0 + 600_000),
      assistant('msg_demo_tagged', `${tag}\nChecked, two are missing (demo).`, T0 + 610_000),
    ]
      .map((r) => `${JSON.stringify(r)}\n`)
      .join('')
  );
  const thread = (id, threadTag, name, extra) => ({
    id,
    tag: threadTag,
    name: { project: name, task: name },
    binding: null,
    parentKey: null,
    agents: [],
    createdAt: T0 - 1_800_000,
    readAt: T0 - 1_800_000,
    closed: false,
    commands: [],
    origin: null,
    ...extra,
  });
  fs.writeFileSync(
    threadFile,
    JSON.stringify({
      threads: [
        thread(TOPIC, tag, 'dribbble-demo', { slug: 'dribbble-demo', createdBy: 'topic' }),
      ],
      overrides: { entries: {}, merged: {} },
      undo: [],
      topics: {
        since: T0 - 3_600_000,
        entries: {
          [PROMPT]: { status: 'auto', by: 'model', thread: TOPIC, at: T0, confidence: 0.9 },
          msg_demo_answer_1208: { status: 'kept', by: 'turn', thread: 'main', at: T0 },
          msg_demo_answer_1212: { status: 'kept', by: 'turn', thread: 'main', at: T0 },
        },
        routes: {
          [PROMPT]: { to: TOPIC, by: 'auto' },
          msg_demo_answer_1208: { to: TOPIC, by: 'turn', turn: true },
          msg_demo_answer_1212: { to: TOPIC, by: 'turn', turn: true },
        },
        merged: {},
        suggestions: [],
        dismissed: [],
        ops: [],
      },
    })
  );
}
console.log(JSON.stringify({ FX, owner, session, transcript, threadFile }));
