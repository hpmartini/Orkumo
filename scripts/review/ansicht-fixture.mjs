#!/usr/bin/env node
// Synthetic data for scripts/review/ansicht.sh: two sessions, the first with 40 turns of 56 entries
// (2,000+; the server replays the last 20 turns, so 1,000+ are in the view), and the claude stub.
// The stub reads the sessions from agents.json: the e2e changes a state or a cwd there.
// Usage: node scripts/review/ansicht-fixture.mjs <dir>
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';

const dir = process.argv[2];
if (!dir) throw new Error('usage: ansicht-fixture.mjs <dir>');
const enc = (p) => p.replace(/[^a-zA-Z0-9]/g, '-');
const SESSIONS = [
  {
    id: 'long-1',
    sid: '5c7a1d2e-3f40-4b5c-9d6e-7f8091a2b3c4',
    cwd: path.join(dir, 'proj'),
    name: 'Long log',
    turns: 40,
    steps: 55,
    tools: 12,
  },
  {
    id: 'other-1',
    sid: '6d8b2e3f-4051-4c6d-8e7f-8091a2b3c4d5',
    cwd: path.join(dir, 'proj2'),
    name: 'Other agent',
    turns: 3,
    steps: 2,
    tools: 0,
  },
];
const WORDS =
  'the release notes list every change of the module with its reason its risk and the test that covers it'.split(
    ' '
  );
const words = (n, len) =>
  Array.from({ length: len }, (_, i) => WORDS[(i + n) % WORDS.length]).join(' ');
const BASE = Date.parse('2026-12-01T08:00:00.000Z');

// a picture in the last turns' prompts (ansicht-e2e.cjs lets it load late): 600x900, one colour
const image = path.join(dir, 'data/agent-images/11111111-2222-4333-8444-555555555555.png');
fs.mkdirSync(path.dirname(image), { recursive: true });
{
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(zlib.crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(600, 0);
  head.writeUInt32BE(900, 4);
  head.set([8, 2, 0, 0, 0], 8);
  const pixels = Buffer.alloc(900 * (1 + 600 * 3), 0x60);
  for (let y = 0; y < 900; y++) pixels[y * 1801] = 0;
  fs.writeFileSync(
    image,
    Buffer.concat([
      Buffer.from('89504e470d0a1a0a', 'hex'),
      chunk('IHDR', head),
      chunk('IDAT', zlib.deflateSync(pixels)),
      chunk('IEND', Buffer.alloc(0)),
    ])
  );
}

for (const s of SESSIONS) {
  const folder = path.join(dir, 'claude/projects', enc(s.cwd));
  fs.mkdirSync(folder, { recursive: true });
  const lines = [];
  let t = 0;
  const base = () => ({
    sessionId: s.sid,
    cwd: s.cwd,
    timestamp: new Date(BASE + t++ * 1000).toISOString(),
    isSidechain: false,
  });
  for (let n = 0; n < s.turns; n++) {
    lines.push({
      ...base(),
      type: 'user',
      uuid: `u-${s.id}-${n}`,
      message: {
        role: 'user',
        content: `Question ${n}: ${words(n, 12)}${n >= s.turns - 3 && s.tools ? `\n[Image: ${image}]` : ''}`,
      },
    });
    for (let k = 0; k < s.steps; k++)
      lines.push({
        ...base(),
        type: 'assistant',
        uuid: `a-${s.id}-${n}-${k}`,
        message: {
          id: `msg_${s.id}_${n}_${k}`,
          role: 'assistant',
          model: 'claude-opus-5-5',
          stop_reason: k === s.steps - 1 ? 'end_turn' : null,
          content: [
            {
              type: 'text',
              text: `Entry ${n}.${k}: ${words(n + k, 10 + ((n * 7 + k * 5) % 40))}.`,
            },
          ],
        },
      });
    // tool calls with results of a usual size: a replay of a real session is megabytes, not lines
    for (let k = 0; k < s.tools; k++) {
      const id = `toolu_${s.id}_${n}_${k}`;
      lines.push({
        ...base(),
        type: 'assistant',
        uuid: `t-${s.id}-${n}-${k}`,
        message: {
          id: `msg_t_${s.id}_${n}_${k}`,
          role: 'assistant',
          model: 'claude-opus-5-5',
          stop_reason: null,
          content: [
            { type: 'tool_use', id, name: 'Bash', input: { command: `cat src/part-${k}.ts` } },
          ],
        },
      });
      lines.push({
        ...base(),
        type: 'user',
        uuid: `r-${s.id}-${n}-${k}`,
        message: {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: id, content: words(k, 1200) }],
        },
      });
    }
  }
  fs.writeFileSync(
    path.join(folder, `${s.sid}.jsonl`),
    lines.map((l) => JSON.stringify(l)).join('\n') + '\n'
  );
}

// the server watches these stores: a touched session file makes it ask the stub again
for (const d of ['sessions', 'jobs'])
  fs.mkdirSync(path.join(dir, 'claude', d), { recursive: true });
fs.writeFileSync(
  path.join(dir, 'data/config.json'),
  JSON.stringify({ directories: SESSIONS.map((s) => s.cwd) })
);
fs.writeFileSync(
  path.join(dir, 'agents.json'),
  JSON.stringify(
    SESSIONS.map((s) => ({
      kind: 'background',
      id: s.id,
      sessionId: s.sid,
      cwd: s.cwd,
      name: s.name,
      state: 'working',
      startedAt: BASE,
    }))
  )
);
fs.writeFileSync(
  path.join(dir, 'bin/claude'),
  `#!/bin/sh
case "$1" in
  --version) echo '2.1.347 (Claude Code)' ;;
  agents) cat "${dir}/agents.json" ;;
  *) while [ -d "${dir}" ]; do sleep 1; done ;; # attach: an idle agent until the run ends
esac
`,
  { mode: 0o755 }
);
fs.writeFileSync(path.join(dir, 'bin/gh'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
fs.writeFileSync(path.join(dir, 'home/.zshrc'), 'PS1="$ "\n');
