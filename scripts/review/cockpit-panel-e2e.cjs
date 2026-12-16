#!/usr/bin/env node
// E2E: Cockpit side panel and General Director popover (contract orkumo-cockpit-panel), real Chromium against an
// isolated preview instance:
//   NODE_PATH=<dir with playwright-core> CHROME=<chrome> node scripts/review/cockpit-panel-e2e.cjs <baseUrl> <outDir> [verify]
// verify: only reload and check that the open panel and its width survived a restart of the app.
/* global document, localStorage -- page callbacks run in the browser */
const path = require('node:path');
const fs = require('node:fs');
const { chromium } = require('playwright-core');

const [BASE, OUT, MODE] = process.argv.slice(2);
if (!BASE || !OUT) {
  console.error('usage: cockpit-panel-e2e.cjs <baseUrl> <outDir> [verify]');
  process.exit(2);
}
const exe = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const ENTRIES = '**/api/modules/cockpit/eintraege*';
fs.mkdirSync(OUT, { recursive: true });
let fails = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) fails++;
};

(async () => {
  const ctx = await chromium.launchPersistentContext(path.join(OUT, 'profile'), {
    executablePath: exe,
    headless: true,
    viewport: { width: 1440, height: 900 },
  });
  const page = ctx.pages()[0] || (await ctx.newPage());
  const errors = [];
  const bad = [];
  page.on('response', (r) => r.status() >= 400 && bad.push(`${r.status()} ${r.url()}`));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(String(e)));
  const box = (sel) => page.locator(sel).first().boundingBox();
  const stored = () =>
    page.evaluate(() => ({
      open: localStorage.getItem('orkumo.cockpit.open'),
      width: localStorage.getItem('orkumo.cockpit.width'),
    }));
  const shot = (name) => page.screenshot({ path: path.join(OUT, name) });

  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#cockpit-toggle', { timeout: 30000 });

  // the profile is kept between runs: start the full run from the closed default
  if (MODE !== 'verify') {
    await page.evaluate(() => {
      localStorage.removeItem('orkumo.cockpit.open');
      localStorage.removeItem('orkumo.cockpit.width');
    });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#cockpit-toggle', { timeout: 30000 });
  }

  if (MODE === 'verify') {
    await page.waitForSelector('#cockpit-panel', { state: 'visible', timeout: 15000 });
    const s = await stored();
    const w = Math.round((await box('#cockpit-panel')).width);
    check('after restart: panel open', s.open === 'true', `stored open=${s.open}`);
    check('after restart: width kept', String(w) === s.width, `panel ${w}px, stored ${s.width}`);
    await shot('05-after-restart.png');
    check('no failed cockpit request', !bad.some((u) => u.includes('/cockpit/')), bad.join(' | '));
    await ctx.close();
    process.exit(fails ? 1 : 0);
  }

  // 1. closed at start, toggle between Search and GD
  check('panel closed at start', !(await page.locator('#cockpit-panel').isVisible()));
  const search = await box('button[aria-label^="Command palette"]');
  const toggle = await box('#cockpit-toggle');
  const gd = await box('button[aria-label="Open General Director"]');
  check(
    'toggle sits between Search and GD',
    search.x < toggle.x && toggle.x + toggle.width <= gd.x,
    `search ${Math.round(search.x)}, toggle ${Math.round(toggle.x)}, gd ${Math.round(gd.x)}`
  );
  await shot('01-closed.png');

  // 2. the panel right of the agents view
  await page.click('#cockpit-toggle');
  await page.waitForSelector('#cockpit-panel', { state: 'visible' });
  await page.waitForSelector('#cockpit-panel [data-answer-form]', { timeout: 20000 });
  const panel = await box('#cockpit-panel');
  check('panel at the right edge', Math.round(panel.x + panel.width) === 1440, `right ${Math.round(panel.x + panel.width)}`);
  check('panel beside the agents view', panel.x > 300, `left ${Math.round(panel.x)}`);
  check('panel full height', panel.y < 80 && panel.y + panel.height >= 899, `top ${Math.round(panel.y)}, bottom ${Math.round(panel.y + panel.height)}`);
  const fit = await page.evaluate(() => {
    const mod = document.querySelector('#cockpit-panel [data-module=cockpit]');
    const scroll = mod?.querySelector('.cp-scroll');
    return { module: mod?.clientHeight, scroll: Math.round(scroll?.getBoundingClientRect().height ?? 0) };
  });
  check('module fills the panel without clipping', fit.module > 700 && fit.scroll === fit.module, JSON.stringify(fit));
  await shot('02-open.png');

  // 2b. loading state: reload with the entries request held
  let release;
  const held = new Promise((resolve) => (release = resolve));
  await page.route(ENTRIES, async (route) => {
    await held;
    await route.continue().catch(() => {});
  });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#cockpit-panel [aria-label="Lade Einträge"]', { timeout: 15000 });
  await shot('03-loading.png');
  release();
  await page.unroute(ENTRIES);
  await page.waitForSelector('#cockpit-panel [data-answer-form]', { timeout: 20000 });

  // 3. width: keyboard, limits, mouse drag, remembered
  const handle = page.locator('[aria-label="Resize Cockpit panel"]');
  await handle.focus();
  const w0 = (await box('#cockpit-panel')).width;
  for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowLeft');
  const w1 = (await box('#cockpit-panel')).width;
  check('ArrowLeft widens by 5 steps', Math.round(w1 - w0) === 80, `${Math.round(w0)} → ${Math.round(w1)}`);
  await page.keyboard.press('Home');
  const wMin = (await box('#cockpit-panel')).width;
  check('Home gives the minimum width', Math.round(wMin) === 320, `${Math.round(wMin)}`);
  await shot('04-narrow.png');
  await page.keyboard.press('End');
  const wMax = (await box('#cockpit-panel')).width;
  check('End gives the maximum width', Math.round(wMax) === 1100, `${Math.round(wMax)}`);
  await shot('05-wide.png');
  const hb = await box('[aria-label="Resize Cockpit panel"]');
  await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
  await page.mouse.down();
  await page.mouse.move(hb.x + hb.width / 2 + (wMax - 560), hb.y + hb.height / 2, { steps: 8 });
  await page.mouse.up();
  const wDrag = Math.round((await box('#cockpit-panel')).width);
  check('mouse drag sets the width', Math.abs(wDrag - 560) <= 2, `${wDrag}`);
  const s = await stored();
  check('open state and width remembered', s.open === 'true' && s.width === String(wDrag), JSON.stringify(s));

  // 4. GD popover from the same view
  const url = page.url();
  await page.click('button[aria-label="Open General Director"]');
  await page.waitForSelector('[role="dialog"]', { timeout: 10000 });
  const dialogText = await page.locator('[role="dialog"]').first().innerText();
  await shot('06-gd-popover.png');
  check('GD popover shows the session or a clear hint', /General-Director/.test(dialogText), dialogText.replace(/\s+/g, ' ').slice(0, 120));
  check(
    'no main-orchestrator in the UI',
    !(await page.evaluate(() => document.body.innerText.includes('main-orchestrator')))
  );
  check('no tab switch', page.url() === url);
  await page.keyboard.press('Escape');
  await page.waitForSelector('[role="dialog"]', { state: 'detached', timeout: 5000 }).catch(() => {});
  check('GD popover closes with Escape', (await page.locator('[role="dialog"]').count()) === 0);

  // 5. an answer from the panel goes to the cockpit
  const draft = page.locator('#cockpit-panel [data-draft]:not([disabled])').first();
  const id = await draft.getAttribute('data-draft');
  const answer = `E2E-Antwort ${new Date().toISOString().slice(11, 19)}`;
  await draft.fill(answer);
  await page.waitForSelector('#cockpit-panel [data-paket] [data-paket-send]', { timeout: 10000 });
  await shot('07-answer.png');
  await page.click('#cockpit-panel [data-paket-send]');
  await page.waitForFunction(
    () => /eingetragen/.test(document.querySelector('#cockpit-panel [data-paket]')?.innerText || ''),
    null,
    { timeout: 20000 }
  );
  fs.writeFileSync(path.join(OUT, 'answer.txt'), `${id}\n${answer}\n`);
  check('answer sent', true, `${id}: ${answer}`);
  check('no failed cockpit request', !bad.some((u) => u.includes('/cockpit/')), bad.join(' | '));
  if (errors.length) console.log(`note: console errors outside the cockpit: ${errors.slice(0, 3).join(' | ')}`);

  // 6. error state
  await page.route(ENTRIES, (route) => route.abort());
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#cockpit-panel', { state: 'visible' });
  await page.waitForSelector('#cockpit-panel [role="alert"]', { timeout: 15000 });
  const alertText = await page.locator('#cockpit-panel [role="alert"]').first().innerText();
  check('error state shown', /Cockpit nicht erreichbar/.test(alertText), alertText.replace(/\s+/g, ' ').slice(0, 100));
  await shot('08-error.png');

  await ctx.close();
  console.log(fails ? `${fails} FAIL` : 'ALL PASS');
  process.exit(fails ? 1 : 0);
})().catch((err) => {
  console.error('E2E crashed:', err);
  process.exit(2);
});
