/* global localStorage -- the init script runs in the browser */
// AC-2/AC-4/AC-5 evidence of the header redesign: loading, error, empty and the overflow menus
// (where the controls that left the bars live), with the console of every page.
// Loading/error delay or fail the real threads route; everything else is the real instance.
// Usage: NODE_PATH=<dir with playwright> node scripts/review/kopf-states.cjs <out dir> [ui] [api]
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const { openBusy } = require('./kopf-setup.cjs');
const { measure } = require('./kopf-header-check.cjs');

const [
  out = 'docs/nachweise/kopfbereich/nachher',
  UI = 'http://localhost:5681',
  API = 'http://localhost:3681/api',
] = process.argv.slice(2);
const THREADS = '**/api/orchestrator/threads?*';
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  fs.mkdirSync(out, { recursive: true });
  const browser = await chromium.launch();
  const log = [];
  const consoleLines = [];
  const page = async (tag, width) => {
    const ctx = await browser.newContext({ viewport: { width, height: 900 } });
    // list hidden: the thread controls (state, All threads, +, toggle) sit in the pane header
    await ctx.addInitScript(() => localStorage.setItem('agents-ui.threadLayout', 'tabs'));
    const p = await ctx.newPage();
    p.on(
      'console',
      (m) =>
        ['error', 'warning'].includes(m.type()) &&
        consoleLines.push(`[${tag}] [${m.type()}] ${m.text()}`)
    );
    p.on('pageerror', (e) => consoleLines.push(`[${tag}] [pageerror] ${e.message}`));
    return { ctx, p };
  };
  const top = (p, name, height = 230) =>
    p.screenshot({
      path: path.join(out, `states-${name}.png`),
      clip: { x: 0, y: 0, width: p.viewportSize().width, height },
    });
  const openRelease = async (p) => {
    await p.goto(`${UI}/agents`);
    await p.getByText('Release 4.2 orchestrator').first().dblclick();
  };

  // error, then loading: the controls show once the first list is in (it names the orchestrator);
  // a later poll fails (forced 500), then "Try again" meets a slow route
  {
    const { ctx, p } = await page('error-loading', 1280);
    let mode = 'ok';
    await p.route(THREADS, async (r) => {
      if (mode === 'fail') return r.fulfill({ status: 500, json: { error: 'fixture failure' } });
      if (mode === 'slow') await pause(8000);
      return r.fallback();
    });
    await openRelease(p);
    await p.locator('[data-thread-controls]:visible').first().waitFor({ timeout: 15000 });
    mode = 'fail';
    const failed = await p
      .locator('[data-threads-status][role="alert"]:visible')
      .first()
      .waitFor({ timeout: 25000 })
      .then(
        () => true,
        () => false
      );
    // the header with the error mark: nothing clipped or covered (same rule as the header check)
    const head = (await p.evaluate(measure)).findings.filter((f) => !f.startsWith('info:'));
    // the failure in words under the header (the tab row is off by default)
    const card = await p
      .locator('[data-chat-pane] div[role="alert"][data-threads-status]:visible')
      .first()
      .waitFor({ timeout: 5000 })
      .then(
        () => true,
        () => false
      );
    await top(p, 'fehler', 300);
    log.push(
      `${failed ? 'PASS' : 'FAIL'} error: a failed poll shows the failure with "Try again", the last list stays (forced 500)`,
      `${card ? 'PASS' : 'FAIL'} error: the failure card says so in words under the pane header`,
      `${head.length ? 'FAIL' : 'PASS'} error: pane header at 1280 without split, list hidden: ${head.length ? head.join('; ') : 'nothing clipped or covered'}`
    );
    mode = 'slow';
    // the threads' own retry, not the transcript's "Try again" further down
    await p.locator('button[data-threads-status][role="alert"]:visible').first().click();
    const loading = await p
      .locator('[data-thread-controls] [role="status"]:visible')
      .first()
      .waitFor({ timeout: 5000 })
      .then(
        () => true,
        () => false
      );
    const headLoading = (await p.evaluate(measure)).findings.filter((f) => !f.startsWith('info:'));
    await top(p, 'laden', 300);
    log.push(
      `${loading ? 'PASS' : 'FAIL'} loading: "Try again" shows the loading row while the route is late (8 s delay)`,
      `${headLoading.length ? 'FAIL' : 'PASS'} loading: pane header ${headLoading.length ? headLoading.join('; ') : 'nothing clipped or covered'}`
    );
    await ctx.close();
  }
  // empty: no pane open, the header has its two bars only
  {
    const { ctx, p } = await page('empty', 1280);
    await p.goto(`${UI}/agents`);
    await p.getByText('Release 4.2 orchestrator').first().waitFor();
    await pause(1500);
    const panes = await p.locator('[data-agent-pane]:visible').count();
    await top(p, 'leer', 120);
    log.push(`${panes === 0 ? 'PASS' : 'FAIL'} empty: no pane open, ${panes} pane headers`);
    await ctx.close();
  }
  await pause(20000); // API rate limit (500/min)
  // menus at the narrowest width: the title bar's agent tab list, the bar's ⋯, a narrow pane's ⋯
  {
    const { ctx, p } = await page('menus', 1024);
    await openBusy(p, UI, API);
    await p.locator('[data-title-tabs] button[aria-label^="All tabs"]').click();
    const tabItems = await p
      .getByRole('menu', { name: 'All tabs' })
      .getByRole('menuitem')
      .allTextContents();
    const box = await p.getByRole('menu', { name: 'All tabs' }).boundingBox();
    await top(p, 'menu-agent-tabs', 400);
    await p.keyboard.press('Escape');
    log.push(
      `${tabItems.length > 0 && box && box.y >= 40 ? 'PASS' : 'FAIL'} title bar "All tabs" lists ${tabItems.length} agent tabs below the bar (y=${box && Math.round(box.y)}): ${tabItems.join(', ')}`
    );
    await p.getByRole('button', { name: 'More actions' }).click();
    const more = await p.getByRole('menuitem').allTextContents();
    await top(p, 'menu-leiste', 300);
    await p.keyboard.press('Escape');
    log.push(`${more.length >= 4 ? 'PASS' : 'FAIL'} bar menu: ${more.join(' | ')}`);
    await p
      .locator('[data-chat-pane]:visible')
      .first()
      .getByRole('button', { name: 'Pane actions' })
      .click();
    const paneItems = await p.getByRole('menuitem').allTextContents();
    await top(p, 'menu-pane', 420);
    log.push(
      `${paneItems.some((x) => /Terminal view/.test(x)) ? 'PASS' : 'FAIL'} narrow pane menu: ${paneItems.join(' | ')}`
    );
    await ctx.close();
  }
  await browser.close();
  fs.writeFileSync(
    path.join(out, 'states.md'),
    ['# Kopfbereich: Zustände und Menüs', '', ...log.map((l) => `- ${l}`), ''].join('\n')
  );
  fs.writeFileSync(path.join(out, 'console-states.txt'), consoleLines.join('\n') + '\n');
  console.log(log.join('\n'));
  process.exit(log.some((l) => l.startsWith('FAIL')) ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(2);
});
