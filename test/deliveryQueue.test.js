import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  createDeliveryQueue,
  targetKey,
  TargetNotConnectedError,
} from '../server/services/deliveryQueue.js';
import { createDeliveryProbe } from '../server/services/deliveryProbe.js';

const PANE = { via: 'pane', paneId: 'p1' };
const PANE_KEY = 'pane:p1';

/** A fake harness: the test moves `state` and the queue reacts on the next poll. */
function fakeState(overrides = {}) {
  return { running: true, busy: false, dialog: false, turns: 0, ...overrides };
}

/**
 * Creates a queue with fakes for everything around it: the probe reads `state`, the deliver
 * collects the texts, the log and the change callback are spies.
 */
function setup(options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'delivery-queue-'));
  const file = options.file ?? path.join(dir, 'delivery-queue.json');
  const state = options.state ?? fakeState();
  const delivered = [];
  const warn = vi.fn();
  const log = { warn, error: vi.fn(), log: vi.fn() };
  const onChange = vi.fn();
  const deliverImpl =
    options.deliver ??
    (async (target, text) => {
      delivered.push({ key: targetKey(target), text });
    });

  const queue = createDeliveryQueue({
    file,
    probe: async () => ({ ...state }),
    deliver: deliverImpl,
    onChange,
    now: () => Date.now(),
    log,
    ...options.queue,
  });
  // the server starts the queue once it restored its agents
  queue.start();

  return { queue, state, delivered, warn, log, onChange, file, dir };
}

/** Runs the clock forward and lets the queue's poll run to completion. */
const flush = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};
const tick = async (ms = 1000) => {
  await vi.advanceTimersByTimeAsync(ms);
  await flush();
};

describe('deliveryQueue - targetKey', () => {
  it('addresses a pane by its pane id and a job by its job id', () => {
    expect(targetKey({ via: 'pane', paneId: 'p1' })).toBe('pane:p1');
    expect(targetKey({ via: 'reply', id: 'j9' })).toBe('job:j9');
  });
});

