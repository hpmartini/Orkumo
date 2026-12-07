// WebSocket upgrade origin gate through the real server: the packaged Electron renderer runs on
// file://, and Chromium sends `Origin: file://` on its WebSocket upgrades (fetches send "null"),
// which a sandboxed iframe sends too; Electron main adds the per-launch renderer secret.
// The upgrades target an unknown module path, so an origin that passes the gate gets 404 from the
// dispatcher and a refused one 403, without spawning a PTY.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawn, execFileSync } from 'child_process';
import fs from 'fs';
import http from 'http';
import net from 'net';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Ends the PTY holders a test server started (they outlive it by design) */
function endHolders(dataDir) {
  const dir = path.join(dataDir, 'pty');
  if (!fs.existsSync(dir)) return;
  const socks = fs.readdirSync(dir).filter((f) => f.endsWith('.sock'));
  for (const sock of socks) {
    try {
      const pids = execFileSync('lsof', ['-t', path.join(dir, sock)], { encoding: 'utf8' });
      for (const pid of pids.split('\n').filter(Boolean)) process.kill(Number(pid), 'SIGTERM');
    } catch {
      // no holder on it any more
    }
  }
}

const freePort = () =>
  new Promise((resolve) => {
    const s = net.createServer().listen(0, () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

// secret: what Electron main sends over the fork IPC channel (never in the env)
const startServer = async (extraEnv, secret) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orkumo-upgrade-'));
  const port = await freePort();
  const env = {
    ...process.env,
    HOME: dataDir,
    SERVER_PORT: String(port),
    DEVORBIT_DATA_PATH: dataDir,
    DEVHUB_PREMIUM_DIR: '/nonexistent-orkumo-modules',
  };
  delete env.ELECTRON_MODE;
  Object.assign(env, extraEnv);
  const child = spawn(process.execPath, ['server/index.js'], {
    cwd: ROOT,
    env,
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  if (secret) child.send({ type: 'renderer-secret', secret });
  for (let i = 0; i < 120; i++) {
    const up = await fetch(`http://127.0.0.1:${port}/api/config`).then(
      (r) => r.ok,
      () => false
    );
    if (up) break;
    await new Promise((r) => setTimeout(r, 500));
  }
  return { port, child, dataDir };
};

const upgradeStatus = (port, origin, extraHeaders = {}, path = '/api/modules/none/ws') =>
  new Promise((resolve, reject) => {
    const req = http.request({
      port,
      host: '127.0.0.1',
      path,
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Version': '13',
        'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
        Origin: origin,
        ...extraHeaders,
      },
    });
    req.on('response', (res) => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on('upgrade', (res, socket) => {
      socket.destroy();
      resolve(res.statusCode);
    });
    req.on('error', reject);
    req.end();
  });

describe('WebSocket upgrade origin gate', { timeout: 30_000 }, () => {
  let electron;
  let browser;

  const SECRET = 'a'.repeat(64);
  const marked = { 'X-Orkumo-Renderer': SECRET };

  beforeAll(async () => {
    [electron, browser] = await Promise.all([
      startServer({ ELECTRON_MODE: 'true' }, SECRET),
      startServer({}),
    ]);
  }, 90_000);

  afterAll(() => {
    for (const s of [electron, browser]) {
      s?.child.kill();
      if (s) endHolders(s.dataDir);
      if (s) fs.rmSync(s.dataDir, { recursive: true, force: true });
    }
  });

  it('lets the packaged renderer (file://) through in Electron mode with the renderer secret', async () => {
    expect(await upgradeStatus(electron.port, 'file://', marked)).toBe(404);
    expect(await upgradeStatus(electron.port, 'null', marked)).toBe(404);
  });

  it('refuses file:// and null (sandboxed frames) without the renderer secret', async () => {
    expect(await upgradeStatus(electron.port, 'file://')).toBe(403);
    expect(await upgradeStatus(electron.port, 'null')).toBe(403);
    expect(
      await upgradeStatus(electron.port, 'file://', { 'X-Orkumo-Renderer': 'b'.repeat(64) })
    ).toBe(403);
  });

  it('refuses file:// outside Electron, secret header or not', async () => {
    expect(await upgradeStatus(browser.port, 'file://')).toBe(403);
    expect(await upgradeStatus(browser.port, 'file://', marked)).toBe(403);
  });

  it('refuses a foreign origin even in Electron mode', async () => {
    expect(await upgradeStatus(electron.port, 'https://evil.example')).toBe(403);
  });

  it('gates the code-server proxy like every upgrade', async () => {
    const proxy = '/api/code-server/proxy/stable-1';
    expect(await upgradeStatus(browser.port, 'https://evil.example', {}, proxy)).toBe(403);
    expect(await upgradeStatus(electron.port, 'file://', {}, proxy)).toBe(403);
    // HTTP through the proxy passes the same opaque-origin gate as every /api route
    const status = await new Promise((resolve, reject) => {
      http
        .get({ port: electron.port, host: '127.0.0.1', path: proxy, headers: { Origin: 'null' } })
        .on('response', (res) => {
          res.resume();
          resolve(res.statusCode);
        })
        .on('error', reject);
    });
    expect(status).toBe(403);
  });
});
