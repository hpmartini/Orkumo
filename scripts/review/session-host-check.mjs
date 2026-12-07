// Session host AC-4..AC-7: sessions survive a quit, a crash, an update and come back after a reboot.
// Usage: node scripts/review/session-host-check.mjs <mode> <worktree> <port> <dataDir> [<worktreeB>]
//   restart  AC-4/AC-5b: one pane of each kind (claude, omp, shell), queue message held over the
//            restart; server SIGTERM, then SIGKILL (kill -9)
//   update   AC-5: server from <worktree> (build A), restarted from <worktreeB> (build B);
//            ENTRY_A=dist-server/index.js starts build A from the bundle
//   reboot   AC-6: agents, holders and server end together; the panes resume the same session
//   count    AC-7: 20 sessions over 3 kinds, ptmx masters in the server (lsof), restart
// Own dev server and data dir only: never the live Orkumo. claude runs with --model haiku and gets
// one-line prompts; omp gets none (its model is not pinned to Claude). Paths are anonymised.
import { spawn, execFileSync } from 'child_process';
import { createRequire } from 'module';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';

const [mode, wtA, port, data, wtB = wtA] = process.argv.slice(2);
if (!['restart', 'update', 'reboot', 'count'].includes(mode) || !data) {
  console.error(
    'usage: session-host-check.mjs <restart|update|reboot|count> <wt> <port> <data> [<wtB>]'
  );
  process.exit(2);
}
const require = createRequire(path.join(wtA, 'package.json'));
const WebSocket = require('ws');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const anon = (t) =>
  String(t)
    .split(wtB === wtA ? '\0' : wtB)
    .join('<wtB>')
    .split(wtA)
    .join('<wt>')
    .split(data)
    .join('<data>')
    .split(os.homedir())
    .join('~');
