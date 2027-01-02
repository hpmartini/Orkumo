/**
 * Which agent session a local request comes from, asked of the system instead of the caller (#336).
 *
 * An orchestrator started outside Orkumo, or before sessions got a token (sessionToken.js), has no
 * secret to show. Its CLI call is proven by the process behind the connection: the kernel says who
 * holds the client end of the TCP connection (`lsof`, on Linux /proc), and that process must
 * descend from the session's own process. Nothing secret is handed out or stored.
 *
 * Refused: processes of another user, a caller that is gone, and an agent nested in the session
 * (a worker it started): the nearest agent above the caller must be the session itself.
 */
import { execFile } from 'child_process';
import fs from 'fs';
import path from 'path';

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const HARNESSES = new Set(['claude', 'omp', 'codex', 'gemini', 'opencode', 'pi']);
const RUNTIMES = new Set(['node', 'bun', 'deno', 'python', 'python3']);

const TIMEOUT_MS = 10_000; // a busy machine needs seconds for one lsof

const run = (file, args) =>
  new Promise((resolve, reject) =>
    execFile(file, args, { timeout: TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024 }, (error, stdout) =>
      // lsof exits with 1 when it found nothing, or something beside what it printed
      error && error.code !== 1 ? reject(error) : resolve(stdout)
    )
  );

/**
 * A connection as its client sees it, `{ own, peer }` with `address:port` (IPv6 in brackets). Both
 * ends count: the same two port numbers may be in use over IPv4 and IPv6 at once.
 */
const clientEnd = ({ remoteAddress, remotePort, localPort }) => {
  const address = remoteAddress === '::1' ? '[::1]' : '127.0.0.1';
  return { own: `${address}:${remotePort}`, peer: `${address}:${localPort}` };
};

/** Pids in `lsof -Fpn` output that hold this end of the connection */
export function parseLsof(text, { own, peer }) {
  const pids = new Set();
  let pid = null;
  for (const line of text.split('\n')) {
    if (line[0] === 'p') pid = Number(line.slice(1));
    if (line === `n${own}->${peer}`) pids.add(pid);
  }
  return [...pids];
}

// loopback in /proc/net/tcp and tcp6: IPv4, IPv4 as IPv6, IPv6
const PROC_LOOPBACK = {
  '0100007F': '127.0.0.1',
  '0000000000000000FFFF00000100007F': '127.0.0.1',
  '00000000000000000000000001000000': '[::1]',
};
const procEnd = (field = '') => {
  const [address, port] = field.split(':');
  return `${PROC_LOOPBACK[address]}:${parseInt(port, 16)}`;
};

/** Inodes in /proc/net/tcp(6) text of this end of the connection, if user `uid` owns it */
export function parseProcNet(text, { own, peer }, uid) {
  return text
    .split('\n')
    .map((line) => line.trim().split(/\s+/))
    .filter((f) => procEnd(f[1]) === own && procEnd(f[2]) === peer && Number(f[7]) === uid)
    .map((f) => f[9])
    .filter((inode) => inode !== '0');
}

/** One process after the other and never synchronously: a big /proc must not hold up the server */
async function linuxPids(end) {
  const { readFile, readdir, readlink } = fs.promises;
  const inodes = [];
  for (const file of ['/proc/net/tcp', '/proc/net/tcp6'])
    // no IPv6: no tcp6
    inodes.push(
      ...parseProcNet(await readFile(file, 'utf8').catch(() => ''), end, process.getuid())
    );
  const wanted = new Set(inodes.map((inode) => `socket:[${inode}]`));
  if (!wanted.size) return [];
  const pids = [];
  for (const pid of (await readdir('/proc')).filter((name) => /^\d+$/.test(name))) {
    // ended meanwhile, or another user's
    const fds = await readdir(`/proc/${pid}/fd`).catch(() => []);
    const links = await Promise.all(
      fds.map((fd) => readlink(`/proc/${pid}/fd/${fd}`).catch(() => ''))
    );
    if (links.some((link) => wanted.has(link))) pids.push(Number(pid));
  }
  return pids;
}

