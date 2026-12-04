/**
 * The withdraw route over a real delivery queue: the caller is derived from the request (the
 * app, or the agent whose pane it names), never from what the body claims.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import express from 'express';
import { createDeliveryQueue } from '../server/services/deliveryQueue.js';
import {
  createWithdrawHandler,
  withdrawerOf,
  WITHDRAW_PATH,
} from '../server/services/agentMessages.js';

const PANE = { via: 'pane', paneId: 'pa' };
const ROWS = [
  { id: 'omp-A', sessionId: 'sess-A', paneId: 'pa', name: 'Alpha' },
  { id: 'omp-B', sessionId: 'sess-B', paneId: 'pb', name: 'Beta' },
];

describe('withdrawerOf', () => {
  it('is ui for the app, the ids of the pane session for an agent, nothing otherwise', () => {
    expect(withdrawerOf({ ui: true, paneId: null }, ROWS)).toBe('ui');
    expect(withdrawerOf({ ui: false, paneId: 'pa' }, ROWS)).toEqual(['omp-A', 'sess-A']);
    expect(withdrawerOf({ ui: false, paneId: 'zz' }, ROWS)).toEqual([]);
    expect(withdrawerOf({ ui: false, paneId: null }, ROWS)).toEqual([]);
  });
});

describe('DELETE /api/agents/delivery-queue/:id', () => {
  let dir;
  let queue;
  let server;
  let base;

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'withdraw-'));
    queue = createDeliveryQueue({
      file: path.join(dir, 'q.json'),
      probe: async () => ({ running: true, busy: true, dialog: false, turns: 0 }),
      deliver: async () => {},
      log: { warn() {} },
    });
    queue.start();
    const app = express();
    app.use(express.json());
    app.delete(
      WITHDRAW_PATH,
      createWithdrawHandler({
        queue,
        // the test's stand-in for the app's guards: `x-test-ui` is the renderer secret
        caller: (req) => ({
          ui: req.get('x-test-ui') === 'secret',
          paneId: req.get('x-orkumo-pane') || null,
        }),
        sessions: async () => ROWS,
      })
    );
    server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    base = `http://127.0.0.1:${server.address().port}`;
  });

  afterEach(async () => {
    queue.stop();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const del = async (id, { headers = {}, body } = {}) => {
    const res = await fetch(`${base}/api/agents/delivery-queue/${id}`, {
      method: 'DELETE',
      headers: { 'content-type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, json: await res.json() };
  };
  /** Two held messages of agent A (by its session id) behind a busy target */
  const tokens = {};
  const hold = async () => {
    const a1 = await queue.submit(PANE, 'one', { from: 'sess-A' });
    const a2 = await queue.submit(PANE, 'two', { from: 'omp-A' });
    tokens[a1.id] = a1.withdrawToken;
    tokens[a2.id] = a2.withdrawToken;
    return [a1.id, a2.id];
  };
  const as = (id) => ({ 'x-orkumo-pane': 'pa', 'x-orkumo-withdraw-token': tokens[id] });

  it('the sender withdraws its own message with its token (200), by either of its ids', async () => {
    const [one, two] = await hold();
    const res = await del(one, { headers: as(one) });
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ ok: true, state: 'withdrawn' });
    expect((await del(two, { headers: as(two) })).status).toBe(200);
    expect(queue.held()).toEqual([]);
  });

  it('the app (ui) withdraws any message', async () => {
    const [one] = await hold();
    expect((await del(one, { headers: { 'x-test-ui': 'secret' } })).status).toBe(200);
    expect(queue.status(one).state).toBe('withdrawn');
  });

  it('agent B cannot withdraw the message of A: own identity, A as `by`, ui as `by`, no identity', async () => {
    const [one, two] = await hold();
    const attempts = [
      { headers: { 'x-orkumo-pane': 'pb', 'x-orkumo-withdraw-token': tokens[one] } },
      { headers: { 'x-orkumo-pane': 'pb' } },
      { headers: { 'x-orkumo-pane': 'pb' }, body: { by: 'omp-A' } },
      { headers: { 'x-orkumo-pane': 'pb' }, body: { by: 'Alpha' } },
      { headers: { 'x-orkumo-pane': 'pb' }, body: { by: 'ui' } },
      { body: { by: 'ui' } },
      { body: { by: 'sess-A' } },
      { headers: { 'x-orkumo-pane': 'unknown-pane' } },
    ];
    for (const attempt of attempts) {
      const res = await del(one, attempt);
      expect(res.status).toBe(403);
      expect(res.json.state).toBe('forbidden');
    }
    // `?by=` is no way in either
    expect((await del(`${one}?by=ui`, { headers: { 'x-orkumo-pane': 'pb' } })).status).toBe(403);
    expect(queue.status(one)).toMatchObject({ state: 'held', position: 1 });
    expect(queue.status(two)).toMatchObject({ state: 'held', position: 2 });
  });

  it('404 for an unknown id, 409 for a delivered one', async () => {
    expect((await del('nope', { headers: { 'x-test-ui': 'secret' } })).status).toBe(404);
    const [one] = await hold();
    await queue.withdraw(one, { by: 'ui' });
    const again = await del(one, { headers: { 'x-test-ui': 'secret' } });
    expect(again.status).toBe(409);
    expect(again.json.state).toBe('already-delivered');
  });
});
