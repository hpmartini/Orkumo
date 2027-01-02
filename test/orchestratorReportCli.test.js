import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawn, spawnSync } from 'child_process';
import fs from 'fs';
import net from 'net';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

/**
 * `orkumo report` over the real path (AC-2, AC-3): CLI entry point -> HTTP -> server -> files in
 * the data dir, then a second server start on the same data dir. Only `claude agents --json` is
 * a stub, at the process boundary: it lists one orchestrator session and one plain agent.
 */
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(ROOT, 'server/orchestrator/orkumo.mjs');
const example = JSON.parse(
  fs.readFileSync(path.join(ROOT, 'server/orchestrator/report.example.json'), 'utf8')
);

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

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orkumo-report-'));
const home = path.join(tmp, 'home');
const data = path.join(tmp, 'data');
let server;
let api;

async function startServer() {
  const port = await freePort();
  server = spawn(process.execPath, ['server/index.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      HOME: home,
      CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
      SERVER_PORT: String(port),
      DEVORBIT_DATA_PATH: data,
      CLAUDE_CLI_PATH: path.join(home, 'claude'),
      DEVHUB_PREMIUM_DIR: '/nonexistent-orkumo-modules',
    },
    stdio: 'ignore',
  });
  api = `http://127.0.0.1:${port}/api`;
  await waitFor(`${api}/orchestrator/reports`);
}

const stopServer = () =>
  new Promise((resolve) => {
    server.once('exit', resolve);
    server.kill();
  });

/** Runs the CLI as orchestrators do: `orkumo report -` with the report on stdin */
const report = (body, agentId, token = agentId === 'sess-orch' ? 'geheim-orch' : undefined) =>
  spawnSync(process.execPath, [CLI, 'report', '-'], {
    input: typeof body === 'string' ? body : JSON.stringify(body),
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH,
      HOME: home,
      ORKUMO_API_URL: api,
      ...(agentId ? { ORKUMO_AGENT_ID: agentId } : {}),
      ...(token ? { ORKUMO_SESSION_TOKEN: token } : {}),
    },
  });

/** What `claude agents --json` lists */
const listing = path.join(tmp, 'sessions.json');
const list = (sessions) => fs.writeFileSync(listing, JSON.stringify(sessions));

const stored = async () => (await fetch(`${api}/orchestrator/reports`)).json();

