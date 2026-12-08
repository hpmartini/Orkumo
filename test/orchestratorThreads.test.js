import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { describe, expect, it } from 'vitest';
import { threadOwnerKey } from '../server/services/orchestratorService.js';
import {
  KEEP_STATES,
  threadAgentState,
  createThreadStore,
  agentThreadName,
  cleanName,
  taskThread,
  threadView,
  repoAgents,
  threadText,
  returnMisplacedThreads,
  routeEntries,
  routedEntries,
  createSenderScanner,
  createEntryScanner,
  threadName,
  isAutoNamed,
  unansweredThreads,
  requestOfSend,
  createUnansweredCounter,
  DRAFT_GRACE_MS,
  originEntryKey,
  createFirstPrompt,
  threadForAnswer,
} from '../server/services/orchestratorThreads.js';
import example from '../server/orchestrator/report.example.json';

const T0 = Date.parse('2026-11-24T09:00:00Z');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'threads-'));
const report = JSON.parse(JSON.stringify(example));

describe('names', () => {
  it('one line, no brackets or quotes, capped', () => {
    expect(cleanName('  Plan\n for [today] "now"  ')).toBe('Plan for today now');
    expect(cleanName('x'.repeat(200)).length).toBeLessThanOrEqual(60);
    expect(cleanName(' \n ')).toBe('');
  });
});

describe('thread of a status task', () => {
  it('name, binding and linked agents from the report task', () => {
    const t = taskThread(report, { task: { project: 'beispiel-shop', task: 'checkout-umbau' } });
    expect(t).toEqual({
      name: { project: 'Beispiel-Shop', task: 'Checkout auf eine Seite verkürzen' },
      binding: { project: 'beispiel-shop', task: 'checkout-umbau' },
      agents: ['omp-aaaa0000-0000-0000-0000-000000000001'],
    });
  });

  it('an inbox entry binds to its task', () => {
    const t = taskThread(report, { entry: 'rabatt-limit' });
    expect(t?.binding).toEqual({ project: 'beispiel-shop', task: 'rabatt-codes' });
  });

  it('null for an unknown task', () => {
    expect(taskThread(report, { task: { project: 'beispiel-shop', task: 'nope' } })).toBeNull();
  });

  it('view: summary from title, note, entry description and refs; repo of the project', () => {
    const store = createThreadStore(tmp());
    const t = store.create('release', {
      ...taskThread(report, { task: { project: 'beispiel-shop', task: 'rabatt-codes' } }),
      now: T0,
    });
    const v = threadView(t, report);
    expect(v.repo).toBe('example-org/beispiel-shop');
    expect(v.summary).toContain('Wartet auf Entscheidung zur Begrenzung');
    expect(v.summary).toContain('#57');
    expect(threadView({ ...t, binding: null }, report).summary).toBeNull();
  });

  it('repo agents: sessions whose repo is the project repo, never the orchestrator', () => {
    const sessions = [{ id: 'w1' }, { id: 'w2' }, { id: 'orch' }];
    const contexts = {
      w1: { repo: { slug: 'Example-Org/Beispiel-Shop' } },
      w2: { repo: { slug: 'example-org/wetter-app' } },
      orch: { repo: { slug: 'example-org/beispiel-shop' } },
    };
    expect(repoAgents(report, 'beispiel-shop', sessions, contexts, 'orch')).toEqual(['w1']);
  });
});

describe('thread store', () => {
  it('creates, reuses a bound thread, keeps unbound names unique', () => {
    const store = createThreadStore(tmp());
    const bound = taskThread(report, {
      task: { project: 'beispiel-shop', task: 'checkout-umbau' },
    });
    const a = store.create('release', { ...bound, now: T0 });
    expect(a.tag).toBe('[Thread: Beispiel-Shop · Checkout auf eine Seite verkürzen]');
    expect(store.create('release', { ...bound, now: T0 + 1 }).id).toBe(a.id);
    const free = { name: { project: 'Answer 09:03', task: 'Plan' }, parentKey: 'm1' };
    const b = store.create('release', { ...free, now: T0 });
    const c = store.create('release', { ...free, parentKey: 'm2', now: T0 });
    expect(b.tag).toBe('[Thread: Answer 09:03 · Plan]');
    expect(c.tag).toBe('[Thread: Answer 09:03 · Plan 2]');
    expect(store.list('release')).toHaveLength(3);
    expect(store.list('other')).toEqual([]);
  });

  it('a reused thread that was closed opens again; links only grow', () => {
    const store = createThreadStore(tmp());
    const bound = taskThread(report, {
      task: { project: 'beispiel-shop', task: 'checkout-umbau' },
    });
    const a = store.create('release', { ...bound, now: T0 });
    store.update('release', a.id, { closed: true });
    const again = store.create('release', { ...bound, agents: ['w9'], now: T0 });
    expect(again.closed).toBe(false);
    expect(again.agents).toEqual(['omp-aaaa0000-0000-0000-0000-000000000001', 'w9']);
  });

  it('read time only moves forward; unknown thread is a 404', () => {
    const store = createThreadStore(tmp());
    const a = store.create('release', { name: { project: 'A', task: 'B' }, now: T0 });
    expect(store.update('release', a.id, { readAt: T0 + 5 }).readAt).toBe(T0 + 5);
    expect(store.update('release', a.id, { readAt: T0 + 1 }).readAt).toBe(T0 + 5);
    expect(() => store.update('release', 'nope', { closed: true })).toThrow(
      expect.objectContaining({ status: 404 })
    );
  });

  it('command marks: a command sent from the thread is marked at server time; cancel drops it', () => {
    const store = createThreadStore(tmp());
    const a = store.create('release', { name: { project: 'A', task: 'B' }, now: T0 });
    expect(a.commands).toEqual([]);
    store.update('release', a.id, { command: '/status-report', now: T0 + 1 });
    store.update('release', a.id, { command: '/skill:ping', now: T0 + 2 });
    expect(store.update('release', a.id, { cancelCommand: true }).commands).toEqual([
      { at: T0 + 1, command: '/status-report' },
    ]);
    for (let i = 0; i < 120; i++)
      store.update('release', a.id, { command: '/x', now: T0 + 10 + i });
    const marks = store.list('release')[0].commands;
    expect(marks).toHaveLength(100);
    expect(marks.at(-1)).toEqual({ at: T0 + 129, command: '/x' });
  });

  it('state survives a restart: written by one process, read by another', () => {
    const dir = tmp();
    const mod = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      '../server/services/orchestratorThreads.js'
    );
    const script = `
      const { createThreadStore } = await import(${JSON.stringify(mod)});
      const s = createThreadStore(${JSON.stringify(dir)});
      const t = s.create('release', { name: { project: 'Shop', task: 'Checkout' }, agents: ['w1'], now: ${T0} });
      s.update('release', t.id, { closed: true, readAt: ${T0 + 7} });
    `;
    execFileSync(process.execPath, ['--input-type=module', '-e', script]);
    const [t] = createThreadStore(dir).list('release');
    expect(t).toMatchObject({
      tag: '[Thread: Shop · Checkout]',
      agents: ['w1'],
      closed: true,
      readAt: T0 + 7,
      createdAt: T0,
    });
  });
});

describe('typed text', () => {
  it('the tag line in front of the message', () => {
    expect(threadText({ tag: '[Thread: A · B]' }, '[Status] A · B\n\nhi')).toBe(
      '[Thread: A · B]\n[Status] A · B\n\nhi'
    );
  });
});

