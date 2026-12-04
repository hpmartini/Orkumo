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

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SECRET = 'c'.repeat(64);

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

  describe('dev path: a 0600 file named by DEVORBIT_RENDERER_SECRET_FILE', () => {
    let dir;
    afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
    const secretFile = (mode) => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orkumo-secret-file-'));
      const file = path.join(dir, 'secret');
      fs.writeFileSync(file, `${SECRET}\n`, { mode });
      fs.chmodSync(file, mode);
      return file;
    };

    it('reads it once and deletes it; the variable is gone from the env', () => {
      const file = secretFile(0o600);
      const { got, proc } = setup({ DEVORBIT_RENDERER_SECRET_FILE: file });
      expect(got).toEqual([SECRET]);
      expect(fs.existsSync(file)).toBe(false);
      expect(proc.env.DEVORBIT_RENDERER_SECRET_FILE).toBeUndefined();
    });

    it('refuses a file other users can read, but still deletes it', () => {
      const file = secretFile(0o644);
      const { got } = setup({ DEVORBIT_RENDERER_SECRET_FILE: file });
      expect(got).toEqual([]);
      expect(fs.existsSync(file)).toBe(false);
    });

    it('refuses a symlink and a missing file without throwing', () => {
      const file = secretFile(0o600);
      const link = path.join(dir, 'link');
      fs.symlinkSync(file, link);
      expect(setup({ DEVORBIT_RENDERER_SECRET_FILE: link }).got).toEqual([]);
      expect(setup({ DEVORBIT_RENDERER_SECRET_FILE: path.join(dir, 'none') }).got).toEqual([]);
    });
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
    const ps = execFileSync('ps', ['-E', '-ww', '-p', String(child.pid)], { encoding: 'utf8' });
    expect(ps.split('DEVORBIT_RENDERER_SECRET').length - 1).toBe(0);
    expect(ps.includes(SECRET)).toBe(false);
  });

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
});
