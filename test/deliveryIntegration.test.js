/**
 * Integration test of the delivery path: an HTTP message for a pane goes through the delivery
 * queue, the real delivery probe (with the transcript of a fake agent) and the real typing into
 * a real PTY that runs the fake agent.
 *
 * The fake agent stands in for Claude: it records every pasted message in a Claude-shaped
 * transcript, works for a moment and ends its turn. Two messages in one turn would show up as
 * two user records without a turn_duration between them — that is what the queue prevents.
 *
 * The pane is a real agent PTY: a holder process runs the fake agent in a terminal, the server
 * attaches to it like it does after a restart.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';
import express from 'express';

import { paneIdOf } from '../config/ptyEnv.js';
import { createPaneMessageHandler, PANE_MESSAGE_PATH } from '../server/services/agentMessages.js';
import { createDeliveryQueue, TargetNotConnectedError } from '../server/services/deliveryQueue.js';
import { createDeliveryProbe } from '../server/services/deliveryProbe.js';
import {
  openTerminalPty,
  getAllPtySessions,
  killPanePtys,
  killPtySession,
  restoreHeldPtys,
  typeIntoPanePty,
} from '../server/services/ptyService.js';

const modulePath = import.meta.url.startsWith('file:')
  ? fileURLToPath(import.meta.url)
  : import.meta.url;
const ROOT = path.resolve(path.dirname(modulePath), '..');
const HOLDER = path.join(ROOT, 'server', 'services', 'ptyHolder.js');
const FAKE_AGENT = path.join(ROOT, 'test', 'fixtures', 'delivery', 'fakeAgent.mjs');
const PANE = 'p1';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Waits for a condition (sync or async); fails the test when it takes too long */
const waitFor = async (predicate, label, timeout = 15000) => {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await predicate();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timeout while waiting for ${label}`);
    await sleep(50);
  }
};

describe('delivery over HTTP, queue, probe and a real PTY', () => {
  let dir;
  let dataDir;
  let transcriptFile;
  let statusFile;
  let storeFile;
  let queue;
  let server;
  let port;
  let holders;
  let warnings;
  let previousDataPath;

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dlv-'));
    dataDir = path.join(dir, 'data');
    fs.mkdirSync(path.join(dataDir, 'pty'), { recursive: true });
    transcriptFile = path.join(dir, 'transcript.jsonl');
    statusFile = path.join(dir, 'status');
    storeFile = path.join(dir, 'delivery-queue.json');
    holders = [];
    warnings = [];
    // the holder sockets live in the data dir of the server, here a temp one
    previousDataPath = process.env.DEVORBIT_DATA_PATH;
    process.env.DEVORBIT_DATA_PATH = dataDir;

    queue = createQueue();
    queue.start();

    const app = express();
    app.use(express.json());
    app.post(
      PANE_MESSAGE_PATH,
      createPaneMessageHandler({
        queue,
        paneHasPty: (paneId) => getAllPtySessions().some((s) => paneIdOf(s.id) === paneId),
      })
    );
    server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    port = server.address().port;
  });

  afterEach(async () => {
    queue?.stop();
    killPanePtys(PANE);
    for (const id of getAllPtySessions().map((s) => s.id)) killPtySession(id);
    await sleep(100);
    // the holders are detached: their group dies with them
    for (const holder of holders) {
      try {
        process.kill(-holder.pid, 'SIGKILL');
      } catch {
        /* the holder is gone */
      }
    }
    await new Promise((resolve) => server.close(resolve));
    if (previousDataPath === undefined) delete process.env.DEVORBIT_DATA_PATH;
    else process.env.DEVORBIT_DATA_PATH = previousDataPath;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  /** The queue of the server: the real probe, the real typing into the pane */
  const createQueue = () =>
    createDeliveryQueue({
      file: storeFile,
      probe: createDeliveryProbe({
        listRows: async () => ({
          rows: [
            {
              id: 'interactive-fake',
              kind: 'interactive',
              paneId: PANE,
              sessionId: 'fake-session',
              cwd: dir,
              pid: 4242,
              status: status() === 'busy' ? 'busy' : 'idle',
              waitingFor: null,
            },
          ],
        }),
        ptySessions: getAllPtySessions,
        // the transcript of the fake agent: the probe counts its finished turns
        locate: async () => transcriptFile,
        // the rows of the fake agent change with every poll: the test wants them fresh (the
        // server keeps them for the TTL of the watcher)
        rowsCacheMs: 0,
      }),
      deliver: async (target, text) => {
        if (target.via !== 'pane') throw new Error(`unexpected target ${target.via}`);
        // a pane whose agent terminal is not attached: the queue keeps the message (Fix B)
        if (!typeIntoPanePty(target.paneId, text)) throw new TargetNotConnectedError();
      },
      onChange: () => {},
      pollMs: 150,
      log: { warn: (message) => warnings.push(String(message)), error: () => {}, log: () => {} },
    });

  /** What the agent row reports: the state the fake agent wrote */
  const status = () => {
    try {
      return fs.readFileSync(statusFile, 'utf8').trim();
    } catch {
      return 'idle';
    }
  };

  /** The records of the transcript: 'user' for a message, 'turn' for the end of a turn */
  const shapes = () =>
    records().map((record) => {
      if (record.type === 'user') return 'user';
      if (record.type === 'system' && record.subtype === 'turn_duration') return 'turn';
      return 'other';
    });

  /** The turns the fake agent finished */
  const turns = () => shapes().filter((shape) => shape === 'turn').length;

  /** The messages the fake agent received */
  const messages = () =>
    records()
      .filter((record) => record.type === 'user')
      .map((record) => record.message.content);

  /** The records of the transcript (the file appears with the first message) */
  const records = () => {
    let raw = '';
    try {
      raw = fs.readFileSync(transcriptFile, 'utf8');
    } catch {
      return [];
    }
    return raw
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  };

  /** Starts the fake agent in a real agent PTY (a holder process, like the server starts one) */
  const startPane = async ({ turnMs, busyMs = 0 }) => {
    const id = `agent-${PANE}-${Date.now()}`;
    const socketPath = path.join(dataDir, 'pty', `${id}.sock`);
    const logPath = path.join(dataDir, 'pty', `${id}.log`);
    const spec = {
      id,
      file: process.execPath,
      args: [FAKE_AGENT, transcriptFile, statusFile],
      cwd: dir,
      cols: 80,
      rows: 24,
      env: {
        ...process.env,
        FAKE_AGENT_TURN_MS: String(turnMs),
        FAKE_AGENT_BUSY_MS: String(busyMs),
      },
      socketPath,
      logPath,
    };
    const log = fs.openSync(logPath, 'w');
    const holder = spawn(process.execPath, [HOLDER], {
      detached: true,
      stdio: ['ignore', log, log],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', ORKUMO_PTY_HOLDER: JSON.stringify(spec) },
    });
    holder.unref();
    fs.closeSync(log);
    holders.push(holder);
    // the holder listens on its socket; the server attaches to it like after a restart
    await waitFor(() => fs.existsSync(socketPath), 'the holder socket');
    await restoreHeldPtys();
    return id;
  };

  /** Posts a message to the pane, like the composer does */
  const post = async (text) => {
    const response = await fetch(
      `http://127.0.0.1:${port}${PANE_MESSAGE_PATH.replace(':paneId', PANE)}`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text }),
      }
    );
    return response.json();
  };

  it('gives a busy agent one message per turn', async () => {
    await startPane({ turnMs: 400, busyMs: 1500 });
    await waitFor(() => status() === 'busy', 'the busy agent');

    const first = await post('eins');
    const second = await post('zwei');
    const third = await post('drei');

    // the agent works: the messages wait in the order they came in
    expect(first).toMatchObject({ delivered: false, queued: true, position: 1 });
    expect(second).toMatchObject({ delivered: false, queued: true, position: 2 });
    expect(third).toMatchObject({ delivered: false, queued: true, position: 3 });

    await waitFor(
      () =>
        [first.id, second.id, third.id].every((id) => queue.status(id).state === 'delivered') &&
        messages().length === 3 &&
        turns() === 3,
      'the delivery of the three messages'
    );

    // every message got its own turn: no two messages in one turn
    expect(messages()).toEqual(['eins', 'zwei', 'drei']);
    expect(shapes()).toEqual(['user', 'turn', 'user', 'turn', 'user', 'turn']);
  }, 30000);

  it('keeps the held messages over a restart and delivers them when the pane comes back', async () => {
    await startPane({ turnMs: 400, busyMs: 5000 });
    await waitFor(() => status() === 'busy', 'the busy agent');

    const first = await post('erst');
    const second = await post('zweit');
    expect(first).toMatchObject({ queued: true, position: 1 });
    expect(second).toMatchObject({ queued: true, position: 2 });

    // the server stops: the queue stops, its store stays
    queue.stop();
    const store = JSON.parse(fs.readFileSync(storeFile, 'utf8'));
    expect(store.targets[`pane:${PANE}`].held.map((h) => h.text)).toEqual(['erst', 'zweit']);

    // the pane is not connected any more: its agent terminal is gone
    killPanePtys(PANE);
    await waitFor(
      () => !getAllPtySessions().some((s) => paneIdOf(s.id) === PANE),
      'the end of the agent terminal'
    );
    await waitFor(() => status() === 'idle', 'the idle agent');

    // the new server reads the same store and finds the messages waiting
    const queueB = createQueue();
    queueB.start();
    expect(queueB.status(first.id)).toMatchObject({ state: 'held', position: 1 });
    expect(queueB.status(second.id)).toMatchObject({ state: 'held', position: 2 });
    expect(messages()).toEqual([]);

    // a pane that runs no agent terminal cannot be typed into: the messages wait (Fix B)
    const shell = await openTerminalPty(`agent-${PANE}-${Date.now()}`, dir);
    await sleep(400);
    expect(queueB.status(first.id)).toMatchObject({ state: 'held' });
    expect(queueB.status(second.id)).toMatchObject({ state: 'held' });
    expect(messages()).toEqual([]);
    // the queue tried to type into the pane and kept the message (Fix B)
    expect(warnings.some((warning) => warning.includes('is not connected'))).toBe(true);
    killPtySession(shell.sessionId);

    // the agent terminal comes back: the messages go out in the order they came in
    await startPane({ turnMs: 400 });
    await waitFor(
      () =>
        queueB.status(first.id).state === 'delivered' &&
        queueB.status(second.id).state === 'delivered' &&
        messages().length === 2 &&
        turns() === 2,
      'the delivery of the held messages'
    );

    expect(messages()).toEqual(['erst', 'zweit']);
    expect(shapes()).toEqual(['user', 'turn', 'user', 'turn']);
  }, 30000);
});
