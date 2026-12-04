// B2 (review of the withdraw feature): the renderer secret must not sit in the server's
// environment, where any process of the same user reads it (`ps -E`). Main hands it over the fork
// IPC channel; a plain `node server/index.js` has none and fails closed.
import { describe, it, expect, afterEach } from 'vitest';
import { execFileSync, fork, spawn } from 'child_process';
import { EventEmitter } from 'events';
import fs from 'fs';
import net from 'net';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { installRendererSecretChannel } from '../server/services/rendererSecretChannel.js';
import { serverExecArgv, serverForkEnv, sendSecretWhenReady } from '../electron/serverFork.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SECRET = 'c'.repeat(64);

describe('fork handshake helpers (main side)', () => {
  it('serverExecArgv drops --inspect*/--debug* and always adds --disable-sigusr1', () => {
    expect(
      serverExecArgv([
        '--inspect=9229',
        '--inspect-brk',
        '--inspect-port=1',
        '--debug',
        '--debug-port=2',
        '--max-old-space-size=512',
      ])
    ).toEqual(['--max-old-space-size=512', '--disable-sigusr1']);
    expect(serverExecArgv([])).toEqual(['--disable-sigusr1']);
  });

  it('serverExecArgv drops the value of a separate --inspect-port/--debug-port argument', () => {
    expect(serverExecArgv(['--inspect-port', '9229', '--debug-port', '1', '--foo'])).toEqual([
      '--foo',
      '--disable-sigusr1',
    ]);
  });

  it('serverForkEnv removes NODE_OPTIONS and keeps the rest', () => {
    expect(serverForkEnv({ NODE_OPTIONS: '--inspect=0', A: '1' })).toEqual({ A: '1' });
  });

  it('sendSecretWhenReady sends nothing before the ready message and exactly once after', () => {
    const sent = [];
    const proc = Object.assign(new EventEmitter(), { send: (m) => sent.push(m) });
    sendSecretWhenReady(proc, SECRET);
    expect(sent).toEqual([]);
    proc.emit('message', { type: 'other' });
    expect(sent).toEqual([]);
    proc.emit('message', { type: 'renderer-secret-ready' });
    expect(sent).toEqual([{ type: 'renderer-secret', secret: SECRET }]);
    proc.emit('message', { type: 'renderer-secret-ready' });
    proc.emit('message', { type: 'renderer-secret-ready' });
    expect(sent).toHaveLength(1);
  });
});