describe('deliveryQueue - submit', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('delivers right away when the target is idle, has nothing queued and no turn is running', async () => {
    const { queue, delivered, onChange } = setup();

    const res = await queue.submit(PANE, 'hallo', { source: 'cli', from: 'alice' });

    expect(res.delivered).toBe(true);
    expect(res.queued).toBe(false);
    expect(res.id).toBeTruthy();
    expect(res.position).toBeUndefined();
    expect(delivered).toEqual([{ key: PANE_KEY, text: 'hallo' }]);
    expect(onChange).toHaveBeenCalled();

    const hist = queue.history(PANE_KEY);
    expect(hist).toHaveLength(1);
    expect(hist[0]).toMatchObject({
      id: res.id,
      key: PANE_KEY,
      text: 'hallo',
      source: 'cli',
      from: 'alice',
    });
    expect(hist[0].deliveredAt).toBeTruthy();
    expect(hist[0].droppedAt).toBeUndefined();
    expect(queue.status(res.id)).toMatchObject({ state: 'delivered' });
  });

  it('holds the message while the agent is busy and reports its position', async () => {
    const { queue, state, delivered } = setup({ state: fakeState({ busy: true }) });

    const first = await queue.submit(PANE, 'a');
    const second = await queue.submit(PANE, 'b');
    const third = await queue.submit(PANE, 'c');

    expect([first.position, second.position, third.position]).toEqual([1, 2, 3]);
    expect([first.queued, second.queued, third.queued]).toEqual([true, true, true]);
    expect([first.delivered, second.delivered, third.delivered]).toEqual([false, false, false]);
    expect(delivered).toEqual([]);

    expect(queue.heldFor(PANE_KEY).map((e) => e.text)).toEqual(['a', 'b', 'c']);
    expect(queue.heldFor(PANE_KEY).map((e) => e.position)).toEqual([1, 2, 3]);
    expect(queue.held()).toEqual([
      {
        key: PANE_KEY,
        target: PANE,
        entries: queue.heldFor(PANE_KEY),
      },
    ]);
    expect(queue.status(first.id)).toMatchObject({ state: 'held', position: 1 });
    expect(state.busy).toBe(true);
  });

  it('does not deliver into a target that waits for a dialog answer', async () => {
    const { queue, delivered } = setup({ state: fakeState({ dialog: true }) });

    const res = await queue.submit(PANE, 'antwort');

    expect(res.queued).toBe(true);
    expect(delivered).toEqual([]);
  });

  it('reports the dialog that blocks the waiting messages of a target', async () => {
    const { queue, delivered } = setup({ state: fakeState({ dialog: true }) });

    const res = await queue.submit(PANE, 'antwort');

    expect(res.queued).toBe(true);
    expect(res.blocked).toBe('dialog');
    expect(delivered).toEqual([]);
    expect(queue.held()).toEqual([
      {
        key: PANE_KEY,
        target: PANE,
        blocked: 'dialog',
        entries: queue.heldFor(PANE_KEY),
      },
    ]);
    expect(queue.status(res.id)).toMatchObject({
      state: 'held',
      position: 1,
      blocked: 'dialog',
    });
  });

  it('delivers an answer into the dialog of a target that waits for one', async () => {
    const { queue, delivered } = setup({ state: fakeState({ dialog: true }) });

    const res = await queue.submit(PANE, 'antwort', { source: 'answer' });

    expect(res.delivered).toBe(true);
    expect(res.queued).toBe(false);
    expect(res.blocked).toBeUndefined();
    expect(delivered.map((d) => d.text)).toEqual(['antwort']);
  });

  it('delivers an answer into the dialog ahead of the messages that wait for it', async () => {
    // the answer is meant for the dialog: the report that waits must not block it
    const { queue, delivered } = setup({ state: fakeState({ dialog: true }) });

    const report = await queue.submit(PANE, 'bericht', { source: 'report' });
    expect(report.queued).toBe(true);

    const answer = await queue.submit(PANE, '1', { source: 'answer' });
    expect(answer.delivered).toBe(true);
    expect(answer.queued).toBe(false);

    expect(delivered.map((d) => d.text)).toEqual(['1']);
    // the report keeps its place
    expect(queue.heldFor(PANE_KEY).map((e) => e.text)).toEqual(['bericht']);
    expect(queue.status(report.id)).toMatchObject({ state: 'held', position: 1 });
  });

  it('delivers an answer to a target that asks for permission while it is busy', async () => {
    // a job that asks keeps the turn active: the dialog decides, not the busy flag
    const { queue, delivered } = setup({ state: fakeState({ busy: true, dialog: true }) });

    const res = await queue.submit(PANE, '1', { source: 'answer' });

    expect(res.delivered).toBe(true);
    expect(res.queued).toBe(false);
    expect(delivered.map((d) => d.text)).toEqual(['1']);
  });

  it('holds a report while the target waits for a dialog answer', async () => {
    const { queue, delivered } = setup({ state: fakeState({ dialog: true }) });

    const res = await queue.submit(PANE, 'bericht', { source: 'report' });

    // a report is no answer: it must not type into the dialog
    expect(res.queued).toBe(true);
    expect(res.delivered).toBe(false);
    expect(res.blocked).toBe('dialog');
    expect(delivered).toEqual([]);
  });

  it('holds an answer while the target runs a turn', async () => {
    const { queue, delivered } = setup({ state: fakeState({ busy: true }) });

    const res = await queue.submit(PANE, 'antwort', { source: 'answer' });

    expect(res.queued).toBe(true);
    expect(res.delivered).toBe(false);
    expect(res.blocked).toBeUndefined();
    expect(delivered).toEqual([]);
  });

  it('R1: delivers a message to a pi pane whose terminal is quiet', async () => {
    // a pi pane has no row and no harness we can read: its quiet terminal means it is idle, so
    // the message goes in at once (the real probe over the real listing shape)
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'delivery-queue-'));
    const delivered = [];
    const queue = createDeliveryQueue({
      file: path.join(dir, 'delivery-queue.json'),
      probe: createDeliveryProbe({
        listRows: async () => ({ rows: [] }),
        ptySessions: () => [
          {
            id: 'agent-p9-1700000000000',
            cwd: '/tmp/p9',
            pid: 99,
            createdAt: 1,
            outputAt: Date.now() - 5000,
            paneEnvSet: true,
            shell: '/usr/local/bin/pi',
          },
        ],
        locate: () => null,
      }),
      deliver: async (target, text) => delivered.push(text),
      log: { warn: vi.fn() },
    });
    queue.start();

    const res = await queue.submit({ via: 'pane', paneId: 'p9' }, 'hallo');

    expect(res.delivered).toBe(true);
    expect(delivered).toEqual(['hallo']);
    queue.stop();
  });

  it('S1: keeps a job message while its listing fails and drops it as unreadable', async () => {
    // the job runs, but the Claude listing failed: the message waits - and it is dropped with the
    // reason that names the cause, not as a dead agent (review S1)
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'delivery-queue-'));
    const queue = createDeliveryQueue({
      file: path.join(dir, 'delivery-queue.json'),
      probe: createDeliveryProbe({
        listRows: async () => ({ rows: [], missing: ['claude'] }),
        ptySessions: () => [],
        locate: () => null,
      }),
      deliver: async () => {},
      goneMs: 5000,
      log: { warn: vi.fn() },
    });
    queue.start();

    const res = await queue.submit({ via: 'reply', id: 'job1' }, 'hallo');
    expect(res.queued).toBe(true);

    await tick(1000);
    expect(queue.status(res.id)).toMatchObject({ state: 'held' });

    await tick(6000);
    expect(queue.status(res.id)).toMatchObject({
      state: 'dropped',
      reason: 'agent state unreadable',
    });
  });

  it('S2: lists the rows once for the rounds, not once per round', async () => {
    // the listing spawns the Claude CLI: the pump asks every second, the rows are listed once
    // for the TTL (review S2)
    let calls = 0;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'delivery-queue-'));
    const queue = createDeliveryQueue({
      file: path.join(dir, 'delivery-queue.json'),
      probe: createDeliveryProbe({
        listRows: async () => {
          calls += 1;
          return { rows: [] };
        },
        ptySessions: () => [],
        locate: () => null,
      }),
      deliver: async () => {},
      log: { warn: vi.fn() },
    });
    queue.start();

    await queue.submit({ via: 'pane', paneId: 'p1' }, 'wartet');
    expect(calls).toBe(1);

    // two rounds: the rows of the last listing are reused
    await tick();
    await tick();
    expect(calls).toBe(1);
  });

  it('serializes concurrent submits for the same target', async () => {
    const { queue, delivered } = setup();

    const [first, second] = await Promise.all([
      queue.submit(PANE, 'one'),
      queue.submit(PANE, 'two'),
    ]);

    expect(delivered).toHaveLength(1);
    expect(first.delivered).toBe(true);
    expect(second.queued).toBe(true);
    expect(queue.heldFor(PANE_KEY)).toHaveLength(1);
  });

  it('keeps the queues of different targets apart', async () => {
    const { queue, delivered } = setup();
    const other = { via: 'pane', paneId: 'p2' };

    await queue.submit(PANE, 'an-p1');
    await queue.submit(other, 'an-p2');

    expect(delivered.map((d) => d.key)).toEqual([PANE_KEY, 'pane:p2']);
    expect(queue.held()).toEqual([]);
  });

  it('drops a message whose immediate delivery failed', async () => {
    const { queue, warn } = setup({
      deliver: async () => {
        throw new Error('no pty');
      },
    });

    const res = await queue.submit(PANE, 'kaputt');

    expect(res.delivered).toBe(false);
    expect(res.queued).toBe(false);
    // the caller must see why the message is gone
    expect(res.reason).toBe('no pty');
    expect(queue.status(res.id)).toMatchObject({ state: 'dropped', reason: 'no pty' });
    expect(warn).toHaveBeenCalled();
    expect(queue.heldFor(PANE_KEY)).toEqual([]);
  });
});

