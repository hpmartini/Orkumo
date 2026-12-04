import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

// node-pty is a native module - keep it out of the unit test
vi.mock('node-pty', () => ({ spawn: vi.fn() }));

const { createDeliveryProbe, createRowLister } =
  await import('../server/services/deliveryProbe.js');
const { IDLE_STOPS, listOmpSessions } = await import('../server/services/ompSessions.js');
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
/** Claude's stop hook: a short turn writes this and no turn_duration (research §5.4) */
const stopHook = () => ({ type: 'system', subtype: 'stop_hook_summary', hookCount: 1 });
/** A Claude record that ran a turn: the prompt or the answer of the agent */
const claudeActivity = () => ({ type: 'assistant', message: { role: 'assistant', content: [] } });
/** The record of a turn that was stopped with Esc: Claude writes no end marker then (N1) */
const interrupted = () => ({
  type: 'user',
  message: { role: 'user', content: '[Request interrupted by user]' },
});
/** A prompt that only quotes the interrupt marker: it starts a turn, it ends none (S3) */
const quotedInterrupt = () => ({
  type: 'user',
  message: { role: 'user', content: 'schau nach: [Request interrupted by user]' },
});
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

/**
 * A PTY session as `getAllPtySessions` returns it: the command it runs (`shell`) names the
 * harness of a pane whose row is missing (R1).
 */
const pty = (paneId, over = {}) => ({
  id: `agent-${paneId}-1700000000000`,
  cwd: '/tmp/p1',
  pid: 99,
  createdAt: 1,
  outputAt: null,
  paneEnvSet: true,
  shell: null,
  ...over,
});

/**
 * A probe with fakes: the rows and the PTYs are read on every probe, so a test can change them
 * between two probes.
 */
