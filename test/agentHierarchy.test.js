import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  buildHierarchy,
  endedTurn,
  parseWorkerProcesses,
  openPostfach,
  readDomainRoles,
  readPostfach,
  readSubagents,
  sessionRole,
  sessionState,
} from '../server/services/agentHierarchy.js';

const NOW = Date.parse('2026-12-09T22:00:00Z');
const job = (id, name, state, extra = {}) => ({
  id,
  name,
  state,
  startedAt: NOW - 3_600_000,
  updatedAt: NOW - 60_000,
  sessionIds: [`${id}-0000-0000-0000-000000000000`],
  ...extra,
});
const msg = (id, von, an, typ, thema, ts = '2026-12-09T21:00:00.000Z') => ({
  id,
  ts,
  von,
  an,
  typ,
  thema,
});

const sessions = [
  job('c0000001', 'General-Director', 'done', {
    respawnFlags: ['--settings', 'orchestrator.json', '--name', 'General-Director'],
    detail: 'Plans the next release',
  }),
  job('d0000001', '🌐 Website-Orchestrator', 'working', {
    detail: '[from agent c0000001 "General-Director" via orkumo send] Review the landing copy',
  }),
  job('d0000002', '🧭 App-Orchestrator', 'blocked', { result: 'Release notes drafted' }),
  job('d0000003', 'ops-orchestrator', 'blocked'),
  job('e0000001', 'ALPHA', 'blocked'),
  job('aaaa0001', 'unrelated job', 'done'),
];

describe('sessionRole / sessionState', () => {
  it('reads the role from the lock, the start name, the name or "Rolle:" in the intent', () => {
    expect(sessionRole({ id: 'x1', name: 'renamed' }, { 'app-orchestrator': 'x1' })).toBe(
      'app-orchestrator'
    );
    expect(
      sessionRole({ id: 'x', respawnFlags: ['--name', 'General-Director'], name: 'other' })
    ).toBe('general-director');
    expect(sessionRole({ id: 'x', name: '🧭 App-Orchestrator' })).toBe('app-orchestrator');
    expect(
      sessionRole({ id: 'x', name: 'n', intent: 'Du bist … (Rolle: general-director) in' })
    ).toBe('general-director');
    expect(sessionRole({ id: 'x', name: 'ALPHA' })).toBeNull();
  });

  it('maps session states to working / blocked / done, else null', () => {
    expect(sessionState({ state: 'working' })).toBe('working');
    expect(sessionState({ state: 'blocked' })).toBe('blocked');
    expect(sessionState({ state: 'failed' })).toBe('done');
    expect(sessionState({ state: null })).toBeNull();
  });
});