describe('threads misplaced under a role', () => {
  const thread = (id, tag, parentKey = null) => ({ id, tag, parentKey, agents: [], closed: false });
  const KEYED = thread('k', '[Thread: Answer 09:00 · keyed]', 'msg_x');
  const TAGGED = thread('t', '[Thread: Thread 09:05 · tagged]');

  it('without every transcript only the answered message proves; a rerun changes nothing', async () => {
    const dir = tmp();
    fs.mkdirSync(path.join(dir, 'threads'));
    fs.writeFileSync(
      path.join(dir, 'threads', 'main.json'),
      JSON.stringify({ threads: [KEYED, TAGGED] })
    );
    const transcript = path.join(dir, 'a.jsonl');
    fs.writeFileSync(transcript, `{"message":{"id":"msg_x"}}\n{"text":"${TAGGED.tag} hi"}\n`);
    const holders = [
      { key: 'a', transcripts: [transcript] },
      { key: 'b', transcripts: [] },
    ];
    const read = (k) => JSON.parse(fs.readFileSync(path.join(dir, 'threads', `${k}.json`), 'utf8'));
    expect(await returnMisplacedThreads(dir, 'main', holders)).toBe(1);
    expect(read('a').threads).toEqual([KEYED]);
    expect(read('main').threads).toEqual([TAGGED]);
    expect(await returnMisplacedThreads(dir, 'main', holders)).toBe(0);
    // with b's transcript read, the tag proves a
    holders[1].transcripts = [path.join(dir, 'missing.jsonl')];
    expect(await returnMisplacedThreads(dir, 'main', holders)).toBe(1);
    expect(read('a').threads).toEqual([KEYED, TAGGED]);
  });

  it('a change to the role file during the scan is kept; a moved thread goes as it is then', async () => {
    const dir = tmp();
    fs.mkdirSync(path.join(dir, 'threads'));
    fs.writeFileSync(
      path.join(dir, 'threads', 'main.json'),
      JSON.stringify({
        threads: [
          { ...KEYED, readAt: 1 },
          { ...TAGGED, readAt: 1 },
        ],
      })
    );
    const transcript = path.join(dir, 'a.jsonl');
    fs.writeFileSync(transcript, `{"message":{"id":"msg_x"}}\n`);
    const holders = [
      { key: 'a', transcripts: [transcript] },
      { key: 'b', transcripts: [] },
    ];
    const store = createThreadStore(dir);
    const repair = returnMisplacedThreads(dir, 'main', holders);
    // PATCHes while the transcripts are read
    store.update('main', 't', { readAt: 5 });
    store.update('main', 'k', { readAt: 7 });
    expect(await repair).toBe(1);
    expect(store.list('main')).toEqual([{ ...TAGGED, readAt: 5 }]);
    expect(store.list('a')).toEqual([{ ...KEYED, readAt: 7 }]);
  });

  it('a Claude terminal keys its threads by its transcript uuid, not its pid row', () => {
    expect(threadOwnerKey({ id: 'interactive-42', sessionId: 'uuid-1' })).toBe('uuid-1');
    expect(threadOwnerKey({ id: 'omp-1', sessionId: '1' })).toBe('omp-1');
    expect(threadOwnerKey({ id: '13c54a91', sessionId: 'uuid-2' })).toBe('13c54a91');
  });

  it('a repair keeps the tidy-up layer and undo stack of both files', async () => {
    const dir = tmp();
    fs.mkdirSync(path.join(dir, 'threads'));
    const layer = { entries: { e1: 'main' }, merged: {} };
    const write = (k, doc) =>
      fs.writeFileSync(path.join(dir, 'threads', `${k}.json`), JSON.stringify(doc));
    write('main', { threads: [KEYED], overrides: layer, undo: [{ label: 'x' }] });
    write('a', { threads: [], overrides: { entries: { e2: 'k' }, merged: {} }, undo: [] });
    const transcript = path.join(dir, 'a.jsonl');
    fs.writeFileSync(transcript, `{"message":{"id":"msg_x"}}\n`);
    expect(
      await returnMisplacedThreads(dir, 'main', [{ key: 'a', transcripts: [transcript] }])
    ).toBe(1);
    const store = createThreadStore(dir);
    expect(store.state('a')).toMatchObject({
      threads: [KEYED],
      overrides: { entries: { e2: 'k' } },
    });
    expect(store.state('main')).toMatchObject({ threads: [], overrides: layer, canUndo: true });
  });
});