function setup({
  rows = [],
  missing = [],
  ptys = [],
  locate = () => null,
  listRows,
  now = () => NOW,
  paneHasAgentPty,
} = {}) {
  const state = { rows, ptys };
  const probe = createDeliveryProbe({
    listRows: listRows ?? (async () => ({ rows: state.rows, missing })),
    ptySessions: () => state.ptys,
    paneHasAgentPty,
    locate,
    now,
    // the rows are read on every probe, so a test can change them between two probes
    rowsCacheMs: 0,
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
    const file = transcript('claude.jsonl', [claudeActivity(), turnEnd()]);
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
    append(file, [claudeActivity(), turnEnd()]);

    expect(await probe(PANE)).toEqual({
      running: true,
      busy: false,
      dialog: false,
      turns: 2,
    });
  });

  it('counts a short turn that writes no turn duration', async () => {
    // a short turn ends with the stop hooks - the counter must see it too (research §5.4)
    const file = transcript('claude.jsonl', [claudeActivity(), stopHook()]);
    const { probe } = setup({
      rows: [claudeRow()],
      ptys: [pty('p1')],
      locate: () => file,
    });

    expect((await probe(PANE)).turns).toBe(1);
  });

  it('counts a turn once when it writes the stop hook and the turn duration', async () => {
    const file = transcript('claude.jsonl', [claudeActivity(), stopHook(), turnEnd()]);
    const { probe } = setup({
      rows: [claudeRow()],
      ptys: [pty('p1')],
      locate: () => file,
    });

    expect((await probe(PANE)).turns).toBe(1);
  });

  it('counts a Claude turn only when its record is complete', async () => {
    const file = transcript('claude.jsonl', [claudeActivity(), turnEnd()]);
    const { probe } = setup({
      rows: [claudeRow()],
      ptys: [pty('p1')],
      locate: () => file,
    });

    expect((await probe(PANE)).turns).toBe(1);

    // a record that is only half written is no turn yet
    append(file, [claudeActivity()]);
    const line = `${JSON.stringify(turnEnd())}\n`;
    fs.appendFileSync(file, line.slice(0, 20));
    expect((await probe(PANE)).turns).toBe(1);

    fs.appendFileSync(file, line.slice(20));
    expect((await probe(PANE)).turns).toBe(2);
  });

  it('N1: counts an interrupted turn as a turn end', async () => {
    // a turn that was stopped with Esc writes no end marker (Claude skips the stop hooks): the
    // interrupt record itself is the end of the turn
    const file = transcript('claude.jsonl', [claudeActivity(), interrupted()]);
    const { probe } = setup({
      rows: [claudeRow()],
      ptys: [pty('p1')],
      locate: () => file,
    });

    expect((await probe(PANE)).turns).toBe(1);
  });

  it('S3: counts only a record that starts with the interrupt marker', async () => {
    // a prompt that quotes the marker is a prompt, not the end of a turn
    const file = transcript('claude.jsonl', [claudeActivity(), quotedInterrupt()]);
    const { probe } = setup({
      rows: [claudeRow()],
      ptys: [pty('p1')],
      locate: () => file,
    });

    expect((await probe(PANE)).turns).toBe(0);
  });

  it('reads only the bytes the transcript grew by', async () => {
    const file = transcript('claude.jsonl', [claudeActivity(), turnEnd()]);
    const { reads, statFile, readRange } = spyFileAccess();
    const probe = createDeliveryProbe({
      listRows: async () => ({ rows: [claudeRow()] }),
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

    append(file, [claudeActivity(), turnEnd()]);
    expect((await probe(PANE)).turns).toBe(2);
    const second = fs.statSync(file).size;
    expect(reads).toHaveLength(2);
    expect(reads[1]).toMatchObject({ offset: first, length: second - first });
  });

  it('reads a big transcript in chunks', async () => {
    // a transcript of hundreds of megabytes must not be read and parsed in one piece
    const file = path.join(root, 'big.jsonl');
    const filler = `${JSON.stringify(claudeActivity())}\n`;
    fs.writeFileSync(file, filler.repeat(20000));
    const { reads, statFile, readRange } = spyFileAccess();
    const probe = createDeliveryProbe({
      listRows: async () => ({ rows: [claudeRow()] }),
      ptySessions: () => [pty('p1')],
      locate: () => file,
      now: () => NOW,
      statFile,
      readRange,
    });

    await probe(PANE);

    const size = fs.statSync(file).size;
    expect(size).toBeGreaterThan(1024 * 1024);
    expect(reads).toHaveLength(2);
    expect(reads[0]).toMatchObject({ offset: 0, length: 1024 * 1024 });
    expect(reads[1]).toMatchObject({ offset: 1024 * 1024, length: size - 1024 * 1024 });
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

  it('counts a Claude row whose turn ended as not busy', async () => {
    // the status stays `busy` while a background task outlives the turn - `turn` tells the two
    // apart (feat/threads-status-redesign)
    const { probe } = setup({
      rows: [claudeRow({ status: 'busy', turn: 'idle' })],
      ptys: [pty('p1')],
    });

    expect((await probe(PANE)).busy).toBe(false);
  });

  it('counts a Claude row whose turn runs as busy', async () => {
    const { probe } = setup({
      rows: [claudeRow({ status: 'busy', turn: 'active' })],
      ptys: [pty('p1')],
    });

    expect((await probe(PANE)).busy).toBe(true);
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
    const first = transcript('first.jsonl', [
      claudeActivity(),
      turnEnd(),
      claudeActivity(),
      turnEnd(),
    ]);
    const second = transcript('second.jsonl', [claudeActivity(), turnEnd()]);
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

  it('fails when the row listing fails', async () => {
    // a broken listing is no row: the probe must fail, so the queue keeps the messages and tries
    // again instead of typing them into a target it cannot see
    const probe = createDeliveryProbe({
      listRows: async () => {
        throw new Error('no agents');
      },
      ptySessions: () => [pty('p1')],
      locate: () => null,
      now: () => NOW,
    });

    await expect(probe(PANE)).rejects.toThrow('no agents');
  });

  it('counts a pane whose row is missing as working when its terminal runs a known harness', async () => {
    // the row of the pane is not listed: the state of the agent is unknown, so it counts as
    // working - a text would answer a dialog we cannot see
    const { probe } = setup({
      rows: [],
      ptys: [pty('p1', { shell: '/usr/local/bin/claude' })],
    });

    expect(await probe(PANE)).toEqual({
      running: true,
      busy: true,
      dialog: false,
      turns: null,
    });
  });

  it('counts a pane whose row is missing as working when its terminal runs omp', async () => {
    const { probe } = setup({
      rows: [],
      ptys: [pty('p1', { shell: '/usr/local/bin/omp' })],
    });

    expect((await probe(PANE)).busy).toBe(true);
  });

  it('R1: counts a pane of an unknown harness as busy while its terminal prints', async () => {
    // a pi pane has no row and no harness we can read: its terminal says whether it works
    const { probe, state } = setup({
      rows: [],
      ptys: [pty('p9', { shell: '/usr/local/bin/pi', outputAt: NOW - 500 })],
    });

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

  it('R1: counts a pane without an agent terminal as idle when its row is missing', async () => {
    // without an agent terminal there is nothing to type into: the quiet terminal says nothing
    const { probe } = setup({
      rows: [],
      ptys: [pty('p1', { outputAt: NOW - 5000 })],
      paneHasAgentPty: () => false,
    });

    expect((await probe(PANE)).busy).toBe(false);
  });

  it('reports a pane without an agent terminal as not running', async () => {
    // the server types into the held agent PTY of the pane, not into any terminal with its name
    const { probe } = setup({
      rows: [claudeRow()],
      ptys: [pty('p1')],
      paneHasAgentPty: () => false,
    });

    expect((await probe(PANE)).running).toBe(false);
  });

  it('reports a pane with an agent terminal as running', async () => {
    const { probe } = setup({
      rows: [claudeRow()],
      ptys: [],
      paneHasAgentPty: () => true,
    });

    expect((await probe(PANE)).running).toBe(true);
  });

  it('S2: keeps the listed rows for the TTL', async () => {
    // the listing spawns the Claude CLI: it must not run for every target and every second
    let calls = 0;
    let at = NOW;
    const probe = createDeliveryProbe({
      listRows: async () => {
        calls += 1;
        return { rows: [] };
      },
      ptySessions: () => [],
      locate: () => null,
      now: () => at,
    });

    await probe(PANE);
    await probe(PANE);
    expect(calls).toBe(1);

    // the rows are as old as the last refresh of the watcher (2.5 s): they are reused that long
    at += 2500;
    await probe(PANE);
    expect(calls).toBe(2);
  });

  it('S1: fails for a pane of Claude whose rows the listing lacks', async () => {
    // the listing failed: the state of the pane cannot be read, so the probe fails - the queue
    // keeps the messages instead of typing them into an agent it cannot see
    const { probe } = setup({
      rows: [],
      missing: ['claude'],
      ptys: [pty('p1', { shell: '/usr/local/bin/claude' })],
    });

    await expect(probe(PANE)).rejects.toThrow('the claude rows are missing');
  });

  it('S1: reads an omp pane whose rows the listing has', async () => {
    // the omp rows are listed apart: they are there, so the state of the pane can be read
    const { probe } = setup({
      rows: [ompRow()],
      missing: ['claude'],
      ptys: [pty('p1', { shell: '/usr/local/bin/omp' })],
    });

    expect(await probe(PANE)).toEqual({
      running: true,
      busy: false,
      dialog: false,
      turns: null,
    });
  });

  it('S1: reads a pi pane whose rows no listing names', async () => {
    // no listing names a pi pane: its state comes from its terminal, the failed listing is none
    // of its business
    const { probe } = setup({
      rows: [],
      missing: ['claude'],
      ptys: [pty('p9', { shell: '/usr/local/bin/pi', outputAt: NOW - 5000 })],
    });

    expect((await probe({ via: 'pane', paneId: 'p9' })).busy).toBe(false);
  });
});

describe('deliveryProbe - background job', () => {
  it('reads the state of a job from its row and its transcript', async () => {
    const file = transcript('job.jsonl', [claudeActivity(), turnEnd()]);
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

  it('reports a job that asks for permission as a dialog', async () => {
    // the asking tool call keeps the turn active, so the job is busy and waits for an answer
    const { probe } = setup({
      rows: [
        jobRow({
          status: 'busy',
          state: 'blocked',
          tempo: 'active',
          waitingFor: 'permission prompt',
        }),
      ],
      locate: () => null,
    });

    const result = await probe(JOB);
    expect(result.dialog).toBe(true);
    expect(result.busy).toBe(true);
  });

  it('keeps a job that asks for an answer busy: its turn is still open', async () => {
    // the job names no dialog, so only the busy flag holds its messages: the turn that waits for
    // the answer is not over, so the queue must not type into it
    const { probe } = setup({
      rows: [jobRow({ status: 'busy', state: 'blocked', tempo: 'active' })],
      locate: () => null,
    });

    const result = await probe(JOB);
    expect(result.dialog).toBe(false);
    expect(result.busy).toBe(true);
  });

  it('reports a job that asks for an answer but ended its turn as not busy', async () => {
    // the transcript says the turn ended: the job runs no turn, so a message may go in
    const { probe } = setup({
      rows: [
        jobRow({
          status: 'busy',
          state: 'blocked',
          tempo: 'active',
          waitingFor: 'permission prompt',
          turn: 'idle',
        }),
      ],
      locate: () => null,
    });

    expect((await probe(JOB)).busy).toBe(false);
  });

  it('reports a blocked job idle at its prompt as not busy, so a reply reaches it', async () => {
    // a blocked job whose listing row has no `turn` and an idle status waits at its prompt
    const { probe } = setup({
      rows: [jobRow({ status: 'idle', state: 'blocked' })],
      locate: () => null,
    });

    const result = await probe(JOB);
    expect(result.busy).toBe(false);
    expect(result.dialog).toBe(false);
  });

  it('keeps the dialog of an idle blocked job gated on its own', async () => {
    const { probe } = setup({
      rows: [jobRow({ status: 'idle', state: 'blocked', waitingFor: 'permission prompt' })],
      locate: () => null,
    });

    expect((await probe(JOB)).dialog).toBe(true);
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

  it('S1: fails for a job whose rows the listing lacks', async () => {
    // the job runs, but its listing failed: the probe fails, so the queue keeps the message
    // instead of dropping it as a dead agent
    const { probe } = setup({ rows: [], missing: ['claude'], locate: () => null });

    await expect(probe(JOB)).rejects.toThrow('the claude rows are missing');
  });
});

describe('the rows of the delivery probe (N3)', () => {
  it('lists the omp rows when the full listing fails and names the missing half', async () => {
    // a Claude CLI that is missing must not blind the omp panes - but the Claude rows are
    // missing then, and nothing can be said about a Claude target (review S1)
    const lister = createRowLister({
      listAll: async () => {
        throw new Error('Claude Code CLI not found');
      },
      listOmp: async () => [ompRow()],
    });

    expect(await lister()).toEqual({ rows: [ompRow()], missing: ['claude'] });
  });

  it('takes the rows of the full listing when it works', async () => {
    const lister = createRowLister({
      listAll: async () => [claudeRow()],
      listOmp: async () => [ompRow()],
    });

    expect(await lister()).toEqual({ rows: [claudeRow()], missing: [] });
  });

  it('survives a failing omp listing too', async () => {
    const lister = createRowLister({
      listAll: async () => {
        throw new Error('Claude Code CLI not found');
      },
      listOmp: async () => {
        throw new Error('no omp sessions');
      },
      log: { warn() {} },
    });

    expect(await lister()).toEqual({ rows: [], missing: ['claude', 'omp'] });
  });

  it('reports the failure of the listing', async () => {
    const warn = vi.fn();
    const lister = createRowLister({
      listAll: async () => {
        throw new Error('Claude Code CLI not found');
      },
      listOmp: async () => [],
      log: { warn },
    });

    await lister();
    expect(warn).toHaveBeenCalled();
    expect(String(warn.mock.calls[0][0])).toContain('Claude Code CLI not found');

    // the pump asks every second: the failure is reported once per streak
    await lister();
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe('deliveryProbe - an omp pane with an open ask form', () => {
  const ID = '01a1d000-bafe-7128-b415-8612c599aa56';
  const ompRecord = (type, extra = {}) => ({ type, ...extra });
  const askTranscript = () => {
    fs.mkdirSync(path.join(root, '-w'), { recursive: true });
    return transcript(`-w/2026-11-09T13-53-05-245Z_${ID}.jsonl`, [
      ompRecord('title', { v: 1, title: 'form' }),
      ompRecord('session', {
        version: 3,
        id: ID,
        timestamp: '2026-11-09T13:53:05.245Z',
        cwd: '/w',
      }),
      { type: 'message', message: { role: 'user', content: 'ask me' } },
      {
        type: 'message',
        message: {
          role: 'assistant',
          stopReason: 'toolUse',
          content: [
            { type: 'toolCall', name: 'ask', arguments: { questions: [{ question: 'Colour?' }] } },
          ],
        },
      },
      { type: 'custom', customType: 'tool_execution_start', data: { toolName: 'ask' } },
    ]);
  };

  it('the row ompSessions lists for the open ask is a dialog for the probe', async () => {
    const file = askTranscript();
    const [row] = await listOmpSessions({
      sessionsDir: root,
      now: Date.now(),
      running: new Map([[file, 4711]]),
      panes: new Map([[4711, { paneId: 'p1', active: false }]]),
    });
    expect(row).toMatchObject({ status: 'waiting', question: { source: 'dialog' } });
    const { probe } = setup({ rows: [row], ptys: [pty('p1')], locate: () => file });
    expect(await probe(PANE)).toMatchObject({ running: true, dialog: true });
  });

  it('a listing that is a moment old does not hide the form: the transcript says it is open', async () => {
    const file = askTranscript();
    // the row was listed before the ask opened: idle
    const { probe } = setup({
      rows: [ompRow({ sessionId: ID, status: 'idle', displayState: 'idle' })],
      ptys: [pty('p1')],
      locate: () => file,
    });
    expect(await probe(PANE)).toMatchObject({ dialog: true });
  });

  it('the form is closed once the answer is written', async () => {
    const file = askTranscript();
    append(file, [
      { type: 'message', message: { role: 'toolResult', content: 'Colour: blue' } },
      ompAssistant('stop'),
    ]);
    const { probe } = setup({
      rows: [ompRow({ sessionId: ID, status: 'idle', displayState: 'idle' })],
      ptys: [pty('p1')],
      locate: () => file,
    });
    expect(await probe(PANE)).toMatchObject({ dialog: false });
  });
});
