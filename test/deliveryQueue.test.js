import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  createDeliveryQueue,
  targetKey,
  TargetNotConnectedError,
} from '../server/services/deliveryQueue.js';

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
    await tick();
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

    await tick(6000);
    expect(failing.status(res.id).state).toBe('held');
    expect(warn).toHaveBeenCalled();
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

    // the turn ends: the waiting message follows
    state.busy = false;
    state.turns = 1;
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
