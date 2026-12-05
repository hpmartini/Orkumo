import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawn, spawnSync } from 'child_process';
import fs from 'fs';
import net from 'net';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  stopRefusal,
  roleHeldRefusal,
  endsSession,
  endsOrRunsShell,
  transcriptSessionIds,
  createMarkLog,
} from '../server/services/orchestratorService.js';
import * as remoteAccess from '../server/services/remoteAccess.js';

// C4: one live holder per role, and agents cannot stop an orchestrator; only the UI (or the
// orchestrator itself) can. Units first, then the real server + CLI with a stub `claude`.

const settings = {
  orchestrators: ['chief-job'],
  orchestratorRoles: { 'chief-job': 'ceo' },
};
const chief = {
  id: 'chief-job',
  kind: 'background',
  name: 'chief',
  state: 'working',
  paneId: null,
};
const pane = {
  id: 'interactive-9',
  sessionId: 'uuid-9',
  kind: 'interactive',
  name: 'boss',
  paneId: 'orch-1',
  state: null,
};

describe('stopRefusal', () => {
  const marked = { ...settings, orchestrators: ['uuid-9'] };
  const agent = { ui: false, paneId: 'work-2' };

  it('refuses an agent stopping a marked orchestrator, naming it', () => {
    expect(stopRefusal({ session: pane, caller: agent, settings: marked })).toEqual({
      status: 403,
      error:
        'boss is an orchestrator; agents may not stop it. Only the owner can, in the Orkumo UI.',
    });
    expect(
      stopRefusal({ session: pane, caller: agent, settings: { ...marked, ownerName: 'Kim' } }).error
    ).toBe('boss is an orchestrator; agents may not stop it. Only Kim can, in the Orkumo UI.');
  });
  it('allows the UI, the orchestrator itself (its own pane) and workers', () => {
    expect(stopRefusal({ session: pane, caller: { ui: true }, settings: marked })).toBeNull();
    expect(
      stopRefusal({ session: pane, caller: { ui: false, paneId: 'orch-1' }, settings: marked })
    ).toBeNull();
    const worker = { id: 'w', kind: 'background', state: 'working', paneId: null };
    expect(stopRefusal({ session: worker, caller: agent, settings: marked })).toBeNull();
  });
  it('a pane of a server-started orchestrator (orch-…) counts before it is marked', () => {
    expect(
      stopRefusal({ session: null, paneId: 'orch-77', caller: agent, settings: marked })
    ).toMatchObject({ status: 403 });
    expect(
      stopRefusal({ session: null, paneId: 'work-77', caller: agent, settings: marked })
    ).toBeNull();
  });
  it('a finished orchestrator may be removed', () => {
    expect(
      stopRefusal({ session: { ...pane, state: 'done' }, caller: agent, settings: marked })
    ).toBeNull();
  });
  it('a spoofed pane header of another pane does not pass', () => {
    expect(
      stopRefusal({ session: pane, caller: { ui: false, paneId: 'orch-2' }, settings: marked })
    ).toMatchObject({ status: 403 });
  });
});

describe('roleHeldRefusal', () => {
  it('409 with the holder named when a live session holds the role', () => {
    expect(roleHeldRefusal('ceo', { sessions: [chief], settings })).toEqual({
      status: 409,
      error:
        'Role ceo is already held by chief. Use that session; reset it with Handoff + Reset instead of starting a second one.',
    });
  });
  it('names the pane of a pane holder', () => {
    const s = { orchestrators: ['uuid-9'], orchestratorRoles: { 'uuid-9': 'ceo' } };
    expect(roleHeldRefusal('ceo', { sessions: [pane], settings: s }).error).toBe(
      'Role ceo is already held by boss (pane orch-1). Use that session; reset it with Handoff + Reset instead of starting a second one.'
    );
  });
  it('free when the holder ended or the role differs', () => {
    expect(
      roleHeldRefusal('ceo', { sessions: [{ ...chief, state: 'done' }], settings })
    ).toBeNull();
    expect(roleHeldRefusal('cto', { sessions: [chief], settings })).toBeNull();
  });
  const held = (who) =>
    `Role playmaker is already held by ${who}. Use that session; reset it with Handoff + Reset instead of starting a second one.`;
  const pm = { id: 'pm', kind: 'background', name: 'playmaker', state: 'working' };
  const pmMarked = { orchestrators: ['pm'], orchestratorRoles: {} };
  it('a live orchestrator is held by its name too (25.11.: stop + start --name playmaker)', () => {
    expect(roleHeldRefusal('playmaker', { sessions: [pm], settings: pmMarked })).toEqual({
      status: 409,
      error: held('playmaker'),
    });
    expect(roleHeldRefusal(' Playmaker ', { sessions: [pm], settings: pmMarked })).not.toBeNull();
  });
  it('a role id equals a name: the requested name matches the role of a holder', () => {
    expect(roleHeldRefusal('chief', { sessions: [chief], settings }).status).toBe(409);
  });
  it('a server-started orchestrator pane (orch-…) holds its name before it is marked', () => {
    const row = { id: 'interactive-5', paneId: 'orch-5', name: 'playmaker', state: null };
    expect(
      roleHeldRefusal('playmaker', { sessions: [row], settings: { orchestrators: [] } }).error
    ).toBe(held('playmaker (pane orch-5)'));
  });
  it('workers, stopped orchestrators and other names are free', () => {
    expect(roleHeldRefusal('playmaker', { sessions: [{ ...pm }], settings: {} })).toBeNull();
    expect(
      roleHeldRefusal('playmaker', {
        sessions: [{ ...pm, state: 'stopped' }],
        settings: pmMarked,
      })
    ).toBeNull();
    expect(roleHeldRefusal('other', { sessions: [pm], settings: pmMarked })).toBeNull();
  });
});

