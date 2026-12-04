// `orkumo` CLI of orchestrator sessions (server/orchestrator/orkumo.mjs) against a fake API
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  parseArgs,
  loadConfig,
  findAgent,
  sendRoute,
  stopRoute,
  resolveProject,
  guardDecision,
  formatAgent,
  run,
} from '../server/orchestrator/orkumo.mjs';

const NOW = Date.parse('2026-11-13T12:00:00Z');
const agent = (partial) => ({
  id: 'job1',
  sessionId: 'uuid-job1',
  name: 'fix login',
  harness: 'claude',
  kind: 'background',
  cwd: '/p/app',
  project: 'app',
  branch: 'feat/login',
  state: 'working',
  displayState: 'working',
  waitingFor: null,
  lastActivity: new Date(NOW - 120_000).toISOString(),
  prs: [],
  lastText: null,
  paneId: null,
  pid: null,
  orchestrator: false,
  ...partial,
});
const AGENTS = [
  agent({}),
  agent({
    id: 'interactive-77',
    sessionId: 'uuid-tty',
    kind: 'interactive',
    paneId: 'work-1',
    name: 'tty',
  }),
  agent({
    id: 'omp-u3',
    sessionId: 'u3',
    kind: 'interactive',
    harness: 'omp',
    paneId: null,
    name: 'omp',
  }),
  agent({
    id: 'interactive-88',
    sessionId: 'uuid-x',
    kind: 'interactive',
    paneId: null,
    name: 'elsewhere',
    pid: 88,
  }),
];
const PROJECTS = [
  { name: 'App', path: '/p/app', agents: 1 },
  { name: 'Api', path: '/p/api', agents: 0 },
];

/** Fake Orkumo API: records calls, answers by route */
function fakeApi(routes = {}) {
  const calls = [];
  const fetch = async (url, init) => {
    const route = url.replace('http://api.test/api', '');
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method: init.method, route, body, headers: init.headers });
    const key = `${init.method} ${route.split('?')[0]}`;
    const handler = routes[key];
    const reply = (status, data) => new globalThis.Response(JSON.stringify(data), { status });
    if (!handler) return reply(404, { error: `no route ${key}` });
    return reply(...handler(body, route));
  };
  return { fetch, calls };
}

const baseRoutes = {
  'GET /orchestrator/overview': () => [200, { generatedAt: '', workspace: '/ws', agents: AGENTS }],
  'GET /orchestrator/projects': () => [200, { projects: PROJECTS, defaultHarness: 'claude' }],
};

async function cli(argv, routes = {}, extra = {}) {
  const api = fakeApi({ ...baseRoutes, ...routes });
  const out = [];
  const err = [];
  const code = await run(argv, {
    fetch: api.fetch,
    env: { ORKUMO_API_URL: 'http://api.test/api', ...extra.env },
    out: (s) => out.push(s),
    err: (s) => err.push(s),
    readStdin: async () => extra.stdin ?? '',
    cwd: '/home/example',
    now: NOW,
    scriptDir: extra.scriptDir ?? '/nowhere/bin',
    ...(extra.deps || {}),
  });
  return { code, out: out.join('\n'), err: err.join('\n'), calls: api.calls };
}

describe('parseArgs', () => {
  it('reads commands, flags with and without "="', () => {
    expect(parseArgs(['agents', '--all', '--json'])).toEqual({
      command: 'agents',
      args: [],
      flags: { all: true, json: true },
    });
    expect(parseArgs(['show', 'job1', '--last=5'])).toEqual({
      command: 'show',
      args: ['job1'],
      flags: { last: '5' },
    });
    expect(parseArgs([])).toEqual({ command: 'help', args: [], flags: {} });
    expect(parseArgs(['-h']).flags.help).toBe(true);
  });

  it('takes the message and prompt verbatim once they start', () => {
    expect(parseArgs(['send', 'job1', 'run', 'it', '--force', '-h']).args).toEqual([
      'job1',
      'run',
      'it',
      '--force',
      '-h',
    ]);
    expect(
      parseArgs(['start', '--project', 'app', '--harness', 'omp', 'fix', '--name', 'x'])
    ).toEqual({
      command: 'start',
      args: ['fix', '--name', 'x'],
      flags: { project: 'app', harness: 'omp' },
    });
    expect(parseArgs(['send', 'job1', '--', '--literal']).args).toEqual(['job1', '--literal']);
  });

  it('rejects unknown commands, unknown options and missing values (exit 2)', () => {
    for (const argv of [
      ['launch'],
      ['agents', '--last', '3'],
      ['show', 'x', '--last'],
      ['agents', '--json=1'],
    ]) {
      expect(() => parseArgs(argv)).toThrow(expect.objectContaining({ code: 2 }));
    }
  });
});

describe('loadConfig', () => {
  let dir;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orkumo-cli-'));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('reads the API address and token file the server wrote, env first', () => {
    fs.writeFileSync(path.join(dir, 'remote-token'), 'secret\n');
    fs.mkdirSync(path.join(dir, 'bin'));
    fs.writeFileSync(
      path.join(dir, 'bin', 'orkumo.json'),
      JSON.stringify({
        apiUrl: 'http://127.0.0.1:4555/api/',
        tokenFile: path.join(dir, 'remote-token'),
        workspace: dir,
      })
    );
    const scriptDir = path.join(dir, 'bin');
    expect(loadConfig({ env: {}, scriptDir })).toEqual({
      apiUrl: 'http://127.0.0.1:4555/api',
      token: 'secret',
      workspace: dir,
      owner: 'the owner',
    });
    expect(
      loadConfig({ env: { ORKUMO_API_URL: 'http://x/api', ORKUMO_TOKEN: 't' }, scriptDir })
    ).toMatchObject({ apiUrl: 'http://x/api', token: 't' });
  });

  it('falls back to the default port without a config file', () => {
    expect(loadConfig({ env: {}, scriptDir: path.join(dir, 'orchestrator-bin') })).toEqual({
      apiUrl: 'http://127.0.0.1:3099/api',
      token: null,
      workspace: path.join(dir, 'orchestrator'),
      owner: 'the owner',
    });
  });

  it('sends the token header when it has one', async () => {
    const env = { ORKUMO_TOKEN: 'tok', ORKUMO_API_URL: 'http://127.0.0.1:3099/api' };
    const { calls } = await cli(['agents'], {}, { env });
    expect(calls[0].headers['X-DevOrbit-Token']).toBe('tok');
  });

  it('sends the token only to loopback addresses', async () => {
    for (const url of ['http://localhost:1/api', 'http://[::1]:1/api', 'http://127.0.0.2/api']) {
      const { calls } = await cli(
        ['agents'],
        {},
        { env: { ORKUMO_TOKEN: 't', ORKUMO_API_URL: url } }
      );
      expect(calls[0].headers['X-DevOrbit-Token']).toBe('t');
    }
    for (const url of [
      'http://evil.example/api',
      'http://127.0.0.1.evil.example/api',
      'nonsense',
    ]) {
      const run = await cli(['agents'], {}, { env: { ORKUMO_TOKEN: 't', ORKUMO_API_URL: url } });
      expect(run.code).toBe(1);
      expect(run.err).toMatch(/Refusing to send the Orkumo token/);
      expect(run.calls).toEqual([]);
    }
    const tokenless = await cli(['agents'], {}, { env: { ORKUMO_API_URL: 'http://other/api' } });
    expect(tokenless.calls[0].headers['X-DevOrbit-Token']).toBeUndefined();
  });
});

