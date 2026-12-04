import * as pty from 'node-pty';
import fs from 'fs';
import { execFile } from 'child_process';

/**
 * PTY masters of this process. Every node-pty spawn of the server goes through `spawnPty`, which
 * knows the master fd of each terminal until it exits. node-pty 1.1.0 on macOS leaked one
 * /dev/ptmx per spawn inside its native code (microsoft/node-pty#950, fixed in 1.2.0): those fds
 * belong to no terminal, never had a child, and add up until `kern.tty.ptmx_max` (511) is reached
 * and no process on the machine can open a PTY. `prunePtyMasters` closes such masters without a
 * restart: a /dev/ptmx fd of no live terminal whose slave no other process holds.
 */

/** Master fd → live terminal of `spawnPty` */
const live = new Map();

/** A spawn whose terminal reported no master fd: its master cannot be told from an orphan */
let spawnWithoutFd = false;

/** `pty.spawn` that records the master until the terminal exits */
export function spawnPty(file, args, options, { spawn = pty.spawn } = {}) {
  const term = spawn(file, args, options);
  const { fd } = term;
  if (Number.isInteger(fd)) {
    live.set(fd, term);
    term.onExit(() => {
      if (live.get(fd) === term) live.delete(fd);
    });
  } else if (!spawnWithoutFd && process.platform !== 'win32') {
    // `fd` is not part of node-pty's typed API
    spawnWithoutFd = true;
    console.warn('[PTY] node-pty reports no master fd: pty prune refuses to run');
  }
  return term;
}

// macOS dev_t: 8 bit major, 24 bit minor
const major = (rdev) => (rdev >>> 24) & 0xff;
const minor = (rdev) => rdev & 0xffffff;

/** Major of the macOS PTY master devices (/dev/ptmx clones), null where unknown */
function masterMajor() {
  if (process.platform !== 'darwin') return null;
  try {
    return major(fs.statSync('/dev/ptmx').rdev);
  } catch {
    return null;
  }
}

/** Open fds of this process with their stat (fds that vanish meanwhile are left out) */
function ownFds() {
  const fds = [];
  for (const name of fs.readdirSync('/dev/fd')) {
    const fd = Number(name);
    if (!Number.isInteger(fd)) continue;
    try {
      fds.push({ fd, stat: fs.fstatSync(fd) });
    } catch {
      // closed between the listing and the stat, or the listing's own fd
    }
  }
  return fds;
}

/**
 * pid lists per path from `lsof -Fpn` output (own pid included), or null when the output may be
 * incomplete: only a clean run, or exit 1 (some path is open nowhere) without a signal, counts.
 * A timeout, a signal or an overflowing buffer leaves holders out, and a held slave must never
 * pass for a free one.
 */
export function lsofHolders(error, stdout) {
  if (error && (error.code !== 1 || error.signal || error.killed)) return null;
  const holders = new Map();
  let pid = null;
  for (const line of String(stdout || '').split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1));
    else if (line.startsWith('n') && pid !== null) {
      const list = holders.get(line.slice(1)) ?? [];
      list.push(pid);
      holders.set(line.slice(1), list);
    }
  }
  return holders;
}

function holdersOf(paths, run) {
  const { promise, resolve } = Promise.withResolvers();
  if (paths.length === 0) resolve(new Map());
  else run('lsof', ['-nP', '-Fpn', '--', ...paths], (e, out) => resolve(lsofHolders(e, out)));
  return promise;
}

const lsofRun = (cmd, args, cb) =>
  execFile(cmd, args, { timeout: 15_000, maxBuffer: 16 * 1024 * 1024 }, cb);

/**
 * Masters of this process that belong to no live terminal and whose slave no other process
 * holds: nothing reads or writes them, no child runs on them. `slaveFds`: this process's own
 * fds of that slave (a failed spawn of node-pty 1.1.0 left master and slave open). Each entry
 * keeps the devices it saw (`rdev`, `slaveRdev`), so a closer can tell a reused fd number.
 */
