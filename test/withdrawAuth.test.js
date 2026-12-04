/**
 * The withdraw route behind the REAL guard (remoteAccess: renderer secret) over a real delivery
 * queue, and the route as wired in server/index.js. An agent has a shell: a forged X-Orkumo-Pane,
 * a loopback Origin or a token file proves nothing, so only the renderer secret withdraws; agent
 * self-withdraw stays off until the server can attest the caller (peer pid -> pty holder -> pane).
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
  WITHDRAW_PATH,
  withdrawOwner,
} from '../server/services/agentMessages.js';

const SECRET = 'r'.repeat(40);
const PANE = { via: 'pane', paneId: 'pa' };

describe('DELETE /api/agents/delivery-queue/:id behind the real guard', () => {
  let dir;
  let queue;
  let server;
  let port;

  beforeEach(async () => {
    remoteAccess.setRendererSecret(SECRET);
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'withdraw-auth-'));
    queue = createDeliveryQueue({
      file: path.join(dir, 'q.json'),
      probe: async () => ({ running: true, busy: true, dialog: false, turns: 0 }),
      deliver: async () => {},
      log: { warn() {} },
    });
    queue.start();
    const app = express();
    app.delete(WITHDRAW_PATH, createWithdrawHandler({ queue, isOwner: withdrawOwner }));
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

  it('submit hands out no token', async () => {
    const { one } = await hold();
    expect(one).not.toHaveProperty('withdrawToken');
  });

  it('the forged pane header of the sender: 403, the message stays', async () => {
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

  it('a token header, even a right-looking one, opens nothing', async () => {
    const { one, two } = await hold();
    for (const headers of [
      { 'x-orkumo-pane': 'pa', 'x-orkumo-withdraw-token': 'nope' },
      { 'x-orkumo-withdraw-token': one.id },
    ]) {
      expect((await del(one.id, headers)).status).toBe(403);
    }
    stillHeld(one, two);
  });

  it('the renderer secret withdraws any message (200), history by ui', async () => {
    const { one } = await hold();
    const res = await del(one.id, { 'x-orkumo-renderer': SECRET });
    expect(res.status).toBe(200);
    expect(queue.status(one.id)).toMatchObject({ state: 'withdrawn', by: 'ui' });
  });

  it('unknown id: 403 without the secret (no id probing), 404 with it', async () => {
    expect((await del('nope', { 'x-orkumo-pane': 'pa' })).status).toBe(403);
    expect((await del('nope', { 'x-orkumo-renderer': SECRET })).status).toBe(404);
  });
});

describe('server/index.js wiring', () => {
  const index = fs.readFileSync(
    path.join(path.dirname(new URL(import.meta.url).pathname), '../server/index.js'),
    'utf8'
  );
  const route = index.slice(index.indexOf('app.delete(\n  WITHDRAW_PATH'));
  const wired = route.slice(0, route.indexOf(');') + 2);

  it('the withdraw route runs no session lookup (orchestratorSessions has side effects)', () => {
    expect(wired).toContain('createWithdrawHandler');
    expect(wired).not.toContain('orchestratorSessions');
    expect(wired).not.toContain('sessions');
  });
});
