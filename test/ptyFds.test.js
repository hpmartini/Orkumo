import fs from 'fs';
import { describe, expect, it } from 'vitest';
import { prunePtyMasters, spawnPty } from '../server/services/ptyFds.js';

// Real node-pty spawns (no mock): the PTY master fds this process holds, counted by the kernel
const isMaster =
  process.platform === 'darwin'
    ? (() => {
        const ptmx = (fs.statSync('/dev/ptmx').rdev >>> 24) & 0xff;
        return (fd) => {
          const stat = fs.fstatSync(fd);
          return stat.isCharacterDevice() && ((stat.rdev >>> 24) & 0xff) === ptmx;
        };
      })()
    : (fd) => fs.readlinkSync(`/proc/self/fd/${fd}`) === '/dev/ptmx';
const fdDir = process.platform === 'darwin' ? '/dev/fd' : '/proc/self/fd';

function openMasters() {
  let count = 0;
  for (const name of fs.readdirSync(fdDir)) {
    try {
      if (isMaster(Number(name))) count += 1;
    } catch {
      // the listing's own fd, closed meanwhile
    }
  }
  return count;
}

const run = (command) =>
  spawnPty('/bin/sh', ['-c', command], { name: 'xterm', cols: 80, rows: 24, cwd: '/tmp' });
const exited = (term) => new Promise((resolve) => term.onExit(resolve));
const settle = () => new Promise((resolve) => setTimeout(resolve, 300));

describe('PTY masters', () => {
  it('a terminal that ends leaves no master open', async () => {
    const before = openMasters();
    for (let i = 0; i < 5; i++) {
      const term = run('exit 0');
      term.onData(() => {});
      await exited(term);
    }
    await settle();
    expect(openMasters()).toBe(before);
  });

  it.runIf(process.platform === 'darwin')(
    'prune closes a master no terminal uses and leaves a live terminal alone; a dry run closes nothing',
    async () => {
      const before = openMasters();
      const live = run('sleep 30');
      live.onData(() => {});
      // a master without a terminal or child, like the ones node-pty 1.1.0 lost per spawn
      const orphan = fs.openSync('/dev/ptmx', 'r+');
      try {
        const dry = await prunePtyMasters({ dryRun: true });
        expect(dry.supported).toBe(true);
        expect(dry.orphans.map((o) => o.fd)).toContain(orphan);
        expect(dry.orphans.map((o) => o.fd)).not.toContain(live.fd);
        expect(dry.closed).toEqual([]);
        expect(() => fs.fstatSync(orphan)).not.toThrow();

        const pruned = await prunePtyMasters({ dryRun: false });
        expect(pruned.closed).toContain(orphan);
        expect(pruned.closed).not.toContain(live.fd);
        expect(() => fs.fstatSync(orphan)).toThrow(/EBADF/);
        // the live terminal still works
        const echoed = new Promise((resolve) =>
          live.onData((d) => d.includes('pong') && resolve())
        );
        live.write('echo pong\r');
        await echoed;
      } finally {
        try {
          fs.closeSync(orphan);
        } catch {
          // closed by the prune
        }
        live.kill();
        await exited(live);
      }
      await settle();
      expect(openMasters()).toBe(before);
    }
  );
});