async function findOrphans(run) {
  const ptmx = masterMajor();
  if (ptmx === null) return { supported: false, masters: 0, live: live.size, orphans: [] };
  const fds = ownFds();
  const masters = fds.filter(({ stat }) => stat.isCharacterDevice() && major(stat.rdev) === ptmx);
  if (spawnWithoutFd) {
    return {
      supported: true,
      masters: masters.length,
      live: live.size,
      orphans: [],
      error: 'a terminal reported no master fd, so live masters cannot be told apart',
    };
  }
  // 0-2 stay: closing one would hand stdin/stdout/stderr to the next open()
  const candidates = masters
    .filter(({ fd }) => fd > 2 && !live.has(fd))
    .map(({ fd, stat }) => ({
      fd,
      rdev: stat.rdev,
      slave: `/dev/ttys${String(minor(stat.rdev)).padStart(3, '0')}`,
    }));
  const holders = await holdersOf(
    candidates.map((c) => c.slave),
    run
  );
  if (!holders) {
    return {
      supported: true,
      masters: masters.length,
      live: live.size,
      orphans: [],
      error: 'lsof failed: which slaves are held is unknown, so none counts as an orphan',
    };
  }
  const orphans = [];
  for (const candidate of candidates) {
    const pids = holders.get(candidate.slave) ?? [];
    if (pids.some((pid) => pid !== process.pid)) continue;
    let slaveRdev = null;
    try {
      slaveRdev = fs.statSync(candidate.slave).rdev;
    } catch {
      // no slave node: nothing of it is open here
    }
    const slaveFds =
      slaveRdev === null
        ? []
        : fds
            .filter(({ stat }) => stat.isCharacterDevice() && stat.rdev === slaveRdev)
            .map(({ fd }) => fd);
    orphans.push({ ...candidate, slaveRdev, slaveFds });
  }
  return { supported: true, masters: masters.length, live: live.size, orphans };
}

const publicView = ({ orphans, ...rest }) => ({
  ...rest,
  orphans: orphans.map(({ fd, slave, slaveFds }) => ({ fd, slave, slaveFds })),
});

/**
 * @returns {Promise<{ supported: boolean, masters: number, live: number,
 *   orphans: { fd: number, slave: string, slaveFds: number[] }[], error?: string }>}
 */
export async function orphanPtyMasters({ run = lsofRun } = {}) {
  return publicView(await findOrphans(run));
}

/** Whether `fd` is still the device `rdev` (an fd number is reused once closed) */
function stillIs(fd, rdev) {
  try {
    return fs.fstatSync(fd).rdev === rdev;
  } catch {
    return false;
  }
}

/** Prunes run one after another: two interleaved runs would judge fds the other just closed */
let pruning = Promise.resolve();

/**
 * Closes the orphaned masters (and this process's fds of their slaves); `dryRun` only lists them.
 * Each fd is checked again right before it is closed, in one synchronous pass: still the device
 * it was when found, still no live terminal on it. `skipped`: orphans left open by that check.
 */
export function prunePtyMasters({ dryRun = true, run = lsofRun } = {}) {
  const result = pruning.then(() => pruneNow(dryRun, run));
  pruning = result.catch(() => {});
  return result;
}

async function pruneNow(dryRun, run) {
  const found = await findOrphans(run);
  if (dryRun || !found.supported) {
    return { ...publicView(found), dryRun: true, closed: [], skipped: [] };
  }
  const closed = [];
  const skipped = [];
  for (const orphan of found.orphans) {
    if (live.has(orphan.fd) || !stillIs(orphan.fd, orphan.rdev)) {
      skipped.push(orphan.fd);
      continue;
    }
    for (const fd of orphan.slaveFds) {
      if (stillIs(fd, orphan.slaveRdev)) fs.closeSync(fd);
    }
    fs.closeSync(orphan.fd);
    closed.push(orphan.fd);
  }
  return { ...publicView(found), dryRun: false, closed, skipped };
}
