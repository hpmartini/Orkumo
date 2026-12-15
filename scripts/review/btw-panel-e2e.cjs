// A-21, AC-5: the /btw panel against a real Claude Code background job in an isolated Orkumo
// instance. Dispatches a job, opens its pane, asks a /btw in the chat composer (running indicator,
// answer), types /clear (history stays), asks from the panel's input, loads from the terminal, then
// shows the loading and the error state. Screenshots show the panel, or the pane while it is closed
// (the rail of an instance on the real HOME lists private sessions).
//   NODE_PATH=<dir with playwright> node scripts/review/btw-panel-e2e.cjs <loopback baseUrl> <cwd> <outDir>
// Prints `job <id>` (stop it with `claude stop <id>`); exits 1 when a check fails.
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const [base, cwd, out] = process.argv.slice(2);
if (!base || !cwd || !out) throw new Error('usage: btw-panel-e2e.cjs <baseUrl> <cwd> <outDir>');
fs.mkdirSync(out, { recursive: true });
let fails = 0;
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const check = (name, ok, detail = '') => {
  if (!ok) fails++;
  log(ok ? 'PASS' : 'FAIL', name, detail);
};
const seen = (locator, timeout) =>
  locator
    .first()
    .waitFor({ timeout })
    .then(
      () => true,
      () => false
    );

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  const errors = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text().slice(0, 200)));
  page.on('pageerror', (e) => errors.push(`pageerror ${e.message.slice(0, 200)}`));
  const api = (url, body) =>
    page.evaluate(
      async ([u, b]) => {
        const res = await fetch(u, {
          method: b ? 'POST' : 'GET',
          headers: { 'content-type': 'application/json' },
          ...(b ? { body: JSON.stringify(b) } : {}),
        });
        return res.json().catch(() => null);
      },
      [url, body]
    );
  const row = async (id) => {
    const r = ((await api('/api/agents'))?.sessions || []).find((s) => s.id === id);
    return r && { state: r.state, status: r.status, sessionId: r.sessionId, ids: r.sessionIds };
  };

  await page.goto(`${base}/agents`);
  await page.getByRole('button', { name: 'New task', exact: true }).waitFor();
  const name = `btw-${Date.now().toString(36)}`;
  const started = await api('/api/agents/dispatch', {
    cwd,
    name,
    prompt: 'Reply with exactly the word ready and nothing else.',
  });
  const id = started?.id;
  log('job', id, name);
  if (!id) throw new Error(`dispatch failed: ${JSON.stringify(started)}`);
  for (let i = 0; i < 60 && (await row(id))?.status !== 'idle'; i++)
    await page.waitForTimeout(1500);
  const first = await row(id);
  log('turn 1', JSON.stringify(first));

  await page.getByRole('button', { name: /Search agents/ }).click();
  await page.keyboard.type(name);
  await page.keyboard.press('Escape');
  await page.locator('[role=option]', { hasText: name }).first().click();
  await page.keyboard.press('Enter');
  const pane = page.locator('[data-chat-pane]').filter({ visible: true }).first();
  await pane.waitFor({ timeout: 30_000 });
  await page.waitForTimeout(6000);
  const send = async (text) => {
    await pane.getByPlaceholder(/^Message/).click();
    await page.keyboard.type(text, { delay: 20 });
    await page.waitForTimeout(500);
    await page.keyboard.press('Meta+Enter');
  };
  const dialog = page.locator('[role=dialog][aria-labelledby=chat-artifacts-title]');
  const shoot = async (step) =>
    ((await dialog.count()) ? dialog : pane).screenshot({ path: path.join(out, `${step}.png`) });
  const closePanel = async () => {
    if (!(await dialog.count())) return;
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
  };
  const openPanel = async () => {
    if (!(await dialog.count())) await pane.locator('[data-btw-button]').click();
    await dialog.waitFor({ timeout: 5000 });
  };
  const run = dialog.locator('[data-btw-run]');
  const entry = (text) => dialog.locator('[data-btw-entry]').filter({ hasText: text });

  await openPanel();
  await shoot('0-empty');
  await closePanel();

  await send('/btw Which number is three plus four? Explain in two sentences.');
  check('running indicator after a /btw in the chat', await seen(run, 10_000));
  await shoot('1-running');
  check('the answer is in the panel', await seen(entry('three plus four'), 60_000));
  await run.waitFor({ state: 'hidden', timeout: 60_000 }).catch(() => {});
  check('running indicator ends', (await run.count()) === 0);
  check(
    'the answer text was captured',
    /seven|7/i.test(await dialog.innerText()) &&
      !(await entry('three plus four').first().innerText()).includes('not recorded')
  );
  await shoot('2-answer');
  await closePanel();

  await send('/clear');
  let after = null;
  for (let i = 0; i < 30; i++) {
    await page.waitForTimeout(1500);
    after = await row(id);
    if (after && after.sessionId !== first.sessionId) break;
  }
  log('after /clear', JSON.stringify(after));
  check('/clear started a new session', !!after && after.sessionId !== first.sessionId);
  await page.waitForTimeout(5000);
  await openPanel();
  check('history survives /clear', await seen(entry('three plus four'), 10_000));
  await shoot('3-after-clear');

  await dialog.getByLabel('Ask /btw').fill('Which colour do you get from blue and yellow?');
  await dialog.getByRole('button', { name: 'Ask', exact: true }).click();
  check('running indicator after asking in the panel', await seen(run, 10_000));
  await shoot('4-asked-in-panel');
  check('the new answer is in the panel', await seen(entry('blue and yellow'), 60_000));
  await run.waitFor({ state: 'hidden', timeout: 60_000 }).catch(() => {});
  check('both questions are listed', (await entry('three plus four').count()) === 1);
  await shoot('5-both');

  await page.reload();
  await pane.waitFor({ timeout: 30_000 });
  await page.waitForTimeout(6000);
  await openPanel();
  check('history survives a reload', await seen(entry('three plus four'), 10_000));
  check('and the question after /clear', await seen(entry('blue and yellow'), 1000));
  const load = dialog.getByRole('button', { name: 'Load from terminal' });
  await load.click();
  await page.waitForTimeout(400);
  await shoot('6-loading-from-terminal');
  check(
    'load from terminal ends',
    await load.isEnabled({ timeout: 1000 }).then(async (on) => on || seen(load, 60_000))
  );
  await page.waitForTimeout(3000);
  check('no doubles after loading', (await dialog.locator('[data-btw-entry]').count()) === 2);
  check(
    'no false note about unsent text',
    (await dialog.getByText('There is unsent text in the terminal input').count()) === 0
  );
  await shoot('7-loaded');
  log('console errors', errors.length ? JSON.stringify(errors.slice(0, 5)) : 'none');
  check('no console errors', errors.length === 0);

  // loading and error state of the history request itself
  for (const [step, handler] of [
    ['8-loading', () => {}],
    ['9-error', (r) => r.fulfill({ status: 500, json: { error: 'disk full' } })],
  ]) {
    await page.route('**/api/agents/btw/*', handler);
    await page.reload();
    await pane.waitFor({ timeout: 30_000 });
    await page.waitForTimeout(4000);
    await openPanel();
    if (step === '9-error')
      check('error state', await seen(dialog.getByText('Could not load /btw answers.'), 10_000));
    await shoot(step);
    await page.unroute('**/api/agents/btw/*');
  }
  log(fails ? `${fails} FAILED` : 'ALL PASS');
  await browser.close();
  process.exit(fails ? 1 : 0);
})();
