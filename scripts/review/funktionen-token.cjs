#!/usr/bin/env node
// Check of #336 in a packaged app with the real claude and omp (funktionen-lauf.sh, CLI=echt, PHASES="1 2"):
// each orchestrator runs `orkumo report` in its own shell, in a pane and as a background job, also after the
// app restarted and after a resume; the same report with a valid id but without the token gets 403. So does one
// for a job started with `claude --bg` in a terminal, which has no token: the process that calls proves it.
// Usage: PHASE=<1|2> node scripts/review/funktionen-token.cjs <cdpPort> <fixture> <out>
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { chromium } = require(process.env.PW || 'playwright');

const [CDP, FX0, OUT] = process.argv.slice(2);
const FX = fs.realpathSync(FX0);
const PHASE = process.env.PHASE || '1';
const API = `http://127.0.0.1:${process.env.ORK_TEST_PORT || 4392}/api`;
const CLI = path.join(__dirname, '../../server/orchestrator/orkumo.mjs');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
fs.mkdirSync(OUT, { recursive: true });
const log = path.join(OUT, 'token.txt');
if (PHASE === '1') fs.rmSync(log, { force: true });
let failed = 0;
const check = (name, ok, detail) => {
  if (!ok) failed++;
  const line = `${ok ? 'PASS' : 'FAIL'}  ${PHASE === '1' ? '' : 'nach Neustart: '}${name}  ${JSON.stringify(detail)}`;
  fs.appendFileSync(log, `${line}\n`);
  console.log(line);
};
const api = async (method, route, body) => {
  const res = await fetch(API + route, {
    method,
    headers: { 'content-type': 'application/json', connection: 'close' },
    body: body && JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${method} ${route}: ${res.status} ${JSON.stringify(data)}`);
  return data;
};
const orkumo = (args, extra = {}) =>
  spawnSync('node', [CLI, ...args], {
    env: { PATH: process.env.PATH, HOME: path.join(FX, 'home'), ORKUMO_API_URL: API, ...extra },
    encoding: 'utf8',
  });
const until = async (what, fn, ms = 60_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await wait(500)) {
    const value = await fn();
    if (value) return value;
  }
  throw new Error(`timeout: ${what}`);
};
const agents = async () => (await api('GET', '/orchestrator/overview?all=1&text=0')).agents;
const settled = (find) =>
  until('session idle', async () => {
    const a = (await agents()).find(find);
    return a?.sessionId && a.displayState !== 'working' && a;
  });
const reportFile = (role) => {
  const file = path.join(FX, `bericht-${role}.json`);
  const report = {
    schemaVersion: 1,
    orchestrator: { id: role },
    reportedAt: new Date().toISOString(),
  };
  fs.writeFileSync(file, JSON.stringify({ ...report, summary: 'Probe', projects: [], inbox: [] }));
  return file;
};
/** The session itself runs the CLI; what it printed */
let n = 0;
const reportInside = async (agent, role) => {
  const out = path.join(FX, `ausgabe-${role}-${PHASE}-${++n}.txt`);
  const script = path.join(FX, `lauf-${role}-${PHASE}-${n}.sh`);
  fs.writeFileSync(
    script,
    `ORKUMO_API_URL=${API} node ${CLI} report ${reportFile(role)} >${out}.neu 2>&1\nmv ${out}.neu ${out}\n`
  );
  const sent = orkumo(['send', agent.id, `RUN<sh ${script}>`]);
  if (sent.status) return sent.stderr;
  return until(
    'report output',
    () => fs.existsSync(out) && fs.readFileSync(out, 'utf8').trim()
  ).catch(async (error) => {
    const now = (await agents()).find((a) => a.id === agent.id);
    return `${error.message} ${JSON.stringify(now)}`;
  });
};
const outside = (agent, role, token) => {
  const as =
    agent.harness === 'omp'
      ? { PI_SESSION_ID: agent.sessionId }
      : { CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: agent.sessionId };
  const run = orkumo(['report', reportFile(role)], {
    ...as,
    ...(agent.paneId && { ORKUMO_PANE_ID: agent.paneId }),
    ...(token && { ORKUMO_SESSION_TOKEN: token }),
  });
  return { code: run.status, text: (run.stderr || run.stdout).trim() };
};

(async () => {
  const state = path.join(FX, 'token-state.json');
  let list;
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${CDP}`);
  const page = await until('app window', async () => {
    for (const p of browser.contexts().flatMap((c) => c.pages()))
      if (
        await p
          .getByRole('group', { name: 'Mode' })
          .count()
          .catch(() => 0)
      )
        return p;
  });
  if (PHASE === '1') {
    const { paneId } = await api('POST', '/orchestrator/panes', {
      harness: 'claude',
      cwd: path.join(FX, 'proj'),
      prompt: 'Orchestrator in der Pane',
    });
    const pane = await settled((a) => a.paneId === paneId);
    const started = orkumo([
      'start',
      '--project',
      path.join(FX, 'proj'),
      '--name',
      'lotse',
      '--orchestrator',
      '--json',
      'Orchestrator als Job',
    ]);
    if (started.status) throw new Error(started.stderr);
    const { id } = JSON.parse(started.stdout);
    const job = await settled((a) => a.id === id);
    // started in a terminal, without Orkumo: it never gets a token
    const before = new Set((await agents()).map((a) => a.id));
    const bg = spawnSync(path.join(FX, 'bin/claude'), ['--bg', 'Orchestrator aus dem Terminal'], {
      cwd: path.join(FX, 'proj2'),
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        HOME: path.join(FX, 'home'),
        CLAUDE_CONFIG_DIR: path.join(FX, 'claude'),
        ANTHROPIC_BASE_URL: `http://127.0.0.1:${process.env.MODELL_PORT}`,
        ANTHROPIC_API_KEY: 'stub',
      },
    });
    if (bg.status) throw new Error(bg.stderr || bg.stdout);
    const extern = await settled((a) => !before.has(a.id) && a.kind === 'background' && a.pid);
    await page.getByRole('button', { name: /^More: new agent/ }).click();
    await page.getByRole('menuitem', { name: /chat/i }).first().click();
    const dialog = page.getByRole('dialog', { name: 'New chat' });
    await dialog.getByLabel('Task description').fill('Orchestrator mit omp');
    await dialog.getByRole('button', { name: /Start chat/ }).click();
    const omp = await settled((a) => a.harness === 'omp' && a.paneId && a.pid);
    list = [
      { role: 'rolle-omp', find: { paneId: omp.paneId }, ref: omp.sessionId },
      { role: 'rolle-pane', find: { paneId }, ref: pane.sessionId },
      { role: 'rolle-job', find: { id }, ref: job.id },
      { role: 'rolle-extern', find: { id: extern.id }, ref: extern.id },
    ];
    const settings = await api('GET', '/settings/agent-view');
    delete settings.version;
    await api('PUT', '/settings/agent-view', {
      ...settings,
      orchestrators: [...new Set([...(settings.orchestrators ?? []), ...list.map((e) => e.ref)])],
      orchestratorRoles: Object.fromEntries(list.map((e) => [e.ref, e.role])),
    });
    fs.writeFileSync(state, JSON.stringify(list));
  } else list = JSON.parse(fs.readFileSync(state, 'utf8'));

  for (const { role, find } of list) {
    const is = (a) => Object.entries(find).every(([key, value]) => a[key] === value);
    const agent = await settled(is);
    const own = await reportInside(agent, role);
    check(`${role}: eigener Bericht geht`, /Report stored/.test(own), { ausgabe: own });
    await settled(is);
    for (const token of [null, 'geraten']) {
      const forged = outside(agent, role, token);
      check(
        `${role}: fremder Prozess, ${token ? 'falsches' : 'kein'} Geheimnis`,
        forged.code !== 0 && /403/.test(forged.text),
        forged
      );
    }
    if (PHASE === '2' && agent.kind === 'background') {
      const used = (a) => a.respawnFlags?.[a.respawnFlags.indexOf('--settings') + 1];
      const row = async () =>
        (await api('GET', '/agents')).sessions?.find((s) => s.id === agent.id);
      const before = used(await row());
      const old = before && JSON.parse(fs.readFileSync(before, 'utf8')).env.ORKUMO_SESSION_TOKEN;
      check(
        `${role}: ${old ? 'mit' : 'ohne'} Geheimnis gestartet`,
        !old === (role === 'rolle-extern'),
        {}
      );
      // only the owner may restart an orchestrator: from the app's own window
      const status = await page.evaluate(async (url) => {
        const res = await fetch(url, { method: 'POST' });
        return { code: res.status, text: await res.text() };
      }, `${API}/agents/${agent.id}/respawn`);
      check(`${role}: Respawn aus der App`, status.code === 200, status);
      await until('new process', async () => {
        const pid = (await agents()).find(is)?.pid;
        return pid && pid !== agent.pid;
      });
      const again = await settled((a) => is(a) && a.pid);
      const after = await reportInside(again, role);
      check(`${role}: nach Respawn geht der eigene Bericht`, /Report stored/.test(after), {
        ausgabe: after,
        neuesGeheimnis: used(await row()) !== before,
      });
      await settled(is);
      if (!old) continue;
      const stale = outside(again, role, old);
      check(
        `${role}: das alte Geheimnis gilt nicht mehr`,
        stale.code !== 0 && /403/.test(stale.text),
        stale
      );
    }
  }
  process.exit(failed ? 1 : 0);
})().catch((error) => {
  fs.appendFileSync(log, `${error.stack}\n`);
  console.error(error);
  process.exit(2);
});
