import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawn, spawnSync } from 'child_process';
import fs from 'fs';
import net from 'net';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

/**
 * The request that opened a thread, once and with the identity of its message, over the real
 * endpoints: a first send into a free thread and a Status instruction both record it; the thread
 * list serves `origin.entryKey` (the routing key of the transcript item that carries it) so the
 * client draws the request in place of that bubble. Only the `claude` binary is a stub: the
 * orchestrator is a background job that is not running, so a reply resumes it.
 */
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(ROOT, 'server/orchestrator/orkumo.mjs');
const example = JSON.parse(
  fs.readFileSync(path.join(ROOT, 'server/orchestrator/report.example.json'), 'utf8')
);
const ORCH = 'bgorch01';
const SID = '0a0a0a0a-0000-4000-8000-000000000021';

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

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orkumo-origin-')));
const home = path.join(tmp, 'home');
const data = path.join(tmp, 'data');
const transcript = path.join(
  home,
  '.claude',
  'projects',
  tmp.replace(/[^a-zA-Z0-9]/g, '-'),
  `${SID}.jsonl`
);
let server;
let api;

const post = (url, body) =>
  fetch(`${api}${url}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
const listed = async () =>
  (await (await fetch(`${api}/orchestrator/threads?session=${ORCH}`)).json()).threads;
/** What the chat shows once the orchestrator typed the message: one user record */
const typed = (uuid, text) =>
  fs.appendFileSync(
    transcript,
    `${JSON.stringify({
      type: 'user',
      uuid,
      timestamp: new Date().toISOString(),
      message: { role: 'user', content: text },
    })}\n`
  );

beforeAll(async () => {
  fs.mkdirSync(data, { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(path.dirname(transcript), { recursive: true });
  fs.writeFileSync(transcript, '');
  const sessions = [
    { kind: 'background', id: ORCH, sessionId: SID, cwd: tmp, name: 'orch', status: 'idle' },
  ];
  fs.writeFileSync(
    path.join(home, 'claude'),
    `#!/bin/sh\ncase " $* " in\n  *" --bg "*) echo "backgrounded · ${ORCH} · orch" ;;\n  *" attach "*) exit 1 ;;\n  *) echo '${JSON.stringify(sessions)}' ;;\nesac\n`,
    { mode: 0o755 }
  );
  fs.writeFileSync(
    path.join(data, 'settings.json'),
    JSON.stringify({
      agentView: { orchestrators: [ORCH, SID], orchestratorRoles: { [ORCH]: 'release' } },
    })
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
  const stored = spawnSync(process.execPath, [CLI, 'report', '-'], {
    input: JSON.stringify(example),
    encoding: 'utf8',
    env: { PATH: process.env.PATH, HOME: home, ORKUMO_API_URL: api, ORKUMO_AGENT_ID: ORCH },
  });
  if (stored.status !== 0) throw new Error(`report: ${stored.stderr}`);
}, 90_000);

afterAll(async () => {
  if (server && server.exitCode === null)
    await new Promise((resolve) => {
      server.once('exit', resolve);
      server.kill();
    });
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('R2-3: the request that opened a thread', () => {
  it('a first send into a free thread: recorded once, served with the key of its message', async () => {
    const made = await post('/orchestrator/threads', {
      session: ORCH,
      name: { project: 'Shop', task: 'Free' },
    });
    const { thread } = await made.json();
    const text = 'Fix the login.\n\nAlso the logout.';
    const sent = await post(`/agents/${ORCH}/reply`, { text: `${thread.tag}\n${text}` });
    expect(sent.status).toBe(200);
    let free = (await listed()).find((t) => t.id === thread.id);
    expect(free.origin).toMatchObject({ text, from: 'user' });
    // the message is not in the transcript yet (queued): no key to point at
    expect(free.origin.entryKey).toBeUndefined();

    typed('u-free-1', `${thread.tag}\n${text}`);
    typed('u-free-2', `${thread.tag}\nAnd one more thing.`);
    free = (await listed()).find((t) => t.id === thread.id);
    expect(free.origin).toMatchObject({ text, entryKey: 'u-free-1' });
    // stays: a later poll serves the same key
    expect((await listed()).find((t) => t.id === thread.id).origin.entryKey).toBe('u-free-1');
  }, 60_000);

  it('a Status instruction is the request: a later composer message is not', async () => {
    const task = { project: 'beispiel-shop', task: 'rabatt-codes' };
    const sent = await post('/orchestrator/reports/release/instruct', {
      task,
      text: 'Go and build the codes',
    });
    expect(sent.status).toBe(201);
    const { thread: id } = await sent.json();
    const opened = (await listed()).find((t) => t.id === id);
    expect(opened.origin).toMatchObject({ from: 'user' });
    expect(opened.origin.text).toContain('Go and build the codes');

    await post(`/agents/${ORCH}/reply`, { text: `${opened.tag}\nA later question.` });
    typed('u-instr-1', `${opened.tag}\n${opened.origin.text}`);
    typed('u-instr-2', `${opened.tag}\nA later question.`);
    const after = (await listed()).find((t) => t.id === id);
    expect(after.origin.text).toBe(opened.origin.text);
    expect(after.origin.entryKey).toBe('u-instr-1');
  }, 60_000);

  it('a thread opened by a started agent has no message to point at', async () => {
    expect((await listed()).filter((t) => t.origin?.from === 'agent')).toEqual(
      (await listed()).filter((t) => t.origin?.from === 'agent' && t.origin.entryKey === undefined)
    );
  });
});
