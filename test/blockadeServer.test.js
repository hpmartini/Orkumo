import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { fork, spawnSync } from 'child_process';
import fs from 'fs';
import net from 'net';
import path from 'path';
import { fileURLToPath } from 'url';

// Blockade reports over the real server + CLI with a stub `claude`: the start gate, the agent
// route with its dedup, and the guard on the recipients. The recipient has no live process, so
// every report stays pending (nothing is typed anywhere).

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(ROOT, 'server/orchestrator/orkumo.mjs');
const SECRET = 's'.repeat(40);
// short path: the agent PTY holder listens on a Unix socket in the data dir (path length limit)
const tmp = fs.realpathSync(fs.mkdtempSync(path.join('/tmp', 'bl-')));
const home = path.join(tmp, 'home');
const data = path.join(tmp, 'data');
const asUi = { 'X-Orkumo-Renderer': SECRET };
let server;
let api;

const freePort = () =>
  new Promise((resolve) => {
    const s = net.createServer().listen(0, () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

async function waitFor(url) {
  for (let i = 0; i < 120; i++) {
    if (
      await fetch(url).then(
        (r) => r.status < 500,
        () => false
      )
    )
      return;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`${url} did not come up`);
}

const call = (method, route, { headers = {}, body } = {}) =>
  fetch(`${api}${route}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const cli = (args, env = {}) =>
  spawnSync(process.execPath, [CLI, ...args], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH, HOME: home, ORKUMO_API_URL: api, ...env },
  });
const gateCode = (code) => fs.writeFileSync(path.join(home, 'gate-code'), String(code));
const blockades = async () => (await (await call('GET', '/blockades')).json()).incidents;

beforeAll(async () => {
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(
    path.join(home, 'claude'),
    `#!/bin/sh\ncase " $* " in\n  *" --bg "*) echo "backgrounded · newjob1 · bg" ;;\n  *" agents "*) cat "$HOME/sessions.json" ;;\n  *) exec sleep 3 ;;\nesac\n`,
    { mode: 0o755 }
  );
  fs.writeFileSync(
    path.join(home, 'sessions.json'),
    JSON.stringify([
      { kind: 'background', id: 'proxyjob', name: 'proxy', state: 'idle', cwd: tmp },
      { kind: 'background', id: 'chiefjob', name: 'chief', state: 'working', cwd: tmp },
    ])
  );
  const gate = path.join(home, 'gate');
  fs.writeFileSync(
    gate,
    '#!/bin/sh\ncode=$(cat "$HOME/gate-code")\n[ "$code" = 0 ] || echo "Claude-Start verweigert: 39 % in 18 % der Zeit" >&2\nexit $code\n',
    { mode: 0o755 }
  );
  fs.mkdirSync(data, { recursive: true });
  fs.writeFileSync(path.join(data, 'config.json'), JSON.stringify({ directories: [tmp] }));
  fs.writeFileSync(
    path.join(data, 'settings.json'),
    JSON.stringify({
      agentView: {
        dispatch: { harness: 'claude' },
        startGate: [gate, 'quota', 'claude'],
        blockadeReports: { targets: ['proxyjob'], queueMinutes: 15, approvalHours: 4 },
      },
    })
  );
  const port = await freePort();
  // the renderer secret comes over the fork IPC channel like from Electron main, never the env
  server = fork('server/index.js', [], {
    cwd: ROOT,
    env: {
      ...process.env,
      HOME: home,
      CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
      SERVER_PORT: String(port),
      DEVORBIT_DATA_PATH: data,
      ORKUMO_PANE_ID: '',
      ORKUMO_GITHUB_POLL: '0',
      CLAUDE_CLI_PATH: path.join(home, 'claude'),
      DEVHUB_PREMIUM_DIR: '/nonexistent-orkumo-modules',
    },
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  server.send({ type: 'renderer-secret', secret: SECRET });
  api = `http://127.0.0.1:${port}/api`;
  await waitFor(`${api}/orchestrator/reports`);
}, 90_000);

afterAll(async () => {
  if (server && server.exitCode === null)
    await new Promise((resolve) => {
      server.once('exit', resolve);
      server.kill();
    });
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('blockade reports (server + CLI)', () => {
  it('a closed start gate is one incident however often it refuses, closed by the next pass', async () => {
    gateCode(3);
    const refused = () =>
      call('POST', '/orchestrator/panes', {
        body: { harness: 'claude', cwd: tmp, prompt: 'Survey the agents' },
      });
    expect((await refused()).status).toBe(429);
    expect((await refused()).status).toBe(429);
    const open = (await blockades()).filter((i) => i.key === 'start-gate');
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ resolvedAt: null, sentTo: [], pending: ['proxyjob'] });
    expect(open[0].text).toContain('exit 3: Claude-Start verweigert');
    expect(open[0].text.length).toBeLessThanOrEqual(300);

    gateCode(0);
    const run = cli(['start', '--project', tmp, '--harness', 'claude', 'Survey the agents'], {
      ORKUMO_AGENT_ID: 'chiefjob',
    });
    expect(run.stderr).toBe('');
    expect(run.status).toBe(0);
    expect((await blockades()).find((i) => i.key === 'start-gate').resolvedAt).toBeTruthy();
  });

  it('orkumo blockade reports once per key and says so on the second try', async () => {
    const env = { ORKUMO_AGENT_ID: 'chiefjob' };
    const text = 'Approval for PR #9 missing since 09:00. Options: merge; close.';
    const first = cli(['blockade', 'approval:ceo:pr-9', text], env);
    expect(first.stderr).toBe('');
    expect(first.stdout).toContain('Blockade approval:ceo:pr-9 recorded');
    const second = cli(['blockade', 'approval:ceo:pr-9', 'other words'], env);
    expect(second.status).toBe(0);
    expect(second.stdout).toContain('already reported');
    expect(cli(['blockade'], env).stdout).toContain('approval:ceo:pr-9');
    expect((await blockades()).find((i) => i.key === 'approval:ceo:pr-9').text).toBe(
      `Orkumo blockade [approval:ceo:pr-9]: ${text}`
    );
  });

  it('refuses a report of more than one line or 300 characters', async () => {
    for (const text of ['two\nlines', 'x'.repeat(301)]) {
      const res = await call('POST', '/blockades', { body: { key: 'queue:pane:p1:m1', text } });
      expect(res.status).toBe(400);
    }
  });

  it('only the Orkumo app may change the recipients', async () => {
    const res = await call('PUT', '/settings/agent-view', {
      headers: { Origin: 'http://localhost:3098' },
      body: { blockadeReports: { targets: ['chiefjob'] } },
    });
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe('Only the Orkumo app may change blockadeReports');
    const app = await call('PUT', '/settings/agent-view', {
      headers: asUi,
      body: { blockadeReports: { targets: ['proxyjob'], queueMinutes: 5 } },
    });
    expect(app.status).toBe(200);
  });
});