describe('a repair carries the tidy-up layer of the threads it moves (F2)', () => {
  const thread = (id, tag, parentKey = null) => ({ id, tag, parentKey, agents: [], closed: false });
  const K = thread('k', '[Thread: Shop · keyed]', 'msg_x');
  const K2 = thread('k2', '[Thread: Shop · second]', 'msg_y');
  const T = thread('t', '[Thread: Shop · tagged]');
  const MAIN_KEY = '7c1e0d2a-0000-4000-8000-00000000000a';
  const LOST_KEY = '7c1e0d2a-0000-4000-8000-00000000000b';
  const setup = (role, session) => {
    const dir = tmp();
    fs.mkdirSync(path.join(dir, 'threads'));
    const write = (k, doc) =>
      fs.writeFileSync(path.join(dir, 'threads', `${k}.json`), JSON.stringify(doc));
    write('main', role);
    write('a', session);
    const transcript = path.join(dir, 'a.jsonl');
    fs.writeFileSync(
      transcript,
      `{"message":{"id":"msg_x"}}\n{"message":{"id":"msg_y"}}\n{"uuid":"${MAIN_KEY}"}\n`
    );
    // b has a transcript too: a tag alone could prove, but T's tag is in neither
    const other = path.join(dir, 'b.jsonl');
    fs.writeFileSync(other, '{"message":{"id":"msg_z"}}\n');
    const holders = [
      { key: 'a', transcripts: [transcript] },
      { key: 'b', transcripts: [other] },
    ];
    const raw = (k) => fs.readFileSync(path.join(dir, 'threads', `${k}.json`), 'utf8');
    return { dir, holders, raw, store: createThreadStore(dir) };
  };

  it('entries and merge links go with their thread; the session decides first; undo stays true', async () => {
    const { dir, holders, raw, store } = setup(
      {
        threads: [K, K2, T],
        overrides: {
          entries: { ek: 'k', ek2: 'k2', et: 't', [MAIN_KEY]: 'main', [LOST_KEY]: 'main' },
          merged: { k2: 'k', t: 'k' },
        },
        undo: [
          { label: 'old merge', threads: [K, K2, T], overrides: { entries: {}, merged: {} } },
          { label: 'unrelated', threads: [T], overrides: { entries: {}, merged: {} } },
        ],
      },
      {
        threads: [],
        overrides: { entries: { ek: 'main' }, merged: {} },
        undo: [
          { label: 'own close', threads: [], overrides: { entries: { ek: 'main' }, merged: {} } },
        ],
      }
    );
    expect(await returnMisplacedThreads(dir, 'main', holders)).toBe(2);
    const a = store.state('a');
    expect(a.threads.map((t) => t.id)).toEqual(['k', 'k2']);
    // the session's own move of ek wins; ek2 and the proven main entry come along
    expect(a.overrides.entries).toEqual({ ek: 'main', ek2: 'k2', [MAIN_KEY]: 'main' });
    expect(a.overrides.merged).toEqual({ k2: 'k', t: 'k' });
    expect(a.canUndo).toBe(true);
    // unproven ones stay under the role, nothing dropped
    const role = store.state('main');
    expect(role.threads.map((t) => t.id)).toEqual(['t']);
    expect(role.overrides).toEqual({ entries: { et: 't', [LOST_KEY]: 'main' }, merged: {} });
    // a role snapshot of moved threads goes along with them: the role keeps its own part
    expect(JSON.parse(raw('main')).undo.map((u) => u.label)).toEqual(['old merge', 'unrelated']);
    expect(JSON.parse(raw('main')).undo[0].threads.map((t) => t.id)).toEqual(['t']);
    expect(JSON.parse(raw('a')).undo.map((u) => u.label)).toEqual(['old merge', 'own close']);
    // the session's own undo keeps the carried layer
    store.undo('a');
    expect(store.state('a').overrides.entries).toMatchObject({ ek2: 'k2', [MAIN_KEY]: 'main' });
    expect(store.state('a').overrides.merged).toEqual({ k2: 'k', t: 'k' });
    // a second run changes nothing
    const before = [raw('main'), raw('a')];
    expect(await returnMisplacedThreads(dir, 'main', holders)).toBe(0);
    expect([raw('main'), raw('a')]).toEqual(before);
  });

  it('F2-rest: a role undo of moved threads goes along to their session and takes back there only', async () => {
    const merged = { ...K2, closed: true };
    const { dir, holders, raw, store } = setup(
      {
        threads: [K, merged, T],
        overrides: { entries: { ek: 'k', et: 't' }, merged: { k2: 'k' } },
        undo: [
          {
            label: 'merge k2 into k',
            threads: [K, K2, T],
            overrides: { entries: { ek: 'k2', et: 't' }, merged: {} },
          },
        ],
      },
      { threads: [], overrides: { entries: {}, merged: {} }, undo: [] }
    );
    expect(await returnMisplacedThreads(dir, 'main', holders)).toBe(2);
    expect(store.state('a')).toMatchObject({
      threads: [K, merged],
      overrides: { entries: { ek: 'k' }, merged: { k2: 'k' } },
      canUndo: true,
    });
    // the role keeps the part of the snapshot that stays with it
    const role = JSON.parse(raw('main'));
    expect(role.undo).toEqual([
      { label: 'merge k2 into k', threads: [T], overrides: { entries: { et: 't' }, merged: {} } },
    ]);
    const roleBefore = raw('main');
    const bBefore = raw('b');
    const second = [raw('main'), raw('a')];
    expect(await returnMisplacedThreads(dir, 'main', holders)).toBe(0);
    expect([raw('main'), raw('a')]).toEqual(second);
    // the session takes it back: k2 open again, its entry back, no merge link; nothing else touched
    expect(store.undo('a')).toBe('merge k2 into k');
    expect(store.state('a')).toMatchObject({
      threads: [K, K2],
      overrides: { entries: { ek: 'k2' }, merged: {} },
      canUndo: false,
    });
    expect(raw('main')).toBe(roleBefore);
    expect(raw('b')).toBe(bBefore);
    expect(store.state('b').canUndo).toBe(false);
    expect(() => store.undo('a')).toThrow('Nothing to undo');
  });

  it('F2-rest: a run cut short before the role file shrank carries the undo once', async () => {
    const { dir, holders, store } = setup(
      {
        threads: [K],
        overrides: { entries: {}, merged: {} },
        undo: [{ label: 'rename', threads: [K], overrides: { entries: {}, merged: {} } }],
      },
      { threads: [], overrides: { entries: {}, merged: {} }, undo: [] }
    );
    const roleFile = path.join(dir, 'threads', 'main.json');
    const roleRaw = fs.readFileSync(roleFile, 'utf8');
    expect(await returnMisplacedThreads(dir, 'main', holders)).toBe(1);
    // the role write did not happen
    fs.writeFileSync(roleFile, roleRaw);
    await returnMisplacedThreads(dir, 'main', holders);
    expect(
      JSON.parse(fs.readFileSync(path.join(dir, 'threads', 'a.json'), 'utf8')).undo
    ).toHaveLength(1);
    expect(store.state('main').canUndo).toBe(false);
  });

  it('threads moved by an earlier repair: their stranded entries follow', async () => {
    const { dir, holders, store } = setup(
      { threads: [T], overrides: { entries: { ek: 'k', et: 't' }, merged: { k2: 'k' } }, undo: [] },
      { threads: [K, K2], overrides: { entries: {}, merged: {} }, undo: [] }
    );
    expect(await returnMisplacedThreads(dir, 'main', holders)).toBe(0);
    expect(store.state('a').overrides).toEqual({ entries: { ek: 'k' }, merged: { k2: 'k' } });
    expect(store.state('main').overrides).toEqual({ entries: { et: 't' }, merged: {} });
  });
});

describe('sender scanner', () => {
  const line = (id, at) =>
    `${JSON.stringify({
      type: 'message',
      timestamp: new Date(at).toISOString(),
      message: {
        role: 'user',
        content: [{ type: 'text', text: `[from agent ${id} via orkumo send]\n\nhi` }],
      },
    })}\n`;

  it('reads only appended whole lines; a half-written line waits; a rewritten file starts over', async () => {
    const file = path.join(tmp(), 'orch.jsonl');
    const scan = createSenderScanner();
    const second = line('omp-bbbbbbbb', T0 + 2);
    fs.writeFileSync(file, line('omp-aaaaaaaa', T0) + second.slice(0, 20));
    expect([...(await scan(file)).keys()]).toEqual(['omp-aaaaaaaa']);
    fs.appendFileSync(file, second.slice(20) + line('omp-aaaaaaaa', T0 + 9));
    const senders = await scan(file);
    expect([...senders.keys()]).toEqual(['omp-aaaaaaaa', 'omp-bbbbbbbb']);
    expect(senders.get('omp-aaaaaaaa').ts).toBe(T0);
    fs.writeFileSync(file, line('omp-cccccccc', T0 + 20));
    expect([...(await scan(file)).keys()]).toEqual(['omp-cccccccc']);
  });
});

describe('entry scanner (CLI thread messages/move)', () => {
  it('F3: lists every entry of a long transcript, not only the last 5000', async () => {
    const { TRANSCRIPT_READERS } = await import('../server/services/chatTranscripts.js');
    const dir = tmp();
    const file = path.join(dir, 'long.jsonl');
    const lines = Array.from({ length: 5001 }, (_, i) =>
      JSON.stringify({
        type: 'user',
        uuid: `user-${i}`,
        timestamp: new Date(T0 + i).toISOString(),
        message: { role: 'user', content: `message ${i}` },
      })
    );
    fs.writeFileSync(file, `${lines.join('\n')}\n`);
    const items = await createEntryScanner()(file, TRANSCRIPT_READERS.claude);
    expect(items).toHaveLength(5001);
    expect(items[0].key).toBe('user-0');
    // the chat view keeps its replay cap
    expect(TRANSCRIPT_READERS.claude.historyEvents(lines)).toHaveLength(5000);
  });

  it('N2: two first scans of the same transcript at once list every entry once', async () => {
    const { TRANSCRIPT_READERS } = await import('../server/services/chatTranscripts.js');
    const file = path.resolve('test/fixtures/claude-bare-skill.jsonl');
    const once = await createEntryScanner()(file, TRANSCRIPT_READERS.claude);
    const scan = createEntryScanner();
    const [a, b] = await Promise.all([
      scan(file, TRANSCRIPT_READERS.claude),
      scan(file, TRANSCRIPT_READERS.claude),
    ]);
    const keys = (items) => items.map((i) => i.key);
    expect(keys(a)).toEqual(keys(once));
    expect(keys(b)).toEqual(keys(once));
    expect(keys(await scan(file, TRANSCRIPT_READERS.claude))).toEqual(keys(once));
  });
});

