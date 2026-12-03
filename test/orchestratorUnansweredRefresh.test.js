import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawn } from 'child_process';
import { TextDecoder } from 'util';
import fs from 'fs';
import net from 'net';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

/**
 * The first snapshot of the rail over the real server: the rows of orchestrators carry their
 * unanswered thread count, and computing it must not list the sessions again for every row. Only
 * the `claude` binary is a stub; it counts how often it is asked for the listing.
 */
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const ORCH = '0a0a0a0a-0000-4000-8000-000000000013';

const freePort = () =>
  new Promise((resolve) => {
    const s = net.createServer().listen(0, () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

async function waitFor(url) {
  for (let i = 0; i < 120; i++) {
    if (
      await fetch(url).then(
        (r) => r.status < 500,
        () => false
      )
    )
      return;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`${url} did not come up`);
}

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orkumo-cold-')));
const home = path.join(tmp, 'home');
const data = path.join(tmp, 'data');
let server;
let api;

const COUNT = path.join(tmp, 'listings');

beforeAll(async () => {
  fs.mkdirSync(data, { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  const sessions = [
    { kind: 'interactive', sessionId: ORCH, cwd: tmp, pid: 4242, status: 'idle' },
    { kind: 'interactive', sessionId: 'w-1', cwd: tmp, pid: 4343, status: 'idle' },
    { kind: 'interactive', sessionId: 'w-2', cwd: tmp, pid: 4444, status: 'idle' },
  ];
  fs.writeFileSync(
    path.join(home, 'claude'),
    `#!/bin/sh\necho x >> '${COUNT}'\necho '${JSON.stringify(sessions)}'\n`,
    { mode: 0o755 }
  );
  fs.writeFileSync(
    path.join(data, 'settings.json'),
    JSON.stringify({ agentView: { orchestrators: [ORCH] } })
  );
  const dir = path.join(home, '.claude', 'projects', tmp.replace(/[^a-zA-Z0-9]/g, '-'));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, `${ORCH}.jsonl`),
    `${JSON.stringify({
      type: 'user',
      timestamp: new Date(Date.now() - 86_400_000).toISOString(),
      message: { role: 'user', content: 'Plan the week' },
    })}\n`
  );
  const port = await freePort();
  server = spawn(process.execPath, ['server/index.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      HOME: home,
      CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
      SERVER_PORT: String(port),
      DEVORBIT_DATA_PATH: data,
      CLAUDE_CLI_PATH: path.join(home, 'claude'),
      DEVHUB_PREMIUM_DIR: '/nonexistent-orkumo-modules',
    },
    stdio: 'ignore',
  });
  api = `http://127.0.0.1:${port}/api`;
  await waitFor(`${api}/orchestrator/reports`);
}, 90_000);

afterAll(async () => {
  if (server && server.exitCode === null)
    await new Promise((resolve) => {
      server.once('exit', resolve);
      server.kill();
    });
  fs.rmSync(tmp, { recursive: true, force: true });
});

/** The first `sessions` event of the stream */
async function firstSnapshot() {
  const res = await fetch(`${api}/agents/stream`);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) throw new Error('stream ended');
      buffer += decoder.decode(value, { stream: true });
      const hit = /event: sessions\ndata: (.*)\n\n/.exec(buffer);
      if (hit) return JSON.parse(hit[1]);
    }
  } finally {
    await reader.cancel();
  }
}

describe('the first snapshot of the rail', () => {
  it('lists the sessions once, however many rows it has', async () => {
    const count = () =>
      fs.existsSync(COUNT) ? fs.readFileSync(COUNT, 'utf8').trim().split('\n').length : 0;
    const before = count();
    const rows = await firstSnapshot();
    expect(rows).toHaveLength(3);
    expect(count() - before).toBe(1);
  }, 30_000);
});
