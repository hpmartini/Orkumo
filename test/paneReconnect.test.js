import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawn } from 'child_process';
import fs from 'fs';
import net from 'net';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import WebSocket from 'ws';

/**
 * An agent is stopped while its pane has lost the connection: the pane that reconnects by itself
 * must not start it again. Real server, real PTY holder; only the `claude` binary is a stub.
 */
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ork-rc-'));
const starts = path.join(tmp, 'starts');
const SESSION = '11111111-2222-4333-8444-555555555555';
let server;
let port;

const count = () =>
  fs.existsSync(starts) ? fs.readFileSync(starts, 'utf8').trim().split('\n').length : 0;

/** Opens the pane's socket; `first(type)` waits for a message of that type */
function pane(extra = '') {
  const args = encodeURIComponent(JSON.stringify(['--session-id', SESSION]));
  const ws = new WebSocket(
    `ws://127.0.0.1:${port}/api/pty?sessionId=agent-rc1-${Date.now()}&cwd=${encodeURIComponent(tmp)}&cols=80&rows=24&command=claude&args=${args}${extra}`
  );
  const seen = [];
  ws.on('message', (data) => seen.push(JSON.parse(data.toString())));
  ws.on('error', () => {});
  const first = async (...types) => {
    for (let i = 0; i < 200; i++) {
      const hit = seen.find((m) => types.includes(m.type));
      if (hit) return hit;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error(`no ${types} in ${JSON.stringify(seen)}`);
  };
  const close = () =>
    new Promise((resolve) => {
      ws.once('close', resolve);
      ws.close();
    });
  return { first, close };
}

async function startServer() {
  server = spawn(process.execPath, ['server/index.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      HOME: tmp,
      PATH: `${tmp}:${process.env.PATH}`,
      CLAUDE_CONFIG_DIR: path.join(tmp, '.claude'),
      SERVER_PORT: String(port),
      DEVORBIT_DATA_PATH: path.join(tmp, 'data'),
      CLAUDE_CLI_PATH: path.join(tmp, 'claude'),
      DEVHUB_PREMIUM_DIR: '/nonexistent-orkumo-modules',
    },
    stdio: 'ignore',
  });
  for (let i = 0; i < 120; i++) {
    const up = await fetch(`http://127.0.0.1:${port}/api/orchestrator/reports`).catch(() => null);
    if (up && up.status < 500) return;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('server did not come up');
}

const stopServer = () =>
  new Promise((resolve) => {
    server.once('exit', resolve);
    server.kill();
  });

beforeAll(async () => {
  port = await new Promise((resolve) => {
    const s = net.createServer().listen(0, () => {
      const free = s.address().port;
      s.close(() => resolve(free));
    });
  });
  const claude = path.join(tmp, 'claude');
  fs.writeFileSync(
    claude,
    `#!/bin/sh\ncase "$1" in agents) echo '[]'; exit;; --session-id) echo x >> '${starts}'; exec sleep 300;; esac\n`,
    { mode: 0o755 }
  );
  await startServer();
}, 90_000);

const stop = () =>
  fetch(`http://127.0.0.1:${port}/api/agents/panes/rc1/stop`, { method: 'POST' }).then((r) =>
    r.json()
  );

afterAll(async () => {
  await stop().catch(() => {});
  await stopServer();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('pane that reconnects by itself', () => {
  it('reattaches to the running agent, but never starts a stopped one; Reattach does', async () => {
    const open = pane();
    expect(await open.first('connected', 'error')).toMatchObject({ type: 'connected' });
    await open.close();

    const back = pane('&reconnect=1');
    expect(await back.first('connected', 'exit')).toMatchObject({ reattached: true });
    await back.close();
    await expect.poll(count).toBe(1);

    // the pane is offline while the user stops the agent elsewhere
    expect(await stop()).toMatchObject({ stopped: 1 });
    const late = pane('&reconnect=1');
    expect(await late.first('connected', 'exit')).toMatchObject({ type: 'exit', stopped: true });
    expect(count()).toBe(1);

    // and it holds when the server restarts before the pane is back
    await stopServer();
    await startServer();
    const afterRestart = pane('&reconnect=1');
    expect(await afterRestart.first('connected', 'exit')).toMatchObject({
      type: 'exit',
      stopped: true,
    });
    expect(count()).toBe(1);

    const byHand = pane();
    expect(await byHand.first('connected', 'exit')).toMatchObject({ reattached: false });
    await expect.poll(count).toBe(2);
    await byHand.close();
    // running again: the next dropped connection reattaches as before
    const again = pane('&reconnect=1');
    expect(await again.first('connected', 'exit')).toMatchObject({ reattached: true });
    await again.close();
  }, 90_000);
});