describe('buildHierarchy', () => {
  const messages = [
    msg(1, 'BRAVO', 'd0000002', 'STATUS', 'demo-topic-b'),
    msg(2, 'BRAVO', 'd0000002', 'BLOCKER', 'BRAVO', '2026-12-09T21:10:00.000Z'),
    msg(3, 'd0000002', 'CHARLIE', 'AUFTRAG', 'demo-topic-c'),
    msg(4, 'CHARLIE', 'd0000002', 'FERTIG', 'demo-topic-c', '2026-12-09T21:20:00.000Z'),
    msg(5, 'e0000001', 'c0000001', 'FERTIG', 'demo-topic-a'),
    msg(8, 'c0000001', 'e0000001', 'AUFTRAG', 'demo-topic-a', '2026-12-09T21:30:00.000Z'),
    msg(6, 'weck-probe-sender', 'f0000001', 'BLOCKER', 'probe'),
    msg(7, 'OLD', 'd0000001', 'FERTIG', 'old', '2026-12-07T10:00:00.000Z'),
  ];
  const processes = [
    {
      pid: 1,
      sessionId: '00000000-0000-4000-8000-00000000000d',
      name: 'DELTA',
      parent: 'd0000002',
      startedAt: NOW - 600_000,
    },
  ];
  const subagents = {
    '00000000-0000-4000-8000-00000000000d': [
      {
        id: 'a1',
        description: 'Review round 1',
        agentType: 'mw:reviewer',
        startedAt: NOW - 120_000,
        updatedAt: NOW - 5_000,
        ended: false,
      },
      {
        id: 'a2',
        description: 'Silent one',
        agentType: 'Explore',
        startedAt: NOW - 7_200_000,
        updatedAt: NOW - 3_600_000,
        ended: false,
      },
    ],
  };
  const h = buildHierarchy({
    sessions,
    messages,
    processes,
    subagents,
    domainRoles: ['website-orchestrator', 'app-orchestrator', 'ops-orchestrator'],
    now: NOW,
    host: 'mac',
  });
  const node = h.nodes[0];
  const domain = (id) => node.domains.find((d) => d.id === id);

  it('has one node with the coordinator and the domains of the role model, in its order', () => {
    expect(h.nodes).toHaveLength(1);
    expect(node.id).toBe('Node_0');
    expect(node.coordinator).toMatchObject({
      id: 'c0000001',
      name: 'General-Director',
      state: 'done',
    });
    expect(node.domains.map((d) => d.id)).toEqual(['website', 'app', 'ops', null]);
    expect(domain('app').orchestrator).toMatchObject({
      id: 'd0000002',
      state: 'blocked',
      attachId: 'd0000002',
    });
  });

  it('puts workers under the orchestrator they report to, with name, state, topic', () => {
    const app = domain('app').workers;
    expect(app.map((w) => w.name)).toEqual(['DELTA', 'BRAVO', 'CHARLIE']);
    expect(app.find((w) => w.name === 'BRAVO')).toMatchObject({
      state: 'blocked',
      topic: 'demo-topic-b',
    });
    expect(app.find((w) => w.name === 'CHARLIE')).toMatchObject({
      state: 'done',
      topic: 'demo-topic-c',
    });
  });

  // GD finding (b): a worker without a session had "runtime unknown" although its Postfach messages date the job
  it('dates a Postfach-only job from its first message to its FERTIG', () => {
    const app = domain('app').workers;
    expect(app.find((w) => w.name === 'BRAVO')).toMatchObject({
      startedAt: Date.parse('2026-12-09T21:00:00.000Z'),
      endedAt: null, // blocked: still open
    });
    expect(app.find((w) => w.name === 'CHARLIE')).toMatchObject({
      startedAt: Date.parse('2026-12-09T21:00:00.000Z'),
      endedAt: Date.parse('2026-12-09T21:20:00.000Z'),
    });
  });

  // GD finding (a): the coordinator showed the topic of a job it had handed to a worker
  it("gives a role holder its session's own topic, not the topic of a job it handed out", () => {
    expect(node.coordinator.topic).toBe('Plans the next release');
    expect(domain('none')).toBeUndefined();
    expect(domain(null).workers[0].topic).toBe('demo-topic-a');
    // sender tag of a relayed message dropped; else the last result; else honest unknown
    expect(domain('website').orchestrator.topic).toBe('Review the landing copy');
    expect(domain('app').orchestrator.topic).toBe('Release notes drafted');
    expect(domain('ops').orchestrator.topic).toBeNull();
  });

  it('marks claude -p workers as not openable and lists their sub-agents', () => {
    const delta = domain('app').workers[0];
    expect(delta).toMatchObject({
      kind: 'process',
      state: 'working',
      attachId: null,
      startedAt: NOW - 600_000,
    });
    expect(delta.noPaneReason).toMatch(/claude -p/);
    expect(delta.subagents).toHaveLength(2);
    expect(delta.subagents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'Review round 1',
          topic: 'mw:reviewer',
          state: 'working',
          endedAt: null,
        }),
        // silent for an hour without an end marker: unknown, not guessed "done"
        expect.objectContaining({ name: 'Silent one', state: null, endedAt: null }),
      ])
    );
  });

  it('workers reporting straight to the coordinator go to "no domain"; probes and old ones are left out', () => {
    const none = domain(null);
    expect(none.workers.map((w) => w.name)).toEqual(['ALPHA']);
    expect(none.workers[0]).toMatchObject({ kind: 'session', attachId: 'e0000001' });
    const all = node.domains.flatMap((d) => d.workers.map((w) => w.name));
    expect(all).not.toContain('weck-probe-sender');
    expect(all).not.toContain('OLD');
  });

  it('shows no node without any role holder (no placeholder)', () => {
    expect(buildHierarchy({ sessions: [job('x', 'plain', 'working')], now: NOW }).nodes).toEqual(
      []
    );
  });
});

