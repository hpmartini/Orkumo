/* global localStorage, document, window -- these run inside the page via page.evaluate */
/**
 * Browser proofs of the agent map (AC-2, AC-3, AC-4, AC-6, AC-7) against a running Orkumo dev server.
 *
 * Live (real data, output stays local): the server's API reads a COPY of the Postfach DB (POSTFACH_DB). Never point
 * it at the live DB: AC-4 writes one message into the copy.
 *   PWC=<path to playwright-core> node scripts/proofs/agent-map-e2e.cjs <app url> <postfach copy> <out dir>
 *
 * Demo (public screenshots): the map's API answer is built in the browser route from the neutral input of
 * `agent-map-demo.mjs` through the real `buildHierarchy`; AC-4 adds a message to that input.
 *   PWC=<path to playwright-core> node scripts/proofs/agent-map-e2e.cjs --demo <app url> <out dir>
 *
 * Writes screenshots, console.txt and results.json to <out dir>; exits 1 when a check fails.
 */
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.PWC || 'playwright-core');

const demo = process.argv.includes('--demo');
const args = process.argv.slice(2).filter((a) => a !== '--demo');
const [base = 'http://127.0.0.1:5199', dbCopy, out = 'docs/nachweise/agenten-uebersicht'] = demo
  ? [args[0], null, args[1]]
  : args;
