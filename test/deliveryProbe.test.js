import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

// node-pty is a native module - keep it out of the unit test
vi.mock('node-pty', () => ({ spawn: vi.fn() }));

const { createDeliveryProbe } = await import('../server/services/deliveryProbe.js');
const { IDLE_STOPS } = await import('../server/services/ompSessions.js');
const { isTurnActive } = await import('../server/services/agentService.js');

const NOW = 1_700_000_000_000;
const PANE = { via: 'pane', paneId: 'p1' };
const JOB = { via: 'reply', id: 'job1' };

let root;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'delivery-probe-'));
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

/** A transcript file with the given records, one JSON line each */
const transcript = (name, records = []) => {
  const file = path.join(root, name);
  fs.writeFileSync(file, records.map((r) => `${JSON.stringify(r)}\n`).join(''));
  return file;
};

/** Appends records to a transcript (a harness writes its records line by line) */
const append = (file, records) =>
  fs.appendFileSync(file, records.map((r) => `${JSON.stringify(r)}\n`).join(''));

/** Claude's turn-end marker (research §5.4) */
const turnEnd = () => ({ type: 'system', subtype: 'turn_duration', durationMs: 1234 });
/** An omp assistant message with the given stop reason (research §5.4) */
const ompAssistant = (stopReason) => ({
  type: 'message',
  message: { role: 'assistant', stopReason, content: [] },
});
/** An omp user message that steered into the running turn (research §0) */
const ompSteering = () => ({
  type: 'message',
  message: { role: 'user', content: 'mitten im Turn', steering: true },
});

const claudeRow = (over = {}) => ({
  id: 'interactive-1',
  kind: 'interactive',
  paneId: 'p1',
  sessionId: 'sid-a',
  cwd: '/tmp/p1',
  pid: 11,
  status: 'idle',
  waitingFor: null,
  ...over,
});

const ompRow = (over = {}) => ({
  id: 'omp-1',
  kind: 'interactive',
  ptyCommand: 'omp',
  paneId: 'p1',
  sessionId: 'sid-omp',
  cwd: '/tmp/p1',
  pid: 12,
  status: 'idle',
  waitingFor: null,
  displayState: 'idle',
  ...over,
});

const jobRow = (over = {}) => ({
  id: 'job1',
  kind: 'background',
  sessionId: 'sid-job',
  cwd: '/tmp/job',
  pid: 4242,
  status: 'idle',
  state: 'working',
  tempo: null,
  waitingFor: null,
  ...over,
});

const pty = (paneId, over = {}) => ({
  id: `agent-${paneId}-1700000000000`,
  pid: 99,
  createdAt: 1,
  outputAt: null,
  ...over,
});

/**
 * A probe with fakes: the rows and the PTYs are read on every probe, so a test can change them
 * between two probes.
 */
function setup({ rows = [], ptys = [], locate = () => null, listRows, now = () => NOW } = {}) {
  const state = { rows, ptys };
  const probe = createDeliveryProbe({
    listRows: listRows ?? (async () => state.rows),
    ptySessions: () => state.ptys,
    locate,
    now,
  });
  return { probe, state };
}

/** The file access of the probe, wrapped so that a test can see what was read */
function spyFileAccess() {
  const reads = [];
  const statFile = async (file) => {
    const stat = await fs.promises.stat(file);
    return { size: stat.size, ino: stat.ino };
  };
  const readRange = async (file, offset, length) => {
    reads.push({ file, offset, length });
    const handle = await fs.promises.open(file, 'r');
    try {
      const buffer = Buffer.alloc(length);
      const { bytesRead } = await handle.read(buffer, 0, length, offset);
      return buffer.subarray(0, bytesRead);
    } finally {
      await handle.close();
    }
  };
  return { reads, statFile, readRange };
}

