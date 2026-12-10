// Fixture for the side panel evidence (plan, shells, sub-agents): copies the "ohne" demo dir to its
// own dir, rewrites its paths (assertAllowedPath only allows the copy's own project dirs) and writes
// the background work into two transcripts: the orchestrator gets a plan (6/7), a background shell,
// a monitor and (already there) a sub-agent; the worker "Changelog draft" a shell and a sub-agent.
// `tick` adds the plan's last checkmark (7/7) while the page is open: the live-update proof.
// Usage: node scripts/review/sidepanel-fixture.cjs setup|tick|untick [fixture dir]
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const FROM = '/Users/Shared/orkumo-demo/ohne';
const FX = process.argv[3] || '/Users/Shared/orkumo-demo/side';
const name = path.basename(FX);
const projects = path.join(FX, 'home/.claude/projects');
const orchFile = () =>
  path.join(projects, `-Users-Shared-orkumo-demo-${name}-data-orchestrator`, '94916c30-4ffc-4250-bf5e-40d067e0471e.jsonl');
const workerFile = () =>
  path.join(projects, `-Users-Shared-orkumo-demo-${name}-projects-docs-site`, 'ca0e05e0-a5dc-4d93-8e66-4ef9686e9b5d.jsonl');

const iso = (minutesAgo) => new Date(Date.now() - minutesAgo * 60_000).toISOString();
let seq = 0;
const assistant = (minutesAgo, content) => ({
  type: 'assistant',
  uuid: `side-a-${++seq}`,
  timestamp: iso(minutesAgo),
  message: { id: `msg_side_${seq}`, role: 'assistant', content, stop_reason: 'tool_use', model: 'claude-opus-5-5' },
});
const results = (minutesAgo, items) => ({
  type: 'user',
  uuid: `side-u-${++seq}`,
  timestamp: iso(minutesAgo),
  message: {
    role: 'user',
    content: items.map(([id, text]) => ({ type: 'tool_result', tool_use_id: id, content: text })),
  },
});
const tool = (id, toolName, input) => ({ type: 'tool_use', id, name: toolName, input });

const PLAN = [
  'Collect the release candidates of all four projects',
  'Check the CI state of every release branch',
  'Ask the payments team about the failing webhook signature tests',
  'Draft the release notes from the merged PRs',
  'Review the retry policy of the webhook (reviewer sub-agent)',
  'Watch the staging deploy of shop-web until it is healthy',
  'Tag release 4.2 and hand the notes to Hape',
];
const todos = (done) =>
  PLAN.map((content, i) => ({
    content,
    activeForm: content,
    status: i < done ? 'completed' : i === done ? 'in_progress' : 'pending',
  }));

/** Every text file of the copy names the copy, not "ohne" */
function rewrite(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      rewrite(p);
      if (entry.name.includes('-orkumo-demo-ohne-')) fs.renameSync(p, path.join(dir, entry.name.replaceAll('-orkumo-demo-ohne-', `-orkumo-demo-${name}-`)));
      continue;
    }
    const buf = fs.readFileSync(p);
    if (buf.length > 5_000_000 || buf.includes(0)) continue;
    const text = buf.toString('utf8');
    const next = text.replaceAll('/orkumo-demo/ohne', `/orkumo-demo/${name}`).replaceAll('-orkumo-demo-ohne-', `-orkumo-demo-${name}-`);
    if (next === text) continue;
    try {
      fs.writeFileSync(p, next);
    } catch (e) {
      // agent settings files may be write-protected; the instance does not read them
      console.warn(`kept ${p}: ${e.code}`);
    }
  }
}

/** A background shell's result as the CLI writes it, with its output file (the shell card reads it) */
function shellResult(id, output) {
  const file = path.join(FX, 'tmp', 'tasks', `${id}.output`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, output);
  return `Command running in background with ID: ${id}. Output is being written to: ${file}`;
}