const log = (...a) => console.log(...a.map(anon));
const sh = (cmd, args) => {
  try {
    return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  } catch (e) {
    if (e.status === 1 && e.stdout !== undefined) return e.stdout; // lsof: nothing found
    throw new Error(`${cmd} failed: ${e.message}`);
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
/** Signals `pid` only while it still runs one of this run's programs: a pid reused meanwhile is spared */
const OWN = /claude|omp|ptyHolder|server\/index\.js|dist-server|zsh|bash|\bsh\b/;
function killOwn(pid, signal) {
  try {
    if (OWN.test(sh('ps', ['-o', 'command=', '-p', String(pid)]))) process.kill(pid, signal);
  } catch {
    // gone meanwhile (ESRCH) or ps found nothing
  }
}
const ppid = (pid) => Number(sh('ps', ['-o', 'ppid=', '-p', String(pid)]).trim()) || null;
const ptmx = (pid) =>
  sh('lsof', ['-a', '-p', String(pid), '/dev/ptmx'])
    .split('\n')
    .filter((l) => l.includes('ptmx')).length;
let failures = 0;
const check = (ok, what) => {
  if (!ok) failures += 1;
  log(`${ok ? 'OK  ' : 'FAIL'} ${what}`);
};

fs.mkdirSync(data, { recursive: true });
const cwd = wtA; // a trusted folder: claude asks no trust question
// omp may only start in a project dir or the chats dir of the (fresh) data dir
const chats = path.join(data, 'chats');
fs.mkdirSync(chats, { recursive: true });
const started = new Set(); // every pid this run started (holders, agents, shells): cleanup

let server = null;
let restarted = false;
async function startServer(wt, tag) {
  const out = fs.openSync(path.join(data, `server-${tag}.log`), 'w');
  // ENTRY_A (first start) / server/index.js: e.g. dist-server/index.js, the bundled build
  const entry = (!server && !restarted && process.env.ENTRY_A) || 'server/index.js';
  server = spawn(process.execPath, [entry], {
    cwd: wt,
    env: {
      ...process.env,
      SERVER_PORT: port,
      DEVORBIT_DATA_PATH: data,
      NODE_ENV: 'development',
      ORKUMO_GITHUB_POLL: '0',
    },
    stdio: ['ignore', out, out],
  });
  for (let i = 0; i < 120; i++) {
    await sleep(500);
    try {
      if ((await fetch(`http://127.0.0.1:${port}/api/health`)).status < 500) return;
    } catch {
      // not up yet: retry
    }
  }
  throw new Error('server did not start');
}
async function stopServer(signal) {
  restarted = true;
  const pid = server.pid;
  process.kill(pid, signal);
  const t0 = Date.now();
  while (alive(pid) && Date.now() - t0 < 20000) await sleep(100);
  if (alive(pid)) throw new Error(`server ${pid} still runs 20 s after ${signal}`); // finally ends it
  server = null;
  log(`server ${signal}: gone after ${((Date.now() - t0) / 1000).toFixed(1)} s`);
}
const api = async (p, init = {}) => {
  const r = await fetch(`http://127.0.0.1:${port}/api${p}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', Origin: `http://localhost:${port}` },
  });
  return { status: r.status, body: await r.json().catch(() => null) };
};

/**
 * Subscribes to the agents stream like an open page: the rail lists from its `sessions` events.
 * `rows()` is the last list it got, `until(fn)` waits for a list that `fn` accepts.
 */
function subscribe() {
  const ctl = new AbortController();
  let last = null;
  const done = fetch(`http://127.0.0.1:${port}/api/agents/stream`, {
    signal: ctl.signal,
    headers: { Origin: `http://localhost:${port}` },
  })
    .then(async (r) => {
      let buf = '';
      for await (const chunk of r.body) {
        buf += Buffer.from(chunk).toString('utf8');
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i);
          buf = buf.slice(i + 2);
          if (!block.startsWith('event: sessions\n')) continue;
          const data = JSON.parse(block.slice(block.indexOf('data: ') + 6));
          last = Array.isArray(data) ? data : (data.sessions ?? []);
        }
      }
    })
    .catch(() => {});
  return {
    rows: () => last ?? [],
    async until(fn, ms = 30000) {
      for (const t0 = Date.now(); Date.now() - t0 < ms; await sleep(500))
        if (last && fn(last)) break;
      return last ?? [];
    },
    stop: () => (ctl.abort(), done),
  };
}

/** Opens a PTY socket like a pane does; resolves on `connected` with the socket and its output */
function open(params) {
  const q = new URLSearchParams({ cwd, cols: '100', rows: '30', ...params });
  return new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/api/pty?${q}`, {
      headers: { Origin: `http://localhost:${port}` },
    });
    const res = { ws, out: '' };
    const t = setTimeout(() => resolve({ ...res, error: 'timeout' }), 30000);
    ws.on('message', (m) => {
      const msg = JSON.parse(m.toString());
      if (msg.type === 'output') res.out += msg.data;
      if (msg.type === 'connected') {
        clearTimeout(t);
        Object.assign(res, msg);
        if (msg.pid) started.add(msg.pid);
        resolve(res);
      } else if (msg.type === 'error') {
        clearTimeout(t);
        resolve({ ...res, error: msg.message });
      }
    });
    ws.on('error', (e) => resolve({ ...res, error: e.message }));
  });
}
const closeAll = (socks) => socks.forEach((s) => s.ws?.terminate());

/** A pane: `agent-<paneId>-<ts>` for agents (detached on close), the pane id for a shell */
function pane(kind, n) {
  const id = `sh${kind}${n}${Date.now().toString(36)}`;
  if (kind === 'shell') return { kind, id: `shell:${id}:${cwd}`, params: () => ({}) };
  const args = kind === 'claude' ? ['--session-id', crypto.randomUUID(), '--model', 'haiku'] : [];
  return {
    kind,
    paneId: id,
    args,
    params: () => ({
      command: kind,
      args: JSON.stringify(args),
      ...(kind === 'omp' && { cwd: chats }),
    }),
  };
}
async function connect(p) {
  const sessionId = p.kind === 'shell' ? p.id : `agent-${p.paneId}-${p.ts ?? (p.ts = Date.now())}`;
  const r = await open({ sessionId, ...p.params() });
  if (r.error) log(`  ${p.kind} ${p.paneId ?? p.id}: error ${r.error}`);
  if (r.pid) {
    const h = ppid(r.pid);
    if (h) started.add(h);
  }
  return r;
}

