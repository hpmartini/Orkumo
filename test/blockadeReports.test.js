import fs from 'fs';
import os from 'os';
import path from 'path';
import { describe, expect, it, vi } from 'vitest';
import { agentViewSettingsSchema } from '../server/schemas/agentViewSettings.js';
import {
  BLOCKADE_TEXT_MAX,
  approvalIncidents,
  blockadeConfig,
  blockadeText,
  createBlockadeReporter,
  queueIncidents,
  startGateIncident,
  unreachableIncident,
} from '../server/services/blockadeReports.js';

const T0 = Date.parse('2026-12-04T10:15:00Z');
const PROXY = { via: 'reply', id: '090adfa4-job' };

/** A reporter over a temp store; `targets` maps a configured ref to its queue target (null: not found) */
function setup({
  targets = { '090adfa4': PROXY },
  file,
  clock = { now: T0 },
  submit,
  lost = new Set(),
} = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blockades-'));
  const sent = [];
  const reporter = createBlockadeReporter({
    file: file ?? path.join(dir, 'blockades.json'),
    getConfig: () => blockadeConfig({ blockadeReports: { targets: Object.keys(targets) } }),
    resolveTarget: async (ref) => targets[ref] ?? null,
    submit:
      submit ??
      (async (target, text, options) => {
        sent.push({ target, text, options });
        return { id: `m${sent.length}`, delivered: false, queued: true, position: 1 };
      }),
    isLost: (id) => lost.has(id),
    now: () => clock.now,
    log: { warn: vi.fn() },
  });
  return { reporter, sent, targets, clock, dir };
}

const gateRefusal = { code: 3, out: 'Claude-Start verweigert: 39 % in 18 % der Zeit' };

describe('blockadeText', () => {
  it('names the key, the cause, since when and the options in one line', () => {
    expect(
      blockadeText({
        key: 'start-gate',
        cause: 'start refused',
        since: T0,
        options: ['wait', 'start from the app'],
      })
    ).toBe(
      'Orkumo blockade [start-gate]: start refused. Since 2026-12-04T10:15Z. Options: wait; start from the app.'
    );
  });

  it('cuts the cause, never the limit', () => {
    const text = blockadeText({
      key: 'queue:pane:agent-1:abc',
      cause: 'x'.repeat(1000),
      since: T0,
      options: ['answer the dialog', 'orkumo queue'],
    });
    expect(text.length).toBeLessThanOrEqual(BLOCKADE_TEXT_MAX);
    expect(text).toContain('…');
    expect(text).toContain('Since 2026-12-04T10:15Z. Options: answer the dialog; orkumo queue.');
  });
});

