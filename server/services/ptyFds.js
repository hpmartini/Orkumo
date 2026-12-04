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

/** `pty.spawn` that records the master until the terminal exits */
export function spawnPty(file, args, options, { spawn = pty.spawn } = {}) {
  const term = spawn(file, args, options);
  const { fd } = term;
  if (Number.isInteger(fd)) {
    live.set(fd, term);
    term.onExit(() => {
      if (live.get(fd) === term) live.delete(fd);
    });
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

/** pid lists per path of the processes holding it open (`lsof -Fpn`, own pid included) */
function holdersOf(paths, run) {
  const { promise, resolve } = Promise.withResolvers();
  if (paths.length === 0) {
    resolve(new Map());
    return promise;
  }
  // exit 1 = none of the paths is open anywhere
  run('lsof', ['-nP', '-Fpn', '--', ...paths], (error, stdout) => {
    if (error && !stdout && error.code !== 1) {
      resolve(null);
      return;
    }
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
    resolve(holders);
  });
  return promise;
}

const lsofRun = (cmd, args, cb) => execFile(cmd, args, { timeout: 15_000 }, cb);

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
  const candidates = masters
    .filter(({ fd }) => !live.has(fd))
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

/**
 * Closes the orphaned masters (and this process's fds of their slaves); `dryRun` only lists them.
 * Each fd is checked again right before it is closed, in one synchronous pass: still the device
 * it was when found, still no live terminal on it.
 */
export async function prunePtyMasters({ dryRun = true, run = lsofRun } = {}) {
  const found = await findOrphans(run);
  if (dryRun || !found.supported) return { ...publicView(found), dryRun: true, closed: [] };
  const closed = [];
  for (const orphan of found.orphans) {
    if (live.has(orphan.fd) || !stillIs(orphan.fd, orphan.rdev)) continue;
    for (const fd of orphan.slaveFds) {
      if (stillIs(fd, orphan.slaveRdev)) fs.closeSync(fd);
    }
    fs.closeSync(orphan.fd);
    closed.push(orphan.fd);
  }
  return { ...publicView(found), dryRun: false, closed };
}
