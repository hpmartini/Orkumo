/* global document */
// AC-4/AC-5 (orkumo-ohne-kontexte): chat thread controls without the horizontal thread tab row.
// Setting off (default): no tab row; "All threads", + and the list toggle in the thread list head,
// in the pane header when the list is hidden or the pane is narrow; mouse and shortcuts
// (Cmd/Ctrl+Alt+N new thread, Cmd/Ctrl+Alt+B list). Setting on: the row is back, survives reload.
// Runs against the isolated instance (kopf-instance.sh). Leaves the setting off.
// Usage: NODE_PATH=<dir with playwright> node scripts/review/ohne-kontexte-threads.cjs <out> [ui] [api]
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const { openOrchestrator } = require('./thread-panel-open.cjs');

const [
  out = 'docs/nachweise/ohne-kontexte/threads',
  UI = 'http://localhost:5691',
  API = 'http://localhost:3691/api',
] = process.argv.slice(2);
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

const call = async (method, url, body) => {
  const res = await fetch(`${API}${url}`, {
    method,
    headers: { 'Content-Type': 'application/json', Origin: new URL(API).origin },
    body: body && JSON.stringify(body),
  });
  return res.json();
};
const setThreadTabs = async (threadTabs) => {
  const view = await call('GET', '/settings/agent-view');
  await call('PUT', '/settings/agent-view', { revision: view.revision, threadTabs });
};