describe('deliveryQueue - pump', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('releases the next message only after the turn of the previous one ended', async () => {
    const { queue, state, delivered } = setup({ state: fakeState({ busy: true }) });

    await queue.submit(PANE, 'a');
    await queue.submit(PANE, 'b');
    await queue.submit(PANE, 'c');
    expect(delivered).toEqual([]);

    // the running turn ends: the first waiting message goes out
    state.busy = false;
    await tick();
    expect(delivered.map((d) => d.text)).toEqual(['a']);

    // the turn started by 'a' runs and ends: only then 'b' goes out
    state.busy = true;
    await tick();
    await tick();
    expect(delivered.map((d) => d.text)).toEqual(['a']);

    state.busy = false;
    state.turns = 1; // the harness counts the finished turn
    await tick();
    await tick();
    await tick();
    expect(delivered.map((d) => d.text)).toEqual(['a', 'b']);
  });

  it('never delivers twice within the same turn', async () => {
    const { queue, state, delivered } = setup({ state: fakeState({ busy: true }) });

    await queue.submit(PANE, 'a');
    await queue.submit(PANE, 'b');

    state.busy = false;
    await tick();
    expect(delivered).toHaveLength(1);

    // many polls while the turn of 'a' runs
    state.busy = true;
    for (let i = 0; i < 5; i++) await tick();
    expect(delivered).toHaveLength(1);

    // the turn ends, the second message follows
    state.busy = false;
    state.turns = 1; // the harness counts the finished turn
    await tick();
    await tick();
    await tick();
    expect(delivered.map((d) => d.text)).toEqual(['a', 'b']);
  });

  it('waits for the turn counter instead of the idle edge', async () => {
    // the harness counts its turns: the counter is the proof that the turn ended, the idle edge
    // alone misses short turns between two polls (spec: "Turn-Signal")
    const { queue, state, delivered } = setup({ state: fakeState({ busy: true }) });

    await queue.submit(PANE, 'a');
    state.busy = false;
    await tick();
    expect(delivered.map((d) => d.text)).toEqual(['a']);

    await queue.submit(PANE, 'b');

    // the target looks idle, but the counter does not grow: the message waits
    state.busy = true;
    await tick();
    state.busy = false;
    await tick();
    await tick();
    await tick();
    expect(delivered.map((d) => d.text)).toEqual(['a']);

    // the turn ended: the counter grows
    state.turns = 1;
    await tick();
    await tick();
    expect(delivered.map((d) => d.text)).toEqual(['a', 'b']);
  });

  it('N1: frees the flight of an interrupted turn even when the counter does not grow', async () => {
    // the turn was stopped with Esc: it writes no end marker, so the counter stays - the idle edge
    // frees the flight anyway, after five idle polls
    const { queue, state, delivered } = setup({ state: fakeState({ busy: true }) });

    await queue.submit(PANE, 'a');
    state.busy = false;
    await tick();
    expect(delivered.map((d) => d.text)).toEqual(['a']);

    await queue.submit(PANE, 'b');

    // the target works and is idle again, but no turn ended: the counter stays
    state.busy = true;
    await tick();
    state.busy = false;
    for (let i = 0; i < 4; i++) await tick();
    expect(delivered.map((d) => d.text)).toEqual(['a']);

    // the fifth idle poll ends the turn: the message goes out with the next poll
    await tick();
    await tick();
    expect(delivered.map((d) => d.text)).toEqual(['a', 'b']);
  });

  it('keeps the turn of a target that asks a question in the middle of it', async () => {
    // a dialog belongs to the turn: the turn is not over, so the message that waits for its end
    // stays (and the answer for the dialog goes in)
    const { queue, state, delivered } = setup({ state: fakeState({ busy: true }) });

    await queue.submit(PANE, 'a');
    state.busy = false;
    await tick();
    expect(delivered.map((d) => d.text)).toEqual(['a']);

    await queue.submit(PANE, 'b');

    // the agent asks a question and waits for the answer
    state.dialog = true;
    await tick();
    await tick();
    await tick();
    expect(delivered.map((d) => d.text)).toEqual(['a']);
    expect(queue.heldFor(PANE_KEY).map((e) => e.text)).toEqual(['b']);

    // the question is answered, the turn goes on and ends
    state.dialog = false;
    state.busy = true;
    await tick();
    state.busy = false;
    state.turns = 1;
    await tick();
    await tick();
    expect(delivered.map((d) => d.text)).toEqual(['a', 'b']);
  });

  it('releases on the completed-turn counter when the harness exposes one', async () => {
    const { queue, state, delivered } = setup({ state: fakeState({ busy: true }) });

    await queue.submit(PANE, 'a');
    await queue.submit(PANE, 'b');

    state.busy = false;
    await tick();
    expect(delivered.map((d) => d.text)).toEqual(['a']);

    // the harness reports the finished turn
    state.turns = 1;
    await tick();
    await tick();
    expect(delivered.map((d) => d.text)).toEqual(['a', 'b']);
  });

  it('waits one poll after the turn end before it delivers the next message', async () => {
    // the poll that sees the turn end frees the turn only: the message goes out with the next
    // poll, so it cannot slip into the turn that just ended
    const { queue, state, delivered } = setup({ state: fakeState({ busy: true }) });

    await queue.submit(PANE, 'a');
    await queue.submit(PANE, 'b');

    state.busy = false;
    await tick();
    expect(delivered.map((d) => d.text)).toEqual(['a']);

    // the turn of 'a' ends: the poll that sees it does not deliver
    state.turns = 1;
    await tick();
    expect(delivered.map((d) => d.text)).toEqual(['a']);

    // the next poll (idle again) delivers 'b'
    await tick();
    expect(delivered.map((d) => d.text)).toEqual(['a', 'b']);
  });

  it('releases after the grace period when the message starts no turn at all', async () => {
    const { queue, delivered } = setup({ queue: { startGraceMs: 5000 } });

    await queue.submit(PANE, 'a');
    expect(delivered.map((d) => d.text)).toEqual(['a']);

    // 'a' waits for a turn that never comes, 'b' is queued behind it
    const second = await queue.submit(PANE, 'b');
    expect(second.queued).toBe(true);
    expect(delivered.map((d) => d.text)).toEqual(['a']);

    await tick(5000);
    await tick();
    expect(delivered.map((d) => d.text)).toEqual(['a', 'b']);
  });

  it('does not deliver while the agent is busy or waits for a dialog', async () => {
    const { queue, state, delivered } = setup({ state: fakeState({ busy: true }) });

    await queue.submit(PANE, 'a');
    state.busy = false;
    state.dialog = true;
    await tick();
    await tick();
    expect(delivered).toEqual([]);

    state.dialog = false;
    await tick();
    expect(delivered.map((d) => d.text)).toEqual(['a']);
  });

  it('delivers a waiting answer into the dialog of the target', async () => {
    // the answer was sent while the agent worked: it waits for the dialog and goes in then
    const { queue, state, delivered } = setup({ state: fakeState({ busy: true }) });

    await queue.submit(PANE, 'bericht', { source: 'report' });
    const answer = await queue.submit(PANE, '1', { source: 'answer' });
    expect(answer.queued).toBe(true);

    // the agent asks a question
    state.busy = false;
    state.dialog = true;
    await tick();

    expect(delivered.map((d) => d.text)).toEqual(['1']);
    // the report keeps its place
    expect(queue.heldFor(PANE_KEY).map((e) => e.text)).toEqual(['bericht']);
  });

  it('drops a message whose delivery failed and continues with the next one', async () => {
    const state = fakeState({ busy: true });
    const delivered = [];
    const { queue, warn, onChange } = setup({
      state,
      deliver: async (target, text) => {
        if (text === 'kaputt') throw new Error('pty gone');
        delivered.push(text);
      },
    });

    await queue.submit(PANE, 'kaputt');
    await queue.submit(PANE, 'gut');

    state.busy = false;
    await tick();

    expect(delivered).toEqual(['gut']);
    expect(warn).toHaveBeenCalled();
    expect(onChange).toHaveBeenCalled();

    const hist = queue.history(PANE_KEY);
    expect(hist).toHaveLength(2);
    expect(hist[0]).toMatchObject({ text: 'kaputt', reason: 'pty gone' });
    expect(hist[0].droppedAt).toBeTruthy();
    expect(hist[1]).toMatchObject({ text: 'gut' });
    expect(hist[1].deliveredAt).toBeTruthy();
    expect(queue.status(hist[0].id)).toMatchObject({ state: 'dropped', reason: 'pty gone' });
  });

  it('drops the messages of a target that is gone for a minute', async () => {
    const { queue, warn, onChange } = setup({
      state: fakeState({ running: false }),
      queue: { goneMs: 5000 },
    });

    const first = await queue.submit(PANE, 'a');
    const second = await queue.submit(PANE, 'b');
    expect(first.queued).toBe(true);

    await tick(6000);

    expect(queue.status(first.id)).toMatchObject({ state: 'dropped', reason: 'agent not running' });
    expect(queue.status(second.id)).toMatchObject({
      state: 'dropped',
      reason: 'agent not running',
    });
    expect(queue.heldFor(PANE_KEY)).toEqual([]);
    expect(warn).toHaveBeenCalled();
    expect(onChange).toHaveBeenCalled();

    const hist = queue.history(PANE_KEY);
    expect(hist).toHaveLength(2);
    expect(hist[0].droppedAt).toBeTruthy();
    expect(hist[0].reason).toBe('agent not running');
  });

  it('keeps a target that comes back', async () => {
    const { queue, state } = setup({
      state: fakeState({ running: false }),
      queue: { goneMs: 5000 },
    });

    const res = await queue.submit(PANE, 'a');
    expect(res.queued).toBe(true);

    await tick(2000);
    state.running = true;
    await tick(5000);

    // the agent came back before the deadline: the message is not dropped but delivered
    expect(queue.status(res.id)).toMatchObject({ state: 'delivered' });
    expect(queue.history(PANE_KEY)).toHaveLength(1);
  });

  it('gives the next message of a target that was gone a fresh deadline', async () => {
    const { queue } = setup({
      state: fakeState({ running: false }),
      queue: { goneMs: 5000 },
    });

    const first = await queue.submit(PANE, 'a');
    await tick(6000);
    expect(queue.status(first.id)).toMatchObject({ state: 'dropped' });

    // the target is still gone: the next message waits for its own deadline
    const second = await queue.submit(PANE, 'b');
    expect(second.queued).toBe(true);
    await tick(1000);
    expect(queue.status(second.id)).toMatchObject({ state: 'held' });
  });

  it('keeps the messages when the probe fails', async () => {
    // a probe that throws is not a dead agent: the message waits instead of being dropped
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'delivery-queue-'));
    const warn = vi.fn();
    const failing = createDeliveryQueue({
      file: path.join(dir, 'delivery-queue.json'),
      probe: async () => {
        throw new Error('probe exploded');
      },
      deliver: async () => {},
      goneMs: 5000,
      log: { warn },
    });
    failing.start();

    const res = await failing.submit(PANE, 'a');
    expect(res.queued).toBe(true);

    await tick(1000);
    expect(failing.status(res.id).state).toBe('held');
    expect(warn).toHaveBeenCalled();
  });

  it('N3: drops the messages of a target whose state stays unreadable', async () => {
    // the state of the target cannot be read for a minute: the messages wait no longer, and the
    // reason says why they are gone
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'delivery-queue-'));
    const warn = vi.fn();
    const failing = createDeliveryQueue({
      file: path.join(dir, 'delivery-queue.json'),
      probe: async () => {
        throw new Error('probe exploded');
      },
      deliver: async () => {},
      goneMs: 5000,
      log: { warn },
    });
    failing.start();

    const res = await failing.submit(PANE, 'a');
    expect(res.queued).toBe(true);

    await tick(6000);
    expect(failing.status(res.id)).toMatchObject({
      state: 'dropped',
      reason: 'agent state unreadable',
    });
    expect(failing.heldFor(PANE_KEY)).toEqual([]);
  });
});