describe('server-made names (AC-9)', () => {
  const projects = [
    { name: 'Demo Shop', aliases: ['Demo Shop', 'demo-shop'] },
    { name: 'Beispiel-Shop', aliases: ['Beispiel-Shop', 'beispiel-shop'] },
  ];
  const ctx = {
    agentName: (id) => (id === 'w1' ? { project: 'Demo Shop', task: 'checkout-fix' } : null),
    report,
    projects,
    text: 'Beispiel-Shop first, then **demo-shop**',
    fallback: { project: 'Lead', task: 'New topic' },
  };
  const bound = { project: 'beispiel-shop', task: 'rabatt-codes' };
  it('agent before status task before project mention before the provisional name', () => {
    expect(threadName({ agents: ['x', 'w1'], binding: bound }, ctx)).toEqual({
      project: 'Demo Shop',
      task: 'checkout-fix',
    });
    expect(threadName({ agents: ['x'], binding: bound }, ctx)).toEqual({
      project: 'Beispiel-Shop',
      task: 'Rabattcodes pro Kunde begrenzen',
    });
    expect(threadName({ agents: [], binding: null }, ctx)).toEqual({
      project: 'Beispiel-Shop',
      task: 'Beispiel-Shop',
    });
    expect(threadName({ agents: [], binding: null }, { ...ctx, text: 'nothing' })).toBe(
      ctx.fallback
    );
  });
});

describe('orkumo start against a poll that linked the agent first', () => {
  it('the start thread is opened anyway and the bound thread lets go of the agent', () => {
    const store = createThreadStore(tmp());
    const task = store.create('lead', {
      name: { project: 'Shop', task: 'Checkout' },
      binding: { project: 'shop', task: 'checkout' },
      agents: ['job1', 'other'],
      now: T0,
    });
    // a backfill (no start) leaves it linked where it is
    expect(
      store.addAgentThreads('lead', [
        { agents: ['job1'], name: { project: 'Shop', task: 'x' }, now: T0 },
      ])
    ).toEqual([]);
    const [own] = store.addAgentThreads(
      'lead',
      [{ agents: ['job1'], name: { project: 'Shop', task: 'fix' }, now: T0 }],
      { start: true }
    );
    expect(own).toMatchObject({ agents: ['job1'], binding: null });
    // named by the server: it follows the agent's later name (omp titles a session after its
    // first turn; until then its name is the prompt), never past a rename by the user
    expect(isAutoNamed(own)).toBe(true);
    expect(store.list('lead').find((t) => t.id === task.id).agents).toEqual(['other']);
    // started again: its own thread exists, nothing new
    expect(
      store.addAgentThreads(
        'lead',
        [{ agents: ['job1'], name: { project: 'Shop', task: 'fix' }, now: T0 }],
        { start: true }
      )
    ).toEqual([]);
  });

  it('a poll keeps the tidy-up layer and undo stack of the file', () => {
    const store = createThreadStore(tmp());
    const a = store.create('lead', { name: { project: 'A', task: 'a' }, now: T0 });
    const b = store.create('lead', { name: { project: 'B', task: 'b' }, now: T0 });
    store.tidy('lead', 'merge', (doc) => {
      doc.overrides.merged[b.id] = a.id;
    });
    store.update('lead', a.id, { readAt: T0 + 5, agents: ['w9'] });
    store.addAgentThreads('lead', [{ agents: ['w8'], name: { project: 'C', task: 'c' }, now: T0 }]);
    expect(store.state('lead')).toMatchObject({
      overrides: { merged: { [b.id]: a.id } },
      canUndo: true,
    });
  });
});

describe('entries routed as the UI routes them (CLI thread list/messages)', () => {
  const thread = (id, commands = []) => ({
    id,
    tag: `[Thread: Demo · ${id}]`,
    agents: [],
    closed: false,
    createdAt: 0,
    commands,
  });
  const items = [
    { kind: 'user', key: 'u1', text: '/status-report', ts: 10 },
    { kind: 'answer', key: 'm1', text: 'Report sent.', first: 'Report sent.', ts: 11 },
    { kind: 'user', key: 'u2', text: '/status-report', ts: 20 },
  ];
  const marked = thread('t1', [{ at: 5, command: '/status-report' }]);

  it('a command mark claims its one turn; the next same command stays in the main chat', () => {
    expect(routeEntries(items, [marked, thread('t2')])).toEqual(['t1', 't1', null]);
  });

  it('a tidy-up move beats the mark; a merge carries the marked turn to its target', () => {
    const moved = { entries: { u1: 'main' }, merged: {} };
    expect(routeEntries(items, [marked, thread('t2')], moved)).toEqual([null, null, null]);
    const merged = { entries: {}, merged: { t1: 't2' } };
    expect(routeEntries(items, [marked, thread('t2')], merged)).toEqual(['t2', 't2', null]);
  });
});

describe('entries without visible text', () => {
  const assistant = (id, content) =>
    JSON.stringify({
      type: 'assistant',
      uuid: id,
      timestamp: new Date(T0).toISOString(),
      message: { role: 'assistant', id, content },
    });

  it('a turn of tool calls alone has no entry', async () => {
    const { TRANSCRIPT_READERS } = await import('../server/services/chatTranscripts.js');
    const file = path.join(tmp(), 'tools.jsonl');
    fs.writeFileSync(
      file,
      `${assistant('m1', [{ type: 'tool_use', id: 't1', name: 'Bash', input: {} }])}\n`
    );
    const items = await createEntryScanner()(file, TRANSCRIPT_READERS.claude);
    expect(items.filter((i) => i.kind === 'answer')).toEqual([]);
  });

  it('a turn with text has its entry', async () => {
    const { TRANSCRIPT_READERS } = await import('../server/services/chatTranscripts.js');
    const file = path.join(tmp(), 'text.jsonl');
    fs.writeFileSync(file, `${assistant('m1', [{ type: 'text', text: 'Report sent.' }])}\n`);
    const items = await createEntryScanner()(file, TRANSCRIPT_READERS.claude);
    expect(items.filter((i) => i.kind === 'answer').map((i) => i.text)).toEqual(['Report sent.']);
  });

  it('the text of a turn that follows tool calls is one entry with the key of the turn', async () => {
    const { TRANSCRIPT_READERS } = await import('../server/services/chatTranscripts.js');
    const file = path.join(tmp(), 'mixed.jsonl');
    fs.writeFileSync(
      file,
      `${assistant('m1', [{ type: 'tool_use', id: 't1', name: 'Bash', input: {} }])}\n${assistant('m2', [{ type: 'text', text: 'Report sent.' }])}\n`
    );
    const items = await createEntryScanner()(file, TRANSCRIPT_READERS.claude);
    expect(items.filter((i) => i.kind === 'answer')).toMatchObject([
      { key: 'm1', text: 'Report sent.' },
    ]);
  });

  it('an empty entry is not served', () => {
    const served = routedEntries(
      [
        { kind: 'answer', key: 'm1', text: '', first: '', ts: 11 },
        { kind: 'answer', key: 'm2', text: 'Report sent.', first: 'Report sent.', ts: 12 },
      ],
      [],
      {}
    );
    expect(served.map((e) => e.key)).toEqual(['m2']);
  });
});

