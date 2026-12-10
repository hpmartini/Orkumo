// AC-9: a packaged Orkumo opened with ELECTRON_RUN_AS_NODE=1 in the environment (`open -a` from an agent shell)
// must start as the app. Electron reads the variable before any JS, so the bundle's executable is a small launcher
// that drops it and execs the real binary; with a script argument (Node mode on purpose) it keeps it.
import { describe, it, expect, vi } from 'vitest';
import { createRequire } from 'module';
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

const require = createRequire(import.meta.url);
const { installLauncher, REAL_SUFFIX } = require('../scripts/mac-launcher.cjs');
const { afterPack } = require('../scripts/after-pack.cjs');

function fakeApp() {
  const app = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'launcher-')), 'Orkumo.app');
  const macos = path.join(app, 'Contents', 'MacOS');
  fs.mkdirSync(macos, { recursive: true });
  fs.writeFileSync(
    path.join(macos, 'Orkumo'),
    '#!/bin/sh\necho "RAN:${ELECTRON_RUN_AS_NODE-unset}:$#:$0"\n',
    { mode: 0o755 }
  );
  // the oldest macOS the packaged Electron runs on
  fs.writeFileSync(
    path.join(app, 'Contents', 'Info.plist'),
    '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict>' +
      '<key>LSMinimumSystemVersion</key><string>12.0</string></dict></plist>\n'
  );
  return { app, macos };
}

describe('mac launcher', () => {
  it.skipIf(process.platform !== 'darwin')(
    'drops ELECTRON_RUN_AS_NODE without arguments and keeps it for a script',
    () => {
      const { app, macos } = fakeApp();
      installLauncher(app, 'Orkumo');
      const real = path.join(fs.realpathSync(macos), `Orkumo${REAL_SUFFIX}`);
      expect(fs.existsSync(real)).toBe(true);
      const run = (args, bin = path.join(macos, 'Orkumo')) =>
        execFileSync(bin, args, {
          encoding: 'utf8',
          env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
        }).trim();
      expect(run([])).toBe(`RAN:unset:0:${real}`);
      expect(run(['-psn_0_12345'])).toBe(`RAN:unset:1:${real}`);
      expect(run(['/tmp/orkumo.mjs', 'send'])).toBe(`RAN:1:2:${real}`);
      // called through a symlink (e.g. on PATH) it still finds the binary next to itself
      const link = path.join(path.dirname(app), 'orkumo-link');
      fs.symlinkSync(path.join(macos, 'Orkumo'), link);
      expect(run([], link)).toBe(`RAN:unset:0:${real}`);
    }
  );

  it.skipIf(process.platform !== 'darwin')(
    "runs on the app's oldest macOS (LSMinimumSystemVersion), not only on the build host's",
    () => {
      const { app, macos } = fakeApp();
      installLauncher(app, 'Orkumo');
      const loads = execFileSync('otool', ['-l', path.join(macos, 'Orkumo')], { encoding: 'utf8' });
      const minos = [...loads.matchAll(/minos (\S+)/g)].map((m) => m[1]);
      expect(minos.length).toBeGreaterThan(0);
      expect(new Set(minos)).toEqual(new Set(['12.0']));
    }
  );

  it('afterPack installs the launcher on macOS before the fuses re-sign the bundle, not elsewhere', async () => {
    const calls = [];
    const deps = {
      fixNodePtyBinaries: vi.fn(async () => {}),
      installLauncher: vi.fn((app, exe) => calls.push(['launcher', app, exe])),
      flipFuses: vi.fn(async (target) => calls.push(['fuses', target])),
    };
    const ctx = (electronPlatformName) => ({
      appOutDir: '/out',
      electronPlatformName,
      packager: { appInfo: { productFilename: 'Orkumo' }, executableName: 'orkumo' },
    });
    await afterPack(ctx('darwin'), deps);
    expect(calls).toEqual([
      ['launcher', '/out/Orkumo.app', 'Orkumo'],
      ['fuses', '/out/Orkumo.app'],
    ]);
    calls.length = 0;
    await afterPack(ctx('linux'), deps);
    expect(calls).toEqual([['fuses', '/out/orkumo']]);
  });
});
