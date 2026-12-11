import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawn } from 'child_process';
import fs from 'fs';
import net from 'net';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { createThreadStore } from '../server/services/orchestratorThreads.js';

/**
 * Threads only by Hape's hand, over the real path: transcript + Postfach DB + thread file →
 * server → HTTP. The `claude` binary is a stub at the process boundary that would sort every
 * message into a new topic thread with high confidence if anything still asked it.
 *
 * The stored thread file is a synthetic twin of the one that lost two answers (session 090adfa4,
 * 11.12.2026): a prompt the topic model moved into a thread it opened (`by: 'auto'`), both answers
 * of that turn routed after it (`by: 'turn'`, the second after `turn_duration` and a task
 * notification), and a message tagged into that topic thread.
 */
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const ORCH = '0a0a0a0a-0000-4000-8000-0000000000bb';
const TOPIC_THREAD = '3e1ec6b0-0278-4777-9bbe-d78207d6cb7e';
const MANUAL_THREAD = '5c983f01-0000-4000-8000-000000000001';
const T0 = Date.parse('2026-12-11T09:00:00.000Z');

const freePort = () =>
  new Promise((resolve) => {
    const s = net.createServer().listen(0, () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orkumo-no-auto-threads-')));
const home = path.join(tmp, 'home');
const data = path.join(tmp, 'data');
const stubLog = path.join(tmp, 'stub.log');
const postfachDb = path.join(tmp, 'postfach.db');
const transcriptDir = path.join(home, '.claude', 'projects', tmp.replace(/[^a-zA-Z0-9]/g, '-'));
const transcript = path.join(transcriptDir, `${ORCH}.jsonl`);
const threadFile = path.join(data, 'orchestrator-reports', 'threads', `${ORCH}.json`);
let server;
let api;

const iso = (at) => new Date(at).toISOString();
const user = (uuid, text, at) => ({
  type: 'user',
  uuid,
  timestamp: iso(at),
  message: { role: 'user', content: text },
});
const assistant = (id, text, at) => ({
  type: 'assistant',
  uuid: `${id}-u`,
  timestamp: iso(at),
  message: { id, role: 'assistant', content: [{ type: 'text', text }] },
});
const turnEnd = (at) => ({ type: 'system', subtype: 'turn_duration', timestamp: iso(at) });
const append = (...records) =>
  fs.appendFileSync(transcript, records.map((r) => `${JSON.stringify(r)}\n`).join(''));

const topicTag = '[Thread: dribbble-demo · dribbble-demo]';
const manualTag = '[Thread: Billing · Billing]';
const PROMPT = '0c6423f7-0000-4000-8000-000000000001';
const ANSWER_1 = 'msg_demo_answer_1208';
const ANSWER_2 = 'msg_demo_answer_1212';
const TAGGED = '0f243cce-0000-4000-8000-000000000002';

/** The stored layer of the removed topic feature, as #404/#405 wrote it */
const legacyTopics = {
  since: T0 - 3_600_000,
  entries: {
    [PROMPT]: { status: 'auto', by: 'model', thread: TOPIC_THREAD, at: T0, confidence: 0.9 },
    [ANSWER_1]: { status: 'kept', by: 'turn', thread: 'main', at: T0 },
    [ANSWER_2]: { status: 'kept', by: 'turn', thread: 'main', at: T0 },
    [TAGGED]: { status: 'kept', by: 'tag', thread: TOPIC_THREAD, at: T0 },
  },
  routes: {
    [PROMPT]: { to: TOPIC_THREAD, by: 'auto' },
    [ANSWER_1]: { to: TOPIC_THREAD, by: 'turn', turn: true },
    [ANSWER_2]: { to: TOPIC_THREAD, by: 'turn', turn: true },
  },
  merged: {},
  suggestions: [],
  dismissed: [],
  ops: [],
};
const thread = (id, tag, name, extra) => ({
  id,
  tag,
  name: { project: name, task: name },
  binding: null,
  parentKey: null,
  agents: [],
  createdAt: T0 - 1_800_000,
  readAt: T0 - 1_800_000,
  closed: false,
  commands: [],
  origin: null,
  ...extra,
});
const legacyDoc = {
  threads: [
    thread(MANUAL_THREAD, manualTag, 'Billing', { createdBy: 'user' }),
    thread(TOPIC_THREAD, topicTag, 'dribbble-demo', { slug: 'dribbble-demo', createdBy: 'topic' }),
  ],
  overrides: { entries: {}, merged: {} },
  undo: [],
  topics: legacyTopics,
};

const get = async () => (await fetch(`${api}/orchestrator/threads?session=${ORCH}`)).json();
const entries = async () =>
  (await fetch(`${api}/orchestrator/threads/entries?session=${ORCH}`)).json();
const post = async (url, body) => {
  const res = await fetch(`${api}${url}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'http://localhost' },
    body: JSON.stringify({ session: ORCH, ...body }),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
};
const threadOf = (list, key) => list.entries.find((e) => e.key === key)?.thread;
const modelCalls = () =>
  fs.existsSync(stubLog) ? fs.readFileSync(stubLog, 'utf8').split('\n').filter(Boolean) : [];

/** Reads the list a few times (a background model answered in well under this on main) */
async function settle(rounds = 12) {
  let list;
  for (let i = 0; i < rounds; i++) {
    list = await get();
    await new Promise((r) => setTimeout(r, 250));
  }
  return list;
}

beforeAll(async () => {
  fs.mkdirSync(transcriptDir, { recursive: true });
  fs.mkdirSync(path.dirname(threadFile), { recursive: true });
  fs.writeFileSync(threadFile, JSON.stringify(legacyDoc));
  append(
    user('0b000000-0000-4000-8000-000000000001', 'Good morning, the plan for today?', T0),
    assistant('msg_demo_morning', 'Good morning. Three jobs are open.', T0 + 5_000),
    turnEnd(T0 + 6_000),
    user(
      PROMPT,
      'Client A to the designer, letter page round 2, counter fix and the import',
      T0 + 60_000
    ),
    assistant(ANSWER_1, 'The cockpit is ready (12:08).', T0 + 300_000),
    turnEnd(T0 + 301_000),
    user(
      '0b000000-0000-4000-8000-000000000003',
      '<task-notification>\n<task-id>b4</task-id>',
      T0 + 500_000
    ),
    assistant(ANSWER_2, 'The import is blocked (12:12).', T0 + 540_000),
    turnEnd(T0 + 541_000),
    user(TAGGED, `${topicTag}\nPlease check the dribbble shots`, T0 + 600_000),
    assistant('msg_demo_tagged', `${topicTag}\nChecked, two are missing.`, T0 + 610_000)
  );
  const sessions = path.join(tmp, 'sessions.json');
  fs.writeFileSync(
    sessions,
    JSON.stringify([{ kind: 'interactive', sessionId: ORCH, cwd: tmp, pid: 4343, status: 'idle' }])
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
      CLAUDE_CLI_PATH: path.join(ROOT, 'test/fixtures/claude-model-stub.mjs'),
      DEVHUB_PREMIUM_DIR: '/nonexistent-orkumo-modules',
      POSTFACH_DB: postfachDb,
      POSTFACH_ICH: 'server-itself',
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

describe('threads only by hand', { timeout: 20_000 }, () => {
  it('AC-3: messages an earlier version moved into a topic thread are back in the main chat', async () => {
    const list = await entries();
    for (const key of [PROMPT, ANSWER_1, ANSWER_2]) expect(threadOf(list, key)).toBeNull();
    // a message Hape or the orchestrator wrote into a thread stays in it, the thread stays listed
    expect(threadOf(list, TAGGED)).toBe(TOPIC_THREAD);
    expect(list.threads.map((t) => t.id)).toEqual(
      expect.arrayContaining([MANUAL_THREAD, TOPIC_THREAD])
    );
  });

  it('invariant: every message is in the main chat or in a thread the list shows', async () => {
    const list = await entries();
    const shown = new Set(list.threads.map((t) => t.id));
    expect(list.entries.length).toBeGreaterThan(0);
    for (const e of list.entries) expect(e.thread === null || shown.has(e.thread)).toBe(true);
  });

  it('AC-4: a new agent message shows in the main chat and no thread opens', async () => {
    const before = (await settle(2)).threads.length;
    const at = Date.now();
    append(
      user('0b000000-0000-4000-8000-000000000010', 'Plan the newsletter for the customers', at),
      assistant('msg_demo_newsletter', 'Newsletter draft is in the cockpit.', at + 1_000)
    );
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
    const db = new DatabaseSync(postfachDb);
    db.prepare(`INSERT INTO nachricht(ts, von, an, typ, thema, text) VALUES (?,?,?,?,?,?)`).run(
      iso(at),
      'worker-1',
      ORCH,
      'STATUS',
      'newsletter-kampagne',
      'Newsletter: first draft done'
    );
    db.close();
    const list = await settle();
    expect(list.threads.length).toBe(before);
    const routed = await entries();
    expect(threadOf(routed, '0b000000-0000-4000-8000-000000000010')).toBeNull();
    expect(threadOf(routed, 'msg_demo_newsletter')).toBeNull();
    expect(modelCalls()).toEqual([]);
  });

  it('AC-1: the topic routes are gone', async () => {
    expect((await post('/orchestrator/threads/assign', { key: PROMPT, to: 'main' })).status).toBe(
      404
    );
    expect((await post('/orchestrator/threads/suggestions/abc', { action: 'apply' })).status).toBe(
      404
    );
    expect((await post('/orchestrator/threads/ops/abc/undo', {})).status).toBe(404);
    expect((await get()).topics).toBeUndefined();
  });

  it('AC-2: a thread made by hand works as before and keeps the stored data untouched', async () => {
    const made = await post('/orchestrator/threads', {
      name: { project: 'Release', task: 'Release' },
    });
    expect(made.status).toBe(201);
    append(
      user('0b000000-0000-4000-8000-000000000020', `${made.body.thread.tag}\nShip it`, Date.now())
    );
    const routed = await entries();
    expect(threadOf(routed, '0b000000-0000-4000-8000-000000000020')).toBe(made.body.thread.id);
    // nothing of the old topic layer is dropped from the file (no data loss), it is only ignored
    expect(JSON.parse(fs.readFileSync(threadFile, 'utf8')).topics).toEqual(legacyTopics);
  });
});

describe('stored topic data on an owner move', () => {
  it("keeps the moved owner's topics beside the target's, never dropped", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'no-auto-move-'));
    fs.mkdirSync(path.join(dir, 'threads'));
    const doc = (topics) => ({
      threads: [],
      overrides: { entries: {}, merged: {} },
      undo: [],
      topics,
    });
    const from = { routes: { a: { to: 't1', by: 'auto' } }, entries: {}, since: 1 };
    const to = { routes: { b: { to: 't2', by: 'auto' } }, entries: {}, since: 2 };
    fs.writeFileSync(path.join(dir, 'threads/old.json'), JSON.stringify(doc(from)));
    fs.writeFileSync(path.join(dir, 'threads/new.json'), JSON.stringify(doc(to)));
    expect(createThreadStore(dir).moveOwner('old', 'new')).toBe(true);
    const moved = JSON.parse(fs.readFileSync(path.join(dir, 'threads/new.json'), 'utf8'));
    expect(moved.topics).toEqual(to);
    expect(moved.topicsEarlier).toEqual([from]);
  });
});