(async () => {
  fs.mkdirSync(out, { recursive: true });
  await setThreadTabs(false);
  const browser = await chromium.launch();
  const log = [];
  const consoleLines = [];
  const check = (ok, text) => log.push(`${ok ? 'PASS' : 'FAIL'} ${text}`);
  const page = async (tag, width) => {
    const ctx = await browser.newContext({ viewport: { width, height: 900 } });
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
  const shot = (p, name) => p.screenshot({ path: path.join(out, `${name}.png`) });
  const visible = (p, sel) => p.locator(`${sel}:visible`).count();
  // controls in the side list head vs. in the pane header (outside the side list)
  const where = (p) =>
    p.evaluate(() => {
      const c = [...document.querySelectorAll('[data-thread-controls]')].find(
        (e) => e.offsetParent
      );
      if (!c) return 'none';
      return c.closest('[data-thread-head]') ? 'list-head' : 'pane-header';
    });
  const target = (p) => p.locator('[data-composer-target]:visible').first().textContent();

  // 1. wide pane, setting off: list head holds the controls, no tab row
  {
    const { ctx, p } = await page('aus-breit', 1600);
    await openOrchestrator(p, UI);
    check(
      (await visible(p, '[data-thread-tabs]')) === 0,
      'setting off: no horizontal thread tab row'
    );
    check(
      (await where(p)) === 'list-head',
      `setting off, wide pane: controls in the thread list head (${await where(p)})`
    );
    await shot(p, '1-aus-liste-kopf');

    // mouse: All threads popup, + menu, list toggle
    const head = p.locator('[data-thread-head]:visible').first();
    await head.getByRole('button', { name: /^All threads/ }).click();
    const all = await p.locator('[data-thread-overflow-menu]').isVisible();
    await shot(p, '2-aus-alle-threads');
    check(all, 'mouse: "All threads" opens the full thread list');
    await p.keyboard.press('Escape');
    await head.locator('[data-thread-new]').click();
    const menu = await p.getByRole('menu', { name: 'New thread' }).isVisible();
    await shot(p, '3-aus-neu-menue');
    check(menu, 'mouse: + opens the new-thread menu');
    await p.keyboard.press('Escape');
    await head.locator('[data-thread-layout]').click();
    await pause(400);
    check(
      (await where(p)) === 'pane-header' && (await visible(p, '[data-thread-side]')) === 0,
      `mouse: toggle hides the list, controls move to the pane header (${await where(p)})`
    );
    await shot(p, '4-aus-liste-zu-kopfzeile');
    await p.locator('[data-chat-pane]:visible [data-thread-layout]').first().click();
    await pause(400);
    check(
      (await where(p)) === 'list-head',
      'mouse: toggle in the pane header shows the list again'
    );

    // shortcuts, focus in the composer
    await p.locator('[data-chat-pane]:visible textarea').first().click();
    await p.keyboard.press(`${MOD}+Alt+B`);
    await pause(400);
    const hidden = (await visible(p, '[data-thread-side]')) === 0;
    await p.keyboard.press(`${MOD}+Alt+B`);
    await pause(400);
    const shown = (await visible(p, '[data-thread-side]')) === 1;
    check(hidden && shown, `shortcut ${MOD}+Alt+B hides and shows the thread list`);
    const before = await target(p);
    await p.keyboard.press(`${MOD}+Alt+N`);
    await pause(400);
    const after = await target(p);
    await shot(p, '5-aus-kuerzel-neuer-thread');
    check(
      /New thread/.test(after),
      `shortcut ${MOD}+Alt+N: composer targets a new thread ("${before}" -> "${after}")`
    );
    await ctx.close();
  }
  await pause(15000); // API rate limit (500/min)

  // 2. narrow pane (1024, side list does not fit): controls in the pane header
  {
    const { ctx, p } = await page('aus-schmal', 1024);
    await openOrchestrator(p, UI);
    check(
      (await where(p)) === 'pane-header' && (await visible(p, '[data-thread-tabs]')) === 0,
      `setting off, narrow pane: controls in the pane header, no tab row (${await where(p)})`
    );
    await shot(p, '6-aus-schmal-kopfzeile');
    await ctx.close();
  }
  await pause(15000);

  // 3. setting on through the settings panel; survives reload; off again survives reload
  {
    const { ctx, p } = await page('an', 1600);
    await openOrchestrator(p, UI);
    const toggle = async (on) => {
      await p.getByRole('button', { name: 'More actions' }).first().click();
      await p
        .getByRole('menuitem', { name: /settings/i })
        .first()
        .click();
      const box = p.locator('[data-setting="threadTabs"]');
      await box.waitFor();
      if ((await box.isChecked()) !== on) await box.click();
      await pause(800);
      await shot(p, on ? '7-einstellung-an' : '10-einstellung-aus');
      await p.keyboard.press('Escape');
      await pause(500);
    };
    await toggle(true);
    const rowOn = (await visible(p, '[data-thread-tabs]')) > 0;
    await shot(p, '8-an-tabzeile');
    check(rowOn, 'setting on: the horizontal thread tab row shows');
    await p.reload();
    await p.locator('[data-chat-pane]:visible').first().waitFor({ timeout: 20000 });
    await p
      .locator('[data-thread-tabs]:visible')
      .first()
      .waitFor({ timeout: 15000 })
      .catch(() => {});
    const rowReload = (await visible(p, '[data-thread-tabs]')) > 0;
    await shot(p, '9-an-nach-reload');
    check(rowReload, 'setting on survives a reload');
    await toggle(false);
    const rowOff = (await visible(p, '[data-thread-tabs]')) === 0;
    await p.reload();
    await p.locator('[data-thread-controls]:visible').first().waitFor({ timeout: 20000 });
    const offReload = (await visible(p, '[data-thread-tabs]')) === 0;
    await shot(p, '11-aus-nach-reload');
    check(rowOff && offReload, 'setting off again: row gone, also after a reload');
    await ctx.close();
  }
  await browser.close();
  await setThreadTabs(false);
  fs.writeFileSync(
    path.join(out, 'threads.md'),
    [
      '# AC-4/AC-5: Thread-Steuerung ohne horizontale Thread-Tabs',
      '',
      ...log.map((l) => `- ${l}`),
      '',
    ].join('\n')
  );
  fs.writeFileSync(path.join(out, 'console.txt'), consoleLines.join('\n') + '\n');
  console.log(log.join('\n'));
  process.exit(log.some((l) => l.startsWith('FAIL')) ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(2);
});
