#!/usr/bin/env node
// Long, wrapping turns for the scroll e2e (scroll-e2e.cjs, synthetic data only): a reflow moves a
// reader's line only when rows wrap, so both split panes get turns of several paragraphs.
// Runs after view-wechsel-fixture.mjs; idempotent (fixed ids, `00sc` marks them).
// Usage: node scripts/review/scroll-fixture.mjs [fixtureDir] [--remove]
import fs from 'fs';
import path from 'path';

const FX = process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : '/Users/Shared/orkumo-demo/view-wechsel';
const remove = process.argv.includes('--remove');
const projects = path.join(FX, 'home/.claude/projects');
const enc = (p) => p.replace(/\//g, '-');
const transcripts = [
  [enc(path.join(FX, 'data/orchestrator')), '94916c30-4ffc-4250-bf5e-40d067e0471e'],
  [enc(path.join(FX, 'projects/docs-site')), 'ca0e05e0-a5dc-4d93-8e66-4ef9686e9b5d'],
];
const BASE = Date.parse('2026-12-01T09:10:00.000Z');
const uuid = (n, k) => `00sc${String(n).padStart(4, '0')}-0000-4000-8000-${String(k).padStart(12, '0')}`;
const WORDS =
  'the release notes list every change of the module with its reason its risk and the test that covers it so a reader can follow the decision without opening the code review again'.split(
    ' '
  );
const paragraph = (n, p) =>
  Array.from({ length: 70 + ((n * 7 + p * 13) % 40) }, (_, i) => WORDS[(i + n + p) % WORDS.length]).join(' ');

for (const [dir, session] of transcripts) {
  const file = path.join(projects, dir, `${session}.jsonl`);
  const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
  const own = (l) => l.includes('"00sc');
  if (remove) {
    fs.writeFileSync(file, lines.filter((l) => !own(l)).join('\n') + '\n');
    continue;
  }
  if (lines.some(own)) continue;
  const long = [];
  for (let n = 0; n < 12; n++) {
    const at = (k) => new Date(BASE + n * 120_000 + k * 60_000).toISOString();
    long.push(
      JSON.stringify({
        type: 'user',
        uuid: uuid(n, 1),
        timestamp: at(0),
        message: { role: 'user', content: `Long note ${n + 1}: ${paragraph(n, 0)}.` },
      }),
      JSON.stringify({
        type: 'assistant',
        uuid: uuid(n, 2),
        timestamp: at(1),
        message: {
          id: `msg_sc${n}`,
          role: 'assistant',
          content: [{ type: 'text', text: [1, 2, 3].map((p) => `${paragraph(n, p)}.`).join('\n\n') }],
          stop_reason: 'end_turn',
          model: 'claude-opus-5-5',
        },
      })
    );
  }
  // after the earlier short turns (view-wechsel-fixture.mjs), before the transcript's own
  const lastEarlier = lines.findLastIndex((l) => l.includes('"00vw'));
  lines.splice(lastEarlier + 1, 0, ...long);
  fs.writeFileSync(file, lines.join('\n') + '\n');
}
console.log(`scroll fixture ${remove ? 'removed' : 'ready'}: ${FX}`);