describe('routing helpers', () => {
  it('finds agents by id, uuid, pane id, name or unique prefix', () => {
    expect(findAgent(AGENTS, 'work-1').id).toBe('interactive-77');
    expect(findAgent(AGENTS, 'uuid-job1').id).toBe('job1');
    expect(findAgent(AGENTS, 'omp').id).toBe('omp-u3');
    expect(findAgent(AGENTS, 'jo').id).toBe('job1');
    expect(() => findAgent(AGENTS, 'interactive-')).toThrow(/matches 2 agents/);
    expect(() => findAgent(AGENTS, 'zzz')).toThrow(/No agent "zzz"/);
  });

  it('sends to a job by reply, to a pane agent through its pane, else nowhere', () => {
    expect(sendRoute(AGENTS[0])).toBe('/agents/job1/reply');
    expect(sendRoute(AGENTS[1])).toBe('/agents/panes/work-1/message');
    expect(sendRoute(AGENTS[3])).toBeNull();
    expect(stopRoute(AGENTS[0])).toBe('/agents/job1/stop');
    expect(stopRoute(AGENTS[2])).toBe('/agents/omp-u3/stop');
    expect(stopRoute(AGENTS[1])).toBe('/agents/panes/work-1/stop');
    expect(stopRoute(AGENTS[3])).toBeNull();
  });

  it('resolves projects by path, name, folder or unique prefix', () => {
    const opts = { cwd: '/home/example', home: '/home/example' };
    expect(resolveProject(PROJECTS, '~/src/x', opts)).toBe('/home/example/src/x');
    expect(resolveProject(PROJECTS, './x', opts)).toBe('/home/example/x');
    expect(resolveProject(PROJECTS, '/abs', opts)).toBe('/abs');
    expect(resolveProject(PROJECTS, 'app', opts)).toBe('/p/app');
    expect(resolveProject(PROJECTS, 'apI', opts)).toBe('/p/api');
    expect(() => resolveProject(PROJECTS, 'a', opts)).toThrow(/several projects/);
    expect(() => resolveProject(PROJECTS, 'web', opts)).toThrow(/No project "web"/);
  });

  it('formats an agent block for the model to read', () => {
    const text = formatAgent(
      agent({
        orchestrator: true,
        displayState: 'needs-input',
        waitingFor: 'approval',
        prs: [{ number: 4, state: 'open', url: 'https://gh/pr/4' }],
        lastText: 'Tests pass.',
        paneId: 'p',
      }),
      NOW
    );
    expect(text).toBe(
      [
        'job1  needs input  claude  app@feat/login  "fix login"  [orchestrator]',
        '  waiting for: approval',
        '  PR #4 open: https://gh/pr/4',
        '  last: Tests pass.',
        '  active 2m ago · Orkumo pane',
      ].join('\n')
    );
  });

  it('names the role of an orchestrator in its line', () => {
    const line = formatAgent(agent({ orchestrator: true, role: 'board-orchestrator' }), NOW);
    expect(line.split('\n')[0]).toMatch(/\[orchestrator: board-orchestrator\]$/);
  });

  it('caps the PR lines of an agent that touched many', () => {
    const prs = [1, 2, 3, 4, 5].map((n) => ({ number: n, state: 'open', url: `u${n}` }));
    const lines = formatAgent(agent({ prs }), NOW).split('\n');
    expect(lines.filter((l) => l.startsWith('  PR '))).toHaveLength(3);
    expect(lines).toContain('  … 2 more PRs ("orkumo agents --json" lists all)');
  });
});

