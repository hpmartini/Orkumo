/* global localStorage, window, history, PopStateEvent -- read inside page.evaluate */
// Load run for the event loop watchdog (#420): the real app (main, server, renderer) with 8 chat
// panes on long transcripts and 4 terminal panes, used like a working day. Writes sizes and times only.
// Usage: see haenger-last.sh
const { _electron } = require('playwright');
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const [bin, out, home, port, minutes] = process.argv.slice(2);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const started = Date.now();
const note = (event, data = {}) => {
  const line = JSON.stringify({ t: Math.round((Date.now() - started) / 1000), event, ...data });
  fs.appendFileSync(path.join(out, 'run.jsonl'), `${line}\n`);
  console.log(line);
};

const projects = path.join(home, '.claude/projects');
const work = path.join(home, 'work');
const dataDir = path.join(home, 'userData/data');
const CHATS = 8;
const TERMINALS = 4;
// All sessions of the list; those beyond the panes are only read for the list's context (#734)
const SESSIONS = Math.max(CHATS + TERMINALS, Number(process.env.SESSIONS) || 0);

/** The longest transcripts of the cloned projects, as background sessions of the stub */
function seed() {
  fs.mkdirSync(work, { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'config.json'), JSON.stringify({ directories: [work] }));
  // Dirents do not follow links: a linked project leads out of the clone, into the real transcripts
  const entries = (dir) => fs.readdirSync(dir, { withFileTypes: true });
  const picked = entries(projects)
    .filter((dir) => dir.isDirectory())
    .flatMap((dir) => {
      const full = path.join(projects, dir.name);
      return entries(full)
        .filter((f) => f.isFile() && f.name.endsWith('.jsonl'))
        .map((f) => path.join(full, f.name))
        .map((file) => ({ file, size: fs.statSync(file).size }));
    })
    .sort((a, b) => b.size - a.size)
    .slice(0, SESSIONS);
  // Where the server looks for a session of `work`; elsewhere its context is never read
  const folder = path.join(projects, work.replace(/[^a-zA-Z0-9]/g, '-'));
  fs.mkdirSync(folder, { recursive: true });
  for (const entry of picked) {
    const target = path.join(folder, path.basename(entry.file));
    fs.renameSync(entry.file, target); // within the clone
    entry.file = target;
  }
  const sessions = picked.map(({ file }, i) => ({
    kind: 'background',
    id: `load${i}`,
    sessionId: path.basename(file, '.jsonl'),
    cwd: work,
    name: `Load ${i}`,
    state: 'working',
    startedAt: Date.now() - i * 1000,
  }));
  fs.writeFileSync(path.join(home, 'stub-state.json'), JSON.stringify(sessions));
  note('seeded', { transcriptMB: picked.map(({ size }) => Math.round(size / 1e6)) });
  return picked.slice(0, CHATS + TERMINALS).map(({ file }) => file);
}

/** Appends a record of the transcript's own tail every second, like a working agent does */
function keepWriting(files) {
  const root = fs.realpathSync(projects) + path.sep;
  const outside = files.filter((file) => !fs.realpathSync(file).startsWith(root));
  if (outside.length) throw new Error(`${outside.length} transcripts are not in the clone`);
  const tails = files.map((file) => {
    const size = fs.statSync(file).size;
    const buffer = Buffer.alloc(Math.min(size, 1 << 20));
    const fd = fs.openSync(file, 'r');
    fs.readSync(fd, buffer, 0, buffer.length, size - buffer.length);
    fs.closeSync(fd);
    return buffer.toString('utf8').split('\n').slice(1, -1).filter(Boolean);
  });
  let n = 0;
  return setInterval(() => {
    files.forEach((file, i) => {
      if (tails[i].length) fs.appendFileSync(file, `${tails[i][n % tails[i].length]}\n`);
    });
    n++;
  }, 1000);
}

const ps = (pids) =>
  execFileSync('ps', ['-o', 'pid=,%cpu=,rss=', '-p', pids.join(',')], { encoding: 'utf8' })
    .trim()
    .split('\n')
    .map((l) => l.trim().split(/\s+/).map(Number));