describe('endsSession', () => {
  it('/exit and /quit end an agent; ordinary text and other commands do not', () => {
    for (const t of ['/exit', ' /quit ', '/EXIT now', '\n/exit']) expect(endsSession(t)).toBe(true);
    for (const t of [
      'please /exit',
      '/exiting',
      '/clear',
      'Survey the agents',
      '[from agent x]\n\n/exit',
    ])
      expect(endsSession(t)).toBe(false);
  });
});

describe('endsOrRunsShell', () => {
  it('a leading ! is a shell line; the CLI’s [from agent …] prefix is neither', () => {
    for (const t of ['! kill $PPID', '  !ls', '/exit']) expect(endsOrRunsShell(t)).toBe(true);
    for (const t of ['[from agent x via orkumo send]\n\n!ls', 'Hello! done', 'status?'])
      expect(endsOrRunsShell(t)).toBe(false);
  });
});

describe('transcriptSessionIds', () => {
  it('earlier sessions of the pane first, then the current one, each once', () => {
    expect(transcriptSessionIds({ sessionId: 'c' }, ['a', 'b', 'c'])).toEqual(['a', 'b', 'c']);
    expect(transcriptSessionIds({ sessionId: null }, ['a'])).toEqual(['a']);
    expect(transcriptSessionIds({ sessionId: 'c' })).toEqual(['c']);
  });
});

describe('pending holders', () => {
  it('a start the listing does not show yet still holds its name', () => {
    const pending = [{ name: 'Racer', who: 'racer (job j1)' }];
    expect(roleHeldRefusal('racer', { sessions: [], settings: {}, pending }).error).toBe(
      'Role racer is already held by racer (job j1). Use that session; reset it with Handoff + Reset instead of starting a second one.'
    );
    expect(roleHeldRefusal('other', { sessions: [], settings: {}, pending })).toBeNull();
  });
});