describe('deliveryQueue - a target that is not connected', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('keeps a message whose delivery failed because the target is not attached', async () => {
    const { queue, delivered, warn } = setup({
      deliver: async () => {
        throw new TargetNotConnectedError();
      },
    });

    const res = await queue.submit(PANE, 'wartet');

    // "not connected" is not an error: the message waits for the target
    expect(res.queued).toBe(true);
    expect(res.delivered).toBe(false);
    expect(delivered).toEqual([]);
    expect(queue.status(res.id)).toMatchObject({ state: 'held', position: 1 });
    expect(warn).toHaveBeenCalled();
  });

  it('delivers the message when the target comes back', async () => {
    let connected = false;
    const { queue } = setup({
      deliver: async () => {
        if (!connected) throw new TargetNotConnectedError();
      },
    });

    const res = await queue.submit(PANE, 'wartet');
    expect(res.queued).toBe(true);

    connected = true;
    await tick();

    expect(queue.status(res.id)).toMatchObject({ state: 'delivered' });
  });

  it('drops the messages of a target that stays away', async () => {
    const { queue } = setup({
      queue: { goneMs: 5000 },
      deliver: async () => {
        throw new TargetNotConnectedError();
      },
    });

    const res = await queue.submit(PANE, 'wartet');

    await tick(6000);

    expect(queue.status(res.id)).toMatchObject({ state: 'dropped', reason: 'agent not running' });
  });

  it('drops only real errors', async () => {
    const { queue } = setup({
      deliver: async () => {
        throw new Error('pty gone');
      },
    });

    const res = await queue.submit(PANE, 'kaputt');

    expect(res.queued).toBe(false);
    expect(queue.status(res.id)).toMatchObject({ state: 'dropped', reason: 'pty gone' });
  });
});

