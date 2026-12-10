#!/usr/bin/env node
// Prepares the isolated view-switch fixture (synthetic data only): earlier turns in front of two
// transcripts so their chat panes scroll, and two info messages in the orchestrator's inbox.
// Usage: node scripts/review/view-wechsel-fixture.mjs [fixtureDir] — idempotent (fixed ids).
import fs from 'fs';
import path from 'path';

const FX = process.argv[2] || '/Users/Shared/orkumo-demo/view-wechsel';
const projects = path.join(FX, 'home/.claude/projects');
const transcripts = [
  ['-Users-Shared-orkumo-demo-view-wechsel-data-orchestrator', '94916c30-4ffc-4250-bf5e-40d067e0471e'],
  ['-Users-Shared-orkumo-demo-view-wechsel-projects-docs-site', 'ca0e05e0-a5dc-4d93-8e66-4ef9686e9b5d'],
];
const BASE = Date.parse('2026-12-01T08:00:00.000Z');
const uuid = (n, k) => `00vw${String(n).padStart(4, '0')}-0000-4000-8000-${String(k).padStart(12, '0')}`;

for (const [dir, session] of transcripts) {
  const file = path.join(projects, dir, `${session}.jsonl`);
  const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
  if (lines.some((l) => l.includes('"00vw'))) continue;
  const earlier = [];
  for (let n = 0; n < 30; n++) {
    const at = (k) => new Date(BASE + n * 120_000 + k * 60_000).toISOString();
    earlier.push(
      JSON.stringify({
        type: 'user',
        uuid: uuid(n, 1),
        timestamp: at(0),
        message: { role: 'user', content: `Step ${n + 1}: check the fixture module ${n + 1}.` },
      }),
      JSON.stringify({
        type: 'assistant',
        uuid: uuid(n, 2),
        timestamp: at(1),
        message: {
          id: `msg_vw${n}`,
          role: 'assistant',
          content: [
            {
              type: 'text',
              text: `Module ${n + 1} checked.\n\n- inputs validated\n- tests green\n- nothing left open`,
            },
          ],
          stop_reason: 'end_turn',
          model: 'claude-opus-5-5',
        },
      })
    );
  }
  fs.writeFileSync(file, [...earlier, ...lines].join('\n') + '\n');
}

const mail = (id, from, name, text, at) => ({
  id,
  to: { id: 'd5637067', name: 'Release 4.2 orchestrator' },
  from: { id: from, name },
  status: 'done',
  createdAt: at,
  durationMs: 60_000,
  tokens: 2_000,
  text,
  readAt: null,
});
fs.writeFileSync(
  path.join(FX, 'data/agent-mailbox.json'),
  JSON.stringify({
    version: 1,
    messages: [
      mail('m-vw-1', '52594d0b', 'Checkout refactor', 'Summary component split, tests green.', '2026-12-10T09:00:00.000Z'),
      mail('m-vw-2', '6bf28217', 'Index tuning', 'Synonym list reloaded, p95 down 12 percent.', '2026-12-10T09:30:00.000Z'),
    ],
  })
);
console.log(`fixture ready: ${FX}`);