describe('R2-7: which tags the entries strip', () => {
  const t1 = {
    id: 't1',
    tag: '[Thread: Shop · Login]',
    agents: [],
    closed: false,
    createdAt: 0,
    commands: [],
  };
  const answer = (key, text) => ({ kind: 'answer', key, text, first: text.trimStart(), ts: 1 });
  const served = (text, threads = [t1]) =>
    routedEntries([answer('m1', text)], threads, {}).map((e) => e.key);

  it('an answer that is only a tag no thread has is text, as the UI shows it', () => {
    expect(served('[Thread: Elsewhere · Topic]')).toEqual(['m1']);
    expect(served('[Thread: Elsewhere · Topic]\nDone.')).toEqual(['m1']);
  });

  it('an answer that is only the tag of a thread (closed ones too) has no entry', () => {
    expect(served('[Thread: Shop · Login]')).toEqual([]);
    expect(served('[Thread: Shop · Login]\n[Thread: Shop · Login]\n')).toEqual([]);
    expect(served('[Thread: Shop · Login]', [{ ...t1, closed: true }])).toEqual([]);
  });

  it('a tag inside a code fence is text; a tag line between text lines is not', () => {
    expect(served('```\n[Thread: Shop · Login]\n```')).toEqual(['m1']);
    expect(served('[Thread: Shop · Login]\nDone.\n[Thread: Shop · Login]')).toEqual(['m1']);
  });
});

describe('the threads without an answer', () => {
  const entries = [
    { key: 'u1', kind: 'user', text: 'do it', ts: 1, thread: 't1' },
    { key: 'a1', kind: 'answer', text: 'done', ts: 2, thread: 't1' },
    { key: 'u2', kind: 'user', text: 'and this', ts: 3, thread: 't1' },
    { key: 'u3', kind: 'user', text: 'hello', ts: 4, thread: 't2' },
    { key: 'a2', kind: 'answer', text: 'hi', ts: 5, thread: 't2' },
  ];
  const threads = [
    { id: 't1', closed: false },
    { id: 't2', closed: false },
  ];

  it('counts the threads whose newest own message has no answer', () => {
    expect(unansweredThreads(entries, threads)).toBe(1);
  });

  it('counts no closed thread', () => {
    expect(
      unansweredThreads(entries, [
        { id: 't1', closed: true },
        { id: 't2', closed: false },
      ])
    ).toBe(0);
  });

  it('counts a message of another agent no own message', () => {
    const peer = [
      {
        key: 'u1',
        kind: 'user',
        text: '[from agent w1 "worker" via orkumo send]\n\nhi',
        ts: 1,
        thread: 't1',
      },
    ];
    expect(unansweredThreads(peer, threads)).toBe(0);
  });
});

describe('the name of a server-made thread', () => {
  it('is the title of the agent, not its first prompt', () => {
    expect(
      agentThreadName(
        { name: 'Fix the login', prompt: 'Fix the login button of the header' },
        'Shop'
      )
    ).toEqual({ project: 'Shop', task: 'Fix the login' });
  });

  it('is nothing when the agent is named after its first prompt', () => {
    expect(
      agentThreadName({ name: 'Fix the login button', prompt: 'Fix the login button' }, 'Shop')
    ).toBe(null);
  });

  it('is the title of the task the thread is bound to', () => {
    const thread = {
      id: 't1',
      tag: '[Thread: Shop · Login]',
      name: { project: 'Shop', task: 'x' },
      binding: { project: 'p1', task: 't1' },
      parentKey: null,
      agents: [],
      createdAt: T0,
      readAt: T0,
      closed: false,
      commands: [],
    };
    const report = {
      projects: [{ id: 'p1', name: 'Shop', tasks: [{ id: 't1', title: 'Login' }] }],
    };
    expect(
      threadName(thread, {
        agentName: () => null,
        report,
        projects: [],
        text: '',
        fallback: { project: 'Orchestrator', task: 'New topic' },
      })
    ).toEqual({ project: 'Shop', task: 'Login' });
  });

  it('never renames a thread the owner renamed', () => {
    const thread = {
      id: 't1',
      tag: '[Thread: Shop · Login]',
      name: { project: 'Shop', task: 'My name' },
      binding: null,
      parentKey: null,
      agents: [],
      createdAt: T0,
      readAt: T0,
      closed: false,
      commands: [],
      renamed: true,
    };
    expect(isAutoNamed(thread)).toBe(false);
  });
});

describe('the origin of a thread', () => {
  it('is the request that created it', () => {
    const s = createThreadStore(tmp());
    s.create('lead', {
      name: { project: 'Shop', task: 'Login' },
      origin: { text: 'Fix the login', at: T0, agentId: null, from: 'user' },
      now: T0,
    });
    expect(s.list('lead')[0].origin).toEqual({
      text: 'Fix the login',
      at: T0,
      agentId: null,
      from: 'user',
    });
  });

  it('is set once and never replaced', () => {
    const s = createThreadStore(tmp());
    const thread = s.create('lead', { name: { project: 'Shop', task: 'Login' }, now: T0 });
    s.update('lead', thread.id, {
      origin: { text: 'first', at: T0, agentId: null, from: 'user' },
    });
    s.update('lead', thread.id, {
      origin: { text: 'second', at: T0, agentId: null, from: 'user' },
    });
    expect(s.list('lead')[0].origin.text).toBe('first');
  });

  it('is served with the thread list', () => {
    const thread = {
      id: 't1',
      tag: '[Thread: Shop · Login]',
      name: { project: 'Shop', task: 'Login' },
      agents: [],
      createdAt: T0,
      readAt: T0,
      closed: false,
      commands: [],
      origin: { text: 'Fix the login', at: T0, agentId: 'w1', from: 'agent' },
    };
    expect(threadView(thread, null)).toMatchObject({
      origin: { text: 'Fix the login', at: T0, agentId: 'w1', from: 'agent' },
    });
  });

  it('is null for a thread without one', () => {
    const thread = {
      id: 't1',
      tag: '[Thread: Shop · Login]',
      name: { project: 'Shop', task: 'Login' },
      agents: [],
      createdAt: T0,
      readAt: T0,
      closed: false,
      commands: [],
    };
    expect(threadView(thread, null).origin).toBe(null);
  });
});