describe('deliveryQueue - persistence', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('resumes the queues of a restarted server in order', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'delivery-queue-'));
    const file = path.join(dir, 'delivery-queue.json');
    const state = fakeState({ busy: true });
    const delivered = [];
    const make = () =>
      createDeliveryQueue({
        file,
        probe: async () => ({ ...state }),
        deliver: async (target, text) => delivered.push(text),
        now: () => Date.now(),
        log: { warn: vi.fn() },
      });

    const before = make();
    await before.submit(PANE, 'first');
    await before.submit(PANE, 'second');
    before.stop();

    const after = make();
    expect(after.heldFor(PANE_KEY).map((e) => e.text)).toEqual(['first', 'second']);
    expect(delivered).toEqual([]);

    state.busy = false;
    after.start();
    await tick();
    expect(delivered).toEqual(['first']);

    // the turn of 'first' runs and ends, then 'second' follows
    state.busy = true;
    await tick();
    state.busy = false;
    state.turns = 1; // the harness counts the finished turn
    await tick();
    await tick();
    await tick();
    expect(delivered).toEqual(['first', 'second']);
  });

  it('keeps the in-flight turn across a restart', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'delivery-queue-'));
    const file = path.join(dir, 'delivery-queue.json');
    const state = fakeState();
    const delivered = [];
    const make = () =>
      createDeliveryQueue({
        file,
        probe: async () => ({ ...state }),
        deliver: async (target, text) => delivered.push(text),
        now: () => Date.now(),
        log: { warn: vi.fn() },
      });

    const before = make();
    const first = await before.submit(PANE, 'first');
    expect(first.delivered).toBe(true);
    await before.submit(PANE, 'second');
    before.stop();

    const stored = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(stored.targets[PANE_KEY].inFlight).toMatchObject({ id: first.id, sawBusy: false });
    expect(typeof stored.targets[PANE_KEY].inFlight.at).toBe('number');
    expect(stored.targets[PANE_KEY].inFlight.turns0).toBe(0);

    const after = make();
    state.busy = true;
    after.start();
    await tick();
    await tick();
    await tick();
    expect(delivered).toEqual(['first']);

    // the turn ends: the waiting message follows. The counter of the old transcript is not
    // restored, so the idle edge frees the turn.
    state.busy = false;
    await tick();
    await tick();
    await tick();
    expect(delivered).toEqual(['first', 'second']);
  });

  it('restores a flight without the turn counter of the old transcript', async () => {
    // after a /clear the transcript is new: the counter the probe counts now is below the number
    // the flight was started with, so the flight must not wait for a counter that cannot grow
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'delivery-queue-'));
    const file = path.join(dir, 'delivery-queue.json');
    const state = fakeState();
    const delivered = [];
    const make = () =>
      createDeliveryQueue({
        file,
        probe: async () => ({ ...state }),
        deliver: async (target, text) => delivered.push(text),
        now: () => Date.now(),
        log: { warn: vi.fn() },
      });

    const before = make();
    const first = await before.submit(PANE, 'first');
    expect(first.delivered).toBe(true);
    before.stop();

    const stored = JSON.parse(fs.readFileSync(file, 'utf8'));
    stored.targets[PANE_KEY].inFlight.turns0 = 5;
    stored.targets[PANE_KEY].inFlight.sawBusy = true;
    fs.writeFileSync(file, JSON.stringify(stored));

    const after = make();
    after.start();
    const second = await after.submit(PANE, 'second');
    expect(second.queued).toBe(true);
    expect(delivered).toEqual(['first']);

    // the turn ended: the idle edge frees the flight
    await tick();
    await tick();
    await tick();
    expect(delivered).toEqual(['first', 'second']);
  });

  it('writes the store atomically and leaves no temp file behind', async () => {
    const { queue, file, dir } = setup({ state: fakeState({ busy: true }) });

    await queue.submit(PANE, 'wartet');

    const stored = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(stored.targets[PANE_KEY].target).toEqual(PANE);
    expect(stored.targets[PANE_KEY].held[0].text).toBe('wartet');
    expect(fs.readdirSync(dir).filter((f) => f.includes('.tmp'))).toEqual([]);
  });

  it('starts empty and warns when the store file is corrupt', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'delivery-queue-'));
    const file = path.join(dir, 'delivery-queue.json');
    fs.writeFileSync(file, '{kein json');

    const warn = vi.fn();
    const queue = createDeliveryQueue({
      file,
      probe: async () => ({ running: true, busy: false, dialog: false, turns: 0 }),
      deliver: async () => {},
      log: { warn },
    });

    expect(queue.held()).toEqual([]);
    expect(queue.history()).toEqual([]);
    expect(warn).toHaveBeenCalled();
    expect(fs.readdirSync(dir).some((f) => f.startsWith('delivery-queue.json.corrupt-'))).toBe(
      true
    );
  });

  it('starts empty and warns when the store file is missing', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'delivery-queue-'));
    const warn = vi.fn();
    const queue = createDeliveryQueue({
      file: path.join(dir, 'delivery-queue.json'),
      probe: async () => ({ running: true, busy: false, dialog: false, turns: 0 }),
      deliver: async () => {},
      log: { warn },
    });

    expect(queue.held()).toEqual([]);
    expect(queue.history()).toEqual([]);
    expect(warn).toHaveBeenCalled();
  });
});

