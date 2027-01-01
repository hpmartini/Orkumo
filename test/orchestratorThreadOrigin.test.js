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
const W1 = '0b0b0b0b-0000-4000-8000-0000000000a1';
const W2 = '0b0b0b0b-0000-4000-8000-0000000000a2';
// worker W1 works on the task, W2 is named by an entry without a task
const report = structuredClone(example);
report.projects[1].tasks[0].refs = { ...report.projects[1].tasks[0].refs, agents: [W1] };
report.inbox[2].refs = { agents: [W2] };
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
  // a resume writes its prompt into the transcript (the reply route waits for that receipt)
  fs.writeFileSync(
    path.join(home, 'record.cjs'),
    `const fs = require('fs');
const next = ${JSON.stringify(path.join(home, 'next-uuid'))};
const uuid = fs.existsSync(next) ? fs.readFileSync(next, 'utf8') : 'bg-' + process.pid;
fs.rmSync(next, { force: true });
fs.appendFileSync(${JSON.stringify(transcript)}, JSON.stringify({ type: 'user', uuid, timestamp: new Date().toISOString(), message: { role: 'user', content: process.argv[2] } }) + '\\n');
`
  );
  fs.writeFileSync(
    path.join(home, 'claude'),
    `#!/bin/sh\ncase " $* " in\n  *" --bg "*) for last; do :; done; printf '%s\\0' "$last" >> "${home}/typed.log"; "${process.execPath}" "${home}/record.cjs" "$last"; echo "backgrounded · ${ORCH} · orch" ;;\n  *" attach "*) exit 1 ;;\n  *) echo '${JSON.stringify(sessions)}' ;;\nesac\n`,
    { mode: 0o755 }
  );
  fs.writeFileSync(
    path.join(data, 'settings.json'),
    JSON.stringify({
      agentView: { orchestrators: [ORCH, SID], orchestratorRoles: { [ORCH]: 'release' } },
    })
  );
  // started by Orkumo: the job names its copy of the orchestrator profile, which carries its token
  const settings = path.join(data, 'orchestrator-sessions', 'job.json');
  const job = path.join(home, '.claude/jobs', ORCH);
  for (const dir of [path.dirname(settings), job]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(settings, JSON.stringify({ env: { ORKUMO_SESSION_TOKEN: 'geheim' } }));
  fs.writeFileSync(
    path.join(job, 'state.json'),
    JSON.stringify({ sessionId: SID, cwd: tmp, respawnFlags: ['--settings', settings] })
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
    input: JSON.stringify(report),
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH,
      HOME: home,
      ORKUMO_API_URL: api,
      ORKUMO_AGENT_ID: ORCH,
      ORKUMO_SESSION_TOKEN: 'geheim',
    },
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
    fs.writeFileSync(path.join(home, 'next-uuid'), 'u-free-1');
    const sent = await post(`/agents/${ORCH}/reply`, { text: `${thread.tag}\n${text}` });
    expect(sent.status).toBe(200);
    typed('u-free-2', `${thread.tag}\nAnd one more thing.`);
    const free = (await listed()).find((t) => t.id === thread.id);
    expect(free.origin).toMatchObject({ text, entryKey: 'u-free-1' });
    // stays: a later poll serves the same key
    expect((await listed()).find((t) => t.id === thread.id).origin.entryKey).toBe('u-free-1');
  }, 60_000);

  it('a Status instruction is the request: a later composer message is not', async () => {
    const task = { project: 'beispiel-shop', task: 'rabatt-codes' };
    fs.writeFileSync(path.join(home, 'next-uuid'), 'u-instr-1');
    const sent = await post('/orchestrator/reports/release/instruct', {
      task,
      text: 'Go and build the codes',
    });
    expect(sent.status).toBe(201);
    const { thread: id } = await sent.json();
    const opened = (await listed()).find((t) => t.id === id);
    expect(opened.origin).toMatchObject({ from: 'user' });
    expect(opened.origin.text).toContain('Go and build the codes');

    fs.writeFileSync(path.join(home, 'next-uuid'), 'u-instr-2');
    await post(`/agents/${ORCH}/reply`, { text: `${opened.tag}\nA later question.` });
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

describe("R2-1: an answer to a worker's entry goes to the thread of that worker", () => {
  const typedLog = () =>
    fs.readFileSync(path.join(home, 'typed.log'), 'utf8').split('\0').filter(Boolean);
  const answer = (body) => post('/orchestrator/reports/release/answers', body);
  const threadOf = async (name, agent) => {
    const { thread } = await (
      await post('/orchestrator/threads', { session: ORCH, name: { project: 'Shop', task: name } })
    ).json();
    const bound = await post('/orchestrator/threads/tidy', {
      session: ORCH,
      action: 'bind',
      thread: thread.id,
      agent,
    });
    expect(bound.status).toBe(200);
    return thread;
  };

  it("the task's worker has one open thread: the answer is tagged with it", async () => {
    const t1 = await threadOf('Codes worker', W1);
    const res = await answer({ entry: 'merge-offline-cache', text: 'merge it' });
    expect(res.status).toBe(200);
    expect(typedLog().at(-1)).toMatch(new RegExp(`^${t1.tag.replace(/[[\]]/g, '\\$&')}\n`));
  }, 60_000);

  it('an entry without a task names the worker itself', async () => {
    const t2 = await threadOf('Staging worker', W2);
    const res = await answer({ entry: 'staging-zugang', text: 'done' });
    expect(res.status).toBe(200);
    expect(typedLog().at(-1)).toMatch(new RegExp(`^${t2.tag.replace(/[[\]]/g, '\\$&')}\n`));
  }, 60_000);
});
