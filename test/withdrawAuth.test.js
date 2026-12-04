/**
 * The withdraw route behind the REAL guards (remoteAccess: renderer secret, loopback origin) over
 * a real delivery queue. An agent has a shell: a forged X-Orkumo-Pane or a loopback Origin proves
 * nothing. The owner is the renderer secret; an agent needs the per-message token of its own send.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import express from 'express';
import { createDeliveryQueue } from '../server/services/deliveryQueue.js';
import * as remoteAccess from '../server/services/remoteAccess.js';
import {
  createWithdrawHandler,
  withdrawCaller,
  WITHDRAW_PATH,
} from '../server/services/agentMessages.js';

const SECRET = 'r'.repeat(40);
const PANE = { via: 'pane', paneId: 'pa' };
const ROWS = [
  { id: 'omp-A', sessionId: 'sess-A', paneId: 'pa' },
  { id: 'omp-B', sessionId: 'sess-B', paneId: 'pb' },
];

describe('DELETE /api/agents/delivery-queue/:id behind the real guards', () => {
  let dir;
  let queue;
  let server;
  let port;

  const build = () =>
    createDeliveryQueue({
      file: path.join(dir, 'q.json'),
      probe: async () => ({ running: true, busy: true, dialog: false, turns: 0 }),
      deliver: async () => {},
      log: { warn() {} },
    });

  beforeEach(async () => {
    remoteAccess.setRendererSecret(SECRET);
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'withdraw-auth-'));
    queue = build();
    queue.start();
    const app = express();
    app.delete(
      WITHDRAW_PATH,
      createWithdrawHandler({ queue, caller: withdrawCaller, sessions: async () => ROWS })
    );
    server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    port = server.address().port;
  });

  afterEach(async () => {
    remoteAccess.setRendererSecret('');
    queue.stop();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  });

  /** node:http, so the Origin header goes out as written */
  const del = (id, headers = {}) =>
    new Promise((resolve, reject) => {
      const req = http.request(
        {
          host: '127.0.0.1',
          port,
          path: `/api/agents/delivery-queue/${id}`,
          method: 'DELETE',
          headers,
        },
        (res) => {
          let text = '';
          res.on('data', (c) => (text += c));
          res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(text) }));
        }
      );
      req.on('error', reject);
      req.end();
    });

  const hold = async () => {
    const one = await queue.submit(PANE, 'one', { from: 'sess-A' });
    const two = await queue.submit(PANE, 'two', { from: 'sess-A' });
    return { one, two };
  };
  const stillHeld = (one, two) => {
    expect(queue.status(one.id)).toMatchObject({ state: 'held', position: 1 });
    expect(queue.status(two.id)).toMatchObject({ state: 'held', position: 2 });
  };

  it('submit hands the submitter a random token of a held message, not an immediate delivery', async () => {
    const { one, two } = await hold();
    expect(one.withdrawToken).toMatch(/^[\w-]{22,}$/);
    expect(two.withdrawToken).not.toBe(one.withdrawToken);
    expect(JSON.stringify(queue.held())).not.toContain(one.withdrawToken);
    expect(JSON.stringify(queue.status(one.id))).not.toContain(one.withdrawToken);
  });

  it('the forged pane header of the sender, without a token: 403, the message stays', async () => {
    const { one, two } = await hold();
    const res = await del(one.id, { 'x-orkumo-pane': 'pa' });
    expect(res.status).toBe(403);
    stillHeld(one, two);
  });

  it('a loopback Origin claiming to be the UI, without the renderer secret: 403', async () => {
    const { one, two } = await hold();
    for (const headers of [
      { origin: 'http://localhost:3000' },
      { origin: 'http://127.0.0.1:3099', 'x-orkumo-pane': 'pa' },
      { origin: 'http://localhost:3000', 'x-orkumo-renderer': 'wrong'.padEnd(40, 'x') },
    ]) {
      expect((await del(one.id, headers)).status).toBe(403);
    }
    stillHeld(one, two);
  });

  it('a wrong token, the token of another message, or the token without the sender pane: 403', async () => {
    const { one, two } = await hold();
    for (const headers of [
      { 'x-orkumo-pane': 'pa', 'x-orkumo-withdraw-token': 'nope' },
      { 'x-orkumo-pane': 'pa', 'x-orkumo-withdraw-token': two.withdrawToken },
      { 'x-orkumo-pane': 'pb', 'x-orkumo-withdraw-token': one.withdrawToken },
      { 'x-orkumo-withdraw-token': one.withdrawToken },
    ]) {
      expect((await del(one.id, headers)).status).toBe(403);
    }
    stillHeld(one, two);
  });

  it('the right token from the sender pane withdraws (200), history by sender', async () => {
    const { one, two } = await hold();
    const res = await del(one.id, {
      'x-orkumo-pane': 'pa',
      'x-orkumo-withdraw-token': one.withdrawToken,
    });
    expect(res.status).toBe(200);
    expect(queue.status(one.id)).toMatchObject({ state: 'withdrawn', by: 'sess-A' });
    expect(queue.status(two.id)).toMatchObject({ state: 'held', position: 1 });
  });

  it('the renderer secret withdraws any message (200), history by ui', async () => {
    const { one } = await hold();
    const res = await del(one.id, { 'x-orkumo-renderer': SECRET });
    expect(res.status).toBe(200);
    expect(queue.status(one.id)).toMatchObject({ state: 'withdrawn', by: 'ui' });
  });

  it('the token survives a restart; only its hash is stored', async () => {
    const { one, two } = await hold();
    queue.stop();
    expect(fs.readFileSync(path.join(dir, 'q.json'), 'utf8')).not.toContain(one.withdrawToken);
    queue = build();
    // the server of the test still points at the first queue: rebuild the app on the new one
    await new Promise((resolve) => server.close(resolve));
    const app = express();
    app.delete(
      WITHDRAW_PATH,
      createWithdrawHandler({ queue, caller: withdrawCaller, sessions: async () => ROWS })
    );
    server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    port = server.address().port;
    const headers = { 'x-orkumo-pane': 'pa' };
    expect((await del(one.id, { ...headers, 'x-orkumo-withdraw-token': 'nope' })).status).toBe(403);
    stillHeld(one, two);
    expect(
      (await del(one.id, { ...headers, 'x-orkumo-withdraw-token': one.withdrawToken })).status
    ).toBe(200);
  });
});