/** Pids of this user's processes that hold the client end of `socket` */
async function clientPids(socket) {
  if (!LOOPBACK.has(socket.remoteAddress) || !socket.remotePort) return [];
  const end = clientEnd(socket);
  if (process.platform === 'linux') return linuxPids(end);
  const user = ['-a', '-u', String(process.getuid())];
  return parseLsof(
    await run('lsof', ['-nP', ...user, `-iTCP:${socket.remotePort}`, '-sTCP:ESTABLISHED', '-Fpn']),
    end
  );
}

/**
 * `ps -o pid=,ppid=,uid=,args=` as pid → `{ ppid, uid, args, comm }`; `comms`: `ps -o pid=,comm=`,
 * which alone tells a program path with spaces from its arguments
 */
export function parseProcesses(text, comms = '') {
  const all = new Map();
  for (const line of text.split('\n')) {
    const row = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (row) all.set(Number(row[1]), { ppid: Number(row[2]), uid: Number(row[3]), args: row[4] });
  }
  for (const line of comms.split('\n')) {
    const row = /^\s*(\d+)\s+(.*)$/.exec(line);
    const known = row && all.get(Number(row[1]));
    if (known) known.comm = row[2];
  }
  return all;
}

const programName = (word = '') => path.basename(word).replace(/\.(m?js|cjs|ts|py)$/, '');

/** Is this process an agent CLI (also one run by node or bun)? */
export function isHarnessProcess({ args, comm = '' }) {
  // a renamed process ("claude bg-spare") has its new title here
  if (HARNESSES.has(path.basename(comm).split(' ')[0])) return true;
  const [first, second] = args.split(/\s+/);
  const name = programName(first);
  return HARNESSES.has(name) || (RUNTIMES.has(name) && HARNESSES.has(programName(second)));
}

/**
 * Does `pid` run inside the session with process `sessionPid`? Upwards from `pid`, the first agent
 * must be that process. `sessionPids`: every listed session's.
 */
export function runsInSession(pid, sessionPid, sessionPids, processes, uid) {
  const seen = new Set();
  for (let at = pid; at > 1 && !seen.has(at); at = processes.get(at).ppid) {
    seen.add(at);
    const process_ = processes.get(at);
    if (!process_ || process_.uid !== uid) return false;
    const harness = isHarnessProcess(process_);
    // a listed pid that is no agent any more was reused by another program
    if (at === sessionPid) return harness;
    if (harness || sessionPids.has(at)) return false;
  }
  return false;
}

/**
 * Only the `orkumo` CLI reports. A server the agent started in its session (a dev server that passes
 * /api on) would otherwise lend its place in the session to whoever calls it.
 */
const isReportCli = (process_) => /(^|[\s/])orkumo\.mjs(\s|$)/.test(process_?.args ?? '');

/**
 * Is the `orkumo` CLI behind `socket` part of `session` (a row of the listing, `sessions`)? False
 * when that is not so beyond doubt; throws (503) when the system did not answer.
 */
export async function requestComesFrom(socket, session, sessions) {
  const same = sessions.filter((s) => s.pid === session.pid || s.sessionId === session.sessionId);
  if (!session.pid || same.length !== 1) return false;
  try {
    const pids = await clientPids(socket);
    if (!pids.length) return false;
    const [args, comms] = await Promise.all([
      run('ps', ['-axww', '-o', 'pid=,ppid=,uid=,args=']),
      run('ps', ['-axww', '-o', 'pid=,comm=']),
    ]);
    const processes = parseProcesses(args, comms);
    const sessionPids = new Set(sessions.map((s) => s.pid).filter(Boolean));
    // the connection may be shared with children of the caller: every holder must belong to it
    return (
      pids.some((pid) => isReportCli(processes.get(pid))) &&
      pids.every((pid) => runsInSession(pid, session.pid, sessionPids, processes, process.getuid()))
    );
  } catch (error) {
    console.warn('[Reports] Cannot tell which process reports:', error.message);
    throw Object.assign(new Error('Could not check which process reports. Run the command again'), {
      status: 503,
    });
  }
}
