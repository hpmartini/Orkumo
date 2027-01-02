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

const run = (file, args) =>
  new Promise((resolve, reject) =>
    execFile(file, args, { timeout: 5000, maxBuffer: 16 * 1024 * 1024 }, (error, stdout) =>
      // lsof exits with 1 when it found nothing, or something beside what it printed
      error && !stdout && error.code !== 1 ? reject(error) : resolve(stdout)
    )
  );

/** Pids in `lsof -Fpn` output whose own end of a connection is port `port` on loopback */
export function parseLsof(text, port) {
  const pids = new Set();
  let pid = null;
  for (const line of text.split('\n')) {
    if (line[0] === 'p') pid = Number(line.slice(1));
    const own = line[0] === 'n' && /^n(127\.0\.0\.1|\[::1\]):(\d+)->/.exec(line);
    if (own && Number(own[2]) === port) pids.add(pid);
  }
  return [...pids];
}

/** Socket inodes in /proc/net/tcp(6) with these own and peer ports, owned by user `uid` */
export function parseProcNet(text, port, peerPort, uid) {
  return text
    .split('\n')
    .map((line) => line.trim().split(/\s+/))
    .filter(
      ([, own, peer, , , , , owner]) =>
        own &&
        peer &&
        parseInt(own.split(':')[1], 16) === port &&
        parseInt(peer.split(':')[1], 16) === peerPort &&
        Number(owner) === uid
    )
    .map((fields) => fields[9])
    .filter((inode) => inode !== '0');
}

function linuxPids(port, peerPort) {
  const inodes = ['/proc/net/tcp', '/proc/net/tcp6'].flatMap((file) => {
    try {
      return parseProcNet(fs.readFileSync(file, 'utf8'), port, peerPort, process.getuid());
    } catch {
      return []; // no IPv6
    }
  });
  const wanted = new Set(inodes.map((inode) => `socket:[${inode}]`));
  if (!wanted.size) return [];
  return fs
    .readdirSync('/proc')
    .filter((name) => /^\d+$/.test(name))
    .filter((pid) => {
      try {
        return fs
          .readdirSync(`/proc/${pid}/fd`)
          .some((fd) => wanted.has(fs.readlinkSync(`/proc/${pid}/fd/${fd}`)));
      } catch {
        return false; // ended meanwhile, or another user's
      }
    })
    .map(Number);
}

/** Pids of this user's processes that hold the client end of `socket` */
async function clientPids(socket) {
  const { remoteAddress, remotePort, localPort } = socket;
  if (!LOOPBACK.has(remoteAddress) || !remotePort) return [];
  if (process.platform === 'linux') return linuxPids(remotePort, localPort);
  const user = ['-a', '-u', String(process.getuid())];
  return parseLsof(
    await run('lsof', ['-nP', ...user, `-iTCP:${remotePort}`, '-sTCP:ESTABLISHED', '-Fpn']),
    remotePort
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
 * Is the process behind `socket` part of `session` (a row of the listing, `sessions`)? False when
 * that cannot be told beyond doubt.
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
    return pids.every((pid) =>
      runsInSession(pid, session.pid, sessionPids, processes, process.getuid())
    );
  } catch (error) {
    console.warn('[Reports] Cannot tell which process reports:', error.message);
    return false;
  }
}