describe('a successor of an agent in a thread', () => {
  const first = (s) =>
    s.addAgentThreads(
      'lead',
      [
        {
          agents: ['job1'],
          name: { project: 'Shop', task: 'Fix the login form and' },
          topic: 'topic-login',
          now: T0,
        },
      ],
      { start: true }
    );

  it('joins the thread of its topic although the thread was renamed since', () => {
    const s = createThreadStore(tmp());
    const [thread] = first(s);
    // polling titles the thread after the agent
    s.autoRename('lead', new Map([[thread.id, { project: 'Shop', task: 'Login form repair' }]]));
    expect(
      s.addAgentThreads(
        'lead',
        [
          {
            agents: ['job2'],
            name: { project: 'Shop', task: 'Fix the login form and' },
            topic: 'topic-login',
            now: T0,
          },
        ],
        { start: true }
      )
    ).toEqual([]);
    expect(s.list('lead')).toHaveLength(1);
    expect(s.list('lead')[0].agents).toEqual(['job1', 'job2']);
  });

  it('opens a thread of its own for another topic that shares the display name', () => {
    const s = createThreadStore(tmp());
    first(s);
    expect(
      s.addAgentThreads(
        'lead',
        [
          {
            agents: ['job2'],
            name: { project: 'Shop', task: 'Fix the login form and' },
            topic: 'topic-cart',
            now: T0,
          },
        ],
        { start: true }
      )
    ).toHaveLength(1);
    expect(s.list('lead')).toHaveLength(2);
  });

  it('R2-2: joins the thread the start names, whatever its name, prompt and topic', () => {
    const s = createThreadStore(tmp());
    const [thread] = first(s);
    const other = s.create('lead', { name: { project: 'Shop', task: 'Cart' }, now: T0 });
    expect(
      s.addAgentThreads(
        'lead',
        [
          {
            agents: ['job2'],
            name: { project: 'Shop', task: 'A brief with more handoff context' },
            topic: 'topic-other-words',
            threadId: thread.id,
            now: T0,
          },
        ],
        { start: true }
      )
    ).toEqual([]);
    expect(s.list('lead')).toHaveLength(2);
    expect(s.list('lead').find((t) => t.id === thread.id).agents).toEqual(['job1', 'job2']);
    expect(s.list('lead').find((t) => t.id === other.id).agents).toEqual([]);
  });

  it('R2-2: two starts of one name with different threads stay in their threads', () => {
    const s = createThreadStore(tmp());
    const a = s.create('lead', { name: { project: 'Shop', task: 'A' }, now: T0 });
    const b = s.create('lead', { name: { project: 'Shop', task: 'B' }, now: T0 });
    const start = (agent, threadId) =>
      s.addAgentThreads(
        'lead',
        [
          {
            agents: [agent],
            name: { project: 'Shop', task: 'fix' },
            topic: 'same',
            threadId,
            now: T0,
          },
        ],
        { start: true }
      );
    start('job1', a.id);
    start('job2', b.id);
    const by = (id) => s.list('lead').find((t) => t.id === id).agents;
    expect([by(a.id), by(b.id)]).toEqual([['job1'], ['job2']]);
  });

  it('R2-2: a closed thread the start names opens again', () => {
    const s = createThreadStore(tmp());
    const [thread] = first(s);
    s.update('lead', thread.id, { closed: true });
    s.addAgentThreads(
      'lead',
      [
        {
          agents: ['job2'],
          name: { project: 'Shop', task: 'x' },
          threadId: thread.id,
          now: T0 + 5,
        },
      ],
      { start: true }
    );
    expect(s.list('lead')[0]).toMatchObject({ closed: false, reopenedAt: T0 + 5 });
  });

  it('lets go of a bound thread a poll linked the successor to', () => {
    const s = createThreadStore(tmp());
    first(s);
    s.create('lead', {
      name: { project: 'Shop', task: 'Status task' },
      binding: { project: 'shop', task: 'login' },
      agents: ['job2'],
      now: T0,
    });
    s.addAgentThreads(
      'lead',
      [
        {
          agents: ['job2'],
          name: { project: 'Shop', task: 'x' },
          topic: 'topic-login',
          now: T0,
        },
      ],
      { start: true }
    );
    const holders = s.list('lead').filter((t) => t.agents.includes('job2'));
    expect(holders.map((t) => t.topic)).toEqual(['topic-login']);
  });
});

describe('threads with nothing in them', () => {
  const store = () => createThreadStore(tmp());
  const empty = (s) =>
    s.create('lead', { name: { project: 'Shop', task: 'Empty' }, now: T0, autoName: true });

  it('a thread made by the server with nothing in it is closed', () => {
    const s = store();
    empty(s);
    s.closeEmpty('lead');
    expect(s.list('lead').map((t) => t.closed)).toEqual([true]);
  });

  it('a thread the owner made stays open', () => {
    const s = store();
    s.create('lead', { name: { project: 'Shop', task: 'Mine' }, now: T0 });
    s.closeEmpty('lead');
    expect(s.list('lead').map((t) => t.closed)).toEqual([false]);
  });

  it('a thread with an agent or with an entry in it stays open', () => {
    const s = store();
    s.create('lead', {
      name: { project: 'Shop', task: 'Worker' },
      agents: ['w1'],
      now: T0,
      autoName: true,
    });
    const withEntry = empty(s);
    s.closeEmpty('lead', [withEntry.id]);
    expect(s.list('lead').map((t) => t.closed)).toEqual([false, false]);
  });

  it('R2-6: a draft the user created stays open however long it waits', () => {
    const s = store();
    s.create('lead', {
      name: { project: 'Shop', task: 'Draft' },
      now: T0,
      autoName: true,
      createdBy: 'user',
    });
    s.closeEmpty('lead', [], T0 + 2 * DRAFT_GRACE_MS);
    expect(s.list('lead').map((t) => t.closed)).toEqual([false]);
  });

  it('R2-6: a thread the owner opened again stays open after the grace period', () => {
    const s = store();
    const made = empty(s);
    s.closeEmpty('lead', [], T0 + 2 * DRAFT_GRACE_MS);
    expect(s.list('lead').map((t) => t.closed)).toEqual([true]);
    s.update('lead', made.id, { closed: false, now: T0 + 3 * DRAFT_GRACE_MS });
    s.closeEmpty('lead', [], T0 + 5 * DRAFT_GRACE_MS);
    expect(s.list('lead').map((t) => t.closed)).toEqual([false]);
  });

  describe('AC-6: start tabs (only the start message of a started agent)', () => {
    const startTab = (s, extra = {}) =>
      s.create('lead', {
        name: { project: 'Workspace', task: 'App orchestrator' },
        agents: ['a1'],
        origin: { text: 'You are the App orchestrator.', at: T0, agentId: 'a1', from: 'agent' },
        now: T0,
        autoName: true,
        ...extra,
      });
    const later = T0 + 2 * DRAFT_GRACE_MS;
    const dead = () => false;

    it('closes a start tab whose agents no longer run, once the grace is over; data stays', () => {
      const s = store();
      const made = startTab(s);
      s.closeEmpty('lead', [], T0 + 1000, dead);
      expect(s.list('lead')[0].closed).toBe(false);
      s.closeEmpty('lead', [], later, dead);
      const [after] = s.list('lead');
      expect(after.closed).toBe(true);
      // a plain close: origin and agents are still there, the owner can open it again
      expect(after.origin.text).toBe(made.origin.text);
      expect(after.agents).toEqual(['a1']);
    });

    it('keeps a start tab while one of its agents runs', () => {
      const s = store();
      startTab(s);
      s.closeEmpty('lead', [], later, (ref) => ref === 'a1');
      expect(s.list('lead')[0].closed).toBe(false);
    });

    it('keeps the thread of a worker that failed: its failure waits for the user', () => {
      const s = store();
      startTab(s, {
        name: { project: 'Shop', task: 'Worker' },
        origin: { text: '/goal fix it', at: T0, agentId: 'a1', from: 'agent' },
      });
      const states = { a1: 'failed' };
      s.closeEmpty('lead', [], later, (ref) => KEEP_STATES.has(states[ref]));
      expect(s.list('lead')[0].closed).toBe(false);
      states.a1 = 'done';
      s.closeEmpty('lead', [], later, (ref) => KEEP_STATES.has(states[ref]));
      expect(s.list('lead')[0].closed).toBe(true);
    });

    it('keeps it when the sessions are unknown (no alive check)', () => {
      const s = store();
      startTab(s);
      s.closeEmpty('lead', [], later);
      expect(s.list('lead')[0].closed).toBe(false);
    });

    it('keeps a start tab with an entry, a bound task, a user origin or a manual name', () => {
      const s = store();
      const used = startTab(s);
      startTab(s, { binding: { project: 'shop', task: 'login' } });
      startTab(s, {
        origin: { text: 'mine', at: T0, agentId: null, from: 'user' },
      });
      const named = startTab(s);
      s.update('lead', named.id, { name: { project: 'Mine', task: 'Kept' } });
      s.closeEmpty('lead', [used.id], later, dead);
      expect(s.list('lead').map((t) => t.closed)).toEqual([false, false, false, false]);
    });

    it('a start tab the owner opened again stays open', () => {
      const s = store();
      const made = startTab(s);
      s.closeEmpty('lead', [], later, dead);
      s.update('lead', made.id, { closed: false, now: later + 1 });
      s.closeEmpty('lead', [], later + 2 * DRAFT_GRACE_MS, dead);
      expect(s.list('lead')[0].closed).toBe(false);
    });
  });

  it('threadAgentState: the most pressing state of the linked agents', () => {
    const states = { a: 'done', b: 'working', c: 'needs-input' };
    const of = (ref) => states[ref];
    expect(threadAgentState({ agents: ['a', 'b'] }, of)).toBe('working');
    expect(threadAgentState({ agents: ['a', 'b', 'c'] }, of)).toBe('needs-input');
    expect(threadAgentState({ agents: ['a'] }, of)).toBe('done');
    expect(threadAgentState({ agents: ['x'] }, of)).toBe(null);
    expect(threadAgentState({ agents: [] }, of)).toBe(null);
  });

  it('shows the thread in the closed list', () => {
    const s = store();
    empty(s);
    s.closeEmpty('lead');
    expect(s.list('lead').map((t) => t.closed)).toEqual([true]);
    // a plain close: the owner opens the thread again
    s.update('lead', s.list('lead')[0].id, { closed: false });
    expect(s.list('lead').map((t) => t.closed)).toEqual([false]);
  });
});

