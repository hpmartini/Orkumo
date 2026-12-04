import fs from 'fs';
import { execFile } from 'child_process';
import { describe, expect, it } from 'vitest';
import { lsofHolders, prunePtyMasters, spawnPty } from '../server/services/ptyFds.js';
import { createPtySession, killPtySession } from '../server/services/ptyService.js';

// Real node-pty spawns (no mock): the PTY master fds this process holds, counted by the kernel.
// Vitest runs each test file in its own process (pool forks), so the count is this file's alone.
const isMaster =
  process.platform === 'darwin'
    ? (() => {
        const ptmx = (fs.statSync('/dev/ptmx').rdev >>> 24) & 0xff;
        return (fd) => {
          const stat = fs.fstatSync(fd);
          return stat.isCharacterDevice() && ((stat.rdev >>> 24) & 0xff) === ptmx;
        };
      })()
    : (fd) => ['/dev/ptmx', '/dev/pts/ptmx'].includes(fs.readlinkSync(`/proc/self/fd/${fd}`));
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

/** Waits until the master count is `expected` (node-pty closes the master just after the exit) */
async function mastersReach(expected, timeoutMs = 3000) {
  const end = Date.now() + timeoutMs;
  while (openMasters() !== expected && Date.now() < end) {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return openMasters();
}

const run = (command) => {
  const term = spawnPty('/bin/sh', ['-c', command], {
    name: 'xterm',
    cols: 80,
    rows: 24,
    cwd: '/tmp',
  });
  term.onData(() => {});
  return term;
};
const exited = (term) => new Promise((resolve) => term.onExit(resolve));

describe('PTY masters', () => {
  it('a terminal that ends leaves no master open', async () => {
    const before = openMasters();
    for (let i = 0; i < 5; i++) await exited(run('exit 0'));
    expect(await mastersReach(before)).toBe(before);
  });

  it('a stopped terminal (pane closed, agent stopped: killPtySession) leaves no master open', async () => {
    const before = openMasters();
    for (let i = 0; i < 5; i++) {
      const id = `pty-leak-test-${i}`;
      const started = createPtySession(id, '/tmp', 80, 24, {
        command: '/bin/sh',
        args: ['-c', 'sleep 30'],
      });
      expect(started.success).toBe(true);
      expect(openMasters()).toBe(before + 1);
      expect(killPtySession(id)).toBe(true);
      expect(await mastersReach(before)).toBe(before);
    }
  });

  it.runIf(process.platform === 'darwin')(
    'prune leaves a master open that a terminal took between the check and the close',
    async () => {
      const orphan = fs.openSync('/dev/ptmx', 'r+');
      let exit = null;
      // between the scan and the close a terminal starts on that master (node-pty opens other
      // fds before its master, so a real spawn cannot be steered onto the freed number)
      const lsof = (cmd, args, cb) => {
        spawnPty(
          '/bin/sh',
          [],
          {},
          {
            spawn: () => ({ fd: orphan, onExit: (listener) => (exit = listener) }),
          }
        );
        execFile(cmd, args, cb);
      };
      try {
        const pruned = await prunePtyMasters({ dryRun: false, run: lsof });
        expect(pruned.skipped).toContain(orphan);
        expect(pruned.closed).not.toContain(orphan);
        expect(isMaster(orphan)).toBe(true);
      } finally {
        exit?.({ exitCode: 0 });
        fs.closeSync(orphan);
      }
    },
    30_000
  );

  it.runIf(process.platform === 'darwin')(
    'prune closes a master no terminal uses, never a live one; a dry run closes nothing',
    async () => {
      const before = openMasters();
      // holds its slave: lsof alone already protects it
      const held = run('sleep 30');
      // its child keeps no fd of the slave open: only the record of live terminals protects it
      const quiet = run('exec sleep 30 </dev/null >/dev/null 2>&1');
      for (const term of [held, quiet]) {
        expect(Number.isInteger(term.fd)).toBe(true);
        expect(isMaster(term.fd)).toBe(true);
      }
      // a master without a terminal or child, like the ones node-pty 1.1.0 lost per spawn
      const orphan = fs.openSync('/dev/ptmx', 'r+');
      try {
        const dry = await prunePtyMasters({ dryRun: true });
        expect(dry.supported).toBe(true);
        expect(dry.orphans.map((o) => o.fd)).toContain(orphan);
        expect(dry.orphans.map((o) => o.fd)).not.toContain(held.fd);
        expect(dry.orphans.map((o) => o.fd)).not.toContain(quiet.fd);
        expect(dry.closed).toEqual([]);
        expect(isMaster(orphan)).toBe(true);

        const pruned = await prunePtyMasters({ dryRun: false });
        expect(pruned.closed).toContain(orphan);
        expect(() => fs.fstatSync(orphan)).toThrow(/EBADF/);
        for (const term of [held, quiet]) {
          expect(pruned.closed).not.toContain(term.fd);
          expect(isMaster(term.fd)).toBe(true);
        }
        // a live terminal still answers: the terminal echoes what is typed
        const echoed = new Promise((resolve) =>
          held.onData((d) => d.includes('pong') && resolve())
        );
        held.write('pong');
        await echoed;
      } finally {
        try {
          fs.closeSync(orphan);
        } catch {
          // closed by the prune
        }
        for (const term of [held, quiet]) {
          term.kill();
          await exited(term);
        }
      }
      expect(await mastersReach(before)).toBe(before);
    },
    30_000
  );
});

describe('lsofHolders', () => {
  const out = 'p100\nn/dev/ttys001\np200\nn/dev/ttys001\nn/dev/ttys002\n';

  it('reads the holders of each path from a clean run or exit 1 (a path open nowhere)', () => {
    const clean = lsofHolders(null, out);
    expect(clean.get('/dev/ttys001')).toEqual([100, 200]);
    expect(clean.get('/dev/ttys002')).toEqual([200]);
    expect(lsofHolders(Object.assign(new Error('x'), { code: 1 }), out).size).toBe(2);
  });

  it('gives up on output that may be cut off: timeout, signal, overflow, other exit', () => {
    const cut = [
      Object.assign(new Error('timeout'), { code: null, killed: true, signal: 'SIGTERM' }),
      Object.assign(new Error('signal'), { code: 1, signal: 'SIGKILL' }),
      Object.assign(new Error('maxBuffer'), { code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' }),
      Object.assign(new Error('exit 2'), { code: 2 }),
    ];
    for (const error of cut) expect(lsofHolders(error, out)).toBeNull();
  });
});