/** Opens `panes`, marks every shell's scrollback, returns { pane → connection } */
async function openPanes(panes) {
  const conns = new Map();
  for (const p of panes) conns.set(p, await connect(p));
  await sleep(3000);
  for (const [p, c] of conns)
    if (p.kind === 'shell')
      c.ws.send(JSON.stringify({ type: 'input', data: `echo MARK-${p.id.length}-ok\r` }));
  await sleep(1500);
  return conns;
}

/** After a restart: every pane reattaches with the same pid; agents keep their rows, shells their scrollback */
async function verifySame(before, label) {
  const after = new Map();
  for (const p of before.keys()) after.set(p, await connect(p));
  await sleep(2000);
  const rows = (await api('/agents')).body?.sessions ?? [];
  for (const [p, b] of before) {
    const a = after.get(p);
    const name = `${p.kind} ${p.paneId ?? p.id.split(':')[1]}`;
    check(
      a.pid === b.pid && a.reattached === true,
      `${label}: ${name} pid ${b.pid} → ${a.pid}, reattached=${a.reattached}`
    );
    if (p.kind === 'shell')
      check(a.out.includes(`MARK-${p.id.length}-ok`), `${label}: ${name} scrollback kept`);
    if (p.kind === 'claude') {
      const row = rows.find((r) => r.paneId === p.paneId);
      check(
        row?.sessionId === p.args[1],
        `${label}: ${name} listed with pane and session ${String(p.args[1]).slice(0, 8)}`
      );
    }
  }
  return after;
}

function serverMasters(label) {
  const n = ptmx(server.pid);
  check(n === 0, `${label}: ptmx masters in the server: ${n}`);
}

async function queueOverRestart(claude) {
  // turn one keeps claude busy, so turn two waits in the queue over the restart
  const send = (text) =>
    api(`/agents/panes/${claude.paneId}/message`, {
      method: 'POST',
      body: JSON.stringify({ text }),
    });
  const tag = `Q${Date.now().toString(36)}`;
  await send(`Antworte nur mit dem Wort eins (${tag}a).`);
  await sleep(1500);
  const second = await send(`Antworte nur mit dem Wort zwei (${tag}b).`);
  log(
    `  queue: second message ${JSON.stringify({ queued: second.body?.queued, delivered: second.body?.delivered })}`
  );
  return { tag, id: second.body?.id };
}
async function queueDelivered({ tag, id }, sessionId, label) {
  let state = null;
  for (let i = 0; i < 90 && state !== 'delivered'; i++) {
    state = (await api(`/agents/delivery-queue/${encodeURIComponent(id)}`)).body?.state;
    if (state !== 'delivered') await sleep(2000);
  }
  const transcript = sh('find', [
    path.join(os.homedir(), '.claude/projects'),
    '-name',
    `${sessionId}.jsonl`,
  ])
    .trim()
    .split('\n')[0];
  const text = transcript ? fs.readFileSync(transcript, 'utf8') : '';
  check(
    state === 'delivered' && text.includes(`${tag}b`),
    `${label}: queued message delivered after the restart (state ${state}, in transcript: ${text.includes(`${tag}b`)})`
  );
}

/** The claude pane as an orchestrator with one open thread (AC-4 "Threads da") */
async function threadBeforeRestart(claude) {
  const set = await api('/settings/agent-view', {
    method: 'PUT',
    body: JSON.stringify({ orchestrators: [claude.paneId] }),
  });
  const opened = await api('/orchestrator/threads', {
    method: 'POST',
    body: JSON.stringify({ session: claude.paneId, name: { project: 'Check', task: 'Restart' } }),
  });
  const id = opened.body?.thread?.id;
  log(
    `  thread: settings ${set.status}, opened ${opened.status} ${id ?? JSON.stringify(opened.body)}`
  );
  return id ? { id, count: await threadCount(claude) } : null;
}