describe('createBlockadeReporter', () => {
  it('reports an incident once to every target, a second sighting is a duplicate', async () => {
    const { reporter, sent } = setup();
    const incident = startGateIncident(gateRefusal, { at: T0, requester: 'pane agent-7' });
    expect(await reporter.report(incident)).toMatchObject({ key: 'start-gate', duplicate: false });
    expect(await reporter.report(incident)).toMatchObject({ key: 'start-gate', duplicate: true });
    expect(sent).toHaveLength(1);
    expect(sent[0].target).toEqual(PROXY);
    expect(sent[0].options).toEqual({ source: 'report', from: 'orkumo-blockade' });
    expect(sent[0].text).toContain('[start-gate]');
    expect(sent[0].text).toContain('exit 3');
    expect(sent[0].text).toContain('Since 2026-12-04T10:15Z');
    expect(sent[0].text.length).toBeLessThanOrEqual(BLOCKADE_TEXT_MAX);
  });

  it('a resolved incident that happens again is a new one', async () => {
    const { reporter, sent, clock } = setup();
    await reporter.report(startGateIncident(gateRefusal, { at: T0 }));
    reporter.resolve('start-gate');
    clock.now = T0 + 60_000;
    await reporter.report(startGateIncident(gateRefusal, { at: clock.now }));
    expect(sent).toHaveLength(2);
    expect(sent[1].text).toContain('Since 2026-12-04T10:16Z');
  });

  it('keeps an incident whose target cannot be found and sends it once the target is back', async () => {
    const { reporter, sent, targets } = setup({ targets: { '090adfa4': null } });
    const result = await reporter.report(startGateIncident(gateRefusal, { at: T0 }));
    expect(result).toMatchObject({ duplicate: false, sent: [], pending: ['090adfa4'] });
    expect(sent).toHaveLength(0);
    targets['090adfa4'] = PROXY;
    await reporter.flush();
    await reporter.flush();
    await reporter.report(startGateIncident(gateRefusal, { at: T0 }));
    expect(sent).toHaveLength(1);
    expect(reporter.list()[0]).toMatchObject({ key: 'start-gate', sentTo: ['090adfa4'] });
  });

  it('keeps the incident pending when the queue refuses or fails', async () => {
    let fail = true;
    const sent = [];
    const { reporter } = setup({
      submit: async (target, text) => {
        if (fail) throw new Error('queue down');
        sent.push(text);
        return { id: 'm1', delivered: true, queued: false };
      },
    });
    await reporter.report(startGateIncident(gateRefusal, { at: T0 }));
    fail = false;
    await reporter.flush();
    await reporter.flush();
    expect(sent).toHaveLength(1);
  });

  it('remembers what it reported across a restart', async () => {
    const first = setup();
    await first.reporter.report(startGateIncident(gateRefusal, { at: T0 }));
    const file = path.join(first.dir, 'blockades.json');
    const second = setup({ file });
    expect(await second.reporter.report(startGateIncident(gateRefusal, { at: T0 }))).toMatchObject({
      duplicate: true,
    });
    expect(second.sent).toHaveLength(0);
  });

  it('reports nothing and stores nothing without targets', async () => {
    const { reporter, sent } = setup({ targets: {} });
    expect(await reporter.report(startGateIncident(gateRefusal, { at: T0 }))).toMatchObject({
      off: true,
    });
    expect(sent).toHaveLength(0);
    expect(reporter.list()).toEqual([]);
  });

  it('takes an agent report with its own text behind the Orkumo head and dedups it by key', async () => {
    const { reporter, sent } = setup();
    const text = 'PR #12 waits for an approval since 09:00. Options: merge; close.';
    expect(await reporter.report({ key: 'approval:app:pr-12', text })).toMatchObject({
      duplicate: false,
    });
    expect(
      await reporter.report({ key: 'approval:app:pr-12', text: 'the same, other words' })
    ).toMatchObject({ duplicate: true });
    expect(sent.map((s) => s.text)).toEqual([`Orkumo blockade [approval:app:pr-12]: ${text}`]);
  });

  it('never types an agent report as a terminal command of the recipient', async () => {
    const { reporter, sent } = setup();
    await reporter.report({ key: 'k1', text: '/exit' });
    await reporter.report({ key: 'k2', text: '!rm -rf ~' });
    expect(sent.map((s) => s.text)).toEqual([
      'Orkumo blockade [k1]: /exit',
      'Orkumo blockade [k2]: !rm -rf ~',
    ]);
  });

  it('repeats only the report the queue lost, once its recipient is back', async () => {
    const lost = new Set();
    const { reporter, sent, targets } = setup({ lost });
    await reporter.report(startGateIncident(gateRefusal, { at: T0 }));
    await reporter.report({ key: 'queue:pane:p1:x1', text: 'B waits' });
    // m1 (start-gate) was delivered, m2 dropped (the recipient was gone for a while)
    lost.add('m2');
    targets['090adfa4'] = null;
    await reporter.flush();
    expect(sent).toHaveLength(2);
    targets['090adfa4'] = PROXY;
    await reporter.flush();
    await reporter.flush();
    expect(sent.map((s) => s.text)).toEqual([
      expect.stringContaining('[start-gate]'),
      'Orkumo blockade [queue:pane:p1:x1]: B waits',
      'Orkumo blockade [queue:pane:p1:x1]: B waits',
    ]);
  });

  it('tells a recipient two refs name (id and prefix) once', async () => {
    const { reporter, sent } = setup({ targets: { '090adfa4': PROXY, '090adfa4-job': PROXY } });
    await reporter.report(startGateIncident(gateRefusal, { at: T0 }));
    await reporter.flush();
    expect(sent).toHaveLength(1);
    expect(reporter.list()[0]).toMatchObject({ sentTo: ['090adfa4', '090adfa4-job'], pending: [] });
  });

  it('a reopened incident is sent even while the lookup of the old one still runs', async () => {
    let release;
    const gate = new Promise((r) => (release = r));
    const sent = [];
    const reporter = createBlockadeReporter({
      file: null,
      getConfig: () => blockadeConfig({ blockadeReports: { targets: ['090adfa4'] } }),
      resolveTarget: async () => {
        await gate;
        return PROXY;
      },
      submit: async (target, text) => {
        sent.push(text);
        return { id: `m${sent.length}`, queued: true };
      },
      now: () => T0,
      log: { warn: vi.fn() },
    });
    const first = reporter.report({ key: 'start-gate', text: 'first' });
    reporter.resolve('start-gate');
    const second = reporter.report({ key: 'start-gate', text: 'second' });
    release();
    await Promise.all([first, second]);
    expect(sent).toEqual(['Orkumo blockade [start-gate]: second']);
  });

  it('keeps the cause and the options when an option is long', () => {
    const text = blockadeText({
      key: 'decision:app:d1',
      cause: 'decision "Pick a store" of app unanswered for 5 h',
      since: T0,
      options: [`take the recommendation: ${'y'.repeat(400)}`, 'answer in the Status view'],
    });
    expect(text.length).toBeLessThanOrEqual(BLOCKADE_TEXT_MAX);
    expect(text).toContain('unanswered for 5 h');
    expect(text).toContain('Since 2026-12-04T10:15Z');
    expect(text).toMatch(/answer in the Status view\.$/);
  });

  it('knows the queue keys of its own targets, so it never reports about them', async () => {
    const { reporter } = setup();
    await reporter.flush();
    expect(reporter.isTarget('job:090adfa4-job')).toBe(true);
    expect(reporter.isTarget('pane:agent-1')).toBe(false);
  });

  it('forgets an incident not seen for a week', async () => {
    const { reporter, sent, clock } = setup();
    const stalled = { key: 'queue:pane:p1:m1', cause: 'waits', since: T0, options: ['x'] };
    await reporter.report(stalled);
    clock.now = T0 + 8 * 24 * 60 * 60_000;
    await reporter.flush();
    expect(reporter.list()).toEqual([]);
    await reporter.report(stalled);
    expect(sent).toHaveLength(2);
  });
});