// the script INSERTs into the DB it gets: refuse the live one, also behind a symlink or relative path
const real = (p) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
};
// both: the default path and POSTFACH_DB (the proof server's shell may export the copy there)
const liveDbs = [
  path.join(process.env.XDG_STATE_HOME || path.join(require('node:os').homedir(), '.local', 'state'), 'postfach', 'postfach.db'),
  path.join(require('node:os').homedir(), '.local', 'state', 'postfach', 'postfach.db'),
  process.env.POSTFACH_DB,
].filter(Boolean);
if (!demo && (!dbCopy || liveDbs.some((p) => real(p) === real(dbCopy)))) {
  console.error('usage: agent-map-e2e.cjs <app url> <COPY of postfach.db> <out dir> | --demo <app url> <out dir>');
  process.exit(2);
}
fs.mkdirSync(out, { recursive: true });
const results = {};
const consoleLines = [];
let demoAnswer = null; // demo: () => hierarchy of the neutral input
const demoExtra = []; // demo: messages added by AC-4
const check = (id, ok, detail) => {
  results[id] = { ok, ...detail };
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${JSON.stringify(detail)}`);
};

async function newPage(browser, width, { rail = false } = {}) {
  const page = await browser.newPage({ viewport: { width, height: 1000 } });
  // side panel (agents rail) collapsed: it lists every agent of the machine, the proof shows only the map
  await page.addInitScript((r) => localStorage.setItem('orkumo.railCollapsed', r ? 'false' : 'true'), rail);
  page.on('console', (m) => consoleLines.push(`[${width}${rail ? ' rail' : ''}] ${m.type()}: ${m.text()}`));
  page.on('pageerror', (e) => consoleLines.push(`[${width}] pageerror: ${e.message}`));
  if (demo) await page.route('**/api/agents/hierarchy', (r) => r.fulfill({ json: demoAnswer() }));
  return page;
}

const openMap = async (page) => {
  await page.goto(`${base}/map`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-testid=map-node]', { timeout: 90_000 });
};

// app notifications ("X is waiting for you") float over every mode; close them before a screenshot
const closeToasts = async (page) => {
  for (const t of await page.getByText(/is waiting for you/).all()) {
    await t.locator('xpath=ancestor::div[.//button][1]').locator('button').last().click().catch(() => {});
  }
  await page.waitForTimeout(400);
};

/** Layout facts of the map: horizontal scroll, controls hidden under something else */
const layout = (page) =>
  page.evaluate(() => {
    const root = document.querySelector('[data-testid=map-node]').closest('.overflow-y-auto');
    const hScroll = [document.documentElement, root].filter((e) => e.scrollWidth > e.clientWidth + 1).length > 0;
    const covered = [];
    for (const el of root.querySelectorAll('button')) {
      el.scrollIntoView({ block: 'center' });
      const r = el.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      if (!hit || !(el === hit || el.contains(hit))) covered.push(el.getAttribute('aria-label') || el.textContent.trim());
    }
    root.scrollTop = 0;
    return { hScroll, covered, buttons: root.querySelectorAll('button').length };
  });

const sqlite = () => {
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
  return new DatabaseSync(dbCopy);
};

(async () => {
  if (demo) {
    const { pathToFileURL } = require('node:url');
    const { buildHierarchy } = await import(pathToFileURL(path.join(__dirname, '../../server/services/agentHierarchy.js')));
    const { demoInput } = await import(pathToFileURL(path.join(__dirname, 'agent-map-demo.mjs')));
    demoAnswer = () => {
      const input = demoInput(Date.now());
      return buildHierarchy({ ...input, messages: [...input.messages, ...demoExtra] });
    };
  }
  const browser = await chromium.launch();

  // AC-6: layout at four widths, side panel collapsed and open
  for (const width of [1024, 1280, 1600, 2560]) {
    for (const rail of [false, true]) {
      const page = await newPage(browser, width, { rail });
      await openMap(page);
      await page.waitForTimeout(600);
      await closeToasts(page);
      const l = await layout(page);
      check(`AC-6 ${width}${rail ? ' rail' : ''}`, !l.hScroll && l.covered.length === 0, l);
      if (!rail) await page.screenshot({ path: path.join(out, `map-${width}.png`), fullPage: true });
      await page.close();
    }
  }

  // AC-2: an expanded stack (screenshot)
  {
    const page = await newPage(browser, 1600);
    await openMap(page);
    await closeToasts(page);
    const more = page.getByRole('button', { name: /^Show all/ });
    while ((await more.count()) > 0) await more.first().click(); // the label turns into "Collapse"
    await closeToasts(page);
    await page.screenshot({ path: path.join(out, 'map-1600-stacks-open.png'), fullPage: true });
    const cards = await page.getByTestId('map-card').count();
    check('AC-2 stacks open', cards > 0, { cards });
    await page.close();
  }

  // AC-3: a click on a node opens that agent's pane
  {
    const page = await newPage(browser, 1600);
    await openMap(page);
    await closeToasts(page);
    const btn = page.getByRole('button', { name: /^Open pane of / }).first();
    const label = await btn.getAttribute('aria-label');
    const name = label.replace(/^Open pane of /, '').replace(/: .*$/, '');
    await btn.click();
    await page.waitForURL(/\/agents\?attach=/, { timeout: 10_000 }).catch(() => {});
    const url = page.url();
    const id = new URL(url).searchParams.get('attach');
    // the pane's tab names the agent id (opens in the UI or terminal view, per "Open agents in")
    // demo ids have no session behind them: only the jump is checked; the live run checks the opened pane
    const pane = page.getByText(id ?? '-', { exact: true }).first();
    const paneShown = demo || (await pane.waitFor({ timeout: 30_000 }).then(() => true, () => false));
    if (!demo) {
      await page.waitForTimeout(1500);
      // tab + pane header only: the chat below holds private content
      await page.screenshot({ path: path.join(out, 'map-ac3-pane.png'), clip: { x: 0, y: 0, width: 1280, height: 145 } });
    }
    check('AC-3', Boolean(id) && paneShown, { clicked: name, url: url.replace(base, ''), paneShown: demo ? 'not checked (demo)' : paneShown });
    await page.close();
  }

  // AC-7: loading, empty and error states (the API answer is held back / replaced in the browser only)
  {
    const page = await newPage(browser, 1280);
    await page.route('**/api/agents/hierarchy', async (r) => {
      await new Promise((res) => setTimeout(res, 4000));
      await r.fallback().catch(() => {});
    });
    await page.goto(`${base}/map`, { waitUntil: 'domcontentloaded' });
    const loading = await page.getByTestId('map-loading').waitFor({ timeout: 30_000 }).then(() => true, () => false);
    await closeToasts(page);
    await page.screenshot({ path: path.join(out, 'state-loading.png') });
    await page.unroute('**/api/agents/hierarchy');
    await page.route('**/api/agents/hierarchy', (r) =>
      r.fulfill({ json: { generatedAt: Date.now(), nodes: [], sources: { postfach: 'missing', processes: 'ok' } } })
    );
    await page.reload();
    const empty = await page.getByTestId('map-empty').waitFor({ timeout: 30_000 }).then(() => true, () => false);
    await closeToasts(page);
    await page.screenshot({ path: path.join(out, 'state-empty.png') });
    await page.unroute('**/api/agents/hierarchy');
    await page.route('**/api/agents/hierarchy', (r) => r.fulfill({ status: 500, json: { error: 'boom' } }));
    await page.reload();
    const error = await page.getByTestId('map-error').waitFor({ timeout: 60_000 }).then(() => true, () => false);
    await closeToasts(page);
    await page.screenshot({ path: path.join(out, 'state-error.png') });
    check('AC-7 states', loading && empty && error, { loading, empty, error });
    await page.close();
  }

  // AC-4 last: it writes into the copy, every screenshot before shows the copy untouched
  // AC-4: a state change reaches the open map without reload (Postfach message via the server's real read path)
  {
    const page = await newPage(browser, 1600);
    await openMap(page);
    await page.evaluate(() => (window.__noReload = true));
    const target = await page.evaluate(async () => {
      const h = await (await fetch('/api/agents/hierarchy')).json();
      const app = h.nodes[0].domains.find((d) => d.id === 'app');
      const w = app.workers.find((x) => x.kind === 'postfach' && x.state !== 'done');
      return w && { name: w.name, state: w.state, parent: app.orchestrator.id };
    });
    if (!target) check('AC-4', false, { reason: 'no open postfach worker under app to switch' });
    else {
      await page.getByRole('group', { name: 'Workers of app' }).getByRole('button', { name: /^Show all/ }).click();
      const card = page.getByTestId('map-card').filter({ hasText: new RegExp(`^${target.name}`) });
      const before = await card.textContent();
      if (demo) demoExtra.push({ id: 999, ts: new Date().toISOString(), von: target.name, an: target.parent, typ: 'FERTIG', thema: 'demo-settings-page' });
      else {
        const db = sqlite();
        db.prepare('INSERT INTO nachricht(ts, von, an, typ, thema, text) VALUES (?,?,?,?,?,?)').run(
          new Date().toISOString(), target.name, target.parent, 'FERTIG', 'agent-map-e2e', 'AC-4 proof (copy only)'
        );
        db.close();
      }
      const t0 = Date.now();
      await card.filter({ hasText: 'done' }).waitFor({ timeout: 20_000 });
      const after = await card.textContent();
      const same = await page.evaluate(() => window.__noReload === true);
      await page.screenshot({ path: path.join(out, 'map-ac4-after.png'), fullPage: true });
      check('AC-4', same && /done/.test(after), { worker: target.name, before, after, ms: Date.now() - t0, noReload: same });
    }
    await page.close();
  }

  await browser.close();
  fs.writeFileSync(path.join(out, 'console.txt'), consoleLines.join('\n') + '\n');
  // dev-only lines: Vite client, the Tailwind CDN notice of index.html and the 500 the error state provokes
  const noise = /\[vite\]|cdn\.tailwindcss\.com|status of 500|Download the React DevTools/;
  const bad = consoleLines.filter((l) => /\b(error|pageerror|warning)\b:/.test(l) && !noise.test(l));
  check('AC-7 console', bad.length === 0, { lines: consoleLines.length, unexpected: bad.slice(0, 10) });
  fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify(results, null, 2) + '\n');
  process.exit(Object.values(results).every((r) => r.ok) ? 0 : 1);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