describe('commands', () => {
  it('agents: lists blocks, --all and --json pass through', async () => {
    const { code, out, calls } = await cli(['agents']);
    expect(code).toBe(0);
    expect(calls[0].route).toBe('/orchestrator/overview');
    expect(out).toContain('job1  working  claude  app@feat/login  "fix login"');
    const all = await cli(['agents', '--all', '--json']);
    expect(all.calls[0].route).toBe('/orchestrator/overview?all=1');
    expect(JSON.parse(all.out).agents).toHaveLength(4);
  });

  it('agents: says how to see finished ones when nothing runs', async () => {
    const { out } = await cli(['agents'], {
      'GET /orchestrator/overview': () => [200, { agents: [] }],
    });
    expect(out).toMatch(/--all/);
  });

  it('show: resolves the agent, then reads its transcript', async () => {
    const { code, out, calls } = await cli(['show', 'tty', '--last', '3'], {
      'GET /orchestrator/agents/interactive-77/transcript': () => [
        200,
        { agent: { id: 'interactive-77' }, entries: [{ role: 'assistant', text: 'All green.' }] },
      ],
    });
    expect(code).toBe(0);
    expect(calls.map((c) => c.route)).toEqual([
      '/orchestrator/overview?all=1&text=0',
      '/orchestrator/agents/interactive-77/transcript?last=3',
    ]);
    expect(out).toContain('── assistant\nAll green.');
    expect((await cli(['show', 'job1', '--last', '0'])).code).toBe(2);
  });

  it('send: replies to a background job', async () => {
    const { code, out, calls } = await cli(['send', 'job1', 'please', 'rebase'], {
      'POST /agents/job1/reply': () => [200, { id: 'm-1', delivered: true, queued: false }],
    });
    expect(code).toBe(0);
    expect(calls[1]).toMatchObject({
      method: 'POST',
      route: '/agents/job1/reply',
      body: { text: '[via orkumo send, sender unknown]\n\nplease rebase' },
    });
    expect(out).toBe('Sent to job1 (fix login) (m-1).');
  });

  it('send: says "queued" when the job is mid-turn', async () => {
    const { code, out } = await cli(['send', 'job1', 'later'], {
      'POST /agents/job1/reply': () => [
        200,
        { id: 'm-1', delivered: false, queued: true, position: 2 },
      ],
    });
    expect(code).toBe(0);
    expect(out).toBe(
      'Queued for job1 (fix login) at position 2 (m-1): Orkumo delivers it once the agent has finished its current turn and the messages before it.'
    );
  });

  // The receiver's harness logs a typed message as the user's own: the first line names the sender
  it('send: heads the message with the sending agent (Claude, omp, explicit id), both routes', async () => {
    const reply = { 'POST /agents/job1/reply': () => [200, { delivered: true }] };
    const pane = { 'POST /agents/panes/work-1/message': () => [200, { delivered: true }] };
    const claude = await cli(['send', 'job1', 'hi'], reply, {
      env: { CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 'uuid-tty' },
    });
    expect(claude.calls[1].body.text).toBe(
      '[from agent interactive-77 "tty" via orkumo send]\n\nhi'
    );
    const omp = await cli(['send', 'interactive-77', 'hi'], pane, {
      env: { PI_SESSION_ID: 'u3' },
    });
    expect(omp.calls[1]).toMatchObject({
      route: '/agents/panes/work-1/message',
      body: { text: '[from agent omp-u3 "omp" via orkumo send]\n\nhi' },
    });
    const explicit = await cli(['send', 'job1', 'hi'], reply, {
      env: { ORKUMO_AGENT_ID: 'job1', CLAUDE_CODE_SESSION_ID: 'uuid-tty' },
    });
    expect(explicit.calls[1].body.text).toBe('[from agent job1 "fix login" via orkumo send]\n\nhi');
    // a session Orkumo does not list: its id, no name
    const unlisted = await cli(['send', 'job1', 'hi'], reply, {
      env: { CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 'abc-123' },
    });
    expect(unlisted.calls[1].body.text).toBe('[from agent abc-123 via orkumo send]\n\nhi');
  });

  // Orkumo restarted from a Claude shell: every pane inherits that shell's session id
  it('send: an omp session wins over a Claude session id it inherited', async () => {
    const reply = { 'POST /agents/job1/reply': () => [200, { delivered: true }] };
    const omp = await cli(['send', 'job1', 'hi'], reply, {
      env: { CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 'uuid-tty', PI_SESSION_ID: 'u3' },
    });
    expect(omp.calls[1].body.text).toBe('[from agent omp-u3 "omp" via orkumo send]\n\nhi');
    // a stray id outside Claude Code (no CLAUDECODE) names nobody
    const stray = await cli(['send', 'job1', 'hi'], reply, {
      env: { CLAUDE_CODE_SESSION_ID: 'uuid-tty' },
    });
    expect(stray.calls[1].body.text).toBe('[via orkumo send, sender unknown]\n\nhi');
  });

  it('send: types into the pane of a pane agent, message from stdin', async () => {
    const { calls } = await cli(
      ['send', 'interactive-77', '-'],
      { 'POST /agents/panes/work-1/message': () => [200, { delivered: true }] },
      { stdin: 'line one\nline two\n' }
    );
    expect(calls[1]).toMatchObject({
      route: '/agents/panes/work-1/message',
      body: { text: '[via orkumo send, sender unknown]\n\nline one\nline two' },
    });
  });

  it('send: refuses agents outside Orkumo, reporting the blockade, and empty messages', async () => {
    const outside = await cli(['send', 'interactive-88', 'hi']);
    expect(outside.code).toBe(1);
    expect(outside.err).toMatch(/runs outside Orkumo/);
    // the unreachable agent is a blockade Orkumo reports once; nothing goes to the agent itself
    expect(outside.calls).toHaveLength(2);
    expect(outside.calls[1]).toMatchObject({
      method: 'POST',
      route: '/blockades',
      body: { key: 'unreachable:agent:interactive-88' },
    });
    expect(outside.calls[1].body.text).toMatch(/runs outside Orkumo/);
    expect(outside.calls[1].body.text.length).toBeLessThanOrEqual(300);
    const empty = await cli(['send', 'job1']);
    expect(empty.code).toBe(2);
    expect(empty.err).toMatch(/message is empty/);
  });

  it('start: Claude Code goes to the dispatch route as a background session', async () => {
    const { code, out, calls } = await cli(
      ['start', '--project', 'app', '--name', 'login-fix', 'Fix', 'the', 'login'],
      { 'POST /agents/dispatch': () => [201, { id: 'new1', name: 'login-fix' }] }
    );
    expect(code).toBe(0);
    expect(calls[1]).toMatchObject({
      route: '/agents/dispatch',
      body: { prompt: 'Fix the login', cwd: '/p/app', name: 'login-fix', profile: 'worker' },
    });
    expect(out).toMatch(/^Started new1 \(login-fix\): background Claude Code session in \/p\/app/);
  });

  it('start --orchestrator: the orchestrator profile (Remote Control) instead of the worker one', async () => {
    const { code, calls } = await cli(
      [
        'start',
        '--project',
        'app',
        '--orchestrator',
        '--name',
        'b-orchestrator',
        'Watch',
        'the',
        'board',
      ],
      { 'POST /agents/dispatch': () => [201, { id: 'new1', name: 'b-orchestrator' }] }
    );
    expect(code).toBe(0);
    expect(calls[1].body).toEqual({
      prompt: 'Watch the board',
      cwd: '/p/app',
      name: 'b-orchestrator',
      profile: 'orchestrator',
    });
    // the default harness (here omp) does not apply: --orchestrator means Claude Code
    const byDefault = await cli(['start', '--project', 'app', '--orchestrator', 'do it now'], {
      'GET /orchestrator/projects': () => [200, { projects: PROJECTS, defaultHarness: 'omp' }],
      'POST /agents/dispatch': () => [201, { id: 'new2', name: null }],
    });
    expect(byDefault.calls[1]).toMatchObject({
      route: '/agents/dispatch',
      body: { profile: 'orchestrator' },
    });
    const omp = await cli([
      'start',
      '--project',
      'app',
      '--harness',
      'omp',
      '--orchestrator',
      'do it',
    ]);
    expect(omp.code).toBe(2);
    expect(omp.err).toMatch(/Remote Control/);
  });

  it('start: omp goes to an agent pane in the project', async () => {
    const { code, out, err, calls } = await cli(
      ['start', '--project', '/p/api', '--harness', 'omp', '--name', 'x', 'Write', 'tests'],
      {
        'POST /orchestrator/panes': () => [
          201,
          { paneId: 'work-9', sessionId: 'u9', harness: 'omp' },
        ],
      }
    );
    expect(code).toBe(0);
    expect(calls[1]).toMatchObject({
      route: '/orchestrator/panes',
      body: { harness: 'omp', cwd: '/p/api', prompt: 'Write tests' },
    });
    expect(out).toBe('Started omp-u9 in Orkumo pane work-9 (/p/api).');
    expect(err).toMatch(/--name is ignored/);
  });

  it('R2-2: start --thread carries the thread a successor continues to both start routes', async () => {
    const claude = await cli(
      ['start', '--project', 'app', '--thread', 'abcd1234', 'Fix', 'the', 'login'],
      { 'POST /agents/dispatch': () => [201, { id: 'new1' }] }
    );
    expect(claude.code).toBe(0);
    expect(claude.calls[1].body).toMatchObject({ prompt: 'Fix the login', thread: 'abcd1234' });
    const omp = await cli(
      [
        'start',
        '--project',
        '/p/api',
        '--harness',
        'omp',
        '--thread',
        'abcd1234',
        'Write',
        'tests',
      ],
      { 'POST /orchestrator/panes': () => [201, { paneId: 'work-9', sessionId: 'u9' }] }
    );
    expect(omp.code).toBe(0);
    expect(omp.calls[1].body).toMatchObject({ prompt: 'Write tests', thread: 'abcd1234' });
    // without the flag nothing is sent: the server infers the topic
    const plain = await cli(['start', '--project', 'app', 'Fix the login'], {
      'POST /agents/dispatch': () => [201, { id: 'new1' }],
    });
    expect(plain.calls[1].body).not.toHaveProperty('thread');
  });

  it('start: follows the default harness and rejects ones without a pane or bad prompts', async () => {
    const routes = {
      'GET /orchestrator/projects': () => [200, { projects: PROJECTS, defaultHarness: 'omp' }],
      'POST /orchestrator/panes': () => [201, { paneId: 'work-2', sessionId: 'u2' }],
    };
    expect((await cli(['start', '--project', 'app', 'do it now'], routes)).calls[1].route).toBe(
      '/orchestrator/panes'
    );
    expect((await cli(['start', '--project', 'app', '--harness', 'codex', 'do it'])).code).toBe(2);
    expect((await cli(['start', 'do it'])).err).toMatch(/needs --project/);
    expect((await cli(['start', '--project', 'app', 'hi'])).err).toMatch(/too short/);
  });

  it('stop: by id for jobs and omp, by pane for pane agents', async () => {
    const routes = {
      'POST /agents/omp-u3/stop': () => [200, { output: '' }],
      'POST /agents/panes/work-1/stop': () => [200, { stopped: 1 }],
    };
    expect((await cli(['stop', 'omp-u3'], routes)).calls[1].route).toBe('/agents/omp-u3/stop');
    expect((await cli(['stop', 'work-1'], routes)).calls[1].route).toBe(
      '/agents/panes/work-1/stop'
    );
    expect((await cli(['stop', 'interactive-88'])).err).toMatch(/PID 88/);
  });

  it('sends its pane in X-Orkumo-Pane (ORKUMO_PANE_ID), and none outside a pane', async () => {
    const routes = { 'POST /agents/omp-u3/stop': () => [200, { output: '' }] };
    const inPane = await cli(['stop', 'omp-u3'], routes, { env: { ORKUMO_PANE_ID: 'orch-9' } });
    expect(inPane.calls[1].headers['X-Orkumo-Pane']).toBe('orch-9');
    const outside = await cli(['stop', 'omp-u3'], routes);
    expect(outside.calls[1].headers).not.toHaveProperty('X-Orkumo-Pane');
  });

  it('stop: a refused stop prints the server message and exits 1', async () => {
    const message =
      'omp is an orchestrator; agents may not stop it. Only Hape can, in the Orkumo UI.';
    const { code, err, out } = await cli(['stop', 'omp-u3'], {
      'POST /agents/omp-u3/stop': () => [403, { error: message }],
    });
    expect(code).toBe(1);
    expect(err).toContain(message);
    expect(out).toBe('');
  });

  it('start --orchestrator: a refused second holder prints the server message and exits 1', async () => {
    const message =
      'Role playmaker is already held by playmaker. Use that session; reset it with Handoff + Reset instead of starting a second one.';
    const { code, err, out } = await cli(
      ['start', '--project', 'app', '--orchestrator', '--name', 'playmaker', 'do it now'],
      { 'POST /agents/dispatch': () => [409, { error: message }] }
    );
    expect(code).toBe(1);
    expect(err).toContain(message);
    expect(out).toBe('');
  });

  it('handoff-reset: starts the job in the pane of the session, exits 0', async () => {
    const routes = {
      'GET /agents/panes/work-1/handoff-reset': () => [200, { job: null }],
      'POST /agents/panes/work-1/handoff-reset': () => [
        202,
        { job: { paneId: 'work-1', phase: 'writing', resetId: 'reset-1', trigger: 'manual' } },
      ],
    };
    const { code, out, calls } = await cli(['handoff-reset'], routes, {
      env: { ORKUMO_PANE_ID: 'work-1' },
    });
    expect(code).toBe(0);
    const post = calls.find((c) => c.method === 'POST');
    expect(post.route).toBe('/agents/panes/work-1/handoff-reset');
    expect(post.body).toEqual({ trigger: 'manual' });
    expect(out).toMatch(/Handoff \+ Reset started in work-1 \(manual\)/);
  });

  it('handoff-reset --auto: sends the auto trigger, --pane wins over the env', async () => {
    const routes = {
      'GET /agents/panes/other-9/handoff-reset': () => [200, { job: null }],
      'POST /agents/panes/other-9/handoff-reset': () => [
        202,
        { job: { paneId: 'other-9', phase: 'writing', resetId: 'reset-2', trigger: 'auto' } },
      ],
    };
    const { code, calls } = await cli(['handoff-reset', '--auto', '--pane', 'other-9'], routes, {
      env: { ORKUMO_PANE_ID: 'work-1' },
    });
    expect(code).toBe(0);
    const post = calls.find((c) => c.method === 'POST');
    expect(post.route).toBe('/agents/panes/other-9/handoff-reset');
    expect(post.body).toEqual({ trigger: 'auto' });
  });

  it('handoff-reset --session: sends the caller session along', async () => {
    const routes = {
      'GET /agents/panes/work-1/handoff-reset': () => [200, { job: null }],
      'POST /agents/panes/work-1/handoff-reset': () => [
        202,
        { job: { paneId: 'work-1', phase: 'writing', resetId: 'reset-9' } },
      ],
    };
    const { code, calls } = await cli(['handoff-reset', '--session', 'sess-7'], routes, {
      env: { ORKUMO_PANE_ID: 'work-1' },
    });
    expect(code).toBe(0);
    expect(calls.find((c) => c.method === 'POST').body).toEqual({
      trigger: 'manual',
      session: 'sess-7',
    });
  });

  it('handoff-reset: a running job is seen by the GET first: exit 3, no POST', async () => {
    const routes = {
      'GET /agents/panes/work-1/handoff-reset': () => [
        200,
        { job: { paneId: 'work-1', phase: 'writing', active: true, oldSessionId: 'sess-1' } },
      ],
      'POST /agents/panes/work-1/handoff-reset': () => [
        202,
        { job: { paneId: 'work-1', phase: 'writing', resetId: 'reset-5' } },
      ],
    };
    const { code, err, calls } = await cli(['handoff-reset'], routes, {
      env: { ORKUMO_PANE_ID: 'work-1' },
    });
    expect(code).toBe(3);
    expect(err).toContain('already runs in work-1');
    // the GET comes first and the POST is spared
    expect(calls[0]).toMatchObject({ method: 'GET', route: '/agents/panes/work-1/handoff-reset' });
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
  });

  it('handoff-reset: a running job of another session: exit 2, no POST', async () => {
    const routes = {
      'GET /agents/panes/work-1/handoff-reset': () => [
        200,
        {
          job: {
            paneId: 'work-1',
            phase: 'writing',
            active: true,
            oldSessionId: 'sess-parent',
            newSessionId: null,
          },
        },
      ],
      'POST /agents/panes/work-1/handoff-reset': () => [
        202,
        { job: { paneId: 'work-1', phase: 'writing', resetId: 'reset-6' } },
      ],
    };
    // a child session that inherits the pane id must not wait for the job of its parent
    const { code, err, calls } = await cli(['handoff-reset', '--session', 'sess-child'], routes, {
      env: { ORKUMO_PANE_ID: 'work-1' },
    });
    expect(code).toBe(2);
    expect(err).toContain('sess-child');
    expect(err).toContain('not the session of pane work-1');
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
  });

  it('handoff-reset: a running job of the own session: exit 3', async () => {
    const routes = {
      'GET /agents/panes/work-1/handoff-reset': () => [
        200,
        {
          job: {
            paneId: 'work-1',
            phase: 'writing',
            active: true,
            oldSessionId: 'sess-1',
            newSessionId: 'sess-2',
          },
        },
      ],
    };
    for (const session of ['sess-1', 'sess-2']) {
      const { code, calls } = await cli(['handoff-reset', '--session', session], routes, {
        env: { ORKUMO_PANE_ID: 'work-1' },
      });
      expect(code).toBe(3);
      expect(calls.some((c) => c.method === 'POST')).toBe(false);
    }
  });

  it('handoff-reset: a background job names its pane by CLAUDE_JOB_DIR', async () => {
    const routes = {
      'GET /agents/panes/job1234/handoff-reset': () => [200, { job: null }],
      'POST /agents/panes/job1234/handoff-reset': () => [
        202,
        { job: { paneId: 'job1234', phase: 'writing', resetId: 'reset-3' } },
      ],
    };
    const { code, calls } = await cli(['handoff-reset'], routes, {
      env: { CLAUDE_JOB_DIR: '/Users/hape/.claude/jobs/job1234' },
    });
    expect(code).toBe(0);
    expect(calls.find((c) => c.method === 'POST').route).toBe(
      '/agents/panes/job1234/handoff-reset'
    );
  });

  it('handoff-reset without a pane exits 2', async () => {
    const { code, err } = await cli(['handoff-reset']);
    expect(code).toBe(2);
    expect(err).toMatch(/needs a pane/);
    const stray = await cli(['handoff-reset', 'extra'], {}, { env: { ORKUMO_PANE_ID: 'work-1' } });
    expect(stray.code).toBe(2);
    expect(stray.err).toMatch(/takes no arguments/);
  });

  it('handoff-reset: 409 exits 3, 400 and 404 exit 2, 429 exits 1', async () => {
    const running = await cli(
      ['handoff-reset'],
      {
        'GET /agents/panes/work-1/handoff-reset': () => [200, { job: null }],
        'POST /agents/panes/work-1/handoff-reset': () => [
          409,
          { error: 'Handoff + Reset already runs in this pane' },
        ],
      },
      { env: { ORKUMO_PANE_ID: 'work-1' } }
    );
    expect(running.code).toBe(3);
    expect(running.err).toContain('already runs in this pane');

    for (const status of [400, 404]) {
      const refused = await cli(
        ['handoff-reset'],
        {
          'GET /agents/panes/work-1/handoff-reset': () => [200, { job: null }],
          'POST /agents/panes/work-1/handoff-reset': () => [status, { error: 'no agent there' }],
        },
        { env: { ORKUMO_PANE_ID: 'work-1' } }
      );
      expect(refused.code).toBe(2);
      expect(refused.err).toContain('no agent there');
    }

    const cooled = await cli(
      ['handoff-reset', '--auto'],
      {
        'GET /agents/panes/work-1/handoff-reset': () => [200, { job: null }],
        'POST /agents/panes/work-1/handoff-reset': () => [
          429,
          { error: 'auto handoff cooled down: the last automatic Handoff + Reset failed' },
        ],
      },
      { env: { ORKUMO_PANE_ID: 'work-1' } }
    );
    expect(cooled.code).toBe(1);
    expect(cooled.err).toContain('auto handoff cooled down');
  });

  it('handoff-reset: an unreachable Orkumo exits 1', async () => {
    const code = await run(['handoff-reset'], {
      fetch: async () => {
        throw new Error('ECONNREFUSED');
      },
      env: { ORKUMO_API_URL: 'http://api.test/api', ORKUMO_PANE_ID: 'work-1' },
      out: () => {},
      err: () => {},
    });
    expect(code).toBe(1);
  });

  it('handoff-reset --json prints the job', async () => {
    const { code, out } = await cli(
      ['handoff-reset', '--json'],
      {
        'GET /agents/panes/work-1/handoff-reset': () => [200, { job: null }],
        'POST /agents/panes/work-1/handoff-reset': () => [
          202,
          { job: { paneId: 'work-1', phase: 'writing', resetId: 'reset-4' } },
        ],
      },
      { env: { ORKUMO_PANE_ID: 'work-1' } }
    );
    expect(code).toBe(0);
    expect(JSON.parse(out)).toMatchObject({ paneId: 'work-1', resetId: 'reset-4' });
  });

  it('projects: lists name, path and agent count', async () => {
    const { out } = await cli(['projects']);
    expect(out).toBe('App  /p/app  (1 agent)\nApi  /p/api');
  });

  it('projects: names the owner from orkumo.json when there are none', async () => {
    const empty = { 'GET /orchestrator/projects': () => [200, { projects: [] }] };
    expect((await cli(['projects'], empty)).out).toBe(
      "No projects. The owner adds project directories in Orkumo's settings."
    );
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orkumo-owner-'));
    try {
      fs.writeFileSync(path.join(dir, 'orkumo.json'), JSON.stringify({ owner: 'Kim' }));
      expect((await cli(['projects'], empty, { scriptDir: dir })).out).toBe(
        "No projects. Kim adds project directories in Orkumo's settings."
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('reports API errors with the route and an unreachable server with the fix', async () => {
    const failing = await cli(['agents'], {
      'GET /orchestrator/overview': () => [500, { error: 'claude agents --json failed' }],
    });
    expect(failing.code).toBe(1);
    expect(failing.err).toBe(
      'orkumo: GET /orchestrator/overview failed (500): claude agents --json failed'
    );
    const code = await run(['agents'], {
      fetch: async () => {
        throw new Error('ECONNREFUSED');
      },
      env: { ORKUMO_API_URL: 'http://api.test/api' },
      out: () => {},
      err: (s) =>
        expect(s).toMatch(/not reachable at http:\/\/api.test\/api.*Start the Orkumo app/),
    });
    expect(code).toBe(1);
  });

  it('help: prints usage', async () => {
    expect((await cli(['help'])).out).toMatch(/orkumo agents/);
  });
});

describe('delivery queue (orkumo send / orkumo queue)', () => {
  const queued = (over = {}) => ({
    id: 'm-1',
    delivered: false,
    queued: true,
    position: 2,
    ...over,
  });

  it('send: marks the message as from the CLI and names the sender', async () => {
    const { code, out, calls } = await cli(
      ['send', 'job1', 'please', 'rebase'],
      {
        'POST /agents/job1/reply': () => [200, { id: 'm-1', delivered: true, queued: false }],
      },
      { env: { ORKUMO_AGENT_ID: 'orch-9' } }
    );
    expect(code).toBe(0);
    expect(calls[1].body).toMatchObject({
      source: 'cli',
      from: 'orch-9',
      text: '[from agent orch-9 via orkumo send]\n\nplease rebase',
    });
    expect(out).toBe('Sent to job1 (fix login) (m-1).');
  });

  it('send: no sender id, no "from" in the body', async () => {
    const { calls } = await cli(['send', 'job1', 'hi'], {
      'POST /agents/job1/reply': () => [200, { id: 'm-1', delivered: true, queued: false }],
    });
    expect(calls[1].body.source).toBe('cli');
    expect(calls[1].body).not.toHaveProperty('from');
  });

  it('send --answer: answers the dialog of the agent', async () => {
    const { code, calls } = await cli(['send', '--answer', 'job1', 'yes'], {
      'POST /agents/job1/reply': () => [200, { id: 'm-1', delivered: true, queued: false }],
    });
    expect(code).toBe(0);
    expect(calls[1].body.source).toBe('answer');
  });

  it('send: a held message names its position and its id', async () => {
    const { code, out } = await cli(['send', 'job1', 'later'], {
      'POST /agents/job1/reply': () => [200, queued()],
    });
    expect(code).toBe(0);
    expect(out).toBe(
      'Queued for job1 (fix login) at position 2 (m-1): Orkumo delivers it once the agent has finished its current turn and the messages before it.'
    );
  });

  it('send: an agent that waits for a dialog asks for --answer', async () => {
    const { code, out } = await cli(['send', 'job1', 'later'], {
      'POST /agents/job1/reply': () => [200, queued({ blocked: 'dialog' })],
    });
    expect(code).toBe(0);
    expect(out).toContain('job1 (fix login) is waiting on a dialog; answer it with --answer.');
  });

  it('send --json: prints the answer of the server', async () => {
    const { code, out } = await cli(['send', '--json', 'job1', 'later'], {
      'POST /agents/job1/reply': () => [200, queued()],
    });
    expect(code).toBe(0);
    expect(JSON.parse(out)).toEqual({ id: 'm-1', delivered: false, queued: true, position: 2 });
  });

  it('send --wait: waits until the queue delivered the message', async () => {
    const { code, out, calls } = await cli(
      ['send', '--wait', 'job1', 'later'],
      {
        'POST /agents/job1/reply': () => [200, queued()],
        'GET /agents/delivery-queue/m-1': () => [
          200,
          { state: 'delivered', deliveredAt: '2026-11-13T12:00:05.000Z' },
        ],
      },
      { deps: { waitInterval: 1 } }
    );
    expect(code).toBe(0);
    expect(out).toBe('Delivered to job1 (fix login) 2026-11-13T12:00:05.000Z');
    expect(calls.filter((c) => c.route === '/agents/delivery-queue/m-1').length).toBe(1);
  });

  it('send --wait: a dropped message exits 1 with its reason', async () => {
    const { code, err } = await cli(
      ['send', '--wait', 'job1', 'later'],
      {
        'POST /agents/job1/reply': () => [200, queued()],
        'GET /agents/delivery-queue/m-1': () => [
          200,
          { state: 'dropped', reason: 'agent not running' },
        ],
      },
      { deps: { waitInterval: 1 } }
    );
    expect(code).toBe(1);
    expect(err).toMatch(/agent not running/);
  });

  it('send --wait: the timeout exits 2 and names the position', async () => {
    let clock = 0;
    const { code, err } = await cli(
      ['send', '--wait', '--timeout', '1', 'job1', 'later'],
      {
        'POST /agents/job1/reply': () => [200, queued()],
        'GET /agents/delivery-queue/m-1': () => [200, { state: 'held', position: 2 }],
      },
      { deps: { waitInterval: 1, clock: () => (clock += 2000) } }
    );
    expect(code).toBe(2);
    expect(err).toMatch(/still queued at position 2/);
  });

  it('send --wait: a waiting dialog is named on the timeout', async () => {
    let clock = 0;
    const { code, err } = await cli(
      ['send', '--wait', '--timeout', '1', 'job1', 'later'],
      {
        'POST /agents/job1/reply': () => [200, queued()],
        'GET /agents/delivery-queue/m-1': () => [200, { state: 'held', blocked: 'dialog' }],
      },
      { deps: { waitInterval: 1, clock: () => (clock += 2000) } }
    );
    expect(code).toBe(2);
    expect(err).toMatch(/waiting on a dialog; answer it with --answer/);
  });

  it('send --wait: --timeout takes seconds, checked before the message is sent (m5)', async () => {
    for (const bad of ['x', '0', '-5']) {
      const { code, err, calls } = await cli(
        ['send', '--wait', '--timeout', bad, 'job1', 'later'],
        { 'POST /agents/job1/reply': () => [200, queued()] }
      );
      expect(code).toBe(2);
      expect(err).toMatch(/--timeout takes a number of seconds/);
      // nothing was queued: a retry must not queue the message twice
      expect(calls.some((c) => c.method === 'POST')).toBe(false);
    }
  });

  it('send: a message dropped at once exits 1 with its reason (M5)', async () => {
    const dropped = { id: 'm-1', delivered: false, queued: false, reason: 'pty write failed' };
    const { code, out, err } = await cli(['send', 'job1', 'hi'], {
      'POST /agents/job1/reply': () => [200, dropped],
    });
    expect(code).toBe(1);
    expect(err).toMatch(/Dropped for job1 \(fix login\) \(m-1\): pty write failed\./);
    expect(out).not.toMatch(/Sent to/);
  });

  it('send --json: a message dropped at once prints the answer and exits 1 (M5)', async () => {
    const dropped = { id: 'm-1', delivered: false, queued: false, reason: 'pty write failed' };
    const { code, out } = await cli(['send', '--json', 'job1', 'hi'], {
      'POST /agents/job1/reply': () => [200, dropped],
    });
    expect(code).toBe(1);
    expect(JSON.parse(out)).toEqual(dropped);
  });

  it('send: the 502 the server answers for a dropped message exits 1 with its reason (M5)', async () => {
    const { code, err } = await cli(['send', 'job1', 'hi'], {
      'POST /agents/job1/reply': () => [
        502,
        { id: 'm-1', delivered: false, queued: false, error: 'pty write failed' },
      ],
    });
    expect(code).toBe(1);
    expect(err).toMatch(/failed \(502\): pty write failed/);
  });

  it('send --wait: a message the queue no longer tracks stops the wait and exits 1 (n2)', async () => {
    let polls = 0;
    const routes = {
      'POST /agents/job1/reply': () => [200, queued()],
      // a client that kept waiting on "unknown" would see "delivered" on the third poll
      'GET /agents/delivery-queue/m-1': () => [
        200,
        ++polls < 3 ? { state: 'unknown' } : { state: 'delivered' },
      ],
    };
    const { code, err } = await cli(['send', '--wait', 'job1', 'later'], routes, {
      deps: { waitInterval: 1, clock: () => 0 },
    });
    expect(code).toBe(1);
    expect(err).toMatch(/Unknown message id m-1 \(no longer tracked\)/);
    expect(polls).toBe(1);

    polls = 0;
    const json = await cli(['send', '--wait', '--json', 'job1', 'later'], routes, {
      deps: { waitInterval: 1, clock: () => 0 },
    });
    expect(json.code).toBe(1);
    expect(JSON.parse(json.out)).toMatchObject({ id: 'm-1', state: 'unknown' });
    expect(polls).toBe(1);
  });

  it('queue: lists the held messages of every agent and the history', async () => {
    const { code, out } = await cli(['queue'], {
      'GET /agents/delivery-queue': () => [
        200,
        {
          targets: [
            {
              key: 'pane:work-1',
              blocked: 'dialog',
              entries: [
                {
                  id: 'm-1',
                  text: '[from agent job1 via orkumo send]\n\nPlease rebase',
                  source: 'cli',
                  from: 'job1',
                  createdAt: '2026-11-13T11:58:00.000Z',
                  position: 2,
                },
              ],
            },
          ],
          history: [
            {
              id: 'm-0',
              key: 'job:job1',
              text: 'done',
              createdAt: '2026-11-13T11:00:00.000Z',
              deliveredAt: '2026-11-13T11:00:05.000Z',
            },
          ],
        },
      ],
    });
    expect(code).toBe(0);
    expect(out).toContain('interactive-77 (tty)  blocked: dialog');
    expect(out).toContain('#2  2m ago  from job1  Please rebase');
    expect(out).toContain('History:');
    expect(out).toContain('delivered  2026-11-13T11:00:05.000Z  job1 (fix login)  done');
  });

  describe('withdraw token', () => {
    let tokens;
    beforeEach(() => {
      tokens = fs.mkdtempSync(path.join(os.tmpdir(), 'orkumo-wt-'));
    });
    afterEach(() => fs.rmSync(tokens, { recursive: true, force: true }));
    const withDir = (extra = {}) => ({ ...extra, deps: { withdrawDir: tokens } });

    it('send: keeps the token of a queued message in a 0600 file, prints nothing of it', async () => {
      const { code, out } = await cli(
        ['send', 'job1', 'hello'],
        {
          'POST /agents/job1/reply': () => [
            200,
            {
              id: 'm-7',
              delivered: false,
              queued: true,
              position: 1,
              withdrawToken: 'tok-secret-1',
            },
          ],
        },
        withDir()
      );
      expect(code).toBe(0);
      expect(out).not.toContain('tok-secret-1');
      const file = path.join(tokens, 'm-7');
      expect(fs.readFileSync(file, 'utf8')).toBe('tok-secret-1');
      expect(fs.statSync(file).mode & 0o777).toBe(0o600);
      expect(fs.statSync(tokens).mode & 0o777).toBe(0o700);
    });

    it('send --json: the token is not in the output', async () => {
      const { out } = await cli(
        ['send', '--json', 'job1', 'hello'],
        {
          'POST /agents/job1/reply': () => [
            200,
            {
              id: 'm-8',
              delivered: false,
              queued: true,
              position: 1,
              withdrawToken: 'tok-secret-2',
            },
          ],
        },
        withDir()
      );
      expect(out).not.toContain('tok-secret-2');
      expect(fs.existsSync(path.join(tokens, 'm-8'))).toBe(true);
    });

    it('send: a delivered message keeps no token', async () => {
      await cli(
        ['send', 'job1', 'hello'],
        { 'POST /agents/job1/reply': () => [200, { id: 'm-9', delivered: true, queued: false }] },
        withDir()
      );
      expect(fs.readdirSync(tokens)).toEqual([]);
    });

    it('queue withdraw: sends a DELETE with the kept token in a header, prints Withdrawn, drops the file', async () => {
      fs.writeFileSync(path.join(tokens, 'm-7'), 'tok-secret-1');
      const { code, out, calls } = await cli(
        ['queue', 'withdraw', 'm-7'],
        { 'DELETE /agents/delivery-queue/m-7': () => [200, { ok: true, state: 'withdrawn' }] },
        withDir()
      );
      expect(code).toBe(0);
      expect(out).toBe('Withdrawn m-7');
      const call = calls.find((c) => c.method === 'DELETE');
      expect(call.route).toBe('/agents/delivery-queue/m-7');
      expect(call.body).toBeUndefined();
      expect(call.headers['X-Orkumo-Withdraw-Token']).toBe('tok-secret-1');
      expect(fs.existsSync(path.join(tokens, 'm-7'))).toBe(false);
    });

    it('queue withdraw: without a kept token it exits 1 and sends nothing', async () => {
      const { code, err, calls } = await cli(['queue', 'withdraw', 'm-7'], {}, withDir());
      expect(code).toBe(1);
      expect(err).toMatch(/no withdraw token/);
      expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
    });

    it('queue withdraw: an id that is no file name finds no token', async () => {
      fs.writeFileSync(path.join(path.dirname(tokens), 'evil-token'), 'x');
      const { code, calls } = await cli(['queue', 'withdraw', '../evil-token'], {}, withDir());
      expect(code).toBe(1);
      expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
      fs.rmSync(path.join(path.dirname(tokens), 'evil-token'), { force: true });
    });

    it('queue withdraw: names the reason and exits 1 for 404, 409 and 403', async () => {
      for (const [status, text] of [
        [404, /unknown message id/],
        [409, /already delivered or in flight/],
        [403, /refused/],
      ]) {
        fs.writeFileSync(path.join(tokens, 'm-7'), 'tok');
        const { code, err } = await cli(
          ['queue', 'withdraw', 'm-7'],
          { 'DELETE /agents/delivery-queue/m-7': () => [status, { ok: false, error: 'no' }] },
          withDir()
        );
        expect(code).toBe(1);
        expect(err).toMatch(text);
      }
    });
  });

  it('queue withdraw: needs exactly one id', async () => {
    const { code, err } = await cli(['queue', 'withdraw']);
    expect(code).toBe(2);
    expect(err).toMatch(/one message id/);
  });

  it('send --wait: a withdrawn message ends the wait with exit 1', async () => {
    const { code, err } = await cli(
      ['send', '--wait', 'job1', 'later'],
      {
        'POST /agents/job1/reply': () => [200, queued()],
        'GET /agents/delivery-queue/m-1': () => [200, { state: 'withdrawn', by: 'ui' }],
      },
      { deps: { waitInterval: 1, clock: () => 0 } }
    );
    expect(code).toBe(1);
    expect(err).toMatch(/Withdrawn for .*m-1/);
  });

  it('queue: lists a withdrawn message in the history as withdrawn', async () => {
    const { out } = await cli(['queue'], {
      'GET /agents/delivery-queue': () => [
        200,
        {
          targets: [],
          history: [
            {
              id: 'm-1',
              key: 'job:job1',
              text: 'taken back',
              createdAt: '2026-12-03T10:00:00Z',
              withdrawnAt: '2026-12-03T10:01:00Z',
            },
          ],
        },
      ],
    });
    expect(out).toMatch(/withdrawn {2}2026-12-03T10:01:00Z/);
  });

  it('queue: an empty queue says so', async () => {
    const { code, out } = await cli(['queue'], {
      'GET /agents/delivery-queue': () => [200, { targets: [], history: [] }],
    });
    expect(code).toBe(0);
    expect(out).toBe('No held messages.');
  });

  it('queue <agent>: asks the server only for that target', async () => {
    const { code, calls } = await cli(['queue', 'interactive-77'], {
      'GET /agents/delivery-queue': () => [200, { targets: [], history: [] }],
    });
    expect(code).toBe(0);
    expect(calls.map((c) => c.route)).toContain('/agents/delivery-queue?target=pane%3Awork-1');
  });

  it('queue <agent>: a job agent filters by its job id', async () => {
    const { calls } = await cli(['queue', 'job1'], {
      'GET /agents/delivery-queue': () => [200, { targets: [], history: [] }],
    });
    expect(calls.map((c) => c.route)).toContain('/agents/delivery-queue?target=job%3Ajob1');
  });

  it('queue --json: prints the answer of the server', async () => {
    const { code, out } = await cli(['queue', '--json'], {
      'GET /agents/delivery-queue': () => [200, { targets: [], history: [] }],
    });
    expect(code).toBe(0);
    expect(JSON.parse(out)).toEqual({ targets: [], history: [] });
  });

  it('queue: the newest history stays when the output is cut (M8)', async () => {
    const at = (minutesAgo) => new Date(NOW - minutesAgo * 60_000).toISOString();
    // the server lists the history of an agent oldest first
    const history = Array.from({ length: 30 }, (_, i) => ({
      id: `m-${i}`,
      key: 'job:job1',
      text: `message ${i}`,
      createdAt: at(60 - i),
      deliveredAt: at(59 - i),
    }));
    history.push({
      id: 'm-drop',
      key: 'job:job1',
      text: 'lost',
      createdAt: at(1),
      droppedAt: at(0),
      reason: 'agent not running',
    });
    const { code, out } = await cli(['queue'], {
      'GET /agents/delivery-queue': () => [200, { targets: [], history }],
    });
    expect(code).toBe(0);
    const lines = out.split('\n');
    expect(lines.length).toBeLessThanOrEqual(20);
    expect(lines.slice(0, 3)).toEqual(['No held messages.', '', 'History:']);
    // the latest drop comes first, then the newest deliveries; the oldest are cut
    expect(lines[3]).toMatch(/^ {2}dropped {2}.* {2}job1 \(fix login\) {2}agent not running$/);
    expect(lines[4]).toMatch(/^ {2}delivered {2}.* {2}message 29$/);
    expect(out).not.toContain('message 0');
    expect(lines.at(-1)).toMatch(/^… \d+ more lines$/);
  });

  it('queue: many held messages cannot push the history out (M8)', async () => {
    const targets = Array.from({ length: 12 }, (_, i) => ({
      key: `pane:p${i}`,
      entries: [
        {
          id: `h-${i}`,
          text: `held ${i}`,
          source: 'cli',
          from: 'orch',
          createdAt: new Date(NOW - 60_000).toISOString(),
          position: 1,
        },
      ],
    }));
    const history = [
      {
        id: 'old',
        key: 'job:job1',
        text: 'done',
        createdAt: new Date(NOW - 3_600_000).toISOString(),
        deliveredAt: new Date(NOW - 3_500_000).toISOString(),
      },
      {
        id: 'drop',
        key: 'job:job1',
        text: 'lost',
        createdAt: new Date(NOW - 20_000).toISOString(),
        droppedAt: new Date(NOW - 10_000).toISOString(),
        reason: 'agent not running',
      },
    ];
    const { out } = await cli(['queue'], {
      'GET /agents/delivery-queue': () => [200, { targets, history }],
    });
    const lines = out.split('\n');
    expect(lines.length).toBeLessThanOrEqual(20);
    // the held part is cut, the history keeps its lines
    expect(out).toMatch(/… \d+ more lines/);
    expect(lines.at(-3)).toMatch(/History:/);
    expect(lines.at(-2)).toMatch(/dropped .*agent not running/);
    expect(lines.at(-1)).toMatch(/delivered .*done/);
  });
});

describe('guard (PreToolUse hook)', () => {
  let ws;
  beforeEach(() => {
    ws = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orkumo-ws-')));
  });
  afterEach(() => fs.rmSync(ws, { recursive: true, force: true }));

  it('lets writes to NOTES.md and plain workspace files pass and blocks the rest', () => {
    expect(guardDecision({ tool_input: { file_path: path.join(ws, 'NOTES.md') } }, ws)).toBeNull();
    expect(guardDecision({ tool_input: { file_path: 'reports/plan.md' }, cwd: ws }, ws)).toBeNull();
    expect(guardDecision({ tool_input: { file_path: '/p/app/src/x.ts' } }, ws)).toMatch(
      /nor anything outside/
    );
    expect(
      guardDecision({ tool_input: { notebook_path: path.join(ws, '..', 'x.ipynb') } }, ws)
    ).toMatch(/blocked/);
    expect(guardDecision({ tool_input: {} }, ws)).toBeNull();
    // The report store sits next to the workspace so no orchestrator can forge another's report
    expect(
      guardDecision(
        {
          tool_input: {
            file_path: path.join(ws, '..', 'orchestrator-reports', 'reports', 'x.json'),
          },
        },
        ws
      )
    ).toMatch(/blocked/);
  });

  it('blocks its own instructions, settings and CLI', () => {
    for (const rel of [
      'AGENTS.md',
      'CLAUDE.md',
      '.claude/settings.json',
      '.omp/skills/x/SKILL.md',
    ]) {
      expect(guardDecision({ tool_input: { file_path: path.join(ws, rel) } }, ws)).toMatch(
        /blocked/
      );
    }
    for (const rel of ['orchestrator-bin/orkumo.json', 'orchestrator-bin/orkumo.mjs']) {
      const file = path.join(path.dirname(ws), rel);
      expect(guardDecision({ tool_input: { file_path: file } }, ws)).toMatch(/blocked/);
    }
  });

  it('blocks Bash writing into protected paths (best effort)', () => {
    const bash = (command) => guardDecision({ tool_name: 'Bash', tool_input: { command } }, ws);
    for (const command of [
      'echo x > .claude/settings.json',
      'cat a | tee AGENTS.md',
      'mv x ../orchestrator-bin/orkumo.mjs',
      "sed -i '' s/a/b/ CLAUDE.md",
      'rm -rf .omp',
      'cp evil.json /data/orchestrator-bin/orkumo.json',
    ]) {
      expect(bash(command)).toMatch(/blocked/);
    }
    expect(bash('orkumo agents')).toBeNull();
    expect(bash('cat AGENTS.md')).toBeNull();
    expect(bash('echo done >> NOTES.md')).toBeNull();
  });

  it('blocks a symlink out of the workspace', () => {
    const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orkumo-out-')));
    fs.symlinkSync(outside, path.join(ws, 'escape'));
    expect(guardDecision({ tool_input: { file_path: path.join(ws, 'escape', 'f') } }, ws)).toMatch(
      /blocked/
    );
    fs.rmSync(outside, { recursive: true, force: true });
  });

  it('exits 2 with the reason on stderr, as Claude Code expects', async () => {
    fs.mkdirSync(path.join(ws, 'bin'));
    fs.writeFileSync(path.join(ws, 'bin', 'orkumo.json'), JSON.stringify({ workspace: ws }));
    const blocked = await cli(
      ['guard'],
      {},
      {
        stdin: JSON.stringify({ tool_name: 'Edit', tool_input: { file_path: '/etc/hosts' } }),
        scriptDir: path.join(ws, 'bin'),
      }
    );
    expect(blocked.code).toBe(2);
    expect(blocked.err).toMatch(/orkumo send/);
    const allowed = await cli(
      ['guard'],
      {},
      {
        stdin: JSON.stringify({
          tool_name: 'Write',
          tool_input: { file_path: path.join(ws, 'a.md') },
        }),
        scriptDir: path.join(ws, 'bin'),
      }
    );
    expect(allowed.code).toBe(0);
  });
});