describe('undo of a tidy-up action', () => {
  it('keeps a command mark sent from the thread after the action', () => {
    const store = createThreadStore(tmp());
    const t = store.create('sess', { name: { project: 'Demo', task: 'One' } });
    store.tidy('sess', 'close', (doc) => {
      doc.threads[0].closed = true;
    });
    store.update('sess', t.id, { command: '/status-report', now: 42 });
    store.undo('sess');
    expect(store.list('sess')[0]).toMatchObject({
      closed: false,
      commands: [{ at: 42, command: '/status-report' }],
    });
  });
});

describe('the request a first send puts into a thread', () => {
  const thread = (extra = {}) => ({
    id: 't1',
    tag: '[Thread: Shop · Login]',
    agents: [],
    closed: false,
    origin: null,
    ...extra,
  });

  it('is the text behind the tag line, whole and multi-line', () => {
    const text = '[Thread: Shop · Login]\nFix the login.\n\nAlso the logout.';
    expect(requestOfSend([thread()], text)).toEqual({
      thread: expect.objectContaining({ id: 't1' }),
      text: 'Fix the login.\n\nAlso the logout.',
    });
  });

  it('is nothing for a thread that has its request already, an untagged text or a bare tag', () => {
    expect(requestOfSend([thread({ origin: { text: 'x' } })], '[Thread: Shop · Login]\nMore')).toBe(
      null
    );
    expect(requestOfSend([thread()], 'Fix the login.')).toBe(null);
    expect(requestOfSend([thread()], '[Thread: Shop · Login]')).toBe(null);
  });

  it('is nothing when two threads wear the tag', () => {
    expect(requestOfSend([thread(), thread({ id: 't2' })], '[Thread: Shop · Login]\nGo')).toBe(
      null
    );
  });
});

describe('R2-3: the message that carries the origin', () => {
  const tag = '[Thread: Shop · Login]';
  const thread = (text, extra = {}) => ({
    id: 't1',
    tag,
    createdAt: T0,
    origin: { text, at: T0 + 5, agentId: null, from: 'user' },
    ...extra,
  });
  const user = (key, text, ts = T0 + 10) => ({ kind: 'user', key, text, ts });

  it('is the first message under the tag with the request behind it, key without page prefix', () => {
    const items = [
      user('u0', `${tag}\nSomething else`),
      user('h50:u1', `${tag}\nFix the login.\n\nAlso   the logout.`),
      user('u2', `${tag}\nFix the login.\n\nAlso the logout.`),
    ];
    expect(originEntryKey(thread('Fix the login.\n\nAlso the logout.'), items)).toBe('u1');
  });

  it('is null for an origin of an agent, before the message is typed, or for a peer message', () => {
    const peer = user('u1', `[from agent w1 "w" via orkumo send]\n${tag}\nFix it`);
    expect(originEntryKey(thread('Fix it'), [peer])).toBe(null);
    expect(originEntryKey(thread('Fix it'), [])).toBe(null);
    const agent = { ...thread('Fix it'), origin: { text: 'Fix it', from: 'agent' } };
    expect(originEntryKey(agent, [user('u1', `${tag}\nFix it`)])).toBe(null);
  });

  it('ignores a message from before the thread existed', () => {
    expect(originEntryKey(thread('Fix it'), [user('u1', `${tag}\nFix it`, T0 - 1)])).toBe(null);
  });

  it('matches a request longer than the scanner keeps by its start', () => {
    const long = 'word '.repeat(2000);
    const cut = `${tag}\n${long}`.slice(0, 4000);
    expect(originEntryKey(thread(long), [user('u1', cut)])).toBe('u1');
  });
});

describe('R2-1: the thread an answer to a status entry goes to', () => {
  const t = (id, extra = {}) => ({
    id,
    tag: `[Thread: Shop · ${id}]`,
    agents: [],
    closed: false,
    ...extra,
  });
  const binding = { project: 'shop', task: 'login' };

  it('the thread bound to the task wins over a worker thread', () => {
    const bound = t('bound', { binding });
    expect(threadForAnswer([t('w', { agents: ['job1'] }), bound], binding, ['job1'])).toBe(bound);
  });

  it('else the one open unbound thread that links a referenced worker, in either id form', () => {
    const w = t('w', { agents: ['omp-0b0b0b0b-0000-4000-8000-0000000000a1'] });
    expect(threadForAnswer([t('x'), w], binding, ['0b0b0b0b-0000-4000-8000-0000000000a1'])).toBe(w);
  });

  it('no thread when none or several qualify, a closed or other-task thread never does', () => {
    const w = (id, extra) => t(id, { agents: ['job1'], ...extra });
    expect(threadForAnswer([w('a'), w('b')], binding, ['job1'])).toBe(null);
    expect(threadForAnswer([w('a', { closed: true })], binding, ['job1'])).toBe(null);
    expect(
      threadForAnswer([w('a', { binding: { project: 'x', task: 'y' } })], binding, ['job1'])
    ).toBe(null);
    expect(threadForAnswer([w('a')], binding, [])).toBe(null);
  });

  it('the tagged answer and the reply that follows it land in the thread', () => {
    const w = t('w', { agents: ['job1'], createdAt: 0 });
    const items = [
      { kind: 'user', key: 'u1', text: `${w.tag}\n[Status answer] yes`, ts: 5 },
      { kind: 'answer', key: 'm1', text: 'Understood.', first: 'Understood.', ts: 6 },
    ];
    expect(routeEntries(items, [w])).toEqual(['w', 'w']);
  });
});