describe('installRendererSecretChannel', () => {
  const setup = (env = {}) => {
    const proc = Object.assign(new EventEmitter(), { env });
    const got = [];
    installRendererSecretChannel({ proc, set: (s) => got.push(s) });
    return { proc, got };
  };

  it('ignores the env variable and removes it, so no child inherits it', () => {
    const { got, proc } = setup({ DEVORBIT_RENDERER_SECRET: SECRET, KEEP: '1' });
    expect(got).toEqual([]);
    expect(proc.env).toEqual({ KEEP: '1' });
  });

  it('takes the secret from the IPC message of the parent', () => {
    const { got, proc } = setup();
    proc.emit('message', { type: 'renderer-secret', secret: SECRET });
    expect(got).toEqual([SECRET]);
  });

  it('announces that its listener is installed', () => {
    const sent = [];
    const proc = Object.assign(new EventEmitter(), { env: {}, send: (m) => sent.push(m) });
    installRendererSecretChannel({ proc, set: () => {} });
    expect(sent).toEqual([{ type: 'renderer-secret-ready' }]);
  });

  it('ignores other messages, non-string secrets and a second secret', () => {
    const { got, proc } = setup();
    proc.emit('message', { type: 'other', secret: SECRET });
    proc.emit('message', { type: 'renderer-secret', secret: 42 });
    proc.emit('message', 'renderer-secret');
    proc.emit('message', null);
    expect(got).toEqual([]);
    proc.emit('message', { type: 'renderer-secret', secret: SECRET });
    proc.emit('message', { type: 'renderer-secret', secret: 'd'.repeat(64) });
    expect(got).toEqual([SECRET]);
  });

  it('has no dev secret file: DEVORBIT_RENDERER_SECRET_FILE is ignored, left alone, and removed from the env', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orkumo-secret-file-'));
    try {
      const file = path.join(dir, 'secret');
      fs.writeFileSync(file, `${SECRET}\n`, { mode: 0o600 });
      const { got, proc } = setup({ DEVORBIT_RENDERER_SECRET_FILE: file });
      expect(got).toEqual([]);
      expect(fs.existsSync(file)).toBe(true); // never read, never deleted
      expect(proc.env.DEVORBIT_RENDERER_SECRET_FILE).toBeUndefined();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('the server fork', () => {
  it('main.js forks the server with --disable-sigusr1 (no inspector on SIGUSR1)', () => {
    const main = fs.readFileSync(path.join(ROOT, 'electron/main.js'), 'utf8');
    const forkCall = main.slice(main.indexOf('fork(serverPath'));
    const options = forkCall.slice(0, forkCall.indexOf('});'));
    expect(options).toContain('execArgv: serverExecArgv(process.execArgv)');
    expect(options).toContain('env: serverForkEnv(env)');
  });

  it('a child forked that way ignores SIGUSR1 and opens no inspector', async () => {
    const child = fork(path.join(ROOT, 'test/fixtures/idle-child.js'), [], {
      execArgv: [...process.execArgv, '--disable-sigusr1'],
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    });
    let err = '';
    child.stderr.on('data', (d) => (err += d));
    await new Promise((r) => child.once('message', r));
    process.kill(child.pid, 'SIGUSR1');
    await new Promise((r) => setTimeout(r, 500));
    const alive = child.exitCode === null && child.signalCode === null;
    child.kill('SIGKILL');
    expect(alive).toBe(true);
    expect(err).not.toContain('Debugger listening');
  });
});

describe('the real server', { timeout: 60_000 }, () => {
  let child;
  let dataDir;
  afterEach(() => {
    child?.kill();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const freePort = () =>
    new Promise((resolve) => {
      const s = net.createServer().listen(0, () => {
        const { port } = s.address();
        s.close(() => resolve(port));
      });
    });

  const env = (port, extra) => ({
    ...process.env,
    HOME: dataDir,
    SERVER_PORT: String(port),
    DEVORBIT_DATA_PATH: dataDir,
    DEVHUB_PREMIUM_DIR: '/nonexistent-orkumo-modules',
    CLAUDE_CLI_PATH: path.join(ROOT, 'test/fixtures/fake-gh/claude'),
    ELECTRON_MODE: 'true',
    ...extra,
  });

  const up = async (port) => {
    for (let i = 0; i < 120; i++) {
      if (
        await fetch(`http://127.0.0.1:${port}/api/config`).then(
          (r) => r.ok,
          () => false
        )
      )
        return;
      await new Promise((r) => setTimeout(r, 250));
    }
  };

  const config = (port, headers) =>
    fetch(`http://127.0.0.1:${port}/api/config`, { headers: { Origin: 'null', ...headers } }).then(
      (r) => r.status
    );

  it('accepts the secret sent over IPC and keeps it out of the process environment', async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orkumo-secret-ipc-'));
    const port = await freePort();
    child = fork('server/index.js', [], {
      cwd: ROOT,
      env: env(port, {}),
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
    child.send({ type: 'renderer-secret', secret: SECRET });
    await up(port);
    expect(await config(port, { 'X-Orkumo-Renderer': SECRET })).toBe(200);
    expect(await config(port, {})).toBe(403);
    // count only: the secret itself is never printed
    const environ =
      process.platform === 'darwin'
        ? execFileSync('ps', ['-E', '-ww', '-p', String(child.pid)], { encoding: 'utf8' })
        : process.platform === 'linux'
          ? fs.readFileSync(`/proc/${child.pid}/environ`, 'latin1')
          : null;
    if (environ !== null) {
      expect(environ.split('DEVORBIT_RENDERER_SECRET').length - 1).toBe(0);
      expect(environ.includes(SECRET)).toBe(false);
    }
  });

  it('handshake: the server announces readiness, the secret sent on that message gives 200', async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orkumo-secret-hs-'));
    const port = await freePort();
    child = fork('server/index.js', [], {
      cwd: ROOT,
      env: env(port, {}),
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
    const ready = new Promise((resolve, reject) => {
      const t = setTimeout(
        () => reject(new Error('no renderer-secret-ready from the server')),
        20000
      );
      child.on('message', (m) => {
        if (m?.type === 'renderer-secret-ready') {
          clearTimeout(t);
          resolve();
        }
      });
    });
    await ready;
    child.send({ type: 'renderer-secret', secret: SECRET });
    await up(port);
    expect(await config(port, { 'X-Orkumo-Renderer': SECRET })).toBe(200);
  }, 30000);

  it('without IPC the env variable alone is ignored: fail closed', async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orkumo-secret-env-'));
    const port = await freePort();
    child = spawn(process.execPath, ['server/index.js'], {
      cwd: ROOT,
      env: env(port, { DEVORBIT_RENDERER_SECRET: SECRET }),
      stdio: 'ignore',
    });
    await up(port);
    expect(await config(port, { 'X-Orkumo-Renderer': SECRET })).toBe(403);
  });

  it('DELETE delivery-queue/:id runs behind the real guard: 403 for everyone but the app, no id probing', async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orkumo-secret-route-'));
    const port = await freePort();
    child = fork('server/index.js', [], {
      cwd: ROOT,
      env: env(port, {}),
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
    child.send({ type: 'renderer-secret', secret: SECRET });
    await up(port);
    const del = (headers) =>
      fetch(`http://127.0.0.1:${port}/api/agents/delivery-queue/nope`, {
        method: 'DELETE',
        headers: { Origin: 'null', ...headers },
      }).then((r) => r.status);
    expect(await del({ 'x-orkumo-pane': 'pa' })).toBe(403);
    expect(await del({ 'X-Orkumo-Renderer': SECRET })).toBe(404);
  });
});
