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
  job('090adfa4', 'General-Director', 'done', {
    respawnFlags: ['--settings', 'orchestrator.json', '--name', 'General-Director'],
  }),
  job('07bda86b', '🌐 ORCH: Website-Orchestrator', 'working'),
  job('4193990b', '🧭 APPOR: APP-Orchestrator', 'blocked'),
  job('13c54a91', 'main-orchestrator', 'blocked'),
  job('7867b46d', 'ENTK', 'blocked'),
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
    expect(sessionRole({ id: 'x', name: '🧭 APPOR: APP-Orchestrator' })).toBe('app-orchestrator');
    expect(
      sessionRole({ id: 'x', name: 'n', intent: 'Du bist … (Rolle: main-orchestrator) in' })
    ).toBe('main-orchestrator');
    expect(sessionRole({ id: 'x', name: 'ENTK' })).toBeNull();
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
    msg(1, 'OKTX', '4193990b', 'STATUS', 'orkumo-ohne-kontexte'),
    msg(2, 'OKTX', '4193990b', 'BLOCKER', 'OKTX', '2026-12-09T21:10:00.000Z'),
    msg(3, '4193990b', 'KOPF', 'AUFTRAG', 'orkumo-kopfbereich'),
    msg(4, 'KOPF', '4193990b', 'FERTIG', 'orkumo-kopfbereich', '2026-12-09T21:20:00.000Z'),
    msg(5, '7867b46d', '090adfa4', 'FERTIG', 'umbau-entkopplung'),
    msg(6, 'weck-probe-sender', 'b2e2611e', 'BLOCKER', 'probe'),
    msg(7, 'OLD', '07bda86b', 'FERTIG', 'old', '2026-12-07T10:00:00.000Z'),
  ];
  const processes = [
    {
      pid: 1,
      sessionId: '2a79e3e2-37b1-4873-bed0-a59f7bbd303c',
      name: 'UEBR',
      parent: '4193990b',
      startedAt: NOW - 600_000,
    },
  ];
  const subagents = {
    '2a79e3e2-37b1-4873-bed0-a59f7bbd303c': [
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
  const h = buildHierarchy({ sessions, messages, processes, subagents, now: NOW, host: 'mac' });
  const node = h.nodes[0];
  const domain = (id) => node.domains.find((d) => d.id === id);

  it('has one node with the coordinator and the domains of the role model, in its order', () => {
    expect(h.nodes).toHaveLength(1);
    expect(node.id).toBe('Node_0');
    expect(node.coordinator).toMatchObject({
      id: '090adfa4',
      name: 'General-Director',
      state: 'done',
    });
    expect(node.domains.map((d) => d.id)).toEqual(['website', 'app', 'main', null]);
    expect(domain('app').orchestrator).toMatchObject({
      id: '4193990b',
      state: 'blocked',
      attachId: '4193990b',
    });
  });

  it('puts workers under the orchestrator they report to, with name, state, topic', () => {
    const app = domain('app').workers;
    expect(app.map((w) => w.name)).toEqual(['UEBR', 'OKTX', 'KOPF']);
    expect(app.find((w) => w.name === 'OKTX')).toMatchObject({
      state: 'blocked',
      topic: 'orkumo-ohne-kontexte',
      startedAt: null,
    });
    expect(app.find((w) => w.name === 'KOPF')).toMatchObject({
      state: 'done',
      topic: 'orkumo-kopfbereich',
    });
  });

  it('marks claude -p workers as not openable and lists their sub-agents', () => {
    const uebr = domain('app').workers[0];
    expect(uebr).toMatchObject({
      kind: 'process',
      state: 'working',
      attachId: null,
      startedAt: NOW - 600_000,
    });
    expect(uebr.noPaneReason).toMatch(/claude -p/);
    expect(uebr.subagents).toHaveLength(2);
    expect(uebr.subagents).toEqual(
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
    expect(none.workers.map((w) => w.name)).toEqual(['ENTK']);
    expect(none.workers[0]).toMatchObject({ kind: 'session', attachId: '7867b46d' });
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
      '31851 Wed Dec  9 22:47:56 2026     /x/claude -p --settings w.json --session-id 2a79e3e2-37b1-4873-bed0-a59f7bbd303c --output-format json SECRET=s POSTFACH_ICH=UEBR POSTFACH_AUFTRAGGEBER=4193990b\n' +
        '1 Wed Dec  9 22:47:56 2026 /usr/bin/other\n'
    );
    expect(out).toEqual([
      {
        pid: 31851,
        sessionId: '2a79e3e2-37b1-4873-bed0-a59f7bbd303c',
        name: 'UEBR',
        parent: '4193990b',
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

  it('keeps the template order of the domain role files: website, app, main, then others', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rollen-'));
    for (const f of [
      'app-orchestrator.md',
      'zeta-orchestrator.md',
      'general-director.md',
      'main-orchestrator.md',
      'website-orchestrator.md',
    ])
      fs.writeFileSync(path.join(dir, f), '');
    expect(readDomainRoles({ MW_ROLLEN: dir })).toEqual([
      'website-orchestrator',
      'app-orchestrator',
      'main-orchestrator',
      'zeta-orchestrator',
    ]);
  });

  it('takes the env value, not a look-alike in the prompt arguments', () => {
    const [w] = parseWorkerProcesses(
      '7 Wed Dec  9 22:47:56 2026 /x/claude -p "be POSTFACH_ICH=FAKE" --session-id 2a79e3e2-37b1-4873-bed0-a59f7bbd303c POSTFACH_ICH=UEBR POSTFACH_AUFTRAGGEBER=4193990b\n'
    );
    expect(w.name).toBe('UEBR');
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
      'OKTX',
      '4193990b',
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
    expect(messages).toEqual([expect.objectContaining({ von: 'OKTX', typ: 'STATUS' })]);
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
