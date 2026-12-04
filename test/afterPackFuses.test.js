// The packaged app must not open the main-process inspector (SIGUSR1, --inspect, NODE_OPTIONS): main
// holds the renderer secret. RunAsNode stays on, the server fork needs ELECTRON_RUN_AS_NODE.
import { describe, it, expect, vi } from 'vitest';
import { createRequire } from 'module';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const require = createRequire(import.meta.url);
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const { afterPack, applyFuses } = require('../scripts/after-pack.cjs');
const { FuseV1Options, FuseVersion } = require('@electron/fuses');

const ctx = (electronPlatformName, appOutDir = '/out') => ({
  appOutDir,
  electronPlatformName,
  packager: { appInfo: { productFilename: 'Orkumo' }, executableName: 'orkumo' },
});

describe('afterPack fuses', () => {
  it('flips exactly: inspector args off, NODE_OPTIONS off, RunAsNode untouched', async () => {
    const flipFuses = vi.fn(async () => {});
    await applyFuses(ctx('linux'), { flipFuses });
    expect(flipFuses).toHaveBeenCalledTimes(1);
    const [target, config] = flipFuses.mock.calls[0];
    expect(target).toBe('/out/orkumo');
    expect(config).toEqual({
      version: FuseVersion.V1,
      [FuseV1Options.EnableNodeCliInspectArguments]: false,
      [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
    });
    expect(config).not.toHaveProperty(String(FuseV1Options.RunAsNode));
    expect(config).not.toHaveProperty(String(FuseV1Options.OnlyLoadAppFromAsar));
    expect(config).not.toHaveProperty(String(FuseV1Options.EnableEmbeddedAsarIntegrityValidation));
  });

  it('targets the .app on macOS (and resets the ad-hoc signature) and the .exe on Windows', async () => {
    const mac = vi.fn(async () => {});
    await applyFuses(ctx('darwin'), { flipFuses: mac });
    expect(mac.mock.calls[0][0]).toBe('/out/Orkumo.app');
    expect(mac.mock.calls[0][1].resetAdHocDarwinSignature).toBe(true);
    const win = vi.fn(async () => {});
    await applyFuses(ctx('win32'), { flipFuses: win });
    expect(win.mock.calls[0][0]).toBe('/out/Orkumo.exe');
  });

  it('electron-builder runs this hook as afterPack', () => {
    const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'electron-builder.json'), 'utf8'));
    expect(cfg.afterPack).toBe('scripts/after-pack.cjs');
    expect(typeof afterPack).toBe('function');
  });

  it('the release check uses the pinned binary and every Electron release workflow runs it', () => {
    const script = fs.readFileSync(path.join(ROOT, 'scripts/check-fuses.sh'), 'utf8');
    expect(script).toContain('node_modules/.bin/electron-fuses');
    expect(script).not.toContain('npx');
    const mac = fs.readFileSync(path.join(ROOT, '.woodpecker/release-mac.yml'), 'utf8');
    expect(mac).toContain('scripts/check-fuses.sh dist-electron/arm64/mac-arm64/Orkumo.app');
    expect(mac).toContain('scripts/check-fuses.sh dist-electron/x64/mac/Orkumo.app');
    const linux = fs.readFileSync(path.join(ROOT, '.woodpecker/release-linux.yml'), 'utf8');
    expect(linux).toContain('scripts/check-fuses.sh dist-electron/linux-unpacked/orkumo');
  });
});