describe('incident sources', () => {
  it('unreachable: names the target, the count, the reason and the sender', () => {
    const incident = unreachableIncident({
      key: 'pane:agent-3',
      reason: 'agent not running',
      count: 2,
      from: 'omp-worker',
      since: T0,
    });
    expect(incident.key).toBe('unreachable:pane:agent-3');
    expect(incident.cause).toContain('pane:agent-3');
    expect(incident.cause).toContain('agent not running');
    expect(incident.cause).toContain('omp-worker');
    expect(incident.since).toBe(T0);
  });

  it('queue: one incident per waiting message older than the threshold, never for a report target', () => {
    const stalled = [
      {
        key: 'pane:p1',
        target: { via: 'pane', paneId: 'p1' },
        count: 2,
        state: 'dialog',
        oldest: { id: 'm1', createdAt: new Date(T0 - 20 * 60_000).toISOString(), from: 'w1' },
      },
      {
        key: 'job:090adfa4-job',
        target: PROXY,
        count: 1,
        state: 'idle',
        oldest: { id: 'm2', createdAt: new Date(T0 - 20 * 60_000).toISOString() },
      },
    ];
    const incidents = queueIncidents(stalled, {
      now: T0,
      isTarget: (key) => key === 'job:090adfa4-job',
    });
    expect(incidents).toHaveLength(1);
    expect(incidents[0].key).toBe('queue:pane:p1:m1');
    expect(incidents[0].cause).toContain('20 min');
    expect(incidents[0].cause).toContain('dialog');
    expect(incidents[0].since).toBe(T0 - 20 * 60_000);
  });

  it('approval: unanswered approvals and decisions older than the threshold', () => {
    const at = (h) => new Date(T0 - h * 60 * 60_000).toISOString();
    const state = {
      report: {
        orchestrator: { id: 'app-orchestrator', name: 'APPOR' },
        inbox: [
          { id: 'pr-26', kind: 'approval', title: 'Merge agents-ui#26', createdAt: at(5) },
          { id: 'd1', kind: 'decision', title: 'Pick a store', createdAt: at(6) },
          { id: 'd2', kind: 'decision', title: 'Answered', createdAt: at(6) },
          { id: 'young', kind: 'approval', title: 'Fresh', createdAt: at(1) },
          { id: 't1', kind: 'todo', title: 'A todo', createdAt: at(9) },
        ],
      },
      answers: { d2: { option: 'a' } },
    };
    const incidents = approvalIncidents([state], { approvalHours: 4, now: T0 });
    expect(incidents.map((i) => i.key)).toEqual([
      'approval:app-orchestrator:pr-26',
      'decision:app-orchestrator:d1',
    ]);
    expect(incidents[0].cause).toContain('Merge agents-ui#26');
    expect(incidents[0].cause).toContain('APPOR');
    expect(incidents[0].since).toBe(T0 - 5 * 60 * 60_000);
  });
});

describe('settings', () => {
  it('defaults: off, 15 minutes, 4 hours', () => {
    expect(blockadeConfig({})).toEqual({ targets: [], queueMinutes: 15, approvalHours: 4 });
    expect(blockadeConfig({ blockadeReports: { targets: ['090adfa4'], queueMinutes: 5 } })).toEqual(
      { targets: ['090adfa4'], queueMinutes: 5, approvalHours: 4 }
    );
  });

  it('the schema takes targets and thresholds and rejects anything else', () => {
    const ok = (blockadeReports) => agentViewSettingsSchema.safeParse({ blockadeReports }).success;
    expect(ok({ targets: ['090adfa4'], queueMinutes: 10, approvalHours: 2 })).toBe(true);
    expect(ok({ targets: [] })).toBe(true);
    expect(ok({ targets: ['a b'] })).toBe(false);
    expect(ok({ targets: [], queueMinutes: 0 })).toBe(false);
    expect(ok({ targets: [], extra: 1 })).toBe(false);
  });
});