beforeAll(async () => {
  fs.mkdirSync(data, { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  const sessions = [
    { kind: 'interactive', sessionId: 'sess-worker', cwd: tmp, pid: 4343, status: 'idle' },
    // an orchestrator from before the tokens (or started outside Orkumo)
    { kind: 'interactive', sessionId: 'sess-alt', cwd: tmp, pid: 4545, status: 'idle' },
    ...[
      ['bbbb2222', 'sess-orch', 4242],
      ['aaaa1111', 'sess-job', 4444],
      ['cccc3333', 'sess-ohne-datei', 4646],
    ].map(([id, sessionId, pid]) => ({
      kind: 'background',
      id,
      sessionId,
      cwd: tmp,
      pid,
      status: 'idle',
    })),
  ];
  // each job was started with its own copy of the orchestrator profile, which carries its token
  const copies = path.join(data, 'orchestrator-sessions');
  fs.mkdirSync(copies, { recursive: true });
  for (const [id, sessionId, token] of [
    ['bbbb2222', 'sess-orch', 'geheim-orch'],
    ['aaaa1111', 'sess-job', 'geheim-1'],
    ['cccc3333', 'sess-ohne-datei', null], // its copy is gone
  ]) {
    const settings = path.join(copies, `${id}.json`);
    const job = path.join(home, '.claude/jobs', id);
    fs.mkdirSync(job, { recursive: true });
    if (token) fs.writeFileSync(settings, JSON.stringify({ env: { ORKUMO_SESSION_TOKEN: token } }));
    fs.writeFileSync(
      path.join(job, 'state.json'),
      JSON.stringify({ sessionId, cwd: tmp, respawnFlags: ['--settings', settings] })
    );
  }
  list(sessions);
  fs.writeFileSync(path.join(home, 'claude'), `#!/bin/sh\ncat '${listing}'\n`, { mode: 0o755 });
  fs.writeFileSync(
    path.join(data, 'settings.json'),
    JSON.stringify({
      agentView: {
        orchestrators: ['sess-orch', 'aaaa1111', 'sess-alt', 'cccc3333'],
        orchestratorRoles: {
          'sess-orch': 'release',
          aaaa1111: 'lotse',
          'sess-alt': 'alt',
          cccc3333: 'verwaist',
        },
      },
    })
  );
  await startServer();
}, 90_000);

afterAll(async () => {
  if (server && server.exitCode === null) await stopServer();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('orkumo report', () => {
  it('an invalid report exits non-zero with readable errors and stores nothing', async () => {
    const bad = { ...example, projects: undefined, inbox: [{ ...example.inbox[0], options: [] }] };
    const run = report(bad, 'sess-orch');
    expect(run.status).not.toBe(0);
    expect(run.stderr).toMatch(/Invalid report/);
    expect(run.stderr).toMatch(/projects/);
    expect(report('{ not json', 'sess-orch').stderr).toMatch(/not valid JSON/);
    expect((await stored()).reports).toEqual([]);
  });

  it('a non-orchestrator or a foreign id is refused and changes nothing (AC-3)', async () => {
    const asWorker = report({ ...example, orchestrator: { id: 'sess-worker' } }, 'sess-worker');
    expect(asWorker.status).not.toBe(0);
    expect(asWorker.stderr).toMatch(/403.*Only an orchestrator/);
    const foreign = report({ ...example, orchestrator: { id: 'research' } }, 'sess-orch');
    expect(foreign.stderr).toMatch(/403.*reports as "release"/);
    expect(report(example).stderr).toMatch(/400.*Unknown sender/);
    expect((await stored()).reports).toEqual([]);
  });

  it('a valid report is stored, logged and survives a server restart (AC-2)', async () => {
    const run = report(example, 'sess-orch');
    expect(run.stderr).toBe('');
    expect(run.status).toBe(0);
    expect(run.stdout).toMatch(/Report stored for release: 3 new, 0 closed, 3 task changes/);

    const foreign = report({ ...example, orchestrator: { id: 'research' } }, 'sess-orch');
    expect(foreign.status).not.toBe(0);

    await stopServer();
    // the orchestrator now runs in a terminal elsewhere: listed, but nothing can be typed into it
    list([
      ...JSON.parse(fs.readFileSync(listing, 'utf8')).filter((s) => s.sessionId !== 'sess-orch'),
      { kind: 'interactive', sessionId: 'sess-orch', cwd: tmp, pid: 4242, status: 'idle' },
    ]);
    fs.rmSync(path.join(home, '.claude/jobs/bbbb2222'), { recursive: true });
    await startServer();
    const after = await stored();
    expect(after.reports).toHaveLength(1);
    expect(after.reports[0].report.orchestrator).toMatchObject({
      id: 'release',
      agentId: 'sess-orch',
    });
    expect(after.reports[0].report.inbox.map((e) => e.id)).toEqual(example.inbox.map((e) => e.id));
    expect(after.changes).toHaveLength(1);
    expect(fs.existsSync(path.join(data, 'orchestrator-reports/reports/release.json'))).toBe(true);
  }, 90_000);

  it('answers only open entries', async () => {
    const res = await fetch(`${api}/orchestrator/reports/release/answers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ entry: 'nope', text: 'x' }),
    });
    expect(res.status).toBe(404);
  });

  it('an answer to an orchestrator it cannot reach is refused and not kept', async () => {
    const res = await fetch(`${api}/orchestrator/reports/release/answers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ entry: example.inbox[0].id, text: 'yes' }),
    });
    expect(res.status).toBe(409);
    expect((await stored()).reports[0].answers).toEqual({});
  });

  it('an entry without projectId is refused with the hint (AC-14)', () => {
    const bad = structuredClone(example);
    delete bad.inbox[2].projectId;
    const run = report(bad, 'sess-orch');
    expect(run.status).not.toBe(0);
    expect(run.stderr).toContain(
      "inbox.2.projectId: add projectId; use a project 'general' for items without a project"
    );
  });

  it('returns the chat contexts of each report, {} while none was captured', async () => {
    expect((await stored()).reports[0].contexts).toEqual({});
  });

  it("captures the orchestrator's full last answer from its transcript (AC-13)", async () => {
    // Claude terminal transcript: <CLAUDE_CONFIG_DIR>/projects/<slug of cwd>/<sessionId>.jsonl
    const dir = path.join(home, '.claude', 'projects', tmp.replace(/[^a-zA-Z0-9]/g, '-'));
    fs.mkdirSync(dir, { recursive: true });
    const text = `## Where we stand\n\n${'Long answer. '.repeat(500)}`;
    const at = new Date(Date.now() + 1000).toISOString();
    const record = {
      type: 'assistant',
      timestamp: at,
      message: { role: 'assistant', content: [{ type: 'text', text }] },
    };
    fs.writeFileSync(path.join(dir, 'sess-orch.jsonl'), `${JSON.stringify(record)}\n`);
    const { contexts } = (await stored()).reports[0];
    expect(contexts['inbox:rabatt-limit']).toEqual({ text: text.trim(), at });
    expect(contexts['task:beispiel-shop:checkout-umbau']).toEqual({ text: text.trim(), at });
  });
});

describe('instruct (AC-15)', () => {
  const instruct = (body) =>
    fetch(`${api}/orchestrator/reports/release/instruct`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  const error = async (res) => [res.status, (await res.json()).error];

  it('refuses attachments outside the upload dirs', async () => {
    for (const p of [
      path.join(data, 'settings.json'),
      path.join(data, 'agent-files', '..', 'settings.json'),
    ])
      expect(
        await error(
          await instruct({
            entry: example.inbox[0].id,
            text: 'x',
            attachments: [{ path: p, kind: 'file' }],
          })
        )
      ).toEqual([400, 'Attachments must be files uploaded to Orkumo']);
  });

  it('needs exactly one of entry or task', async () => {
    expect((await instruct({ text: 'x' })).status).toBe(400);
    const both = { entry: example.inbox[0].id, task: { project: 'a', task: 'b' }, text: 'x' };
    expect((await instruct(both)).status).toBe(400);
  });

  it('404 for an unknown entry or task', async () => {
    expect(await error(await instruct({ entry: 'nope', text: 'x' }))).toEqual([
      404,
      'No open entry with this id',
    ]);
    expect(
      await error(await instruct({ task: { project: 'beispiel-shop', task: 'nope' }, text: 'x' }))
    ).toEqual([404, 'No task with this id']);
  });

  it('opens the thread of the task; an instruction that was not delivered is no request yet', async () => {
    // not delivered (the orchestrator cannot be reached): the thread has no origin until a
    // message that reached the chat is its request
    const task = { project: 'beispiel-shop', task: 'rabatt-codes' };
    await instruct({ task, text: 'Go and build the codes' });
    const { threads } = await (await fetch(`${api}/orchestrator/threads?session=sess-orch`)).json();
    const thread = threads.find((t) => t.binding?.task === 'rabatt-codes');
    expect(thread).toBeTruthy();
    expect(thread.origin).toBe(null);
  });

  it('409 with the reason when the orchestrator cannot be reached', async () => {
    const task = { project: 'beispiel-shop', task: 'rabatt-codes' };
    const image = { path: path.join(data, 'agent-images', 'a.png'), kind: 'image' };
    expect(await error(await instruct({ task, text: 'Go', attachments: [image] }))).toEqual([
      409,
      'The orchestrator cannot be reached',
    ]);
  });

  it('a valid agent id without the token of that session is refused (#336)', async () => {
    const body = { ...example, orchestrator: { id: 'lotse' } };
    for (const token of [undefined, 'geraten']) {
      const run = report(body, 'aaaa1111', token);
      expect(run.status).not.toBe(0);
      expect(run.stderr).toMatch(/403.*has to come from inside the session/);
    }
    const ids = async () => (await stored()).reports.map((r) => r.report.orchestrator.id);
    expect(await ids()).not.toContain('lotse');
    expect(report(body, 'aaaa1111', 'geheim-1').stdout).toMatch(/Report stored for lotse/);
    expect(await ids()).toContain('lotse');
  });

  it('a foreign process cannot report for a session without a readable token (#336)', async () => {
    for (const [session, role] of [
      ['sess-alt', 'alt'],
      ['cccc3333', 'verwaist'],
    ])
      for (const token of [undefined, 'geraten']) {
        const run = report({ ...example, orchestrator: { id: role } }, session, token);
        expect(run.status).not.toBe(0);
        expect(run.stderr).toMatch(/403.*has to come from inside the session/);
      }
    const ids = (await stored()).reports.map((r) => r.report.orchestrator.id);
    expect(ids).not.toContain('alt');
    expect(ids).not.toContain('verwaist');
  });

  it('the same session reports from inside itself, with nothing set up (#336)', async () => {
    // named like the CLI, run by node: an agent started in a terminal, its tool runs `orkumo report`
    const agent = path.join(tmp, 'claude.cjs');
    const file = path.join(tmp, 'bericht.json');
    fs.writeFileSync(file, JSON.stringify({ ...example, orchestrator: { id: 'alt' } }));
    fs.writeFileSync(
      agent,
      `process.stdin.once('data', () => {
  const run = require('child_process').spawnSync('/bin/sh', ['-c', process.argv[2]], { encoding: 'utf8' });
  process.stdout.write(run.stdout + run.stderr);
  process.exit(0);
});`
    );
    const session = spawn(
      process.execPath,
      [agent, `"${process.execPath}" "${CLI}" report "${file}"`],
      {
        env: {
          PATH: process.env.PATH,
          HOME: home,
          ORKUMO_API_URL: api,
          ORKUMO_AGENT_ID: 'sess-alt',
        },
      }
    );
    let said = '';
    session.stdout.on('data', (data) => (said += data));
    const before = JSON.parse(fs.readFileSync(listing, 'utf8'));
    list(before.map((s) => (s.sessionId === 'sess-alt' ? { ...s, pid: session.pid } : s)));
    await expect
      .poll(async () => JSON.stringify(await (await fetch(`${api}/agents`)).json()), {
        timeout: 20_000,
      })
      .toContain(`"pid":${session.pid}`);
    session.stdin.write('los\n');
    await new Promise((resolve) => session.once('exit', resolve));
    expect(said).toMatch(/Report stored for alt/);
  }, 40_000);
});
