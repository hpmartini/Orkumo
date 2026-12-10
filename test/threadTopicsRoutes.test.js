import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawn } from 'child_process';
import fs from 'fs';
import net from 'net';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

/**
 * Topics over the real path: transcript + Postfach DB → server → thread file → HTTP. Only the
 * `claude` binary is a stub at the process boundary (test/fixtures/topic-claude-stub.mjs): it
 * lists the orchestrator and answers `-p` like the topic model, logging what reached it.
 */
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const ORCH = '0a0a0a0a-0000-4000-8000-0000000000aa';

const freePort = () =>
  new Promise((resolve) => {
    const s = net.createServer().listen(0, () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orkumo-topics-')));
const home = path.join(tmp, 'home');
const data = path.join(tmp, 'data');
const stubLog = path.join(tmp, 'stub.log');
const postfachDb = path.join(tmp, 'postfach.db');
const transcriptDir = path.join(home, '.claude', 'projects', tmp.replace(/[^a-zA-Z0-9]/g, '-'));
const transcript = path.join(transcriptDir, `${ORCH}.jsonl`);
let server;
let api;

const user = (uuid, text, at) => ({
  type: 'user',
  uuid,
  timestamp: new Date(at).toISOString(),
  message: { role: 'user', content: text },
});
const assistant = (id, text, at) => ({
  type: 'assistant',
  timestamp: new Date(at).toISOString(),
  message: { id, role: 'assistant', content: [{ type: 'text', text }] },
});
const append = (...records) =>
  fs.appendFileSync(transcript, records.map((r) => `${JSON.stringify(r)}\n`).join(''));

const get = async () => (await fetch(`${api}/orchestrator/threads?session=${ORCH}`)).json();
const entries = async () =>
  (await fetch(`${api}/orchestrator/threads/entries?session=${ORCH}`)).json();
const post = async (url, body) => {
  const res = await fetch(`${api}${url}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'http://localhost' },
    body: JSON.stringify({ session: ORCH, ...body }),
  });
  return { status: res.status, body: await res.json() };
};
/** Polls until no message waits for the model */
async function settled() {
  for (let i = 0; i < 60; i++) {
    const list = await get();
    if (!Object.values(list.topics?.entries ?? {}).some((e) => e.status === 'pending')) return list;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('topics did not settle');
}
const threadOf = (list, key) => list.entries.find((e) => e.key === key)?.thread ?? null;

beforeAll(async () => {
  fs.mkdirSync(data, { recursive: true });
  fs.mkdirSync(transcriptDir, { recursive: true });
  fs.writeFileSync(transcript, '');
  const sessions = path.join(tmp, 'sessions.json');
  fs.writeFileSync(
    sessions,
    JSON.stringify([{ kind: 'interactive', sessionId: ORCH, cwd: tmp, pid: 4242, status: 'idle' }])
  );
  fs.writeFileSync(path.join(data, 'config.json'), JSON.stringify({ directories: [] }));
  fs.writeFileSync(
    path.join(data, 'settings.json'),
    JSON.stringify({ agentView: { orchestrators: [ORCH] } })
  );
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
  const db = new DatabaseSync(postfachDb);
  db.exec(`CREATE TABLE nachricht(id INTEGER PRIMARY KEY, ts TEXT NOT NULL, von TEXT NOT NULL,
    an TEXT NOT NULL, typ TEXT NOT NULL, thema TEXT NOT NULL DEFAULT '', text TEXT NOT NULL,
    zugestellt TEXT, quittiert TEXT)`);
  db.close();
  const port = await freePort();
  server = spawn(process.execPath, ['server/index.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      HOME: home,
      CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
      SERVER_PORT: String(port),
      DEVORBIT_DATA_PATH: data,
      CLAUDE_CLI_PATH: path.join(ROOT, 'test/fixtures/topic-claude-stub.mjs'),
      DEVHUB_PREMIUM_DIR: '/nonexistent-orkumo-modules',
      // must never reach the model call (AC-7)
      ANTHROPIC_API_KEY: 'sk-test-must-not-leak',
      POSTFACH_DB: postfachDb,
      POSTFACH_ICH: 'server-itself',
      ORKUMO_HANDOFF_DIR: path.join(tmp, 'handoff'),
      STUB_SESSIONS: sessions,
      STUB_LOG: stubLog,
    },
    stdio: 'ignore',
  });
  api = `http://127.0.0.1:${port}/api`;
  for (let i = 0; i < 120; i++) {
    if (
      await fetch(`${api}/orchestrator/reports`).then(
        (r) => r.status < 500,
        () => false
      )
    )
      break;
    await new Promise((r) => setTimeout(r, 500));
  }
}, 90_000);

afterAll(async () => {
  if (server && server.exitCode === null)
    await new Promise((resolve) => {
      server.once('exit', resolve);
      server.kill();
    });
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('topics over the HTTP path', () => {
  let billing;
  const t0 = Date.now() + 60_000;

  it('AC-1/AC-5/AC-7: new messages get a topic; new topic = new thread; failure = not assigned', async () => {
    const made = await post('/orchestrator/threads', {
      name: { project: 'Billing', task: 'Billing' },
    });
    expect(made.status).toBe(201);
    billing = made.body.thread;
    // the first read starts the topics: nothing before it is judged
    expect((await get()).topics.entries).toEqual({});
    append(
      user('u1', 'The Billing invoice shows the wrong VAT line', t0),
      assistant('a1', 'I will fix the VAT line.', t0 + 1),
      user('u2', 'Plan the team offsite in March', t0 + 2),
      assistant('a2', 'Offsite options follow.', t0 + 3),
      user('u3', 'model-down: what now?', t0 + 4),
      user('u4', 'Billing vielleicht später', t0 + 5)
    );
    const list = await settled();
    const offsite = list.threads.find((t) => t.slug === 'team-offsite');
    expect(offsite).toBeTruthy();
    const e = await entries();
    expect(threadOf(e, 'u1')).toBe(billing.id);
    expect(threadOf(e, 'a1')).toBe(billing.id);
    expect(threadOf(e, 'u2')).toBe(offsite.id);
    expect(threadOf(e, 'a2')).toBe(offsite.id);
    expect(threadOf(e, 'u3')).toBe(null);
    expect(threadOf(e, 'u4')).toBe(null);
    expect(list.topics.entries.u1).toMatchObject({ status: 'auto', thread: billing.id });
    expect(list.topics.entries.u3).toMatchObject({ status: 'unassigned' });
    expect(list.topics.entries.u4).toMatchObject({
      status: 'suggested',
      suggest: { thread: billing.id },
    });
  });

  it('AC-7: the model call is haiku without tools, never sees an API key or Postfach address', () => {
    const calls = fs.readFileSync(stubLog, 'utf8').trim().split('\n').map(JSON.parse);
    expect(calls.length).toBeGreaterThanOrEqual(4);
    for (const c of calls)
      expect(c).toMatchObject({ model: 'haiku', apiKey: 'unset', postfach: false, tools: '' });
    // answers are never sent to the model
    expect(calls.some((c) => c.message.includes('Offsite options'))).toBe(false);
  });

  it('AC-2: a correction is one call, persists, and one call takes it back', async () => {
    const res = await post('/orchestrator/threads/assign', { key: 'u4', to: { name: 'Docs' } });
    expect(res.status).toBe(200);
    const docs = res.body.threads.find((t) => t.slug === 'docs');
    expect(threadOf(await entries(), 'u4')).toBe(docs.id);
    // a fresh read (reload) shows the same
    expect((await get()).topics.entries.u4).toMatchObject({ status: 'fixed', thread: docs.id });
    const undo = await post(`/orchestrator/threads/ops/${res.body.op.id}/undo`, {});
    expect(undo.status).toBe(200);
    expect(threadOf(await entries(), 'u4')).toBe(null);
    // unknown key / thread refused
    expect((await post('/orchestrator/threads/assign', { key: 'nope', to: 'main' })).status).toBe(
      404
    );
  });

  it('AC-3: a second topic in a thread → split suggestion; apply and undo keep every message', async () => {
    append(
      user('u5', `${billing.tag}\nAlso the newsletter template is broken`, t0 + 10),
      assistant('a5', `${billing.tag}\nLooking at the newsletter.`, t0 + 11)
    );
    const list = await settled();
    const s = list.topics.suggestions.find((x) => x.kind === 'split');
    expect(s).toMatchObject({
      thread: billing.id,
      keys: ['u5'],
      to: { newTopic: { slug: 'newsletter' } },
    });
    const before = (await entries()).entries.length;
    const applied = await post(`/orchestrator/threads/suggestions/${s.id}`, { action: 'apply' });
    expect(applied.status).toBe(200);
    const news = applied.body.threads.find((t) => t.slug === 'newsletter');
    const after = await entries();
    expect(after.entries.length).toBe(before);
    expect(threadOf(after, 'u5')).toBe(news.id);
    expect(threadOf(after, 'a5')).toBe(news.id);
    await post(`/orchestrator/threads/ops/${applied.body.op.id}/undo`, {});
    const undone = await entries();
    expect(undone.entries.length).toBe(before);
    expect(threadOf(undone, 'u5')).toBe(billing.id);
  });

  it('AC-6: a Postfach job with --thema X shows in thread X (slug = thema), read-only DB', async () => {
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
    const db = new DatabaseSync(postfachDb);
    db.prepare('INSERT INTO nachricht(ts, von, an, typ, thema, text) VALUES (?,?,?,?,?,?)').run(
      new Date(t0 + 20).toISOString(),
      'worker-7',
      ORCH,
      'AUFTRAG',
      'shop-relaunch',
      'Relaunch the demo shop landing page'
    );
    db.close();
    fs.mkdirSync(path.join(tmp, 'handoff'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'handoff', 'shop-relaunch.md'), '# shop-relaunch\n');
    const list = await get();
    const t = list.threads.find((x) => x.slug === 'shop-relaunch');
    expect(t).toMatchObject({
      origin: { text: 'Relaunch the demo shop landing page', from: 'agent' },
      mail: [{ from: 'worker-7', type: 'AUFTRAG', text: 'Relaunch the demo shop landing page' }],
      handoff: path.join(tmp, 'handoff', 'shop-relaunch.md'),
    });
    expect((await get()).threads.filter((x) => x.slug === 'shop-relaunch')).toHaveLength(1);
  });
  it('opening a topic thread (readAt) answers with its topic id, mail and handoff file', async () => {
    const t = (await get()).threads.find((x) => x.slug === 'shop-relaunch');
    const res = await fetch(`${api}/orchestrator/threads/${t.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Origin: 'http://localhost' },
      body: JSON.stringify({ session: ORCH, readAt: t.createdAt + 1 }),
    });
    expect(res.status).toBe(200);
    expect((await res.json()).thread).toMatchObject({
      slug: 'shop-relaunch',
      mail: [{ from: 'worker-7', type: 'AUFTRAG' }],
      handoff: path.join(tmp, 'handoff', 'shop-relaunch.md'),
    });
  });
  it('a Postfach topic that walks out of the handoff dir shows no handoff file', async () => {
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
    const db = new DatabaseSync(postfachDb);
    db.prepare('INSERT INTO nachricht(ts, von, an, typ, thema, text) VALUES (?,?,?,?,?,?)').run(
      new Date(t0 + 30).toISOString(),
      'worker-8',
      ORCH,
      'STATUS',
      '../outside',
      'Probe'
    );
    db.close();
    fs.writeFileSync(path.join(tmp, 'outside.md'), '# outside\n');
    const t = (await get()).threads.find((x) => x.slug === '../outside');
    expect(t).toBeDefined();
    expect(t.handoff).toBe(null);
  });
});
