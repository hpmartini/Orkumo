// "After" of the side panel work: plan, shells and sub-agents in the pane's side panel (AC-1, AC-2),
// the two settings that put them back into the conversation and survive a reload (AC-3), and the
// loading, empty and error states (AC-5). Writes screenshots, checks.txt and console.txt to <out>.
// Needs the fixture at 6/7 (scripts/review/sidepanel-fixture.cjs setup, or untick after a run) and the instance on it;
// it runs `sidepanel-fixture.cjs tick` itself for the live update.
// Usage: NODE_PATH=<dir with playwright> node scripts/review/sidepanel-check.cjs <out> [ui] [api]
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { chromium } = require('playwright');
const { openBusy } = require('./kopf-setup.cjs');

const [
  out = 'docs/nachweise/sidepanel-plan-shells/nachher',
  UI = 'http://localhost:5692',
  API = 'http://localhost:3692/api',
] = process.argv.slice(2);

const checks = [];
const check = (id, name, ok, detail = '') => {
  checks.push(`${ok ? 'PASS' : 'FAIL'} ${id} ${name}${detail ? ` — ${detail}` : ''}`);
};
const consoleLines = [];
let phase = 'normal';
let browser;
let page;

(async () => {
  fs.mkdirSync(out, { recursive: true });
  const shot = (p, name) => p.screenshot({ path: path.join(out, name) });
  const b = (browser = await chromium.launch());
  const p = (page = await b.newPage({ viewport: { width: 1600, height: 900 } }));
  p.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warning')
      consoleLines.push(`[${phase}] ${m.type()}: ${m.text()}`);
  });
  p.on('pageerror', (e) => consoleLines.push(`[${phase}] pageerror: ${e.message}`));
  p.on('response', (r) => {
    if (r.status() >= 400) consoleLines.push(`[${phase}] http ${r.status()}: ${r.url()}`);
  });

  const setView = async (patch) => {
    const view = await p.evaluate(async (api) => (await fetch(`${api}/settings/agent-view`)).json(), API);
    await p.evaluate(
      async ([api, body]) => {
        const r = await fetch(`${api}/settings/agent-view`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        if (!r.ok) throw new Error(`PUT agent-view ${r.status}`);
      },
      [API, { revision: view.revision, ...patch }]
    );
  };

  await openBusy(p, UI, API, { split: false });
  await setView({ planInChat: false, backgroundInChat: false });
  await p.reload();
  await p.locator('[data-side-panel]:visible [data-plan]').first().waitFor({ timeout: 20_000 });
  await p.waitForTimeout(1500);

  const pane = p.locator('[data-agent-pane]:visible').first();
  const panel = pane.locator('[data-side-panel]');
  const inline = pane.locator('[data-chat-activity]');

  // AC-1: plan in the panel, not in the conversation
  const planHead = await panel.locator('[data-plan] button').first().innerText();
  check('AC-1', 'plan in the side panel with progress', /Plan\s*6\/7/.test(planHead), planHead.replace(/\s+/g, ' '));
  await shot(p, '1600-orchestrator.png');
  await p.setViewportSize({ width: 1280, height: 900 });
  await p.waitForTimeout(800);
  await shot(p, '1280-orchestrator.png');
  await p.setViewportSize({ width: 1600, height: 900 });

  // the running turn's work belongs to the thread of the last prompt: the conversation stays clean
  await pane.locator('[data-thread-side]').getByText('Billing · Webhook retries').first().click();
  await p.waitForTimeout(1500);
  check('AC-1', 'no plan in the conversation', (await inline.locator('[data-plan]').count()) === 0);
  check('AC-2', 'no chips in the conversation', (await inline.locator('[data-pill]').count()) === 0);
  await shot(p, '1600-orchestrator-thread.png');

  // AC-2: shells, watches and sub-agents as rows with status and runtime, one look
  const rows = panel.locator('[data-background] [data-pill]');
  const kinds = await rows.evaluateAll((els) =>
    els.map((e) => ({ kind: e.dataset.pill, text: e.innerText.replace(/\s+/g, ' '), cls: e.className }))
  );
  for (const kind of ['shell', 'monitor', 'subagent']) {
    const row = kinds.find((k) => k.kind === kind);
    check('AC-2', `${kind} row with status`, !!row && /running|working|done|failed/.test(row.text), row?.text ?? 'missing');
  }
  const shellRow = kinds.find((k) => k.kind === 'shell');
  check('AC-2', 'shell row shows runtime', !!shellRow && /running · \d+m/.test(shellRow.text), shellRow?.text);
  check('AC-2', 'rows look the same', new Set(kinds.map((k) => k.cls)).size === 1, `${kinds.length} rows`);
  await panel.locator('[data-background] [data-pill="subagent"]').first().scrollIntoViewIfNeeded();
  await shot(p, '1600-orchestrator-background.png');

  // AC-5 loading and error: the shell card fetches its output
  phase = 'loading';
  let release;
  const held = new Promise((r) => (release = r));
  await p.route('**/shells/**', async (route) => {
    await held;
    // the card polls: a request held over the unroute is already handled
    await route.continue().catch(() => {});
  });
  await panel.locator('[data-pill="shell"]').first().click();
  await p.waitForTimeout(600);
  check('AC-5', 'loading state', await panel.getByText('Loading').first().isVisible());
  await shot(p, 'zustand-laden.png');
  release();
  await p.unroute('**/shells/**');
  phase = 'normal';
  await p.waitForTimeout(2500);
  await shot(p, '1600-shell-open.png');
  await panel.locator('[data-pill="shell"]').first().click();

  phase = 'error (expected 500)';
  await p.route('**/shells/**', (route) =>
    route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"Shell output unavailable"}' })
  );
  await panel.locator('[data-pill="shell"]').first().click();
  await p.waitForTimeout(1500);
  const errText = await panel.locator('.text-red-300').first().innerText().catch(() => '');
  check('AC-5', 'error state', errText.length > 0, errText);
  await shot(p, 'zustand-fehler.png');
  await p.unroute('**/shells/**');
  await panel.locator('[data-pill="shell"]').first().click();
  phase = 'normal';

  // AC-1 live: the last checkmark arrives in the transcript while the page is open
  execFileSync('node', [path.join(__dirname, 'sidepanel-fixture.cjs'), 'tick']);
  const live = await panel
    .locator('[data-plan] button')
    .first()
    .filter({ hasText: '7/7' })
    .waitFor({ timeout: 20_000 })
    .then(() => true)
    .catch(() => false);
  check('AC-1', 'plan updates live to 7/7 without reload', live);
  await shot(p, '1600-plan-live.png');

  // a worker: its shell and sub-agent in its own panel
  await p.locator('[data-title-tabs] button[aria-label^="All tabs"]').click();
  await p.getByRole('menu', { name: 'All tabs' }).getByRole('menuitem', { name: /Changelog draft/ }).click();
  await p.waitForTimeout(2000);
  const worker = p.locator('[data-agent-pane]:visible').first();
  const wKinds = await worker
    .locator('[data-side-panel] [data-pill]')
    .evaluateAll((els) => els.map((e) => ({ kind: e.dataset.pill, cls: e.className })));
  check(
    'AC-2',
    'worker panel: shell and sub-agent, one look',
    wKinds.some((k) => k.kind === 'shell') &&
      wKinds.some((k) => k.kind === 'subagent') &&
      new Set(wKinds.map((k) => k.cls)).size === 1,
    wKinds.map((k) => k.kind).join(',')
  );
  await shot(p, '1600-worker.png');

  // AC-5 empty: an agent with neither plan nor background work gets no panel and no gap
  await p.getByText('Pricing page copy').first().dblclick();
  await p.waitForTimeout(2000);
  const empty = p.locator('[data-agent-pane]:visible').first();
  await shot(p, 'zustand-leer.png');
  check(
    'AC-5',
    'empty state: no panel without plan or work',
    (await empty.locator('[data-side-activity]').count()) === 0 &&
      (await empty.locator('[data-chat-activity]').count()) === 0,
    `${await empty.getAttribute('data-agent-pane')}`
  );

  // AC-3: the settings in the UI put both back into the conversation, and stay after a reload
  // a fresh load of the page (the reload) with the orchestrator in front, through its title tab
  const orchestrator = async () => {
    await p.goto(`${UI}/agents`);
    await p.locator('[data-title-tabs]').waitFor({ timeout: 20_000 });
    await p.waitForTimeout(1500);
    const tab = p.locator('[data-title-tabs]').getByText(/^Release 4\.2 orches/).first();
    if (await tab.isVisible()) await tab.click();
    else {
      await p.locator('[data-title-tabs] button[aria-label^="All tabs"]').click();
      await p.getByRole('menu', { name: 'All tabs' }).getByRole('menuitem', { name: /Release 4\.2 orchestrator/ }).click();
    }
    await p.locator('[data-agent-pane]:visible [data-thread-side]').first().waitFor({ timeout: 15_000 });
    await p.waitForTimeout(1500);
  };
  await orchestrator();
  await p.waitForTimeout(1500);
  await p.getByRole('button', { name: 'More actions' }).first().click();
  await p.getByRole('menuitem', { name: /settings/i }).click();
  await p.locator('input[data-setting="planInChat"]').check();
  await p.locator('input[data-setting="backgroundInChat"]').check();
  await p.waitForTimeout(800);
  await shot(p, 'einstellung-an.png');
  await p.keyboard.press('Escape');
  await orchestrator();
  const o = p.locator('[data-agent-pane]:visible').first();
  await o.getByText('Billing · Webhook retries').first().click();
  await p.waitForTimeout(1500);
  const backInline =
    (await o.locator('[data-chat-activity] [data-plan]').count()) > 0 &&
    (await o.locator('[data-chat-activity] [data-pill]').count()) > 0 &&
    (await o.locator('[data-side-panel] [data-side-activity]').count()) === 0;
  check('AC-3', 'both settings on: plan and chips in the conversation after reload', backInline);
  await shot(p, 'einstellung-an-verlauf.png');

  // each setting on its own: plan back to the panel, chips stay in the conversation
  // the server limits agent operations per minute (agentLimiter): let the window pass between loads
  await p.waitForTimeout(60_000);
  await setView({ planInChat: false, backgroundInChat: true });
  await orchestrator();
  await p.locator('[data-side-panel]:visible [data-plan]').first().waitFor({ timeout: 20_000 });
  await p.waitForTimeout(1500);
  const o2 = p.locator('[data-agent-pane]:visible').first();
  await o2.getByText('Billing · Webhook retries').first().click();
  await p.waitForTimeout(1500);
  check(
    'AC-3',
    'plan setting alone: plan in the panel, chips in the conversation',
    (await o2.locator('[data-side-panel] [data-plan]').count()) > 0 &&
      (await o2.locator('[data-side-panel] [data-background]').count()) === 0 &&
      (await o2.locator('[data-chat-activity] [data-pill]').count()) > 0
  );
  await shot(p, 'einstellung-nur-shells-im-verlauf.png');

  await p.waitForTimeout(60_000);
  await setView({ planInChat: false, backgroundInChat: false });
  await orchestrator();
  const back = await p
    .locator('[data-side-panel]:visible [data-background]')
    .first()
    .waitFor({ timeout: 20_000 })
    .then(() => true)
    .catch(() => false);
  check('AC-3', 'settings off again: back in the panel after reload', back);
  await shot(p, 'einstellung-aus.png');

  await b.close();
})()
  .catch(async (e) => {
    await page?.screenshot({ path: path.join(out, 'abbruch.png') }).catch(() => {});
    checks.push(`FAIL run ${e.message.split('\n')[0]}`);
    process.exitCode = 1;
  })
  .finally(async () => {
    await browser?.close();
    fs.mkdirSync(out, { recursive: true });
    fs.writeFileSync(path.join(out, 'checks.txt'), checks.join('\n') + '\n');
    fs.writeFileSync(
      path.join(out, 'console.txt'),
      consoleLines.length ? consoleLines.join('\n') + '\n' : 'no console errors or warnings\n'
    );
    console.log(checks.join('\n'));
    console.log(`console: ${consoleLines.length} lines`);
    if (checks.some((c) => c.startsWith('FAIL'))) process.exitCode = 1;
  });