describe('createMarkLog (a stale client PUT must not undo the server’s keys)', () => {
  const moved = { marks: ['uuid-B'], roles: { 'uuid-B': 'ceo' }, moved: { 'uuid-A': 'uuid-B' } };

  it('a PUT based on an older revision is rebased over the server’s writes: moves mapped, keys kept', () => {
    const log = createMarkLog({ boot: 'b1' });
    const base = log.revision();
    log.written(moved);
    // the open page still has A and does not know B
    expect(
      log.rebase({ orchestrators: ['uuid-A', 'x'], orchestratorRoles: { 'uuid-A': 'ceo' } }, base)
    ).toEqual({ orchestrators: ['uuid-B', 'x'], orchestratorRoles: { 'uuid-B': 'ceo' } });
    // fields the PUT does not carry stay out of it
    expect(log.rebase({ chatShowSteps: true }, base)).toEqual({ chatShowSteps: true });
  });

  it('a PUT based on the current revision is taken as written: Hape’s unmark sticks, whatever the log holds', () => {
    const log = createMarkLog({ boot: 'b1' });
    log.written(moved);
    const unmark = { orchestrators: [], orchestratorRoles: {} };
    expect(log.rebase(unmark, log.revision())).toEqual(unmark);
    // also after his own PUT moved the revision on, with no read in between
    log.bump();
    expect(log.rebase(unmark, log.revision())).toEqual(unmark);
    // and without a revision (curl, an older client)
    expect(log.rebase(unmark, undefined)).toEqual(unmark);
  });

  it('a read at revision N then a server write: only what came after N is replayed', () => {
    const log = createMarkLog({ boot: 'b1' });
    log.written({ marks: ['p1'], roles: { p1: 'a' }, moved: {} });
    const seen = log.revision(); // the page read p1
    log.written({ marks: ['p2'], roles: { p2: 'b' }, moved: {} });
    // the page unmarked p1 on its own: p1 stays gone, p2 (never read) is kept
    expect(log.rebase({ orchestrators: [], orchestratorRoles: {} }, seen)).toEqual({
      orchestrators: ['p2'],
      orchestratorRoles: { p2: 'b' },
    });
  });

  it('chained moves A -> B -> C map A to C', () => {
    const log = createMarkLog({ boot: 'b1' });
    const base = log.revision();
    log.written({ marks: ['B'], roles: {}, moved: { A: 'B' } });
    log.written({ marks: ['C'], roles: {}, moved: { B: 'C' } });
    expect(log.rebase({ orchestrators: ['A'] }, base).orchestrators).toEqual(['C']);
  });

  it('a revision of another server run replays everything the log holds', () => {
    const log = createMarkLog({ boot: 'b2' });
    log.written(moved);
    expect(log.rebase({ orchestrators: ['uuid-A'] }, 'b1.7').orchestrators).toEqual(['uuid-B']);
  });
});

describe('started panes hold their role without a row (E2E D2)', () => {
  it('a recorded live orch- pane holds the role; a dead one does not', () => {
    const pending = [{ name: 'role-b', who: 'pane orch-9' }];
    expect(roleHeldRefusal('role-b', { sessions: [], settings: {}, pending }).error).toContain(
      'held by pane orch-9'
    );
  });
});

describe('isUiRequest', () => {
  const SECRET = 'x'.repeat(40);
  const req = (headers) => ({ headers });
  it('renderer secret or a loopback page origin; a bare request (CLI, curl) is an agent', () => {
    remoteAccess.setRendererSecret(SECRET);
    expect(remoteAccess.isUiRequest(req({ 'x-orkumo-renderer': SECRET }))).toBe(true);
    expect(remoteAccess.isUiRequest(req({ origin: 'http://localhost:3098' }))).toBe(true);
    expect(remoteAccess.isUiRequest(req({ origin: 'http://127.0.0.1:3099' }))).toBe(true);
    expect(remoteAccess.isUiRequest(req({}))).toBe(false);
    expect(remoteAccess.isUiRequest(req({ 'x-orkumo-renderer': 'wrong' }))).toBe(false);
    expect(remoteAccess.isUiRequest(req({ origin: 'https://evil.example' }))).toBe(false);
    remoteAccess.setRendererSecret('');
  });
});

// ---------------------------------------------------------------------------------------------
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(ROOT, 'server/orchestrator/orkumo.mjs');
const SECRET = 'r'.repeat(40);
// short path: the agent PTY holder listens on a Unix socket in the data dir (path length limit)
const tmp = fs.realpathSync(fs.mkdtempSync(path.join('/tmp', 'og-')));
const home = path.join(tmp, 'home');
const data = path.join(tmp, 'data');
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
const asUi = { 'X-Orkumo-Renderer': SECRET };

/** The CLI as an agent runs it */
const cli = (args, env = {}) =>
  spawnSync(process.execPath, [CLI, ...args], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH, HOME: home, ORKUMO_API_URL: api, ...env },
  });

const SESSIONS = [
  { kind: 'background', id: 'chiefjob', name: 'chief', state: 'working', cwd: tmp },
  { kind: 'background', id: 'workerj1', name: 'worker', state: 'working', cwd: tmp },
];
/** What the stub `claude agents --json` lists */
const writeSessions = (list) =>
  fs.writeFileSync(path.join(home, 'sessions.json'), JSON.stringify(list));

