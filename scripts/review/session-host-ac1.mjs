// AC-1 Ist-Aufnahme: what survives a server quit (SIGTERM) and a crash (SIGKILL) today.
// Usage: node scripts/review/session-host-ac1.mjs <worktree> <port> <dataDir>
// Panes (claude, omp held; shell in the server) stay connected while the server is signalled,
// like a real quit or crash; paths in the output are anonymised.
import { spawn, execFileSync } from 'child_process';
import { createRequire } from 'module';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

const [wt, port, data] = process.argv.slice(2);
const require = createRequire(path.join(wt, 'package.json'));
const WebSocket = require('ws');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const anon = (t) =>
  String(t).split(wt).join('<wt>').split(data).join('<data>').split(process.env.HOME).join('~');
const log = (...a) => console.log(...a.map(anon));
const sh = (cmd, args) => {
  try {
    return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  } catch (e) {
    return e.stdout || '';
  }
};
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
fs.mkdirSync(path.join(data, 'chats'), { recursive: true });
const cwd = path.join(data, 'chats');

let server;
const everything = [];
async function startServer(tag) {
  const out = fs.openSync(path.join(data, `server-${tag}.log`), 'w');
  server = spawn(process.execPath, ['server/index.js'], {
    cwd: wt,
    env: { ...process.env, SERVER_PORT: port, DEVORBIT_DATA_PATH: data, NODE_ENV: 'development' },
    stdio: ['ignore', out, out],
  });
  for (let i = 0; i < 120; i++) {
    await sleep(500);
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (r.status < 500) return server.pid;
    } catch {
      // not up yet: retry
    }
  }
  throw new Error('server did not start');
}

function open(params) {
  const q = new URLSearchParams({ cwd, cols: '100', rows: '30', ...params });
  return new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/api/pty?${q}`, {
      headers: { Origin: `http://localhost:${port}` },
    });
    let out = '';
    const t = setTimeout(() => resolve({ ws, error: 'timeout', out }), 20000);
    ws.on('message', (m) => {
      const msg = JSON.parse(m.toString());
      if (msg.type === 'connected') {
        clearTimeout(t);
        resolve({ ws, ...msg });
      } else if (msg.type === 'error') {
        clearTimeout(t);
        resolve({ ws, error: msg.message });
      }
    });
    ws.on('error', (e) => resolve({ ws, error: e.message }));
  });
}

const ptmx = (pid) =>
  sh('lsof', ['-a', '-p', String(pid), '/dev/ptmx'])
    .split('\n')
    .filter((l) => l.includes('ptmx')).length;
const ps = (pids) =>
  sh('ps', ['-o', 'pid,ppid,pgid,stat,rss,command', '-p', pids.join(',')]).trimEnd();

const panes = {
  claude: { id: 'mclaude', command: 'claude', args: [] },
  omp: { id: 'momp', command: 'omp', args: [] },
};

function snapshot(title, sessions) {
  log(`\n### ${title}`);
  const sp = server && alive(server.pid) ? server.pid : null;
  log(`server pid ${sp ?? '-'}${sp ? `, ptmx im Server: ${ptmx(sp)}` : ''}`);
  for (const [k, s] of Object.entries(sessions)) {
    const ppid = alive(s.pid) ? sh('ps', ['-o', 'ppid=', '-p', String(s.pid)]).trim() : '-';
    const holderPtmx = ppid !== '-' && ppid !== String(sp) ? ptmx(Number(ppid)) : '-';
    log(
      `- ${k}: pid ${s.pid} ${alive(s.pid) ? 'LEBT' : 'TOT'}, ppid ${ppid}, ptmx im Elternprozess ${ppid === String(sp) ? ptmx(sp) + ' (Server)' : holderPtmx}`
    );
  }
  const pids = Object.values(sessions)
    .map((s) => s.pid)
    .filter(alive);
  const parents = pids.map((p) => sh('ps', ['-o', 'ppid=', '-p', String(p)]).trim());
  const all = [...new Set([sp, ...pids, ...parents].filter(Boolean))];
  if (all.length) log('```\n' + ps(all) + '\n```');
}

async function openAll(sfx) {
  const s = {};
  for (const [k, p] of Object.entries(panes)) {
    if (k === 'claude' && !p.args.length) p.args = ['--session-id', crypto.randomUUID()];
    const r = await open({
      sessionId: `agent-${p.id}${sfx}-${Date.now()}`,
      command: p.command,
      args: JSON.stringify(p.args),
    });
    if (r.error) log(`- ${k}: FEHLER ${r.error}`);
    s[k] = { pid: r.pid, reattached: r.reattached, ws: r.ws };
    everything.push(s[k]);
  }
  const r = await open({ sessionId: `shell-${Date.now()}-x` });
  if (r.error) log(`- shell: FEHLER ${r.error}`);
  s.shell = { pid: r.pid, reattached: r.reattached, ws: r.ws };
  everything.push(s.shell);
  return s;
}

async function scenario(signal) {
  log(`\n## Szenario: Server ${signal}`);
  panes.claude.args = [];
  const before = await openAll(signal.toLowerCase());
  await sleep(4000);
  snapshot(`vorher (${signal})`, before);
  // sockets stay open: the signal, not a closed socket, is what ends or spares the session
  const gone = server.pid;
  const t0 = Date.now();
  process.kill(gone, signal);
  // the server's cleanup() waits for open sockets (forced exit after 10 s): wait until it is gone
  while (alive(gone) && Date.now() - t0 < 20000) await sleep(100);
  log(`\nServer ${gone} nach ${signal} beendet nach ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  await sleep(1000);
  server = null;
  snapshot(`nach ${signal}, Server weg`, before);
  await startServer(`after-${signal}`);
  await sleep(1000);
  const after = await openAll(signal.toLowerCase());
  await sleep(1000);
  log('\n### nach Neustart, Panes neu geöffnet');
  for (const k of Object.keys(before)) {
    log(
      `- ${k}: vorher pid ${before[k].pid} → nachher pid ${after[k].pid}, reattached=${after[k].reattached}, ${before[k].pid === after[k].pid ? 'GLEICHE Sitzung' : 'NEUE Sitzung (alte verloren)'}`
    );
  }
  snapshot('nach Neustart', after);
  for (const s of Object.values(after)) s.ws.terminate();
  return after;
}

log(
  `# AC-1 Messlauf ${new Date().toISOString()}\nworktree ${wt} @ ${sh('git', ['-C', wt, 'rev-parse', '--short', 'HEAD']).trim()}, port ${port}, data ${data}`
);
let failed = false;
try {
  await startServer('a');
  await scenario('SIGTERM');
  await scenario('SIGKILL');
} catch (error) {
  failed = true;
  log(`\nABBRUCH: ${error.message}`);
} finally {
  // cleanup, also after a failure: own test sessions and own dev server only
  for (const s of everything) if (s.pid && alive(s.pid)) process.kill(s.pid, 'SIGKILL');
  await sleep(1000);
  if (server && alive(server.pid)) process.kill(server.pid, 'SIGTERM');
  log('\nAufgeräumt: eigene Test-PIDs und Dev-Server beendet.');
}
process.exit(failed ? 1 : 0);
