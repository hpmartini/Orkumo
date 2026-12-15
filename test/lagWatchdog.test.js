import { afterEach, describe, expect, it, vi } from 'vitest';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createStallTracker } from '../config/lagWatchdog.js';

const dirs = [];
const tempDir = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lag-watchdog-'));
  dirs.push(dir);
  return dir;
};
const logOf = (dir) => {
  const file = path.join(dir, 'watchdog.log');
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').trim().split('\n').map(JSON.parse);
};

afterEach(() => dirs.splice(0).forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));

/** A real process whose loop is blocked by `stallHere` for `ms` */
const runBlocked = (dataDir, ms) =>
  new Promise((resolve, reject) => {
    const script = `
      import { startLagWatchdog } from ${JSON.stringify(path.resolve('config/lagWatchdog.js'))};
      startLagWatchdog({ name: 'probe', dataDir: ${JSON.stringify(dataDir)} });
      function stallHere() { const end = Date.now() + ${ms}; while (Date.now() < end); }
      setTimeout(stallHere, 700);
      setTimeout(() => process.exit(0), ${ms} + 2500);`;
    spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: 'inherit' })
      .on('error', reject)
      .on('exit', resolve);
  });

describe('lag watchdog on a really blocked process', () => {
  it('logs the stack of the blocking code and the duration', async () => {
    const dir = tempDir();
    await runBlocked(dir, 2000);
    const log = logOf(dir);
    expect(log.map((l) => l.event)).toEqual(['lag', 'recovered']);
    expect(log[0].stack).toMatch(/^stallHere /);
    expect(log[1].ms).toBeGreaterThan(1500);
  }, 20_000);

  it('runs the alert command once the loop hangs for more than 5 s', async () => {
    const dir = tempDir();
    const received = path.join(dir, 'alert.txt');
    fs.writeFileSync(
      path.join(dir, 'watchdog.json'),
      JSON.stringify({ alertCommand: ['/bin/sh', '-c', `cat > "${received}"; echo sent-1`] })
    );
    await runBlocked(dir, 6500);
    expect(fs.readFileSync(received, 'utf8')).toMatch(/probe: event loop blocked.*\nstallHere /);
    const log = logOf(dir);
    expect(log.map((l) => l.event).sort()).toEqual(['alert', 'hang', 'lag', 'recovered']);
    expect(log.find((l) => l.event === 'alert')).toMatchObject({ code: 0, output: 'sent-1' });
  }, 30_000);
});

describe('stall tracker', () => {
  const setup = () => {
    const dir = tempDir();
    const alert = vi.fn();
    const tracker = createStallTracker({ name: 't', dataDir: dir, sample: async () => 'f', alert });
    return { dir, alert, tracker };
  };

  it('stays silent below one second', () => {
    const { dir, tracker } = setup();
    tracker.late(900);
    tracker.answered(950);
    expect(logOf(dir)).toEqual([]);
  });

  it('reports one stall once', async () => {
    const { dir, alert, tracker } = setup();
    for (const ms of [1000, 1100, 5000, 5100]) tracker.late(ms);
    await vi.waitFor(() => expect(alert).toHaveBeenCalledTimes(1));
    tracker.answered(5200);
    expect(logOf(dir).map((l) => l.event)).toEqual(['lag', 'hang', 'recovered']);
  });

  it('drops a stall the watcher slept through', () => {
    const { dir, tracker } = setup();
    tracker.late(1200);
    tracker.discard();
    tracker.answered(100);
    expect(logOf(dir).map((l) => l.event)).not.toContain('recovered');
  });
});
