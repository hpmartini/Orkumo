import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import express from 'express';
import rateLimit from 'express-rate-limit';
import { isAgentRead } from '../server/services/agentLimits.js';

let server;
let base;
beforeAll(async () => {
  const app = express();
  const limited = rateLimit({
    windowMs: 60_000,
    max: 2,
    skip: isAgentRead,
    validate: false,
  });
  app.all('/{*any}', limited, (_req, res) => res.json({}));
  await new Promise((resolve) => (server = app.listen(0, '127.0.0.1', resolve)));
  base = `http://127.0.0.1:${server.address().port}`;
});
afterAll(() => new Promise((resolve) => server.close(resolve)));
const status = async (method, path) => (await fetch(base + path, { method })).status;

describe('limit of agent operations (A-164)', () => {
  it('reads of a busy window never use it up, actions still meet it', async () => {
    for (let i = 0; i < 10; i++) {
      expect(await status('GET', '/api/agents/context')).toBe(200);
      expect(await status('POST', '/api/agents/chat/view')).toBe(200);
    }
    expect(await status('POST', '/api/agents/a/stop')).toBe(200);
    expect(await status('DELETE', '/api/agents/a')).toBe(200);
    expect(await status('POST', '/api/agents/a/stop')).toBe(429);
    expect(await status('GET', '/api/agents/context')).toBe(200);
  });
});