async function main() {
  const files = seed();
  const { ORKUMO_WATCHDOG_ALERT: alert, HANG_PROBE: hang, ...rest } = process.env;
  const alertFile = path.join(dataDir, 'watchdog.json');
  if (alert) fs.writeFileSync(alertFile, alert);
  else fs.rmSync(alertFile, { force: true }); // of an earlier run
  const env = {
    ...rest,
    HOME: home,
    CFFIXED_USER_HOME: home,
    CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
    CLAUDE_CLI_PATH: path.join(__dirname, 'haenger-claude-stub.py'),
    STUB_STATE: path.join(home, 'stub-state.json'),
    ORKUMO_USER_DATA_DIR: path.join(home, 'userData'),
    ORKUMO_DISABLE_UPDATES: '1',
    DEVHUB_PREMIUM_DIR: path.join(home, 'no-modules'),
    SERVER_PORT: port,
  };
  const app = await _electron.launch({ executablePath: bin, args: [process.env.APP_DIR], env });
  app.process().stderr.pipe(fs.createWriteStream(path.join(out, 'app-stderr.txt')));
  let page = null;
  for (let i = 0; i < 120 && !page; i++) {
    page = app.windows().find((w) => /^https?:/.test(w.url())) ?? null;
    if (!page) await wait(500);
  }
  const modes = page.getByRole('group', { name: 'Mode' });
  await modes.waitFor({ timeout: 90_000 });
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().forEach((w) => w.webContents.closeDevTools())
  );
  const errors = new Map();
  page.on('pageerror', (e) =>
    errors.set(e.message.slice(0, 120), (errors.get(e.message.slice(0, 120)) ?? 0) + 1)
  );

  const rendererPid = await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].webContents.getOSProcessId()
  );
  const serverPid = Number(
    execFileSync('lsof', ['-ti', `tcp:${port}`, '-sTCP:LISTEN'], { encoding: 'utf8' }).split(
      '\n'
    )[0]
  );
  const pids = { main: app.process().pid, server: serverPid, renderer: rendererPid };
  note('started', { pids });

  // volume into the renderer: the server's event streams and terminal sockets
  const cdp = await page.context().newCDPSession(page);
  let sseBytes = 0;
  let socketBytes = 0;
  await cdp.send('Network.enable', { maxTotalBufferSize: 0, maxResourceBufferSize: 0 });
  cdp.on('Network.dataReceived', (e) => (sseBytes += e.dataLength));
  // requests that count against the server's rate limit, per route and minute
  const perMinute = [];
  cdp.on('Network.responseReceived', ({ response: r }) => {
    const { pathname } = new URL(r.url, 'http://x');
    if (!pathname.startsWith('/api/')) return;
    const route = pathname
      .split('/')
      .map((part) => (/\d|%/.test(part) ? ':id' : part))
      .join('/');
    const minute = Math.floor((Date.now() - startedAt) / 60_000);
    const seen = (perMinute[minute] ??= { total: 0, refused: 0, routes: {} });
    seen.total += 1;
    if (r.status === 429) seen.refused += 1;
    seen.routes[route] = (seen.routes[route] ?? 0) + 1;
  });
  const startedAt = Date.now();
  cdp.on('Network.webSocketFrameReceived', (e) => (socketBytes += e.response.payloadData.length));

  const sample = () => {
    const byPid = new Map(ps(Object.values(pids)).map(([pid, cpu, rss]) => [pid, { cpu, rss }]));
    const of = (name) => {
      const p = byPid.get(pids[name]);
      return p ? { cpu: p.cpu, rssMB: Math.round(p.rss / 1024) } : null;
    };
    note('sample', {
      main: of('main'),
      server: of('server'),
      renderer: of('renderer'),
      httpMB: Math.round(sseBytes / 1e6),
      socketMB: Math.round(socketBytes / 1e6),
      holders: fs.existsSync(path.join(dataDir, 'pty'))
        ? fs.readdirSync(path.join(dataDir, 'pty')).filter((f) => f.endsWith('.sock')).length
        : 0,
      logKB: Math.round(
        fs
          .readdirSync(dataDir)
          .reduce((sum, f) => sum + fs.statSync(path.join(dataDir, f)).size, 0) / 1024
      ),
    });
  };

  // HANG_PROBE=main|renderer: one real 7 s hang instead of the load, to see log line and alert
  if (hang) {
    await wait(10_000);
    // From a timer, as app code runs: inside evaluate() the inspector is busy and yields no stack
    const hangProbe = () => {
      setTimeout(function hangProbe() {
        const end = Date.now() + 7000;
        while (Date.now() < end);
      }, 0);
    };
    note('hang', { loop: hang });
    await (hang === 'main' ? app : page).evaluate(hangProbe);
    await wait(17_000);
    app.process().kill('SIGKILL');
    return;
  }
  const sampler = setInterval(sample, 10_000);

  /** Where the renderer's main thread spends 20 s, self time by script and function */
  const profile = async (name) => {
    await cdp.send('Profiler.enable');
    await cdp.send('Profiler.setSamplingInterval', { interval: 1000 });
    await cdp.send('Profiler.start');
    await wait(20_000);
    const { profile: p } = await cdp.send('Profiler.stop');
    // Raw profile for a look at the call chains; holds no page content
    fs.writeFileSync(path.join(out, `${name.replace(/\W+/g, '-')}.cpuprofile`), JSON.stringify(p));
    const nodes = new Map(p.nodes.map((n) => [n.id, n.callFrame]));
    const scripts = {};
    const functions = {};
    p.samples.forEach((id, i) => {
      const { url, functionName, lineNumber } = nodes.get(id);
      const ms = p.timeDeltas[i] / 1000;
      const script = url ? url.split('?')[0].split('/').slice(-2).join('/') : functionName;
      const fn = `${functionName || '(anonymous)'} ${script}:${lineNumber + 1}`;
      scripts[script] = (scripts[script] ?? 0) + ms;
      functions[fn] = (functions[fn] ?? 0) + ms;
    });
    const top = (o) =>
      Object.fromEntries(
        Object.entries(o)
          .sort((a, b) => b[1] - a[1])
          .slice(0, 12)
          .map(([k, v]) => [k, Math.round(v)])
      );
    await cdp.send('HeapProfiler.collectGarbage');
    await cdp.send('Performance.enable');
    const { metrics } = await cdp.send('Performance.getMetrics');
    const m = Object.fromEntries(metrics.map(({ name, value }) => [name, value]));
    note('profile', {
      name,
      scripts: top(scripts),
      functions: top(functions),
      heapMB: Math.round(m.JSHeapUsedSize / 1e6),
      nodes: m.Nodes,
      pills: await page.locator('[data-pill]').count(),
      documents: m.Documents,
      listeners: m.JSEventListeners,
    });
  };

  const go = (to) =>
    page.evaluate((p) => {
      history.pushState({}, '', p);
      window.dispatchEvent(new PopStateEvent('popstate'));
    }, to);
  const panes = () => page.locator('[data-pane-id]').count();
  const shot = async (name) => page.screenshot({ path: path.join(home, `${name}.png`) }); // private content: stays out of $OUT

  await page.evaluate(
    ([chats, all]) => {
      const tab = (id, ids) => ({ id, panes: ids, layout: 'grid', activeSessionId: ids[0] });
      localStorage.setItem(
        'devOrbitAgentWorkspace.v2',
        JSON.stringify({
          tabs: [tab('t1', all.slice(0, chats)), tab('t2', all.slice(chats))],
          activeTabId: 't1',
        })
      );
      localStorage.setItem(
        'devOrbitPaneViews',
        JSON.stringify(Object.fromEntries(all.slice(0, chats).map((id) => [id, 'chat'])))
      );
    },
    [CHATS, files.map((_, i) => `load${i}`)]
  );
  const search = async (text) => {
    await page.keyboard.press('Meta+k');
    const box = page.getByPlaceholder(/Search sessions, transcripts/);
    await box.waitFor({ timeout: 60_000 });
    await box.fill(text);
    await wait(6000);
    const hits = await page.getByRole('listbox', { name: 'Results' }).getByRole('option').count();
    note('searched', { hits });
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
  };
  const openAll = async () => {
    await go('/agents');
    await page.reload();
    await modes.waitFor({ timeout: 90_000 });
    await wait(15_000);
    const open = await panes();
    note('opened', { panes: open });
    // Without its panes the run measures an idle app
    if (open < CHATS) {
      note('requests', { perMinute });
      throw new Error(`only ${open} panes open`);
    }
  };

  note('step', { name: 'open 8 long chat views' });
  await openAll();
  await shot('chats');
  const writer = keepWriting(files);
  await profile('8 chats, transcripts growing');
  note('step', { name: 'first search' });
  await search('orkumo');
  note('step', { name: 'agent map' });
  await go('/map');
  await wait(30_000);
  await shot('map');
  note('step', { name: 'terminals' });
  await go('/agents');
  const tabs = page.getByRole('tab');
  note('tabs', { count: await tabs.count() });

  const until = started + Number(minutes) * 60_000;
  for (let round = 1; Date.now() < until; round++) {
    note('step', { name: `round ${round}` });
    await page.evaluate((active) => {
      const key = 'devOrbitAgentWorkspace.v2';
      const ws = JSON.parse(localStorage.getItem(key));
      localStorage.setItem(
        key,
        JSON.stringify({ ...ws, activeTabId: ws.tabs[active % ws.tabs.length]?.id })
      );
    }, round);
    await openAll();
    await shot(`round-${round % 2}`);
    await wait(15_000);
    await profile(`round ${round}`);
    await wait(10_000);
    await search(['test', 'watchdog', 'error'][round % 3]);
    await go('/map');
    await wait(30_000);
    await go('/issues');
    await wait(10_000);
  }
  clearInterval(sampler);
  clearInterval(writer);
  sample();
  note('requests', { perMinute });
  note('done', { pageErrors: Object.fromEntries(errors) });
  const proc = app.process();
  await Promise.race([app.close().catch(() => {}), wait(15_000)]);
  proc.kill('SIGKILL');
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error(err); // with the app's whole output, for a crash of the app itself
    note('failed', { message: String(err.message).slice(0, 500) });
    process.exit(1);
  }
);
