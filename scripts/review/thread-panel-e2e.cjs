/* global localStorage -- read inside page.evaluate, which runs in the browser */
// End-to-end check of the thread panel against the isolated instance (synthetic fixture only).
// Usage: NODE_PATH=<dir with playwright> CHROME=<chrome> node scripts/review/thread-panel-e2e.cjs <baseUrl> <outDir>
// Prints one JSON line per check; exits 1 when one fails.
const { chromium } = require('playwright');
const path = require('path');
const { openOrchestrator } = require('./thread-panel-open.cjs');

const [base = 'http://localhost:5671', out = 'docs/nachweise/thread-panel'] = process.argv.slice(2);
const results = [];
const check = (id, ok, detail) => {
  results.push({ id, ok: !!ok, detail });
  console.log(JSON.stringify({ id, ok: !!ok, detail }));
};
const shot = (page, name) => page.screenshot({ path: path.join(out, name) });

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined });
  const context = await browser.newContext({ viewport: { width: 1600, height: 900 } });
  const page = await context.newPage();
  const errors = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(String(e)));

  // AC-2 / AC-3: the list beside the chat
  await openOrchestrator(page, base);
  const side = page.locator('[data-thread-side]');
  await side.waitFor({ timeout: 10_000 });
  const groups = await side.locator('[data-thread-group]').evaluateAll((els) =>
    els.map((g) => ({
      status: g.getAttribute('data-thread-group'),
      rows: g.querySelectorAll('[data-thread-row]').length,
    }))
  );
  check(
    'AC-2 groups',
    groups.some((g) => g.status === 'waiting') && groups.some((g) => g.status === 'done'),
    groups
  );
  const kinds = await side
    .locator('[data-thread-row] [data-thread-kind]')
    .evaluateAll((els) =>
      els.reduce(
        (acc, e) => ({ ...acc, [e.dataset.threadKind]: (acc[e.dataset.threadKind] ?? 0) + 1 }),
        {}
      )
    );
  check('AC-3 kinds in list', kinds.agent > 0 && kinds.topic > 0, kinds);
  const tabKinds = await page
    .locator('[data-thread-tab] [data-thread-kind]')
    .evaluateAll((els) => [...new Set(els.map((e) => e.dataset.threadKind))]);
  check('AC-3 kinds in tabs', tabKinds.length === 2, tabKinds);
  const times = await side.locator('[data-thread-row] .tabular-nums').allTextContents();
  check('AC-2 last activity', times.length > 0 && times.every((x) => x.trim()), times.slice(0, 5));
  await shot(page, 'ac2-side-list.png');

  // live search
  const search = side.locator('[data-thread-search]');
  await search.fill('billing');
  await page.waitForTimeout(150);
  const found = await side
    .locator('[data-thread-row]')
    .evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')));
  check('AC-2 live search', found.length > 0 && found.every((x) => /billing/i.test(x)), found);
  await shot(page, 'ac2-search.png');
  await search.fill('');

  // AC-5: open from the list focuses the existing tab, no duplicate
  const firstTab = await page
    .locator('[data-thread-tab]:not([data-thread-tab="main"])')
    .first()
    .getAttribute('data-thread-tab');
  const before = await page.locator('[data-thread-tab]').count();
  await side.locator(`[data-thread-row="${firstTab}"]`).click();
  await side.locator(`[data-thread-row="${firstTab}"]`).click();
  const after = await page.locator('[data-thread-tab]').count();
  const sel = await page
    .locator('[data-thread-tab][aria-selected="true"]')
    .getAttribute('data-thread-tab');
  check('AC-5 no duplicate tab', before === after && sel === firstTab, { before, after, sel });

  // AC-5: horizontal (tabs only), kept over a reload
  await page.locator('[data-thread-layout]').first().click();
  await page.waitForTimeout(300);
  check(
    'AC-5 tabs layout hides side list',
    (await page.locator('[data-thread-side]').count()) === 0,
    null
  );
  await page.reload();
  await openOrchestrator(page, base);
  const kept = (await page.locator('[data-thread-side]').count()) === 0;
  check(
    'AC-5 layout persists',
    kept,
    await page.evaluate(() => localStorage.getItem('agents-ui.threadLayout'))
  );
  await page.locator('[data-thread-overflow]').click();
  const popupSearch = page.locator('[data-thread-overflow-menu] [data-thread-search]');
  await popupSearch.waitFor({ timeout: 5_000 }).catch(() => {});
  check('AC-5 popup has search', (await popupSearch.count()) === 1, null);
  await shot(page, 'ac5-layout-tabs.png');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await page.locator('[data-thread-layout]').first().click();
  await page.locator('[data-thread-side]').waitFor();
  await shot(page, 'ac5-layout-side.png');

  // AC-6: start tabs are closed, nothing deleted (they sit under Closed)
  const closedToggle = side.locator('[data-thread-group="closed"] button[aria-expanded]');
  await closedToggle.click();
  const closed = await side
    .locator('[data-thread-group="closed"] [data-thread-row]')
    .evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')));
  const open = await side
    .locator('[data-thread-group]:not([data-thread-group="closed"]) [data-thread-row]')
    .evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')));
  check(
    'AC-6 start tabs closed',
    ['Main', 'App', 'Website'].every((r) => closed.includes(`Workspace · ${r} orchestrator`)) &&
      !open.some((x) => /Workspace · \w+ orchestrator/.test(x)),
    { closed }
  );
  await side
    .locator('[data-thread-group="closed"] [data-thread-row]')
    .last()
    .scrollIntoViewIfNeeded();
  await shot(page, 'ac6-after-start-tabs-closed.png');
  check('AC-7 console clean (panel)', errors.length === 0, errors);

  // AC-7: loading, empty and error states of the thread list. A pane shows the strip once the host
  // knows its orchestrator (the first list), so a later failure shows the error and a retry loads
  const states = async (name, mode, waitFor) => {
    const p = await context.newPage();
    const errs = [];
    p.on('console', (m) => m.type() === 'error' && errs.push(m.text()));
    let served = 0;
    await p.route('**/api/orchestrator/threads**', (r) => {
      if (r.request().method() !== 'GET') return r.continue();
      served += 1;
      if (mode.current === 'empty')
        return r.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ orchestrator: 'd5637067', threads: [], tasks: [] }),
        });
      if (served === 1 || mode.current === 'pass') return r.continue();
      if (mode.current === 'fail')
        return r.fulfill({
          status: 500,
          contentType: 'application/json',
          body: '{"error":"boom"}',
        });
      return new Promise(() => {}); // hang: the list keeps loading
    });
    await openOrchestrator(p, base);
    await waitFor(p, mode);
    await p.screenshot({ path: path.join(out, name) });
    await p.close();
    return errs;
  };
  const errorErrs = await states('ac7-error.png', { current: 'fail' }, (p) =>
    p.locator('[data-threads-status][role="alert"]').waitFor({ timeout: 20_000 })
  );
  const loadingErrs = await states('ac7-loading.png', { current: 'fail' }, async (p, mode) => {
    await p.locator('[data-threads-status][role="alert"]').waitFor({ timeout: 20_000 });
    mode.current = 'hang';
    await p.getByRole('button', { name: /Try again/ }).click();
    await p.locator('[data-threads-status][role="status"]').waitFor({ timeout: 5_000 });
  });
  const emptyErrs = await states('ac7-empty.png', { current: 'empty' }, (p) =>
    p.locator('[data-threads-empty]').waitFor({ timeout: 10_000 })
  );
  const only500 = (l) => l.every((x) => /status of 500/.test(x));
  check(
    'AC-7 states rendered, console clean but the forced 500',
    only500(errorErrs) && only500(loadingErrs) && !emptyErrs.length,
    { loadingErrs, errorErrs, emptyErrs }
  );

  await browser.close();
  process.exit(results.every((r) => r.ok) ? 0 : 1);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