const threadCount = async (claude) =>
  (
    (await api(`/orchestrator/threads?session=${encodeURIComponent(claude.paneId)}`)).body
      ?.threads ?? []
  ).length;

async function threadAfterRestart(claude, thread, signal) {
  if (!thread) return check(false, `${signal}: no thread opened before the restart`);
  const listed =
    (await api(`/orchestrator/threads?session=${encodeURIComponent(claude.paneId)}`)).body
      ?.threads ?? [];
  check(
    listed.some((t) => t.id === thread.id) && listed.length === thread.count,
    `${signal}: threads kept (${thread.count} before, ${listed.length} after, ${thread.id} listed: ${listed.some((t) => t.id === thread.id)})`
  );
}

async function restartScenario(signal, wtNext = wtA) {
  log(
    `\n## ${signal === 'SIGKILL' ? 'kill -9' : signal} of the server${wtNext !== wtA ? ' + start of build B' : ''}`
  );
  const panes = [pane('claude', 1), pane('omp', 1), pane('shell', 1)];
  const before = await openPanes(panes);
  serverMasters('before');
  const queued = await queueOverRestart(panes[0]);
  const thread = await threadBeforeRestart(panes[0]);
  // sockets stay open like a page's: the signal, not a closed socket, is what ends or spares a session
  await stopServer(signal);
  closeAll([...before.values()]);
  await startServer(wtNext, `${mode}-${signal}`);
  const after = await verifySame(before, signal);
  serverMasters('after');
  if (queued) await queueDelivered(queued, panes[0].args[1], signal);
  await threadAfterRestart(panes[0], thread, signal);
  closeAll([...after.values()]);
  return panes;
}

async function reboot() {
  log('\n## simulated reboot: agents, holders and server end together (a page stays subscribed)');
  let page = subscribe();
  const claude = pane('claude', 1);
  const omp = pane('omp', 1);
  const shell = pane('shell', 1);
  const conns = await openPanes([claude, omp, shell]);
  // a resumable session needs a turn: one line for claude
  await api(`/agents/panes/${claude.paneId}/message`, {
    method: 'POST',
    body: JSON.stringify({ text: 'Antworte nur mit dem Wort ok.' }),
  });
  await sleep(20000);
  // the page's stream records the panes' sessions
  const rows = await page.until((all) => all.some((r) => r.paneId === claude.paneId && r.pid));
  const ompRow = rows.find((r) => r.paneId === omp.paneId);
  log(`  omp pane runs session ${ompRow?.sessionId?.slice(0, 8) ?? '-'} (never prompted)`);
  const record = JSON.parse(fs.readFileSync(path.join(data, 'pane-sessions.json'), 'utf8'));
  check(
    record[claude.paneId]?.sessionId === claude.args[1],
    'record holds the claude pane and its session'
  );
  const pids = [...conns.values()].map((c) => c.pid);
  const holders = pids.map(ppid);
  closeAll([...conns.values()]);
  for (const pid of [server.pid, ...holders, ...pids]) if (pid) killOwn(pid, 'SIGTERM');
  await sleep(8000);
  for (const pid of [server.pid, ...holders, ...pids]) if (pid) killOwn(pid, 'SIGKILL');
  check(![...holders, ...pids].some(alive), 'after the "reboot" no agent, shell or holder runs');
  server = null;
  await page.stop();
  await startServer(wtA, 'reboot');
  // the page reconnects: its rail lists from the stream, not from a plain GET
  page = subscribe();
  const listed = await page.until((rows) => rows.some((r) => r.paneId === claude.paneId));
  const standIn = listed.find((r) => r.paneId === claude.paneId);
  check(
    standIn && !standIn.pid && standIn.ptyArgs?.join(' ') === `--resume ${claude.args[1]}`,
    `claude pane listed after the reboot, resumes ${claude.args[1].slice(0, 8)}: ${JSON.stringify(standIn?.ptyArgs)}`
  );
  // opening the pane, as the page does with its stand-in: a new PTY with the row's command
  const resumed = await connect({
    ...claude,
    ts: Date.now(),
    params: () => ({ command: 'claude', args: JSON.stringify(standIn?.ptyArgs ?? []) }),
  });
  const again = (
    await page.until((all) => all.some((r) => r.paneId === claude.paneId && r.pid === resumed.pid))
  ).find((r) => r.paneId === claude.paneId);
  check(
    again?.pid === resumed.pid && again?.sessionId === claude.args[1],
    `resumed claude runs (pid ${resumed.pid}) with the same session id: listed ${again?.sessionId?.slice(0, 8)} pid ${again?.pid}`
  );
  const ompStandIn = listed.find((r) => r.paneId === omp.paneId);
  log(
    `  omp pane after the reboot: ${ompStandIn ? JSON.stringify({ id: ompStandIn.id, ptyArgs: ompStandIn.ptyArgs }) : 'no row'}`
  );
  if (ompStandIn) {
    const o = await connect({
      ...omp,
      ts: Date.now(),
      params: () => ({ command: 'omp', args: JSON.stringify(ompStandIn.ptyArgs), cwd: chats }),
    });
    await sleep(6000);
    log(
      `  omp stand-in opened: pid ${o.pid} ${alive(o.pid) ? 'runs' : 'ended'}${o.error ? ` (${o.error})` : ''}`
    );
    o.ws?.terminate();
  }
  const sh2 = await connect(shell);
  check(sh2.pid && !sh2.reattached, `shell pane: a new shell in the same folder (pid ${sh2.pid})`);
  resumed.ws?.terminate();
  sh2.ws?.terminate();
  await page.stop();
}