function setup() {
  if (fs.existsSync(FX)) throw new Error(`${FX} exists; remove it first`);
  execFileSync('rsync', ['-a', '--exclude', '*.pid', '--exclude', '*.log', '--exclude', 'screens', `${FROM}/`, `${FX}/`]);
  rewrite(FX);
  for (const stale of fs.readdirSync(projects)) if (!stale.includes(`-orkumo-demo-${name}-`)) fs.rmSync(path.join(projects, stale), { recursive: true });

  // orchestrator: plan, shell and monitor in the current turn (after the last prompt), before its last answer
  const lines = fs.readFileSync(orchFile(), 'utf8').trim().split('\n');
  const last = lines.pop();
  const extra = [
    assistant(52, [tool('toolu_plan1', 'TodoWrite', { todos: todos(6) })]),
    results(52, [['toolu_plan1', 'Todos have been modified successfully.']]),
    assistant(43, [
      tool('toolu_sh1', 'Bash', {
        command: 'kubectl -n staging rollout status deploy/shop-web --watch --timeout=2h',
        description: 'Watch the staging deploy of shop-web until every pod is healthy',
        run_in_background: true,
      }),
    ]),
    results(43, [
      [
        'toolu_sh1',
        shellResult(
          'bsh42rk',
          'Waiting for deployment "shop-web" rollout to finish: 2 of 4 updated replicas are available...\n' +
            'Waiting for deployment "shop-web" rollout to finish: 3 of 4 updated replicas are available...\n'
        ),
      ],
    ]),
    assistant(12, [
      tool('toolu_mon1', 'Monitor', {
        command: 'tail -f /var/log/webhooks/retries.log',
        description: 'Webhook retries',
      }),
    ]),
    results(12, [['toolu_mon1', 'Monitor started (task bmon7q, timeout 3600000ms).']]),
  ];
  fs.writeFileSync(orchFile(), [...lines, ...extra.map((x) => JSON.stringify(x)), last].join('\n') + '\n');

  // worker: no threads, but a shell and a sub-agent, shown the same way
  const w = [
    assistant(31, [
      tool('toolu_wsh1', 'Bash', {
        command: 'bun run docs:build --watch',
        description: 'Docs build in watch mode',
        run_in_background: true,
      }),
      tool('toolu_wsub1', 'Agent', {
        description: 'Collect the merged PRs since 4.1',
        subagent_type: 'general-purpose',
        prompt: 'List every PR merged since tag 4.1 with title and link.',
        run_in_background: true,
      }),
    ]),
    results(31, [
      ['toolu_wsh1', shellResult('bdocs9x', 'vitepress dev docs\n  ➜  Local: http://localhost:5173/\n  watching for changes...\n')],
      ['toolu_wsub1', 'Async agent launched successfully. agentId: a7c1e2 (use the task id to stop it)'],
    ]),
  ];
  fs.appendFileSync(workerFile(), w.map((x) => JSON.stringify(x)).join('\n') + '\n');
  console.log(`fixture ${FX}: plan 6/7, shell + monitor + sub-agent (orchestrator), shell + sub-agent (worker)`);
}

/** The plan's last item done: 7/7, written while the page is open */
function tick() {
  // appended, as the CLI writes: the server tails the file
  const line = assistant(0, [tool('toolu_plan2', 'TodoWrite', { todos: todos(7) })]);
  fs.appendFileSync(orchFile(), JSON.stringify(line) + '\n');
  console.log('plan 7/7 written');
}

/** Back to 6/7 for the next run: drops the line `tick` wrote */
function untick() {
  const lines = fs.readFileSync(orchFile(), 'utf8').split('\n').filter(Boolean);
  const kept = lines.filter((l) => !l.includes('"toolu_plan2"'));
  fs.writeFileSync(orchFile(), kept.join('\n') + '\n');
  console.log(`plan 6/7 (${lines.length - kept.length} tick line(s) removed)`);
}

({ setup, tick, untick })[process.argv[2] || 'setup']();