describe('deliveryQueue - history and status', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('caps the history per target and forgets the entries that fell out', async () => {
    const { queue, state } = setup({ queue: { historyMax: 2 } });

    const ids = [];
    for (const text of ['a', 'b', 'c']) {
      const res = await queue.submit(PANE, text);
      ids.push(res.id);
      state.turns += 1;
      await tick();
    }

    expect(queue.history(PANE_KEY)).toHaveLength(2);
    expect(queue.history(PANE_KEY).map((h) => h.text)).toEqual(['b', 'c']);
    expect(queue.status(ids[0]).state).toBe('unknown');
    expect(queue.status(ids[1]).state).toBe('delivered');
  });

  it('reports the state of held, delivered and unknown entries', async () => {
    const { queue, state } = setup({ state: fakeState({ busy: true }) });

    const held = await queue.submit(PANE, 'wartet');
    expect(queue.status(held.id)).toMatchObject({ state: 'held', position: 1 });

    state.busy = false;
    await tick();
    expect(queue.status(held.id)).toMatchObject({ state: 'delivered' });

    expect(queue.status('gibt-es-nicht')).toEqual({ state: 'unknown' });
  });
});

describe('deliveryQueue - the store stays small', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const DAY_MS = 24 * 60 * 60 * 1000;
  const OTHER = { via: 'pane', paneId: 'p2' };

  it('forgets a target nobody waits for once its history is old', async () => {
    const { queue, state, file } = setup({
      queue: { historyMaxAgeMs: 10_000, startGraceMs: 1000 },
    });

    const old = await queue.submit(PANE, 'alt');
    expect(old.delivered).toBe(true);
    // the deadline frees the turn that never started, then nothing runs and the history gets old
    await tick(1000);
    await vi.advanceTimersByTimeAsync(11_000);

    // work for another target starts the pump again
    state.busy = true;
    const other = await queue.submit(OTHER, 'neu');
    await tick();

    expect(queue.history(PANE_KEY)).toEqual([]);
    expect(queue.status(old.id)).toEqual({ state: 'unknown' });
    const stored = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(stored.targets[PANE_KEY]).toBeUndefined();
    expect(stored.history[PANE_KEY]).toBeUndefined();
    expect(queue.status(other.id)).toMatchObject({ state: 'held' });
  });

  it('keeps a target that has a message waiting or a turn in flight, however old', async () => {
    const { queue, state } = setup({ queue: { historyMaxAgeMs: 10_000, startGraceMs: 1e9 } });

    const running = await queue.submit(OTHER, 'läuft');
    expect(running.delivered).toBe(true);
    state.busy = true;
    const waiting = await queue.submit(PANE, 'wartet');
    expect(waiting.queued).toBe(true);

    await tick(30_000);

    expect(queue.status(running.id)).toMatchObject({ state: 'delivered' });
    expect(queue.status(waiting.id)).toMatchObject({ state: 'held', position: 1 });
  });

  it('does not forget a target while a message for it is still on its way in', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'delivery-queue-'));
    const state = fakeState();
    let gate = null;
    let open = () => {};
    const queue = createDeliveryQueue({
      file: path.join(dir, 'delivery-queue.json'),
      probe: async (target) => {
        if (target.paneId === 'p1' && gate) {
          await gate;
          return { ...state, busy: true };
        }
        return { ...state };
      },
      deliver: async () => {},
      now: () => Date.now(),
      historyMaxAgeMs: 10_000,
      startGraceMs: 1000,
      log: { warn: vi.fn() },
    });
    queue.start();

    await queue.submit(PANE, 'alt');
    await tick(1000);
    await vi.advanceTimersByTimeAsync(11_000);

    // a message for the old target is on its way in: its probe is still running ...
    gate = new Promise((resolve) => {
      open = resolve;
    });
    const late = queue.submit(PANE, 'spät');
    // ... while the pump of another target runs a round
    state.busy = true;
    await queue.submit(OTHER, 'x');
    await tick();

    open();
    const res = await late;
    expect(res.queued).toBe(true);
    expect(queue.heldFor(PANE_KEY).map((e) => e.text)).toEqual(['spät']);
    expect(queue.status(res.id)).toMatchObject({ state: 'held', position: 1 });
  });

  it('keeps a preview of a finished message and the whole text of a waiting one', async () => {
    const long = 'ä'.repeat(2000);
    const { queue, state, file, delivered } = setup();

    const sent = await queue.submit(PANE, long);
    expect(sent.delivered).toBe(true);
    // the agent got all of it, the history only shows it
    expect(delivered[0].text).toBe(long);
    const [entry] = queue.history(PANE_KEY);
    expect(entry.text).toBe(`${'ä'.repeat(500)}…`);
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).history[PANE_KEY][0].text).toBe(entry.text);

    // a waiting message is not delivered yet: it must stay whole
    state.busy = true;
    await queue.submit(PANE, long);
    expect(queue.heldFor(PANE_KEY)[0].text).toBe(long);
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).targets[PANE_KEY].held[0].text).toBe(long);
  });

  it('does not cut a character in half when it shortens a text', async () => {
    const { queue } = setup();

    await queue.submit(PANE, `x${'😀'.repeat(300)}`);

    expect(queue.history(PANE_KEY)[0].text).toBe(`x${'😀'.repeat(249)}…`);
  });

  it('writes the store without indentation', async () => {
    const { queue, file } = setup({ state: fakeState({ busy: true }) });

    await queue.submit(PANE, 'wartet');

    expect(fs.readFileSync(file, 'utf8')).not.toContain('\n');
  });

  it('does not write the store when the pump only saw the turn start', async () => {
    const { queue, state } = setup();
    await queue.submit(PANE, 'a');
    const write = vi.spyOn(fs, 'writeFileSync');

    try {
      // the busy edge of the turn is no change the store needs: a restart sees it again
      state.busy = true;
      await tick();

      expect(write).not.toHaveBeenCalled();
    } finally {
      write.mockRestore();
    }
  });

  it('forgets stale targets and shortens fat history texts when it loads an old store', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'delivery-queue-'));
    const file = path.join(dir, 'delivery-queue.json');
    const stale = new Date(Date.now() - 30 * DAY_MS).toISOString();
    const recent = new Date(Date.now() - 1000).toISOString();
    const idle = (paneId) => ({ target: { via: 'pane', paneId }, held: [], inFlight: null });
    fs.writeFileSync(
      file,
      JSON.stringify(
        {
          version: 1,
          targets: { 'pane:old': idle('old'), 'pane:new': idle('new') },
          history: {
            'pane:old': [
              { id: 'o1', text: 'alt', source: 'ui', createdAt: stale, deliveredAt: stale },
            ],
            'pane:new': [
              {
                id: 'n1',
                text: 'x'.repeat(5000),
                source: 'ui',
                createdAt: recent,
                deliveredAt: recent,
              },
            ],
          },
        },
        null,
        2
      )
    );

    const queue = createDeliveryQueue({
      file,
      probe: async () => fakeState(),
      deliver: async () => {},
      now: () => Date.now(),
      log: { warn: vi.fn() },
    });

    expect(queue.history('pane:old')).toEqual([]);
    expect(queue.status('o1')).toEqual({ state: 'unknown' });
    expect(queue.history('pane:new')[0].text).toHaveLength(501);
    const stored = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(stored.targets['pane:old']).toBeUndefined();
    expect(stored.history['pane:new'][0].text).toHaveLength(501);
  });
});

