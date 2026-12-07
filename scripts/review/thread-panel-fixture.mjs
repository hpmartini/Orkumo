#!/usr/bin/env node
// Adds the thread mix of a busy orchestrator to the isolated fixture (synthetic names only):
// topic threads, threads of started workers (linked to fixture agents in every state) and
// "start tabs" (only the start message of an orchestrator that never wrote back).
// Usage: node scripts/review/thread-panel-fixture.mjs [fixtureDir] — idempotent (ids are fixed).
import fs from 'fs';
import path from 'path';

const FX = process.argv[2] || '/Users/Shared/orkumo-demo/thrd-panel';
const file = path.join(FX, 'data/orchestrator-reports/threads/d5637067.json');
const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
const BASE = 1796352242100;
const H = 3600_000;
const id = (n) => `f1x7${String(n).padStart(4, '0')}-0000-4000-8000-${String(n).padStart(12, '0')}`;
const thread = (n, project, task, extra = {}) => ({
  id: id(n),
  tag: `[Thread: ${project} · ${task}]`,
  name: { project, task },
  binding: null,
  parentKey: null,
  agents: [],
  createdAt: BASE - n * H,
  readAt: BASE - n * H,
  closed: false,
  commands: [],
  origin: null,
  ...extra,
});
const worker = (n, project, task, agent) =>
  thread(n, project, task, {
    agents: [agent],
    autoName: true,
    origin: {
      text: `/goal ${task}: contract in briefings/${task.toLowerCase().replace(/\W+/g, '-')}.md`,
      at: BASE - n * H,
      agentId: agent,
      from: 'agent',
    },
  });
const startTab = (n, role, agent) =>
  thread(n, 'Workspace', `${role} orchestrator`, {
    agents: [agent],
    autoName: true,
    origin: {
      text: `You are the ${role} orchestrator (role: ${role.toLowerCase()}-orchestrator) in this workspace. Read AGENTS.md and your role file first.`,
      at: BASE - n * H,
      agentId: agent,
      from: 'agent',
    },
  });

const extra = [
  worker(10, 'Shop', 'Checkout refactor', '52594d0b'),
  worker(11, 'Marketing', 'Pricing page copy', '553b5df9'),
  worker(12, 'Docs', 'Docs migration', '678ace6c'),
  worker(13, 'Billing', 'Dependency audit', 'cff59c34'),
  worker(14, 'Search', 'Index tuning', '6bf28217'),
  startTab(20, 'Main', 'a0000001'),
  startTab(21, 'App', 'a0000002'),
  startTab(22, 'Website', 'a0000003'),
  ...[
    ['Shop', 'Cart badge flicker'],
    ['Shop', 'Coupon edge cases'],
    ['Marketing', 'Newsletter template'],
    ['Marketing', 'Landing hero copy'],
    ['Billing', 'Invoice PDF layout'],
    ['Billing', 'Tax rates 2027'],
    ['Docs', 'API reference gaps'],
    ['Docs', 'Onboarding guide'],
    ['Search', 'Synonym list'],
    ['Search', 'Typo tolerance'],
    ['Ops', 'Backup restore drill'],
    ['Ops', 'Disk alerts'],
    ['Retro', 'Agent setup retro'],
    ['Factory', 'Message queue redesign'],
  ].map(([p, t], i) =>
    thread(30 + i, p, t, {
      createdBy: 'user',
      origin: {
        text: `${t}: what is the state?`,
        at: BASE - (30 + i) * H,
        agentId: null,
        from: 'user',
      },
    })
  ),
];
// a rerun resets these threads (open again, current shape)
const mine = new Set(extra.map((t) => t.id));
doc.threads = [...doc.threads.filter((t) => !mine.has(t.id)), ...extra];
fs.writeFileSync(file, JSON.stringify(doc, null, 2));
console.log(`${file}: ${doc.threads.length} threads`);
