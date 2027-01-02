import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { spawn } from 'child_process';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import {
  isHarnessProcess,
  parseLsof,
  parseProcNet,
  requestComesFrom,
  runsInSession,
} from '../server/services/callerProcess.js';

/**
 * #336 without a token: real processes and a real connection. An "agent" is a script named like the
 * CLI, run by node, that makes its request from a shell below it, as an agent's tool does.
 */
// each case starts several processes; on a busy machine that alone can take more than 5 s
vi.setConfig({ testTimeout: 60_000 });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'caller-'));
const agent = path.join(tmp, 'claude.cjs');
let server;
let sockets = [];
let check; // (socket) => Promise<boolean>, set per test

beforeAll(async () => {
  fs.writeFileSync(
    agent,
    `const { spawn } = require('child_process');
const [url, depth] = process.argv.slice(2);
process.send?.(process.pid);
const child = Number(depth) > 0
  ? spawn(process.execPath, [__filename, url, depth - 1], { stdio: 'ignore' })
  : spawn('/bin/sh', ['-c', 'sleep 0.3; "' + process.execPath + '" -e "fetch(process.argv[1]).catch(() => {})" ' + url], { stdio: 'ignore' });
child.on('exit', () => process.exit(0));
`
  );
  server = http.createServer(async (req, res) => {
    sockets.push(await check(req.socket));
    res.end('ok');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
});
afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(tmp, { recursive: true, force: true });
});

const url = () => `http://127.0.0.1:${server.address().port}/`;
/** Starts an agent; `result`: what the server made of its request */
async function startAgent(depth = 0) {
  sockets = [];
  const child = spawn(process.execPath, [agent, url(), String(depth)], {
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  const pid = await new Promise((resolve) => child.once('message', resolve));
  const result = async () => {
    await new Promise((resolve) => child.once('exit', resolve));
    return sockets;
  };
  return { pid, result };
}
const row = (pid, sessionId = 's1') => ({ pid, sessionId });

describe('the process behind a local request', () => {
  it('belongs to the session whose agent ran the command', async () => {
    let session;
    check = (socket) => requestComesFrom(socket, session, [session]);
    const { pid, result } = await startAgent();
    session = row(pid);
    expect(await result()).toEqual([true]);
  });

  it('is refused from another session, from this test and from an agent nested in the session', async () => {
    const other = await startAgent();
    check = (socket) => requestComesFrom(socket, row(process.pid), [row(process.pid)]);
    expect(await other.result()).toEqual([false]);

    let session;
    check = (socket) => requestComesFrom(socket, session, [session]);
    const idle = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20000)', agent]);
    session = row(idle.pid);
    sockets = [];
    await fetch(url());
    expect(sockets).toEqual([false]);
    idle.kill();

    const outer = await startAgent(1);
    session = row(outer.pid);
    expect(await outer.result()).toEqual([false]);
  });

  it('is refused when the listing names the session or its process twice', async () => {
    let sessions;
    check = (socket) => requestComesFrom(socket, sessions[0], sessions);
    for (const twin of [(pid) => row(pid, 's2'), () => row(1234567)]) {
      const { pid, result } = await startAgent();
      sessions = [row(pid), twin(pid)];
      expect(await result()).toEqual([false]);
    }
  });
});

describe('reading the system', () => {
  const processes = new Map([
    [10, { ppid: 1, uid: 501, args: 'claude bg-spare' }],
    [11, { ppid: 10, uid: 501, args: '/bin/zsh -c x' }],
    [12, { ppid: 11, uid: 0, args: 'sudo x' }],
    [13, { ppid: 12, uid: 501, args: 'node x' }],
    [20, { ppid: 1, uid: 501, args: 'vim' }],
    [21, { ppid: 20, uid: 501, args: 'node orkumo.mjs' }],
  ]);
  const inSession = (pid, sessionPid) =>
    runsInSession(pid, sessionPid, new Set([sessionPid]), processes, 501);

  it('stops at another user and at a reused pid', () => {
    expect(inSession(11, 10)).toBe(true);
    expect(inSession(13, 10)).toBe(false);
    expect(inSession(21, 20)).toBe(false);
    expect(inSession(99, 10)).toBe(false);
  });

  it('knows an agent by its program, not by its arguments', () => {
    for (const args of ['claude bg-spare', '/x/claude --bg', 'bun /x/omp -r 1', 'node /x/codex.js'])
      expect([args, isHarnessProcess({ args })]).toEqual([args, true]);
    expect(isHarnessProcess({ args: '/a b/claude -p', comm: '/a b/claude' })).toBe(true);
    expect(isHarnessProcess({ args: 'vim /x/claude', comm: 'vim' })).toBe(false);
  });

  it('takes only the client end of the connection', () => {
    const text = 'p7\nn127.0.0.1:3099->127.0.0.1:5000\np8\nn127.0.0.1:5000->127.0.0.1:3099\n';
    expect(parseLsof(text, 5000)).toEqual([8]);
    const net =
      '  sl  local_address rem_address\n' +
      '   0: 0100007F:1388 0100007F:0C1B 01 00000000:00000000 00:00000000 00000000   501        0 777 1\n' +
      '   1: 0100007F:0C1B 0100007F:1388 01 00000000:00000000 00:00000000 00000000   501        0 778 1\n';
    expect(parseProcNet(net, 5000, 3099, 501)).toEqual(['777']);
    expect(parseProcNet(net, 5000, 3099, 0)).toEqual([]);
  });
});