describe('readers', () => {
  it('parses only POSTFACH_ICH / POSTFACH_AUFTRAGGEBER of claude -p processes', () => {
    const out = parseWorkerProcesses(
      '4242 Wed Dec  9 22:47:56 2026     /x/claude -p --settings w.json --session-id 00000000-0000-4000-8000-00000000000d --output-format json SECRET=s POSTFACH_ICH=DELTA POSTFACH_AUFTRAGGEBER=d0000002\n' +
        '1 Wed Dec  9 22:47:56 2026 /usr/bin/other\n'
    );
    expect(out).toEqual([
      {
        pid: 4242,
        sessionId: '00000000-0000-4000-8000-00000000000d',
        name: 'DELTA',
        parent: 'd0000002',
        startedAt: expect.any(Number),
      },
    ]);
    expect(JSON.stringify(out)).not.toContain('SECRET');
  });

  it('a sub-agent ended on handback or end_turn', () => {
    expect(
      endedTurn(
        '{"type":"assistant","message":{"content":[{"type":"tool_use","name":"SubagentHandback"}]}}'
      )
    ).toBe(true);
    expect(endedTurn('{"type":"assistant","message":{"stop_reason":"end_turn"}}')).toBe(true);
    expect(
      endedTurn('{"type":"assistant","message":{"stop_reason":"tool_use"}}\n{"type":"user"}')
    ).toBe(false);
  });

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-map-'));
  afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it('keeps the template order of the domain role files: website, app, then others by name', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rollen-'));
    for (const f of [
      'app-orchestrator.md',
      'zeta-orchestrator.md',
      'ops-orchestrator.md',
      'website-orchestrator.md',
    ])
      fs.writeFileSync(path.join(dir, f), '');
    expect(readDomainRoles({ MW_ROLLEN: dir })).toEqual([
      'website-orchestrator',
      'app-orchestrator',
      'ops-orchestrator',
      'zeta-orchestrator',
    ]);
  });

  it('takes the env value, not a look-alike in the prompt arguments', () => {
    const [w] = parseWorkerProcesses(
      '7 Wed Dec  9 22:47:56 2026 /x/claude -p "be POSTFACH_ICH=FAKE" --session-id 00000000-0000-4000-8000-00000000000d POSTFACH_ICH=DELTA POSTFACH_AUFTRAGGEBER=d0000002\n'
    );
    expect(w.name).toBe('DELTA');
  });

  it('reads sub-agents from <projects>/<slug>/<sid>/subagents', () => {
    const dir = path.join(tmp, 'projects', '-slug', 'sid-1', 'subagents');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'agent-abc.meta.json'),
      JSON.stringify({ agentType: 'mw:reviewer', description: 'Review' })
    );
    fs.writeFileSync(
      path.join(dir, 'agent-abc.jsonl'),
      '{"type":"user","timestamp":"2026-12-09T21:00:00.000Z"}\n{"type":"assistant","message":{"stop_reason":"end_turn"}}\n'
    );
    const out = readSubagents(['sid-1', 'sid-2'], path.join(tmp, 'projects'));
    expect(out['sid-1']).toEqual([
      expect.objectContaining({
        id: 'abc',
        description: 'Review',
        agentType: 'mw:reviewer',
        ended: true,
        startedAt: Date.parse('2026-12-09T21:00:00.000Z'),
      }),
    ]);
    expect(out['sid-2']).toBeUndefined();
  });

  // AC-5: the Postfach DB is opened read-only; its files are byte-identical afterwards
  it('reads the Postfach DB without changing it (checksum before = after)', async () => {
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
    const db = path.join(tmp, 'postfach.db');
    const w = new DatabaseSync(db);
    w.exec('PRAGMA journal_mode=WAL');
    w.exec(`CREATE TABLE nachricht(id INTEGER PRIMARY KEY, ts TEXT NOT NULL, von TEXT NOT NULL, an TEXT NOT NULL,
      typ TEXT NOT NULL, thema TEXT NOT NULL DEFAULT '', text TEXT NOT NULL, zugestellt TEXT, quittiert TEXT)`);
    w.prepare('INSERT INTO nachricht(ts, von, an, typ, thema, text) VALUES (?,?,?,?,?,?)').run(
      '2026-12-09T21:00:00.000Z',
      'BRAVO',
      'd0000002',
      'STATUS',
      't',
      'x'
    );
    w.close();
    // data = the DB file plus its WAL (absent = empty); -shm is SQLite's shared-memory index that every reader maps
    const read = (f) =>
      fs.existsSync(path.join(tmp, f)) ? fs.readFileSync(path.join(tmp, f)) : Buffer.alloc(0);
    const sum = () =>
      ['postfach.db', 'postfach.db-wal']
        .map((f) => `${f}:${crypto.createHash('sha256').update(read(f)).digest('hex')}`)
        .join(',');
    const before = sum();
    const { messages, status } = await readPostfach(db);
    expect(status).toBe('ok');
    expect(messages).toEqual([expect.objectContaining({ von: 'BRAVO', typ: 'STATUS' })]);
    expect(sum()).toBe(before);
    const ro = openPostfach(db);
    expect(() => ro.exec("UPDATE nachricht SET quittiert = 'x'")).toThrow(/readonly/);
    ro.close();
    expect(sum()).toBe(before);
  });

  it('missing Postfach DB is reported, not created', async () => {
    const db = path.join(tmp, 'none', 'postfach.db');
    expect(await readPostfach(db)).toEqual({ messages: [], status: 'missing' });
    expect(fs.existsSync(path.dirname(db))).toBe(false);
  });
});