describe('R2-8: the first prompt of a worker', () => {
  const write = (name, records) => {
    const file = path.join(tmp(), name);
    fs.writeFileSync(file, records.map((r) => `${JSON.stringify(r)}\n`).join(''));
    return file;
  };
  const long = `Plan the release.\n\n${'Check every package carefully. '.repeat(20)}\nThen report.`;

  it('Claude: the first user prompt of the transcript, whole', async () => {
    const { TRANSCRIPT_READERS } = await import('../server/services/chatTranscripts.js');
    const file = write('c.jsonl', [
      {
        type: 'user',
        uuid: 'a',
        timestamp: new Date(T0).toISOString(),
        message: { role: 'user', content: long },
      },
      {
        type: 'user',
        uuid: 'b',
        timestamp: new Date(T0 + 1).toISOString(),
        message: { role: 'user', content: 'later' },
      },
    ]);
    expect(await createFirstPrompt()(file, TRANSCRIPT_READERS.claude)).toBe(long);
  });

  it('omp: the first user message of the session file, not the one-line preview', async () => {
    const { TRANSCRIPT_READERS } = await import('../server/services/chatTranscripts.js');
    const file = write('o.jsonl', [
      {
        type: 'session',
        id: '0c0c0c0c-0000-4000-8000-000000000003',
        cwd: '/w',
        timestamp: new Date(T0).toISOString(),
      },
      {
        type: 'message',
        id: 'm1',
        timestamp: new Date(T0).toISOString(),
        message: { role: 'user', content: [{ type: 'text', text: long }] },
      },
    ]);
    expect(await createFirstPrompt()(file, TRANSCRIPT_READERS.omp)).toBe(long);
  });

  it('null when nothing in the file is a user prompt, or the file is unreadable', async () => {
    const { TRANSCRIPT_READERS } = await import('../server/services/chatTranscripts.js');
    const file = write('n.jsonl', [{ type: 'summary', summary: 'x' }]);
    const first = createFirstPrompt();
    expect(await first(file, TRANSCRIPT_READERS.claude)).toBe(null);
    expect(await first(path.join(tmp(), 'missing.jsonl'), TRANSCRIPT_READERS.claude)).toBe(null);
  });

  it('is read again when the file changes, not before', async () => {
    const { TRANSCRIPT_READERS } = await import('../server/services/chatTranscripts.js');
    const file = write('s.jsonl', [{ type: 'summary', summary: 'x' }]);
    const first = createFirstPrompt();
    expect(await first(file, TRANSCRIPT_READERS.claude)).toBe(null);
    fs.appendFileSync(
      file,
      `${JSON.stringify({ type: 'user', uuid: 'a', timestamp: new Date(T0).toISOString(), message: { role: 'user', content: 'Now there is one' } })}\n`
    );
    expect(await first(file, TRANSCRIPT_READERS.claude)).toBe('Now there is one');
  });
});

describe('the count of unanswered threads follows its inputs', () => {
  const thread = (id, extra = {}) => ({
    id,
    tag: `[Thread: Shop · ${id}]`,
    agents: [],
    createdAt: T0,
    closed: false,
    commands: [],
    ...extra,
  });
  const ask = (id, key) => ({
    kind: 'user',
    key,
    text: `[Thread: Shop · ${id}]\nPlease check`,
    ts: T0 + 1,
  });
  const none = { entries: {}, merged: {} };

  it('changes when a thread closes or opens, though the chat did not grow', () => {
    const count = createUnansweredCounter();
    const items = [ask('a', 'u1'), ask('b', 'u2')];
    const [a, b] = [thread('a'), thread('b')];
    expect(count('lead', items, [a, b], none)).toBe(2);
    expect(count('lead', items, [a, { ...b, closed: true }], none)).toBe(1);
    expect(count('lead', items, [a, b], none)).toBe(2);
  });

  it('R2-5: changes when an answer already listed gains visible text', () => {
    const count = createUnansweredCounter();
    const a = thread('a');
    // the scanner lists the answer once it has text; the tag alone is routing, not an answer
    const answer = { kind: 'answer', key: 'm1', text: a.tag, first: a.tag, ts: T0 + 2 };
    const items = [ask('a', 'u1'), answer];
    expect(count('lead', items, [a], none)).toBe(1);
    // the next block of the same message (same key, same length of the chat)
    answer.text = `${a.tag}\n\nChecked: all green.`;
    expect(count('lead', items, [a], none)).toBe(0);
  });

  it('changes when an entry moves or a thread merges, though the chat did not grow', () => {
    const count = createUnansweredCounter();
    const items = [ask('a', 'u1'), ask('b', 'u2')];
    const threads = [thread('a'), thread('b')];
    expect(count('lead', items, threads, none)).toBe(2);
    expect(count('lead', items, threads, { entries: { u2: 'a' }, merged: {} })).toBe(1);
    expect(count('lead', items, threads, { entries: {}, merged: { b: 'a' } })).toBe(1);
  });

  it('keeps the counts of two orchestrators apart', () => {
    const count = createUnansweredCounter();
    const items = [ask('a', 'u1')];
    expect(count('one', items, [thread('a')], none)).toBe(1);
    expect(count('two', items, [thread('a', { closed: true })], none)).toBe(0);
    expect(count('one', items, [thread('a')], none)).toBe(1);
  });
});

describe('an answer that holds only the routing tag', () => {
  const TAG = '[Thread: Shop · Login]';
  const threads = [{ id: 't1', tag: TAG, agents: [], createdAt: T0, closed: false, commands: [] }];
  const ask = { kind: 'user', key: 'u1', text: `${TAG}\nPlease check`, ts: T0 + 1 };
  const answer = (key, text) => ({
    kind: 'answer',
    key,
    text,
    first: text.trimStart(),
    ts: T0 + 2,
  });
  const none = { entries: {}, merged: {} };

  it('is no answer: not an entry, and the thread stays unanswered', () => {
    const items = [ask, answer('a1', `${TAG}\n`)];
    const entries = routedEntries(items, threads, none);
    expect(entries.map((e) => e.key)).toEqual(['u1']);
    expect(unansweredThreads(entries, threads)).toBe(1);
  });

  it('still routes the answers that follow it into the thread', () => {
    const items = [ask, answer('a1', `${TAG}\n`), answer('a2', 'Checked, all green.')];
    expect(routeEntries(items, threads, none)).toEqual(['t1', 't1', 't1']);
    const entries = routedEntries(items, threads, none);
    expect(entries.map((e) => e.key)).toEqual(['u1', 'a2']);
    expect(unansweredThreads(entries, threads)).toBe(0);
  });

  it('an answer with text behind its tag is an answer', () => {
    const entries = routedEntries([ask, answer('a1', `${TAG}\nDone.`)], threads, none);
    expect(entries.map((e) => e.key)).toEqual(['u1', 'a1']);
    expect(unansweredThreads(entries, threads)).toBe(0);
  });
});