async function count() {
  log('\n## 20 sessions over 3 kinds');
  const panes = [
    ...[1, 2, 3, 4].map((n) => pane('claude', n)),
    ...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => pane('omp', n)),
    ...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => pane('shell', n)),
  ];
  const before = await openPanes(panes);
  const pids = [...before.values()].map((c) => c.pid);
  check(pids.every(alive) && pids.length === 20, `20 sessions run: ${pids.filter(alive).length}`);
  // positive control: the same count sees the master in a holder
  const holder = ppid(pids[0]);
  const control = ptmx(holder);
  check(control >= 1, `control: ptmx in a holder (pid ${holder}): ${control}`);
  serverMasters('20 sessions');
  await stopServer('SIGTERM');
  closeAll([...before.values()]);
  await startServer(wtA, 'count');
  const after = await verifySame(before, 'restart');
  serverMasters('after the restart');
  closeAll([...after.values()]);
}

log(`# session host ${mode} ${new Date().toISOString()}`);
for (const wt of new Set([wtA, wtB]))
  log(`worktree ${wt} @ ${sh('git', ['-C', wt, 'rev-parse', '--short', 'HEAD']).trim()}`);
try {
  await startServer(wtA, `${mode}-a`);
  if (mode === 'restart') {
    await restartScenario('SIGTERM');
    await restartScenario('SIGKILL');
  } else if (mode === 'update') await restartScenario('SIGTERM', wtB);
  else if (mode === 'reboot') await reboot();
  else await count();
} catch (error) {
  failures += 1;
  log(`\nABORT: ${error.stack}`);
} finally {
  // own sessions only: the pids this run started, never a name match
  for (const pid of started) killOwn(pid, 'SIGKILL');
  if (server) killOwn(server.pid, 'SIGKILL');
  await sleep(1000);
  const left = [...started].filter(alive);
  check(left.length === 0, `cleanup: ${left.length} own processes left`);
}
log(`\n${failures ? `${failures} FAILED` : 'ALL OK'}`);
process.exit(failures ? 1 : 0);
