import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawn } from 'child_process';
import fs from 'fs';
import net from 'net';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

/**
 * Empty threads over the real endpoints: a thread the composer just made (a draft that waits for
 * its first send) and one the owner opened again are not abandoned. Only the `claude` binary is a
 * stub; the orchestrator has a transcript, so the server knows its chat and may tidy up.
 */
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const ORCH = '0a0a0a0a-0000-4000-8000-000000000011';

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

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orkumo-draft-')));
const home = path.join(tmp, 'home');
const data = path.join(tmp, 'data');
let server;
let api;

const post = (url, body) =>
  fetch(`${api}${url}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
const patch = (id, body) =>
  fetch(`${api}/orchestrator/threads/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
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

describe('empty threads that are not abandoned', () => {
  it('a thread the composer just made is open in the response and after a reload', async () => {
    const res = await post('/orchestrator/threads', {
      session: ORCH,
      name: { project: 'Thread', task: 'Thread' },
    });
    expect(res.status).toBe(201);
    const { thread } = await res.json();
    expect(thread.closed).toBe(false);
    const again = (await threads()).find((t) => t.id === thread.id);
    expect(again.closed).toBe(false);
  });

  it('a thread the owner opened again stays open on the next poll', async () => {
    const { thread } = await (
      await post('/orchestrator/threads', {
        session: ORCH,
        name: { project: 'Thread', task: 'Thread' },
      })
    ).json();
    expect((await patch(thread.id, { session: ORCH, closed: true })).status).toBe(200);
    expect((await patch(thread.id, { session: ORCH, closed: false })).status).toBe(200);
    expect((await threads()).find((t) => t.id === thread.id).closed).toBe(false);
  });
});