describe('deliveryQueue - withdraw', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  /** Three messages held behind a busy agent: a (alice), b (bob), c (alice) */
  async function holdThree(options = {}) {
    const ctx = setup({ state: fakeState({ busy: true }), ...options });
    const a = await ctx.queue.submit(PANE, 'a', { source: 'cli', from: 'alice' });
    const b = await ctx.queue.submit(PANE, 'b', { source: 'cli', from: 'bob' });
    const c = await ctx.queue.submit(PANE, 'c', { source: 'cli', from: 'alice' });
    return { ...ctx, a, b, c };
  }

  it('withdraws a held message of its sender; the others keep their order', async () => {
    const { queue, a, b, c, onChange } = await holdThree();
    onChange.mockClear();

    expect(await queue.withdraw(a.id, { by: 'alice', token: a.withdrawToken })).toEqual({
      ok: true,
      state: 'withdrawn',
    });

    expect(queue.heldFor(PANE_KEY).map((e) => [e.text, e.position])).toEqual([
      ['b', 1],
      ['c', 2],
    ]);
    expect(queue.status(b.id)).toMatchObject({ state: 'held', position: 1 });
    expect(queue.status(c.id)).toMatchObject({ state: 'held', position: 2 });
    expect(queue.status(a.id)).toMatchObject({ state: 'withdrawn', by: 'alice' });
    const hist = queue.history(PANE_KEY);
    expect(hist).toHaveLength(1);
    expect(hist[0]).toMatchObject({ id: a.id, text: 'a', by: 'alice' });
    expect(hist[0].withdrawnAt).toBeTruthy();
    expect(hist[0].deliveredAt).toBeUndefined();
    expect(onChange).toHaveBeenCalled();
  });

  it('lets the UI withdraw any held message, and a sender id given as a list', async () => {
    const { queue, a, b } = await holdThree();
    expect(await queue.withdraw(a.id, { by: 'ui' })).toMatchObject({ ok: true });
    expect(
      await queue.withdraw(b.id, { by: ['bob-session', 'bob'], token: b.withdrawToken })
    ).toMatchObject({ ok: true });
    expect(queue.history(PANE_KEY).map((h) => h.by)).toEqual(['ui', 'bob']);
  });

  it('refuses another sender, and a message without a sender, and keeps the record held', async () => {
    const { queue, a, b } = await holdThree();
    const anon = await queue.submit(PANE, 'anon', { source: 'cli' });

    expect(await queue.withdraw(a.id, { by: 'bob' })).toEqual({ ok: false, state: 'forbidden' });
    // the sender's name without the message's token, or with another one: no capability
    expect(await queue.withdraw(a.id, { by: 'alice' })).toEqual({ ok: false, state: 'forbidden' });
    expect(await queue.withdraw(a.id, { by: 'alice', token: 'x' })).toEqual({
      ok: false,
      state: 'forbidden',
    });
    expect(await queue.withdraw(a.id, { by: 'alice', token: b.withdrawToken })).toEqual({
      ok: false,
      state: 'forbidden',
    });
    expect(await queue.withdraw(a.id, {})).toEqual({ ok: false, state: 'forbidden' });
    expect(await queue.withdraw(a.id, { by: [] })).toEqual({ ok: false, state: 'forbidden' });
    expect(await queue.withdraw(anon.id, { by: null })).toEqual({ ok: false, state: 'forbidden' });
    expect(queue.status(a.id)).toMatchObject({ state: 'held', position: 1 });
    expect(queue.status(b.id)).toMatchObject({ state: 'held', position: 2 });
  });

  it('knows nothing of an unknown id', async () => {
    const { queue } = setup();
    expect(await queue.withdraw('nope', { by: 'ui' })).toEqual({ ok: false, state: 'not-found' });
  });

  it('refuses a delivered message, and one whose turn still runs (in flight)', async () => {
    const { queue, state, delivered } = setup();
    const first = await queue.submit(PANE, 'first', { from: 'alice' });
    expect(first.delivered).toBe(true);
    // the turn of `first` is running: it is the flight of the target (delivered at once, it
    // never had a token: the sender gets no say, the owner's answer is the state)
    expect(await queue.withdraw(first.id, { by: 'ui' })).toEqual({
      ok: false,
      state: 'in-flight',
    });
    const second = await queue.submit(PANE, 'second', { from: 'alice' });
    state.busy = true;
    await tick();
    state.busy = false;
    state.turns = 1;
    await tick(3000);
    await tick(3000);
    expect(delivered.map((d) => d.text)).toEqual(['first', 'second']);
    expect(await queue.withdraw(first.id, { by: 'ui' })).toEqual({
      ok: false,
      state: 'already-delivered',
    });
    expect(second.id).toBeTruthy();
  });

  it('refuses a withdrawn message a second time', async () => {
    const { queue, a } = await holdThree();
    await queue.withdraw(a.id, { by: 'alice', token: a.withdrawToken });
    expect((await queue.withdraw(a.id, { by: 'alice', token: a.withdrawToken })).ok).toBe(false);
  });

  it('the next delivery skips the withdrawn message', async () => {
    const { queue, state, delivered, a, b } = await holdThree();
    await queue.withdraw(a.id, { by: 'alice', token: a.withdrawToken });
    state.busy = false;
    await tick(3000);
    expect(delivered.map((d) => d.text)).toEqual(['b']);
    expect(queue.status(b.id).state).toBe('delivered');
  });

  it('a pump round and a withdraw never both take the message (same chain)', async () => {
    const { queue, state, delivered, a } = await holdThree();
    state.busy = false;
    const [result] = await Promise.all([
      queue.withdraw(a.id, { by: 'alice', token: a.withdrawToken }),
      tick(3000),
    ]);
    const wasDelivered = delivered.some((d) => d.text === 'a');
    expect(result.ok).toBe(!wasDelivered);
    if (!result.ok) expect(['in-flight', 'already-delivered']).toContain(result.state);
    expect(delivered.filter((d) => d.text === 'a').length + (result.ok ? 1 : 0)).toBe(1);
  });

  it('persists the withdrawal; a restart keeps it in the history', async () => {
    const { queue, a, file } = await holdThree();
    await queue.withdraw(a.id, { by: 'ui' });
    queue.stop();
    const again = createDeliveryQueue({
      file,
      probe: async () => fakeState({ busy: true }),
      deliver: async () => {},
      now: () => Date.now(),
      log: { warn: vi.fn() },
    });
    expect(again.heldFor(PANE_KEY).map((e) => e.text)).toEqual(['b', 'c']);
    expect(again.status(a.id)).toMatchObject({ state: 'withdrawn', by: 'ui' });
    expect(again.history(PANE_KEY)[0].withdrawnAt).toBeTruthy();
  });

  it('withdrawing the last held message leaves the history; the stale pruning removes the target', async () => {
    const ctx = setup({ state: fakeState({ busy: true }) });
    const { queue } = ctx;
    const a = await queue.submit(PANE, 'only', { from: 'alice' });
    await queue.withdraw(a.id, { by: 'alice', token: a.withdrawToken });
    expect(queue.held()).toEqual([]);
    expect(queue.history(PANE_KEY)).toHaveLength(1);
    expect(queue.status(a.id).state).toBe('withdrawn');
  });
});

