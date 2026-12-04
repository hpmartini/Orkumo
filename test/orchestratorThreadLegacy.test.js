import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawn } from 'child_process';
import fs from 'fs';
import net from 'net';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

/**
 * The cleanup of empty threads over the real endpoints: a thread a role keeps in its shared file
 * is unproven for this session (another holder of the role may have its content), so one session's
 * transcript never closes it.
 */
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const ORCH = '0a0a0a0a-0000-4000-8000-000000000012';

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

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orkumo-legacy-')));
const home = path.join(tmp, 'home');
const data = path.join(tmp, 'data');
const LEGACY = '00000000-0000-4000-8000-0000000000aa';
let server;
let api;

const threads = async () =>
  (await (await fetch(`${api}/orchestrator/threads?session=${ORCH}`)).json()).threads;

beforeAll(async () => {
  fs.mkdirSync(data, { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  const sessions = [{ kind: 'interactive', sessionId: ORCH, cwd: tmp, pid: 4242, status: 'idle' }];
  fs.writeFileSync(path.join(home, 'claude'), `#!/bin/sh\necho '${JSON.stringify(sessions)}'\n`, {
    mode: 0o755,
  });
  fs.writeFileSync(
    path.join(data, 'settings.json'),
    JSON.stringify({ agentView: { orchestrators: [ORCH], orchestratorRoles: { [ORCH]: 'main' } } })
  );
  fs.mkdirSync(path.join(data, 'orchestrator-reports', 'threads'), { recursive: true });
  fs.writeFileSync(
    path.join(data, 'orchestrator-reports', 'threads', 'main.json'),
    JSON.stringify({
      threads: [
        {
          id: LEGACY,
          tag: '[Thread: Thread 10:00 · x]',
          name: { project: 'Answer 10:00', task: 'x' },
          binding: null,
          parentKey: null,
          agents: [],
          createdAt: 1,
          readAt: 1,
          closed: false,
          autoName: true,
        },
      ],
    })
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

describe('cleanup of empty threads kept under a role', () => {
  it('leaves an empty thread of the role file open: this session cannot prove it empty', async () => {
    const listed = await threads();
    expect(listed.find((t) => t.id === LEGACY)?.closed).toBe(false);
    const again = await threads();
    expect(again.find((t) => t.id === LEGACY)?.closed).toBe(false);
  });
});