beforeAll(async () => {
  fs.mkdirSync(path.join(data, 'orchestrator', 'roles'), { recursive: true });
  fs.writeFileSync(path.join(data, 'orchestrator', 'roles', 'ceo.md'), '# ceo\n');
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(
    path.join(home, 'claude'),
    // `claude agents|respawn|stop|--bg …` answer at once (sessions: $HOME/sessions.json); the pane start
    // (an orchestrator session) stays up a moment
    `#!/bin/sh\ncase " $* " in\n  *" --bg "*) echo "pane=$ORKUMO_PANE_ID" > "$HOME/bg-env"; echo "backgrounded · newjob1 · bg" ;;\n  *" stop "*) echo stopped ;;\n  *" agents "*|*" respawn "*) cat "$HOME/sessions.json" ;;\n  *) exec sleep 3 ;;\nesac\n`,
    { mode: 0o755 }
  );
  writeSessions(SESSIONS);
  fs.writeFileSync(path.join(data, 'config.json'), JSON.stringify({ directories: [tmp] }));
  fs.writeFileSync(
    path.join(data, 'settings.json'),
    JSON.stringify({
      agentView: {
        orchestrators: ['chiefjob'],
        orchestratorRoles: { chiefjob: 'ceo' },
        // the started orchestrator is the stub `claude`, never a real agent
        dispatch: { harness: 'claude' },
      },
    })
  );
  const port = await freePort();
  server = spawn(process.execPath, ['server/index.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      HOME: home,
      CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
      SERVER_PORT: String(port),
      DEVORBIT_DATA_PATH: data,
      // the server was started from an agent pane: background jobs must not inherit its pane id
      ORKUMO_PANE_ID: 'orch-launcher',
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

describe('one live holder per role (server)', () => {
  it('a second start of a held role without UI credentials: 409 with the holder named', async () => {
    const res = await call('POST', '/orchestrator/start', { body: { role: 'ceo' } });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe(
      'Role ceo is already held by chief. Use that session; reset it with Handoff + Reset instead of starting a second one.'
    );
  });

  it('the same start with the renderer secret is allowed (Hape decides)', async () => {
    const res = await call('POST', '/orchestrator/start', { headers: asUi, body: { role: 'ceo' } });
    expect({ status: res.status, body: await res.text() }).toMatchObject({ status: 201 });
  });

  it('a loopback page origin counts as the UI too', async () => {
    const res = await call('POST', '/orchestrator/start', {
      headers: { Origin: 'http://localhost:3098' },
      body: { role: 'ceo' },
    });
    expect(res.status).toBe(201);
  });
});

describe('a second orchestrator under the name of a live one (dispatch, 25.11.)', () => {
  const dispatch = (body, headers = {}) =>
    call('POST', '/agents/dispatch', {
      headers,
      body: { cwd: tmp, prompt: 'Survey the agents in Orkumo', ...body },
    });
  const heldBy = (label, who) =>
    `Role ${label} is already held by ${who}. Use that session; reset it with Handoff + Reset instead of starting a second one.`;

  it('profile orchestrator named like a live orchestrator or its role: 409 naming the holder', async () => {
    const byName = await dispatch({ profile: 'orchestrator', name: 'chief' });
    expect(byName.status).toBe(409);
    expect((await byName.json()).error).toBe(heldBy('chief', 'chief'));
    const byRole = await dispatch({ profile: 'orchestrator', name: 'CEO' });
    expect(byRole.status).toBe(409);
    expect((await byRole.json()).error).toBe(heldBy('CEO', 'chief'));
  });

  it('workers keep any name', async () => {
    expect((await dispatch({ profile: 'worker', name: 'chief' })).status).toBe(201);
    expect((await dispatch({ name: 'chief' })).status).toBe(201);
  });

  it('a free name starts, is marked by the server and then counts as held', async () => {
    expect((await dispatch({ profile: 'orchestrator', name: 'playmaker' })).status).toBe(201);
    writeSessions([
      ...SESSIONS,
      { kind: 'background', id: 'newjob1', name: 'playmaker', state: 'working', cwd: tmp },
    ]);
    const again = await dispatch({ profile: 'orchestrator', name: 'playmaker' });
    expect(again.status).toBe(409);
    expect((await again.json()).error).toBe(heldBy('playmaker', 'playmaker'));
  });

  it('the UI may start a second one', async () => {
    expect((await dispatch({ profile: 'orchestrator', name: 'chief' }, asUi)).status).toBe(201);
  });

  it('orkumo start --orchestrator --name <live orchestrator>: server text on stderr, exit 1', () => {
    const run = cli(
      ['start', '--project', tmp, '--orchestrator', '--name', 'playmaker', 'Survey the agents'],
      { ORKUMO_AGENT_ID: 'chiefjob' }
    );
    expect(run.status).toBe(1);
    expect(run.stderr).toContain(heldBy('playmaker', 'playmaker'));
  });
});

describe('race, daemon stop, pane messages, env (server)', () => {
  const dispatch = (body, headers = {}) =>
    call('POST', '/agents/dispatch', {
      headers,
      body: { cwd: tmp, prompt: 'Survey the agents in Orkumo', ...body },
    });

  it('two orchestrator dispatches under one name back to back: the second is a 409 at once', async () => {
    writeSessions(SESSIONS); // the stub names every new job `newjob1`: not listed yet
    const first = await dispatch({ profile: 'orchestrator', name: 'racer' });
    expect(first.status).toBe(201);
    // the stub listing does not show it: only the server's own record can know
    const second = await dispatch({ profile: 'orchestrator', name: 'RACER' });
    expect(second.status).toBe(409);
    expect((await second.json()).error).toMatch(/^Role RACER is already held by racer/);
    expect((await dispatch({ profile: 'orchestrator', name: 'racer' }, asUi)).status).toBe(201);
  });

  it('daemon stop ends background sessions: refused for agents while an orchestrator job lives', async () => {
    const stop = (body, headers) => call('POST', '/agents/daemon/stop', { headers, body });
    const refused = await stop({});
    expect(refused.status).toBe(403);
    expect((await refused.json()).error).toContain('is an orchestrator; agents may not stop it');
    expect((await stop({ any: true })).status).toBe(403);
    // --keep-workers leaves detached sessions running; the UI may do anything
    expect((await stop({ keepWorkers: true })).status).toBe(200);
    expect((await stop({}, asUi)).status).toBe(200);
  });

  it('text that ends an orchestrator pane (/exit, /quit) is refused for agents like a stop', async () => {
    const type = (text, headers = {}) =>
      call('POST', '/agents/panes/orch-msgtest/message', { headers, body: { text } });
    const refused = await type('/exit');
    expect(refused.status).toBe(403);
    expect((await refused.json()).error).toContain('agents may not stop it');
    expect((await type('/quit', { 'X-Orkumo-Pane': 'work-other' })).status).toBe(403);
    // not refused (the pane runs nothing here: 404): the UI, the pane itself, ordinary text
    expect((await type('/exit', asUi)).status).toBe(404);
    expect((await type('/exit', { 'X-Orkumo-Pane': 'orch-msgtest' })).status).toBe(404);
    expect((await type('Please survey the agents')).status).toBe(404);
    // a worker pane may be told anything
    expect(
      (await call('POST', '/agents/panes/work-msgtest/message', { body: { text: '/exit' } })).status
    ).toBe(404);
  });

  it('a `!` shell line typed into an orchestrator pane is refused for agents too', async () => {
    const type = (text, headers = {}) =>
      call('POST', '/agents/panes/orch-msgtest/message', { headers, body: { text } });
    expect((await type('! kill $PPID')).status).toBe(403);
    expect((await type('!ls', { 'X-Orkumo-Pane': 'orch-msgtest' })).status).toBe(404);
    expect((await type('!ls', asUi)).status).toBe(404);
  });

  it('a reply that ends an orchestrator job (/exit, ! shell) is refused for agents; control characters never pass', async () => {
    const reply = (id, text, headers = {}) =>
      call('POST', `/agents/${id}/reply`, { headers, body: { text } });
    // chiefjob was stopped by the UI above but is still a listed, unfinished orchestrator job
    for (const text of ['/exit', '/quit now', '! echo hi']) {
      const res = await reply('chiefjob', text);
      expect(res.status).toBe(403);
      expect((await res.json()).error).toContain('agents may not stop it');
    }
    // control characters (Ctrl-D, ESC) are refused for everybody
    for (const headers of [{}, asUi]) {
      const res = await reply('workerj1', 'hello\x04', headers);
      expect(res.status).toBe(400);
    }
  });

  it('background jobs do not inherit the server’s own ORKUMO_PANE_ID', () => {
    expect(fs.readFileSync(path.join(home, 'bg-env'), 'utf8').trim()).toBe('pane=');
  });

  it('the handoff-reset poll (every 2 s) is not rate limited with the CLI’s budget', async () => {
    const statuses = [];
    for (let i = 0; i < 70; i++)
      statuses.push((await call('GET', '/agents/panes/work-poll/handoff-reset')).status);
    expect(statuses).not.toContain(429);
  });

  it('the handoff-reset start does not spend the shared agent budget', async () => {
    // the agent routes share 60/min; the compaction threshold of many sessions posts here
    const statuses = [];
    for (let i = 0; i < 70; i++)
      statuses.push((await call('POST', '/agents/panes/work-poll/handoff-reset')).status);
    expect(statuses).not.toContain(429);
  });

  it('the handoff-reset route takes the trigger and refuses an unknown one', async () => {
    const auto = await call('POST', '/agents/panes/no-such-pane/handoff-reset', {
      body: { trigger: 'auto' },
    });
    expect(auto.status).toBe(400);
    expect((await auto.json()).error).toContain('No agent runs in pane');
    const bad = await call('POST', '/agents/panes/no-such-pane/handoff-reset', {
      body: { trigger: 'nonsense' },
    });
    expect(bad.status).toBe(400);
    expect((await bad.json()).error).toBe('Validation failed');
    // no body at all: the manual trigger
    const plain = await call('POST', '/agents/panes/no-such-pane/handoff-reset');
    expect(plain.status).toBe(400);
    expect((await plain.json()).error).toContain('No agent runs in pane');
  });
});

describe('E2E D1/D2 (server)', () => {
  const getSettings = () => call('GET', '/settings/agent-view').then((r) => r.json());
  const settingsPut = (body, revision) =>
    call('PUT', '/settings/agent-view', { headers: asUi, body: { ...body, revision } }).then((r) =>
      r.json()
    );
  const start = (headers, role = 'ops') =>
    call('POST', '/orchestrator/start', { headers, body: { role } });
  const role = (name) =>
    fs.writeFileSync(path.join(data, 'orchestrator', 'roles', `${name}.md`), `# ${name}\n`);

  beforeAll(() => {
    for (const name of ['ops', 'ops2', 'ops3', 'ops4', 'ops5']) role(name);
  });
  afterAll(async () => {
    // the marks of the other describes
    const { revision } = await getSettings();
    await settingsPut(
      { orchestrators: ['chiefjob'], orchestratorRoles: { chiefjob: 'ceo' } },
      revision
    );
  });

  it('a stale PUT (read before the UI start) keeps the server’s pane-id mark and role; the role stays held', async () => {
    const { revision: before } = await getSettings();
    const first = await start(asUi);
    expect(first.status).toBe(201);
    const { paneId } = await first.json();
    // the page's own copy, written after the start but based on what it read before it
    const saved = await settingsPut(
      { orchestrators: ['chiefjob', 'uuid-client'], orchestratorRoles: { 'uuid-client': 'ops' } },
      before
    );
    expect(saved.orchestrators).toEqual(expect.arrayContaining(['uuid-client', paneId]));
    expect(saved.orchestratorRoles[paneId]).toBe('ops');
    const second = await start({});
    expect(second.status).toBe(409);
    expect((await second.json()).error).toContain(`Role ops is already held by pane ${paneId}`);
  });

  it('GET before PUT (the page refetched on the event): its copy carries the pane key and is stored as written', async () => {
    const started = await start(asUi, 'ops2');
    const { paneId } = await started.json();
    const read = await getSettings();
    expect(read.orchestrators).toContain(paneId);
    expect(read.orchestratorRoles[paneId]).toBe('ops2');
    const saved = await settingsPut(
      {
        orchestrators: [...read.orchestrators, 'uuid-client'],
        orchestratorRoles: { ...read.orchestratorRoles, 'uuid-client': 'ops2' },
      },
      read.revision
    );
    expect(saved.orchestrators).toEqual(expect.arrayContaining([paneId, 'uuid-client']));
    expect(saved.orchestratorRoles[paneId]).toBe('ops2');
    expect(saved.revision).not.toBe(read.revision);
  });

  it('Hape’s unmark sticks (no read in between), and releases the role of a started pane', async () => {
    const read = await getSettings();
    const unmarked = await settingsPut({ orchestrators: [], orchestratorRoles: {} }, read.revision);
    expect(unmarked.orchestrators).toEqual([]);
    expect(unmarked.orchestratorRoles).toEqual({});
    expect((await getSettings()).orchestrators).toEqual([]);
    // the panes of "ops" and "ops2" still run, but are not marked with those roles any more
    const again = await start({}, 'ops2');
    expect(again.status).toBe(201);
  });

  it('a started pane with another role than recorded does not hold the old one', async () => {
    const started = await start(asUi, 'ops3');
    const { paneId } = await started.json();
    const read = await getSettings();
    await settingsPut(
      { orchestratorRoles: { ...read.orchestratorRoles, [paneId]: 'ops4' } },
      read.revision
    );
    expect((await start({}, 'ops3')).status).toBe(201);
    expect((await start({}, 'ops4')).status).toBe(409);
  });

  it('the agents stream tells an open page when the server changed the marks', async () => {
    const res = await fetch(`${api}/agents/stream`);
    const reader = res.body.getReader();
    const seen = [];
    const pump = (async () => {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return;
        seen.push(Buffer.from(value).toString());
        if (seen.join('').includes('event: settings')) return;
      }
    })();
    role('ops5');
    await call('POST', '/orchestrator/start', { headers: asUi, body: { role: 'ops5' } });
    await Promise.race([pump, new Promise((r) => setTimeout(r, 4000))]);
    await reader.cancel();
    expect(seen.join('')).toContain('event: settings');
  });
});

describe('stopping an orchestrator (server + CLI)', () => {
  it('orkumo stop <orchestrator>: 403 message, exit 1, nothing stopped', () => {
    const run = cli(['stop', 'chiefjob'], { ORKUMO_AGENT_ID: 'workerj1' });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain(
      'chief is an orchestrator; agents may not stop it. Only the owner can, in the Orkumo UI.'
    );
  });

  it('a worker stops freely', () => {
    const run = cli(['stop', 'workerj1'], { ORKUMO_AGENT_ID: 'chiefjob' });
    expect(run.stderr).toBe('');
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('Stopped workerj1');
  });

  it('the UI can stop the orchestrator', async () => {
    expect((await call('POST', '/agents/chiefjob/stop', { headers: asUi })).status).toBe(200);
  });

  it('delete and respawn are guarded like stop', async () => {
    expect((await call('DELETE', '/agents/chiefjob', { body: {} })).status).toBe(403);
    expect((await call('POST', '/agents/chiefjob/respawn')).status).toBe(403);
    expect((await call('POST', '/agents/chiefjob/respawn', { headers: asUi })).status).not.toBe(
      403
    );
  });

  it('pane stop: an orchestrator pane (orch-…) refuses agents, accepts itself and the UI', async () => {
    const stop = (headers) => call('POST', '/agents/panes/orch-selftest/stop', { headers });
    const refused = await stop({});
    expect(refused.status).toBe(403);
    expect((await refused.json()).error).toContain('is an orchestrator; agents may not stop it');
    expect((await stop({ 'X-Orkumo-Pane': 'work-other' })).status).toBe(403);
    expect((await stop({ 'X-Orkumo-Pane': 'orch-selftest' })).status).toBe(200);
    expect((await stop(asUi)).status).toBe(200);
    // a worker pane is free
    expect((await call('POST', '/agents/panes/work-1/stop')).status).toBe(200);
  });
});

describe('start gate (server + CLI)', () => {
  // The gate stands in for `mw quota claude`: exit code from $HOME/gate-code (3 = over plan); every
  // run leaves $HOME/gate-asked, so a start the gate is not about shows it was never asked
  const gateCode = (code) => fs.writeFileSync(path.join(home, 'gate-code'), String(code));
  const asked = path.join(home, 'gate-asked');
  const setGate = (startGate, headers = asUi) =>
    call('PUT', '/settings/agent-view', { headers, body: { startGate } });
  const start = (harness = 'claude') =>
    cli(['start', '--project', tmp, '--harness', harness, 'Survey the agents'], {
      ORKUMO_AGENT_ID: 'chiefjob',
    });

  beforeAll(async () => {
    const gate = path.join(home, 'gate');
    fs.writeFileSync(
      gate,
      '#!/bin/sh\ntouch "$HOME/gate-asked"\ncode=$(cat "$HOME/gate-code")\n[ "$code" = 0 ] || echo "Claude-Start verweigert: 39 % in 18 % der Zeit (2.17x, Grenze 1x)" >&2\nexit $code\n',
      { mode: 0o755 }
    );
    // Stub omp (resolveHarnessBinary looks in ~/.local/bin first, never a real omp): a start
    // (`… -- <prompt>`) writes a session and holds it open as a process named omp, the way the
    // server finds the session of a pane; any other call (config probes) answers nothing
    const bin = path.join(home, '.local', 'bin');
    fs.mkdirSync(bin, { recursive: true });
    fs.writeFileSync(
      path.join(bin, 'omp'),
      `#!/bin/bash
case " $* " in *" -- "*) ;; *) exit 0 ;; esac
n=$(( $(cat "$HOME/omp-n" 2>/dev/null || echo 0) + 1 )); echo "$n" > "$HOME/omp-n"
id=$(printf '01a2aaaa-bbbb-7ccc-8ddd-%012d' "$n")
dir="$HOME/.omp/agent/sessions/-gate"; mkdir -p "$dir"
file="$dir/2026-12-04T00-00-00-000Z_$id.jsonl"
printf '{"type":"session","id":"%s","cwd":"%s"}\\n' "$id" "$PWD" > "$file"
exec 3>>"$file"
exec -a omp sleep 30
`,
      { mode: 0o755 }
    );
    expect((await setGate([gate, 'quota', 'claude'])).status).toBe(200);
  });
  afterAll(async () => {
    await setGate(null);
    // the stub omp sessions of these tests (`omp 30`), never a real omp
    spawnSync('pkill', ['-xf', 'omp 30']);
  });

  it('orkumo start --harness claude over the gate: exit 1 with the gate reason, nothing started', () => {
    gateCode(3);
    const run = start('claude');
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('Start refused by the start gate');
    expect(run.stderr).toContain(
      'exit 3): Claude-Start verweigert: 39 % in 18 % der Zeit (2.17x, Grenze 1x)'
    );
  });

  it('orkumo start --harness omp over the gate starts: the Claude quota is not its business', () => {
    gateCode(3);
    fs.rmSync(asked, { force: true });
    const run = start('omp');
    expect(run.stderr).not.toContain('start gate');
    expect(run.status).toBe(0);
    expect(run.stdout).toMatch(/^Started omp-01a2aaaa-/);
    expect(fs.existsSync(asked)).toBe(false);
  });

  // `orkumo start --harness omp` above is the omp pane start (POST /orchestrator/panes); the agent
  // routes share 60 requests/min across this file, so the omp pane is not started twice
  it('/orchestrator/panes: a Claude pane is gated', async () => {
    gateCode(4);
    const claude = await call('POST', '/orchestrator/panes', {
      body: { harness: 'claude', cwd: tmp, prompt: 'Survey the agents' },
    });
    expect(claude.status).toBe(429);
    expect((await claude.json()).error).toContain('exit 4)');
  });

  it('Claude orchestrators, respawns and dispatches are gated; only the Orkumo app is never asked', async () => {
    gateCode(4);
    // the test's default harness is claude (settings dispatch.harness)
    expect((await call('POST', '/orchestrator/start', { body: {} })).status).toBe(429);
    expect((await call('POST', '/agents/workerj1/respawn')).status).toBe(429);
    // a loopback Origin is no proof of the owner: an agent with curl can send it
    const forged = await call('POST', '/agents/dispatch', {
      headers: { Origin: 'http://localhost:3098' },
      body: { cwd: tmp, prompt: 'Survey the agents' },
    });
    expect(forged.status).toBe(429);
    const app = await call('POST', '/agents/dispatch', {
      headers: asUi,
      body: { cwd: tmp, prompt: 'Survey the agents' },
    });
    expect(app.status).toBe(201);
  });

  it('/orchestrator/start with omp as the default harness starts an omp orchestrator unasked', async () => {
    gateCode(4);
    fs.rmSync(asked, { force: true });
    const setHarness = (harness) =>
      call('PUT', '/settings/agent-view', { headers: asUi, body: { dispatch: { harness } } });
    expect((await setHarness('omp')).status).toBe(200);
    try {
      const res = await call('POST', '/orchestrator/start', { body: {} });
      expect(res.status).toBe(201);
      expect((await res.json()).harness).toBe('omp');
      expect(fs.existsSync(asked)).toBe(false);
    } finally {
      expect((await setHarness('claude')).status).toBe(200);
    }
  });

  it('within the gate orkumo start starts', () => {
    gateCode(0);
    const run = start();
    expect(run.stderr).toBe('');
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('Started');
  });

  it('an agent cannot switch the gate off; sending it unchanged is fine', async () => {
    const res = await setGate(null, { Origin: 'http://localhost:3098' });
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe('Only the Orkumo app may change startGate');
    const current = (await (await call('GET', '/settings/agent-view')).json()).startGate;
    expect((await setGate(current, {})).status).toBe(200);
  });
});
