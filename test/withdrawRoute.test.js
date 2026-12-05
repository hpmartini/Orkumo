/**
 * The withdraw route over a real delivery queue: only the Orkumo app itself (the UI principal)
 * takes a message back. Agents cannot be told apart safely yet, so no identity an agent can
 * claim (pane header, body, query, sender name) opens it, and nothing is looked up before the
 * check.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import express from 'express';
import { createDeliveryQueue } from '../server/services/deliveryQueue.js';
import { createWithdrawHandler, WITHDRAW_PATH } from '../server/services/agentMessages.js';

const PANE = { via: 'pane', paneId: 'pa' };

describe('DELETE /api/agents/delivery-queue/:id', () => {
  let dir;
  let queue;
  let server;
  let base;
  let owner;

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'withdraw-'));
    queue = createDeliveryQueue({
      file: path.join(dir, 'q.json'),
      probe: async () => ({ running: true, busy: true, dialog: false, turns: 0 }),
      deliver: async () => {},
      log: { warn() {} },
    });
    queue.start();
    // the test's stand-in for the app's guard: `x-test-ui` is the renderer secret
    owner = vi.fn((req) => req.get('x-test-ui') === 'secret');
    const app = express();
    app.use(express.json());
    app.delete(WITHDRAW_PATH, createWithdrawHandler({ queue, isOwner: owner }));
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
  const UI = { 'x-test-ui': 'secret' };
  /** Two held messages of agent A (by its session id) behind a busy target */
  const hold = async () => {
    const a1 = await queue.submit(PANE, 'one', { from: 'sess-A' });
    const a2 = await queue.submit(PANE, 'two', { from: 'omp-A' });
    return [a1.id, a2.id];
  };

  it('the app (ui) withdraws any message, the rest move up', async () => {
    const [one, two] = await hold();
    const res = await del(one, { headers: UI });
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ ok: true, state: 'withdrawn' });
    expect(queue.status(one)).toMatchObject({ state: 'withdrawn', by: 'ui' });
    expect(queue.status(two)).toMatchObject({ state: 'held', position: 1 });
  });

  it('no agent withdraws, not even the sender: pane header, body, query, sender name', async () => {
    const [one, two] = await hold();
    const attempts = [
      { headers: { 'x-orkumo-pane': 'pa' } },
      { headers: { 'x-orkumo-pane': 'pb' } },
      { headers: { 'x-orkumo-pane': 'pa', 'x-orkumo-withdraw-token': 'anything' } },
      { headers: { 'x-orkumo-pane': 'pa' }, body: { by: 'ui' } },
      { headers: { 'x-orkumo-pane': 'pa' }, body: { by: 'sess-A' } },
      { body: { by: 'omp-A' } },
      { headers: { 'x-orkumo-pane': 'unknown-pane' } },
      { headers: { origin: 'http://localhost:3000' } },
      {},
    ];
    for (const attempt of attempts) {
      const res = await del(one, attempt);
      expect(res.status).toBe(403);
      expect(res.json.state).toBe('forbidden');
    }
    expect((await del(`${one}?by=ui`, { headers: { 'x-orkumo-pane': 'pa' } })).status).toBe(403);
    expect(queue.status(one)).toMatchObject({ state: 'held', position: 1 });
    expect(queue.status(two)).toMatchObject({ state: 'held', position: 2 });
  });

  it('the auth check comes first: an unknown id is 403 for others, 404 only for the app', async () => {
    expect((await del('nope', { headers: { 'x-orkumo-pane': 'pa' } })).status).toBe(403);
    expect((await del('nope')).status).toBe(403);
    expect((await del('nope', { headers: UI })).status).toBe(404);
  });

  it('409 for a withdrawn (not held any more) message', async () => {
    const [one] = await hold();
    await queue.withdraw(one, { by: 'ui' });
    const again = await del(one, { headers: UI });
    expect(again.status).toBe(409);
    expect(again.json.state).toBe('already-delivered');
  });
});