describe('deliveryProbe - pane', () => {
  it('reports a running pane, the busy state of its Claude row and its finished turns', async () => {
    const file = transcript('claude.jsonl', [turnEnd()]);
    const { probe, state } = setup({
      rows: [claudeRow({ status: 'busy' })],
      ptys: [pty('p1')],
      locate: () => file,
    });

    expect(await probe(PANE)).toEqual({
      running: true,
      busy: true,
      dialog: false,
      turns: 1,
    });

    // the turn ended and the next one is recorded
    state.rows[0].status = 'idle';
    append(file, [turnEnd()]);

    expect(await probe(PANE)).toEqual({
      running: true,
      busy: false,
      dialog: false,
      turns: 2,
    });
  });

  it('counts a Claude turn only when its record is complete', async () => {
    const file = transcript('claude.jsonl', [turnEnd()]);
    const { probe } = setup({
      rows: [claudeRow()],
      ptys: [pty('p1')],
      locate: () => file,
    });

    expect((await probe(PANE)).turns).toBe(1);

    // a record that is only half written is no turn yet
    const line = `${JSON.stringify(turnEnd())}\n`;
    fs.appendFileSync(file, line.slice(0, 20));
    expect((await probe(PANE)).turns).toBe(1);

    fs.appendFileSync(file, line.slice(20));
    expect((await probe(PANE)).turns).toBe(2);
  });

  it('reads only the bytes the transcript grew by', async () => {
    const file = transcript('claude.jsonl', [turnEnd()]);
    const { reads, statFile, readRange } = spyFileAccess();
    const probe = createDeliveryProbe({
      listRows: async () => [claudeRow()],
      ptySessions: () => [pty('p1')],
      locate: () => file,
      now: () => NOW,
      statFile,
      readRange,
    });

    expect((await probe(PANE)).turns).toBe(1);
    const first = fs.statSync(file).size;
    expect(reads).toHaveLength(1);
    expect(reads[0]).toMatchObject({ offset: 0, length: first });

    append(file, [turnEnd()]);
    expect((await probe(PANE)).turns).toBe(2);
    const second = fs.statSync(file).size;
    expect(reads).toHaveLength(2);
    expect(reads[1]).toMatchObject({ offset: first, length: second - first });
  });

  it('counts an omp turn only when the assistant stopped', async () => {
    const file = transcript('omp.jsonl', [ompSteering(), ompAssistant('toolUse')]);
    const { probe, state } = setup({
      rows: [ompRow({ status: 'busy', displayState: 'working' })],
      ptys: [pty('p1')],
      locate: () => file,
    });

    const first = await probe(PANE);
    expect(first).toEqual({ running: true, busy: true, dialog: false, turns: 0 });

    append(file, [ompAssistant('stop')]);
    expect((await probe(PANE)).turns).toBe(1);

    // an omp turn that was steered into runs on, its stop reason counts once
    state.rows[0].status = 'idle';
    state.rows[0].displayState = 'idle';
    append(file, [ompSteering(), ompAssistant('stop')]);
    expect((await probe(PANE)).turns).toBe(2);
  });

  it('counts every stop reason of ompSessions.IDLE_STOPS as a turn end', async () => {
    // the probe shares the set with ompSessions, so a new stop reason counts in both places
    for (const stopReason of IDLE_STOPS) {
      const file = transcript(`omp-${stopReason}.jsonl`, [ompAssistant(stopReason)]);
      const { probe } = setup({
        rows: [ompRow()],
        ptys: [pty('p1')],
        locate: () => file,
      });

      expect((await probe(PANE)).turns).toBe(1);
    }
  });

  it('reports a dialog for a Claude permission prompt', async () => {
    const { probe } = setup({
      rows: [claudeRow({ status: 'waiting', waitingFor: 'permission prompt' })],
      ptys: [pty('p1')],
    });

    expect(await probe(PANE)).toEqual({
      running: true,
      busy: false,
      dialog: true,
      turns: null,
    });
  });

  it('reports a dialog for an omp ask', async () => {
    const { probe } = setup({
      rows: [ompRow({ status: 'waiting', waitingFor: 'ask', displayState: 'needs-input' })],
      ptys: [pty('p1')],
    });

    expect(await probe(PANE)).toEqual({
      running: true,
      busy: false,
      dialog: true,
      turns: null,
    });
  });

  it('counts a pane without a known harness as busy while its terminal prints', async () => {
    const { probe, state } = setup({ rows: [], ptys: [pty('p9', { outputAt: NOW - 500 })] });

    expect(await probe({ via: 'pane', paneId: 'p9' })).toEqual({
      running: true,
      busy: true,
      dialog: false,
      turns: null,
    });

    // quiet for more than three seconds: no turn
    state.ptys[0].outputAt = NOW - 5000;
    expect((await probe({ via: 'pane', paneId: 'p9' })).busy).toBe(false);
  });

  it('keeps the turn count monotonic when the agent starts a new session', async () => {
    const first = transcript('first.jsonl', [turnEnd(), turnEnd()]);
    const second = transcript('second.jsonl', [turnEnd()]);
    const { probe, state } = setup({
      rows: [claudeRow({ sessionId: 'sid-a' })],
      ptys: [pty('p1')],
      locate: (harness, sessionId) => (sessionId === 'sid-a' ? first : second),
    });

    expect((await probe(PANE)).turns).toBe(2);

    // /clear: the pane runs a new session with a new transcript
    state.rows[0].sessionId = 'sid-b';
    expect((await probe(PANE)).turns).toBe(3);
  });

  it('reports a pane without a PTY as not running', async () => {
    const { probe } = setup({ rows: [claudeRow()], ptys: [] });

    expect(await probe(PANE)).toEqual({
      running: false,
      busy: false,
      dialog: false,
      turns: null,
    });
  });

  it('does not take the PTY of another pane', async () => {
    const { probe } = setup({ rows: [], ptys: [pty('other', { outputAt: NOW })] });

    expect((await probe(PANE)).running).toBe(false);
  });

  it('survives a failing row listing', async () => {
    const probe = createDeliveryProbe({
      listRows: async () => {
        throw new Error('no agents');
      },
      ptySessions: () => [pty('p1')],
      locate: () => null,
      now: () => NOW,
    });

    expect(await probe(PANE)).toEqual({
      running: true,
      busy: false,
      dialog: false,
      turns: null,
    });
  });
});

