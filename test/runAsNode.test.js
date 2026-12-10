// AC-9: an Orkumo started from a shell with ELECTRON_RUN_AS_NODE=1 (agent shells) must not run as plain
// Node and quit. The app start, the server (so its agent shells don't pass it on) and every restart or
// updater child drop the variable; only children that are meant to run as Node set it themselves.
import fs from 'fs';
import os from 'os';
import path from 'path';
import { describe, it, expect, vi } from 'vitest';
import { withoutRunAsNode, dropRunAsNode } from '../config/runAsNode.js';
import { launchSwap, swapScript } from '../electron/selfUpdate.js';

const ROOT = path.resolve(__dirname, '..');

describe('ELECTRON_RUN_AS_NODE leaves the environment of the app and its restarts', () => {
  it('withoutRunAsNode copies the environment without it, dropRunAsNode removes it in place', () => {
    const vars = { PATH: '/bin', ELECTRON_RUN_AS_NODE: '1' };
    expect(withoutRunAsNode(vars)).toEqual({ PATH: '/bin' });
    expect(vars.ELECTRON_RUN_AS_NODE).toBe('1');
    dropRunAsNode(vars);
    expect(vars).toEqual({ PATH: '/bin' });
  });

  it('the swap script of the updater unsets it before it starts the app again', () => {
    const script = swapScript({ pid: 7, bundle: '/A/Orkumo.app', staged: '/S/Orkumo.app' });
    const unset = script.indexOf('unset ELECTRON_RUN_AS_NODE');
    expect(unset).toBeGreaterThan(-1);
    expect(unset).toBeLessThan(script.indexOf('open "$bundle"'));
  });

  it('the updater starts the swap without it', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orkumo-swap-'));
    const spawn = vi.fn(() => ({ unref() {} }));
    const was = process.env.ELECTRON_RUN_AS_NODE;
    process.env.ELECTRON_RUN_AS_NODE = '1';
    try {
      launchSwap({
        updatesDir: dir,
        spawn,
        pid: 7,
        bundle: '/A/Orkumo.app',
        staged: '/S/Orkumo.app',
      });
    } finally {
      if (was === undefined) delete process.env.ELECTRON_RUN_AS_NODE;
      else process.env.ELECTRON_RUN_AS_NODE = was;
      fs.rmSync(dir, { recursive: true, force: true });
    }
    const options = spawn.mock.calls[0][2];
    expect(options.env).toBeDefined();
    expect(options.env).not.toHaveProperty('ELECTRON_RUN_AS_NODE');
    expect(options.env.PATH).toBe(process.env.PATH);
  });

  it('the app entry and the server drop it before anything starts a child', () => {
    const start = fs.readFileSync(path.join(ROOT, 'electron/start.js'), 'utf8');
    expect(start).toMatch(/runAsNode/);
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    expect(pkg.main).toBe('electron/start.js');
    const server = fs.readFileSync(path.join(ROOT, 'server/index.js'), 'utf8');
    expect(server).toMatch(/dropRunAsNode\(process\.env\)/);
  });
});