describe('deliveryQueue - blockade signals', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('lists a message that waits longer than the threshold while its target runs no turn', async () => {
    // the first message starts a turn that never shows (no busy, no counter): the second waits
    const { queue } = setup({ queue: { startGraceMs: 1e9 } });
    await queue.submit(PANE, 'first');
    const second = await queue.submit(PANE, 'second', { from: 'omp-worker' });
    expect(second.queued).toBe(true);
    await tick(1000);
    expect(queue.stalled(60_000)).toEqual([]);
    await tick(61_000);
    expect(queue.stalled(60_000)).toEqual([
      {
        key: PANE_KEY,
        target: PANE,
        count: 1,
        state: 'idle',
        oldest: expect.objectContaining({ id: second.id, from: 'omp-worker' }),
      },
    ]);
  });

  it('names a dialog as the reason, and leaves a busy target out', async () => {
    const { queue, state } = setup({ state: fakeState({ dialog: true }) });
    await queue.submit(PANE, 'wait');
    await tick(61_000);
    expect(queue.stalled(60_000)).toMatchObject([{ key: PANE_KEY, state: 'dialog' }]);
    state.dialog = false;
    state.busy = true;
    await tick(1000);
    expect(queue.stalled(60_000)).toEqual([]);
  });

  it('tells who was gone and since when when it drops the messages of a target', async () => {
    const onGone = vi.fn();
    const { queue } = setup({
      state: fakeState({ running: false }),
      queue: { goneMs: 5000, onGone },
    });
    const start = Date.now();
    await queue.submit(PANE, 'a', { from: 'omp-worker' });
    await queue.submit(PANE, 'b');
    await tick(6000);
    expect(onGone).toHaveBeenCalledTimes(1);
    expect(onGone).toHaveBeenCalledWith({
      key: PANE_KEY,
      target: PANE,
      count: 2,
      reason: 'agent not running',
      since: start,
      from: 'omp-worker',
    });
  });

  it('tells when a target got a message', async () => {
    const onDelivered = vi.fn();
    const { queue } = setup({ queue: { onDelivered } });
    await queue.submit(PANE, 'hello');
    expect(onDelivered).toHaveBeenCalledWith(PANE_KEY);
  });
});