describe('deliveryProbe - background job', () => {
  it('reads the state of a job from its row and its transcript', async () => {
    const file = transcript('job.jsonl', [turnEnd()]);
    const { probe } = setup({
      rows: [jobRow({ status: 'busy', tempo: 'active' })],
      locate: () => file,
    });

    expect(await probe(JOB)).toEqual({
      running: true,
      busy: true,
      dialog: false,
      turns: 1,
    });
  });

  it('reports a job that finished its turn as not busy', async () => {
    const { probe } = setup({
      rows: [jobRow({ status: 'busy', tempo: 'idle' })],
      locate: () => null,
    });

    expect((await probe(JOB)).busy).toBe(false);
  });

  it('reports a job whose state is done as not busy', async () => {
    const { probe } = setup({
      rows: [jobRow({ status: 'busy', state: 'done' })],
      locate: () => null,
    });

    expect((await probe(JOB)).busy).toBe(false);
  });

  it('reports a job without a process as not running', async () => {
    const { probe } = setup({ rows: [jobRow({ pid: null })], locate: () => null });

    expect(await probe(JOB)).toEqual({
      running: false,
      busy: false,
      dialog: false,
      turns: null,
    });
  });

  it('agrees with agentService.isTurnActive about a busy job', async () => {
    const cases = [
      { status: 'busy', tempo: 'active', state: 'working' },
      { status: 'busy', tempo: 'idle', state: 'working' },
      { status: 'busy', tempo: null, state: 'working' },
      { status: 'busy', tempo: null, state: 'done' },
      { status: 'idle', tempo: null, state: 'working' },
    ];
    for (const over of cases) {
      const row = jobRow(over);
      const { probe } = setup({ rows: [row], locate: () => null });

      expect((await probe(JOB)).busy).toBe(isTurnActive(row, row.state));
    }
  });

  it('reports no dialog for a job that waits for no answer', async () => {
    const { probe } = setup({
      rows: [jobRow({ status: 'waiting', waitingFor: null })],
      locate: () => null,
    });

    expect((await probe(JOB)).dialog).toBe(false);
  });
});
